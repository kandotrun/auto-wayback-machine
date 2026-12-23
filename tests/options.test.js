import test from "node:test";
import assert from "node:assert/strict";

test("settings defaults, AI endpoint permission denial/grant and persisted opt-ins", async (t) => {
  const elements = new Map();
  globalThis.document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, {
      value: "", checked: false, textContent: "",
      addEventListener(event, handler) { this[event] = handler; },
    });
    return elements.get(id);
  } };
  const $ = (id) => document.getElementById(id);
  let state = { settings: { enabled: false, existing: "keep" } };
  let granted = false;
  let onStorageSet = null;
  let storageSetCount = 0;
  let clearResult = { ok: true };
  const origins = [];
  const messages = [];
  globalThis.chrome = {
    storage: { local: {
      async get() { return structuredClone(state); },
      async set(patch) {
        storageSetCount++;
        if (onStorageSet) await onStorageSet();
        Object.assign(state, structuredClone(patch));
      },
    } },
    permissions: { async request(request) { origins.push(request); return granted; } },
    runtime: {
      async sendMessage(msg) {
        messages.push(msg);
        if (msg?.type === "clearState") return clearResult;
      },
    },
  };
  t.mock.method(globalThis, "setTimeout", () => 1);
  t.after(() => {
    delete globalThis.chrome;
    delete globalThis.document;
  });
  await import("../extension/options.js");
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal($("captureOutlinks").checked, false);
  assert.equal($("outlinksSameDomainOnly").checked, true);
  assert.equal($("outlinksMaxPerPage").value, 30);
  assert.equal($("aiCheckMode").value, "auto");
  assert.equal($("aiCheckEndpoint").value, "http://127.0.0.1:11434");
  assert.equal($("aiCheckModel").value, "qwen3.8:27b-mlx");

  $("aiCheckEndpoint").value = "http://other.example:11434";
  $("aiCheckMode").value = "on";
  $("captureOutlinks").checked = true;
  $("outlinksMaxPerPage").value = "2";
  await $("save").click();
  assert.equal(state.settings.aiCheckMode, undefined);
  assert.match($("saved").textContent, /許可されなかった/);
  assert.deepEqual(origins[0], { origins: ["http://other.example:11434/*"] });

  granted = true;
  $("aiCheckModel").value = "custom:7b";
  await $("save").click();
  assert.equal(state.settings.aiCheckMode, "on");
  assert.equal(state.settings.aiCheckModel, "custom:7b");
  assert.equal(state.settings.captureOutlinks, true);
  assert.equal(state.settings.outlinksMaxPerPage, 2);
  assert.equal(state.settings.enabled, false);
  assert.equal(state.settings.existing, "keep");

  $("aiCheckEndpoint").value = "https://user:secret@example.com";
  const before = JSON.stringify(state);
  await $("save").click();
  assert.equal(JSON.stringify(state), before);
  assert.equal(origins.length, 2); // Invalid endpoint never requests permission.
  assert.match($("saved").textContent, /確認してください/);

  $("aiCheckMode").value = "off";
  await $("save").click();
  assert.equal(state.settings.aiCheckMode, "off");
  assert.equal(origins.length, 2);

  for (const [input, expected] of [["", 24], ["0", 0], ["0.5", 0.5], ["900", 720]]) {
    $("dedupeHours").value = input;
    await $("save").click();
    assert.equal(state.settings.dedupeHours, expected, "dedupe hours: " + input);
    assert.equal($("dedupeHours").value, String(expected));
  }

  for (const [input, expected] of [["", 30], ["0", 0], ["12.7", 12], ["999", 500]]) {
    $("outlinksMaxPerPage").value = input;
    await $("save").click();
    assert.equal(state.settings.outlinksMaxPerPage, expected, "outlinks max: " + input);
    assert.equal($("outlinksMaxPerPage").value, String(expected));
  }

  for (const [input, expected] of [["", 8], ["0", 4], ["2", 4], ["15", 15], ["999", 120], ["Infinity", 8]]) {
    $("minIntervalSec").value = input;
    await $("save").click();
    assert.equal(state.settings.minIntervalSec, expected, "min interval: " + input);
    assert.equal($("minIntervalSec").value, String(expected));
  }

  // An in-flight edit (e.g. typing "1e" into a number input, leaving .value === "") must not be overwritten.
  $("minIntervalSec").value = "";
  onStorageSet = async () => { $("minIntervalSec").input(); };
  await $("save").click();
  onStorageSet = null;
  assert.equal(state.settings.minIntervalSec, 8);
  assert.equal($("minIntervalSec").value, "");

  // Clearing state delegates to background mutateState via message rather than writing storage directly.
  const setsBeforeClear = storageSetCount;
  await $("clear").click();
  assert.equal(storageSetCount, setsBeforeClear);
  assert.deepEqual(messages.at(-1), { type: "clearState" });
  assert.equal($("saved").textContent, "クリアしました");

  clearResult = { ok: false };
  await $("clear").click();
  assert.equal($("saved").textContent, "クリアに失敗しました");
});
