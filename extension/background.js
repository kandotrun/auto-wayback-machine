// Register MV3 listeners synchronously at module evaluation.
import { getState, setState } from "./shared/storage.js";
import { enqueue, attachPageTitle, enqueueOutlinks, processQueue, clearState } from "./background/queue.js";

import { canCollectOutlinks } from "./shared/outlinks.js";

// Trust the browser's top-frame sender URL, never a page-supplied source alone.
function sourceFromMessage(msg, sender) {
  if (sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return null;
  return typeof sender.url === "string" && sender.url === msg.sourceUrl ? sender.url : null;
}

function isExtensionSender(sender) {
  if (chrome.runtime?.id && sender?.id !== undefined && sender.id !== chrome.runtime.id) {
    return false;
  }
  if (typeof sender?.url === "string") {
    if (typeof chrome.runtime?.getURL !== "function") return false;
    const rawOrigin = chrome.runtime.getURL("");
    const origin = rawOrigin.endsWith("/") ? rawOrigin : rawOrigin + "/";
    return sender.url.startsWith(origin);
  }
  return !sender?.tab;
}

async function enqueueNavigation(details) {
  if (details.frameId !== 0) return;
  let title = "";
  try {
    const tab = await chrome.tabs.get(details.tabId);
    if (tab.url === details.url) title = tab.title || "";
  } catch {}
  return enqueue(details.url, title);
}

// ---------- events ----------
chrome.webNavigation.onCompleted.addListener((d) => {
  enqueueNavigation(d);
});
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  enqueueNavigation(d); // SPA navigations
});

chrome.alarms.onAlarm.addListener(() => processQueue());
chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await getState();
  await setState({ settings });
  chrome.alarms.create("retryQueue", { periodInMinutes: 1 });
  processQueue();
});
chrome.runtime.onStartup.addListener(() => processQueue());

// Manual save from the popup.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "pageReady" || msg?.type === "outlinks") {
    (async () => {
      const source = sourceFromMessage(msg, sender);
      if (!source) return sendResponse({ collectOutlinks: false });
      const { settings } = await getState();
      if (msg.type === "pageReady") {
        // Enrich pending work without creating a second navigation/save event.
        await attachPageTitle(source, typeof msg.title === "string" ? msg.title : "");
        return sendResponse({ collectOutlinks: canCollectOutlinks(source, settings) });
      }
      await enqueueOutlinks(source, msg.links);
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === "saveNow" && msg.url) {
    // Explicit clicks bypass saved-history dedupe, never rules or AI checks.
    enqueue(msg.url, typeof msg.title === "string" ? msg.title : "", true)
      .then(sendResponse).catch(() => sendResponse({ ok: false, reason: "queue error" }));
    return true;
  }
  if (msg?.type === "clearState") {
    if (!isExtensionSender(sender)) {
      sendResponse({ ok: false });
      return false;
    }
    clearState()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === "processQueue") processQueue();
});
