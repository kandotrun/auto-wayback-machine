import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../extension/shared/settings.js";

test("AI gate applies to manual and automatic sends, fails closed without blocking other URLs", async (t) => {
  let now = 200_000_000;
  let state = { settings: { ...DEFAULT_SETTINGS, aiCheckMode: "on" } };
  const listeners = {};
  const requests = [];
  const alarms = [];
  let archiveStatus = 200;
  let online = true;
  let httpStatus = 200;
  let aiHandler = async () => ({ done: true, message: { content: '{"status":"safe","category":"none"}' } });
  const event = (name) => ({ addListener(fn) { listeners[name] = fn; } });
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    if (ms !== 1500 && ms !== 60_000 && ms !== 120_000) {
      now += ms;
      queueMicrotask(fn);
    }
    return 1;
  });
  t.mock.method(globalThis, "clearTimeout", () => {});
  globalThis.chrome = {
    storage: { local: {
      async get(keys) {
        return structuredClone(Object.fromEntries(keys.filter((k) => k in state).map((k) => [k, state[k]])));
      },
      async set(patch) { Object.assign(state, structuredClone(patch)); },
    } },
    webNavigation: { onCompleted: event("completed"), onHistoryStateUpdated: event("history") },
    alarms: { onAlarm: event("alarm"), create(...args) { alarms.push(args); } },
    runtime: {
      id: "test-id",
      getURL(path = "") { return "chrome-extension://test-id/" + path; },
      onInstalled: event("installed"), onStartup: event("startup"), onMessage: event("message"),
    },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    tabs: { async get() { return { url: "https://example.com/visited", title: "Visited title" }; } },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    if (url.includes("/api/tags")) {
      if (!online) throw new Error("offline");
      return { ok: httpStatus === 200, status: httpStatus };
    }
    if (url.includes("/api/chat")) return { ok: httpStatus === 200, json: () => aiHandler(JSON.parse(options.body)) };
    return { status: archiveStatus, body: { async cancel() {} } };
  });
  t.after(() => { delete globalThis.chrome; });
  await import("../extension/background.js");
  const { enqueue, processQueue } = await import("../extension/background/queue.js");
  const aiRequests = () => requests.filter((r) => r.url.includes("/api/chat"));
  const saves = () => requests.filter((r) => r.url.startsWith("https://web.archive.org/save/"));
  const reset = () => {
    state = { settings: { ...DEFAULT_SETTINGS, aiCheckMode: "on" } };
    requests.length = 0;
  };
  const message = (msg, sender = {}) => new Promise((resolve) => {
    assert.equal(listeners.message(msg, sender, resolve), true);
  });
  // Already queued URLs must also pass rules before any AI network request.
  state.queue = [{ url: "https://example.com?token=PRIVATE", queuedAt: now, tries: 0 }];
  await processQueue();
  assert.equal(requests.length, 0);
  assert.equal(state.queue.length, 0);

  for (const status of ["unsafe", "uncertain"]) {
    reset();
    aiHandler = async () => ({ done: true, message: {
      content: JSON.stringify({ status, category: "personal_data", reason: "PRIVATE" }),
    } });
    assert.deepEqual(await message({ type: "saveNow", url: "https://example.com/manual", title: "PRIVATE title" }), { ok: true });
    await processQueue();
    assert.equal(aiRequests().length, 1);
    assert.equal(saves().length, 0);
    assert.equal(state.queue.length, 0);
    assert.deepEqual(Object.keys(state.log[0]).sort(), ["at", "category", "status"]);
    assert.equal(state.log[0].status, "held-ai-" + status);
    assert.ok(!JSON.stringify(state.log).includes("PRIVATE"));
    assert.equal(state.savedMap, undefined);
  }

  reset();
  aiHandler = async (body) => {
    const data = JSON.parse(body.messages[1].content);
    if (data.url.endsWith("/bad")) throw new Error("PRIVATE error");
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  state.queue = [
    { url: "https://example.com/bad", title: "Bad title", queuedAt: now, tries: 0 },
    { url: "https://example.com/good", title: "Public title", queuedAt: now, tries: 0 },
  ];
  await processQueue();
  assert.equal(saves().length, 1);
  assert.ok(saves()[0].url.endsWith("/good"));
  assert.equal(state.queue[0].aiTries, 1);
  assert.ok(state.queue[0].aiRetryAt > now);
  const persisted = structuredClone(state.queue);
  await processQueue();
  assert.equal(aiRequests().length, 2); // deferred item is not retried early
  state.queue = persisted;
  now += 60_000;
  await processQueue();
  assert.equal(state.queue[0].aiTries, 2);
  now += 60_000;
  await processQueue();
  assert.equal(state.queue.length, 0);
  assert.equal(state.log[0].status, "held-ai-unavailable");
  assert.equal(aiRequests().filter((r) => r.options.body.includes("/bad")).length, 3);
  assert.equal(saves().length, 1);
  assert.ok(!JSON.stringify(state.log).includes("PRIVATE"));
  assert.ok(alarms.some(([name]) => name === "retryAi"));

  reset();
  assert.deepEqual(await message({ type: "pageReady", sourceUrl: "https://example.com/metadata", title: "Title" },
    { frameId: 0, tab: { id: 1 }, url: "https://example.com/metadata" }), { collectOutlinks: false });
  assert.equal(requests.length, 0); // Metadata notification is not a second navigation.
  assert.equal(state.queue, undefined);

  reset();
  state.queue = [{ url: "https://example.com/interrupted", title: "Title", queuedAt: now,
    tries: 0, aiTries: 3, aiRetryAt: now - 1 }];
  await processQueue();
  assert.equal(requests.length, 0);
  assert.equal(state.queue.length, 0);
  assert.equal(state.log[0].status, "held-ai-unavailable");

  reset();
  state.settings.aiCheckMode = "off";
  await enqueue("https://example.com/off", "Title");
  await processQueue();
  assert.equal(aiRequests().length, 0);
  assert.equal(saves().length, 1);

  reset();
  aiHandler = async () => {
    state.settings.excludeHosts = ["example.com"];
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/settings-change", "Title");
  await processQueue();
  assert.equal(saves().length, 0);
  assert.equal(state.log[0].status, "skipped-rule");

  reset();
  aiHandler = async () => {
    state.queue = []; // Clear while AI is in flight must prevent the save.
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/cleared", "Title");
  await processQueue();
  assert.equal(saves().length, 0);

  reset();
  aiHandler = async () => {
    state.settings.enabled = false;
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/paused", "Title");
  await processQueue();
  assert.equal(saves().length, 0);

  reset();
  state.settings.aiCheckMode = "auto";
  online = false;
  await enqueue("https://example.com/auto-offline", "Title");
  await processQueue();
  assert.equal(aiRequests().length, 0);
  assert.equal(saves().length, 1);
  assert.equal(requests.filter((r) => r.url.includes("/api/tags")).length, 1);
  await enqueue("https://example.com/auto-offline-two", "Title");
  await processQueue();
  assert.equal(saves().length, 2);
  assert.equal(requests.filter((r) => r.url.includes("/api/tags")).length, 1); // cached

  reset();
  state.settings.aiCheckMode = "auto";
  online = true;
  now += 30_000;
  aiHandler = async () => ({ done: true, message: { content: '{"status":"unsafe","category":"medical"}' } });
  await enqueue("https://example.com/auto-online", "Title");
  await processQueue();
  assert.equal(aiRequests().length, 1);
  assert.equal(saves().length, 0);
  assert.equal(state.log[0].status, "held-ai-unsafe");

  reset();
  state.settings.aiCheckMode = "auto";
  aiHandler = async () => { throw new Error("unavailable"); };
  await enqueue("https://example.com/auto-error", "Title");
  await processQueue();
  assert.equal(saves().length, 0);
  assert.equal(state.queue[0].aiTries, 1);
  online = false;
  now += 30_000; // cache expired, still before aiRetryAt
  await processQueue();
  assert.equal(saves().length, 1); // auto may bypass deferred checks once server goes away

  for (const mode of ["auto", "on"]) {
    reset();
    online = true;
    httpStatus = 403;
    now += 30_000;
    state.settings.aiCheckMode = mode;
    await enqueue("https://example.com/origin-" + mode, "Title");
    await processQueue();
    assert.equal(saves().length, mode === "auto" ? 1 : 0);
    assert.equal(aiRequests().length, mode === "auto" ? 0 : 1);
    if (mode === "auto") assert.equal(state.queue.length, 0);
    else {
      now += 60_000;
      await processQueue();
      now += 60_000;
      await processQueue();
      assert.equal(state.log[0].status, "held-ai-unavailable");
      assert.equal(saves().length, 0);
    }
  }
  httpStatus = 200;

  reset();
  archiveStatus = 429; // Keep the captured URLs queued for inspection.
  state.settings.aiCheckMode = "off";
  state.settings.captureOutlinks = true;
  const sender = { frameId: 0, tab: { id: 1 }, url: "https://example.com/source" };
  const sourceUrl = sender.url;
  await enqueue(sourceUrl, "Source");
  await processQueue();
  assert.deepEqual(await message({ type: "pageReady", sourceUrl, title: "Source" }, sender), { collectOutlinks: true });
  await processQueue();
  await message({ type: "outlinks", sourceUrl, links: [
    "https://example.com/a?utm_source=x", "https://example.com/a",
    "https://sub.example.com/b", "https://example.com?token=PRIVATE", "https://other.com",
  ] }, sender);
  await processQueue();
  assert.deepEqual(state.queue.map((q) => q.url), [
    sourceUrl, "https://example.com/a", "https://sub.example.com/b",
  ]);
  assert.equal(state.queue[1].title, ""); // No target title/body is fetched.
  assert.deepEqual(await message({ type: "pageReady", sourceUrl }, { ...sender, frameId: 1 }),
    { collectOutlinks: false });
  assert.deepEqual(await message({ type: "pageReady", sourceUrl: "https://spoof.example" }, sender),
    { collectOutlinks: false });
  const excluded = "https://example.com?token=PRIVATE";
  assert.deepEqual(await message({ type: "pageReady", sourceUrl: excluded, title: "PRIVATE" },
    { ...sender, url: excluded }), { collectOutlinks: false });
  assert.equal(state.queue.length, 3);

  // Late page title arrival during a healthy AI check must re-evaluate immediately without burning retries.
  reset();
  archiveStatus = 200;
  let titleCheckCalls = 0;
  aiHandler = async (body) => {
    titleCheckCalls++;
    const data = JSON.parse(body.messages[1].content);
    if (titleCheckCalls === 1) {
      assert.equal(data.title, "");
      state.queue[0].title = "Loaded Public Title";
    } else {
      assert.equal(data.title, "Loaded Public Title");
    }
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/late-title", "");
  await processQueue();
  assert.equal(titleCheckCalls, 2);
  assert.equal(saves().length, 1);
  assert.equal(state.queue.length, 0);

  // Changing AI model/config mid-flight must reset attempt state so the new config evaluates immediately.
  reset();
  let configCheckCalls = 0;
  aiHandler = async (body) => {
    configCheckCalls++;
    if (configCheckCalls === 1) {
      state.settings.aiCheckModel = "updated-model:7b";
      throw new Error("old model unavailable");
    }
    assert.equal(body.model, "updated-model:7b");
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/model-switched", "Title");
  await processQueue();
  assert.equal(configCheckCalls, 2);
  assert.equal(saves().length, 1);
  assert.equal(state.queue.length, 0);

  // Pausing while a healthy AI verdict is in flight must not stall resumption by 60 seconds.
  reset();
  let pauseCalls = 0;
  aiHandler = async () => {
    pauseCalls++;
    if (pauseCalls === 1) state.settings.enabled = false;
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  await enqueue("https://example.com/pause-resume", "Title");
  await processQueue();
  assert.equal(saves().length, 0);
  assert.equal(state.queue[0].aiTries, undefined);
  assert.equal(state.queue[0].aiRetryAt, undefined);
  state.settings.enabled = true;
  await processQueue();
  assert.equal(pauseCalls, 2);
  assert.equal(saves().length, 1);
  assert.equal(state.queue.length, 0);

  // Clearing state via background clearState while restoreAiAttempt is mid-read inside mutateState
  // must serialize via mutationChain and never resurrect cleared queue items.
  reset();
  let clearPromise = null;
  let clearRaceGetsRemaining = 0;
  const origStorageGet = globalThis.chrome.storage.local.get;
  globalThis.chrome.storage.local.get = async (keys) => {
    const result = await origStorageGet(keys);
    if (clearRaceGetsRemaining > 0) {
      clearRaceGetsRemaining--;
      if (clearRaceGetsRemaining === 0) {
        // Trigger clearState on the 2nd get after aiHandler (inside restoreAiAttempt's mutateState)
        // after restoreAiAttempt has already read the pre-clear queue.
        clearPromise = message(
          { type: "clearState" },
          { id: "test-id", url: "chrome-extension://test-id/options.html", tab: { id: 9 } },
        );
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
    }
    return result;
  };
  try {
    aiHandler = async () => {
      state.settings.aiCheckModel = "switched-during-clear:7b";
      clearRaceGetsRemaining = 2; // 1st: post-AI getState(), 2nd: restoreAiAttempt mutateState getState()
      return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
    };
    await enqueue("https://example.com/clear-race-1", "First");
    await enqueue("https://example.com/clear-race-2", "Second");
    await processQueue();
  } finally {
    globalThis.chrome.storage.local.get = origStorageGet;
  }
  assert.equal(clearRaceGetsRemaining, 0);
  assert.ok(clearPromise);
  assert.deepEqual(await clearPromise, { ok: true });
  assert.equal(state.queue.length, 0);
  assert.equal(saves().length, 0);

  // Content scripts, URL-less tab senders, and foreign extensions must be rejected from clearing state.
  reset();
  await enqueue("https://example.com/keep-after-content-msg", "Keep");
  for (const badSender of [
    { id: "test-id", tab: { id: 1 }, url: "https://evil.example/" },
    { id: "test-id", tab: { id: 1 } },
    { id: "other-id", url: "chrome-extension://other-id/options.html" },
  ]) {
    const rejectedClear = await new Promise((resolve) => {
      assert.equal(listeners.message({ type: "clearState" }, badSender, resolve), false);
    });
    assert.deepEqual(rejectedClear, { ok: false });
  }
  assert.equal(state.queue.length, 1);

  // Continuous mid-flight AI config changes must be bounded per drain pass so later items are not starved,
  // while the deferred item recovers normally once settings stabilize.
  reset();
  let churnChecks = 0;
  let churnActive = true;
  aiHandler = async (body) => {
    const data = JSON.parse(body.messages[1].content);
    if (data.url.endsWith("/churn-a") && churnActive) {
      churnChecks++;
      state.settings.aiCheckModel = `churn-model-${churnChecks}:7b`;
      return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
    }
    return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
  };
  state.queue = [
    { url: "https://example.com/churn-a", title: "A", queuedAt: now, tries: 0 },
    { url: "https://example.com/churn-b", title: "B", queuedAt: now, tries: 0 },
  ];
  await processQueue();
  assert.equal(churnChecks, 4); // Initial check + AI_MAX_ATTEMPTS immediate re-evaluations, then deferred
  assert.equal(saves().length, 1);
  assert.ok(saves()[0].url.endsWith("/churn-b"));
  assert.equal(state.queue.length, 1);
  assert.equal(state.queue[0].url, "https://example.com/churn-a");
  assert.equal(state.queue[0].aiTries, undefined);
  assert.equal(state.queue[0].aiRetryAt, undefined);

  churnActive = false;
  await processQueue();
  assert.equal(saves().length, 2);
  assert.ok(saves()[1].url.endsWith("/churn-a"));
  assert.equal(state.queue.length, 0);

  // Title, AI config, and pause changes arriving between the post-AI getState() and the final
  // maySend mutateState() must restore/reset healthy attempt state instead of stalling or holding.
  reset();
  let gateHook = null;
  let gateGetsRemaining = 0;
  const origGateStorageGet = globalThis.chrome.storage.local.get;
  globalThis.chrome.storage.local.get = async (keys) => {
    if (gateGetsRemaining > 0) {
      gateGetsRemaining--;
      if (gateGetsRemaining === 0 && gateHook) {
        const fn = gateHook;
        gateHook = null;
        fn();
      }
    }
    return origGateStorageGet(keys);
  };
  try {
    // 1. Final-gate title churn restores prior aiTries, avoids 60s stall / false held-ai-unavailable,
    // bounds rechecks via titleRechecks so later items submit, and recovers once titles stabilize.
    let gateTitleChanges = 0;
    let gateTitleChurnActive = true;
    aiHandler = async (body) => {
      const data = JSON.parse(body.messages[1].content);
      if (data.url.endsWith("/gate-title-a") && gateTitleChurnActive) {
        gateGetsRemaining = 2; // 1st: post-AI getState(), 2nd: final maySend mutateState()
        gateHook = () => {
          gateTitleChanges++;
          state.queue[0].title = `Gate Title ${gateTitleChanges}`;
        };
      }
      return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
    };
    state.queue = [
      { url: "https://example.com/gate-title-a", title: "Gate Title 0", queuedAt: now,
        tries: 0, aiTries: 1, aiRetryAt: now - 1 },
      { url: "https://example.com/gate-title-b", title: "B", queuedAt: now, tries: 0 },
    ];
    await processQueue();
    assert.equal(gateTitleChanges, 4);
    assert.equal(saves().length, 1);
    assert.ok(saves()[0].url.endsWith("/gate-title-b"));
    assert.equal(state.queue.length, 1);
    assert.equal(state.queue[0].url, "https://example.com/gate-title-a");
    assert.equal(state.queue[0].aiTries, 1);
    assert.equal(state.queue[0].aiRetryAt, undefined);
    gateTitleChurnActive = false;
    await processQueue();
    assert.equal(saves().length, 2);
    assert.ok(saves()[1].url.endsWith("/gate-title-a"));
    assert.equal(state.queue.length, 0);

    // 2. Final-gate AI config change resets prior aiTries/aiRetryAt so the new model runs immediately.
    reset();
    let gateConfigChecks = 0;
    aiHandler = async (body) => {
      gateConfigChecks++;
      if (gateConfigChecks === 1) {
        gateGetsRemaining = 2;
        gateHook = () => { state.settings.aiCheckModel = "gate-switched:7b"; };
      } else {
        assert.equal(body.model, "gate-switched:7b");
      }
      return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
    };
    state.queue = [
      { url: "https://example.com/gate-config", title: "C", queuedAt: now,
        tries: 0, aiTries: 2, aiRetryAt: now - 1 },
    ];
    await processQueue();
    assert.equal(gateConfigChecks, 2);
    assert.equal(saves().length, 1);
    assert.equal(state.queue.length, 0);

    // 3. Final-gate pause restores aiTries/aiRetryAt so resuming submits immediately without stalling.
    reset();
    let gatePauseChecks = 0;
    aiHandler = async () => {
      gatePauseChecks++;
      if (gatePauseChecks === 1) {
        gateGetsRemaining = 2;
        gateHook = () => { state.settings.enabled = false; };
      }
      return { done: true, message: { content: '{"status":"safe","category":"none"}' } };
    };
    await enqueue("https://example.com/gate-pause", "P");
    await processQueue();
    assert.equal(saves().length, 0);
    assert.equal(state.queue.length, 1);
    assert.equal(state.queue[0].aiTries, undefined);
    assert.equal(state.queue[0].aiRetryAt, undefined);
    state.settings.enabled = true;
    await processQueue();
    assert.equal(gatePauseChecks, 2);
    assert.equal(saves().length, 1);
    assert.equal(state.queue.length, 0);
  } finally {
    globalThis.chrome.storage.local.get = origGateStorageGet;
  }
});
