import { aiEndpoint, aiMode } from "./shared/ai-check.js";
import { DEFAULT_SETTINGS } from "./shared/settings.js";
import { outlinksLimit } from "./shared/outlinks.js";
import { getSettings, updateSettings, requestProcessing, requestClearState } from "./shared/storage.js";

const $ = (id) => document.getElementById(id);
const lines = (v) => v.split("\n").map((s) => s.trim()).filter(Boolean);
const fieldEdits = { dedupeHours: 0, minIntervalSec: 0, outlinksMaxPerPage: 0 };
for (const id of Object.keys(fieldEdits)) {
  $(id).addEventListener("input", () => { fieldEdits[id]++; });
}

async function load() {
  const st = await getSettings();
  $("aiCheckMode").value = aiMode(st);
  $("aiCheckEndpoint").value = st.aiCheckEndpoint ?? DEFAULT_SETTINGS.aiCheckEndpoint;
  $("aiCheckModel").value = st.aiCheckModel ?? DEFAULT_SETTINGS.aiCheckModel;
  $("captureOutlinks").checked = st.captureOutlinks === true;
  $("outlinksSameDomainOnly").checked = st.outlinksSameDomainOnly !== false;
  $("outlinksMaxPerPage").value = st.outlinksMaxPerPage ?? 30;
  $("dedupeHours").value = st.dedupeHours ?? 24;
  $("minIntervalSec").value = st.minIntervalSec ?? 8;
  $("stripTracking").checked = st.stripTracking !== false;
  $("skipSensitiveQuery").checked = st.skipSensitiveQuery !== false;
  $("excludeHosts").value = (st.excludeHosts || []).join("\n");
  $("excludePatterns").value = (st.excludePatterns || []).join("\n");
}

$("save").addEventListener("click", async () => {
  const aiCheckMode = $("aiCheckMode").value;
  const aiCheckEndpoint = $("aiCheckEndpoint").value.trim();
  const aiCheckModel = $("aiCheckModel").value.trim();
  if (aiCheckMode !== "off") {
    try {
      const endpoint = aiEndpoint(aiCheckEndpoint);
      if (!aiCheckModel) throw new Error("model");
      // Called directly in the click handler to preserve the user gesture.
      const granted = await chrome.permissions.request({ origins: [endpoint.origin + "/*"] });
      if (!granted) {
        $("saved").textContent = "接続先へのアクセス権限が許可されなかったため保存しませんでした";
        return;
      }
    } catch {
      $("saved").textContent = "エンドポイント（HTTP/HTTPS）とモデル名を確認してください";
      return;
    }
  }
  const hours = $("dedupeHours").value.toString().trim();
  const minInterval = $("minIntervalSec").value.toString().trim();
  const outlinksMax = $("outlinksMaxPerPage").value.toString().trim();
  const savedEdits = { ...fieldEdits };
  const settings = {
    aiCheckMode, aiCheckEndpoint, aiCheckModel,
    captureOutlinks: $("captureOutlinks").checked,
    outlinksSameDomainOnly: $("outlinksSameDomainOnly").checked,
    outlinksMaxPerPage: outlinksLimit(outlinksMax),
    dedupeHours: hours && Number.isFinite(Number(hours))
      ? Math.min(720, Math.max(0, Number(hours)))
      : DEFAULT_SETTINGS.dedupeHours,
    minIntervalSec: minInterval && Number.isFinite(Number(minInterval))
      ? Math.min(120, Math.max(4, Number(minInterval)))
      : DEFAULT_SETTINGS.minIntervalSec,
    stripTracking: $("stripTracking").checked,
    skipSensitiveQuery: $("skipSensitiveQuery").checked,
    excludeHosts: lines($("excludeHosts").value),
    excludePatterns: lines($("excludePatterns").value),
  };
  await updateSettings(settings);
  if (fieldEdits.dedupeHours === savedEdits.dedupeHours
      && $("dedupeHours").value.toString().trim() === hours) {
    $("dedupeHours").value = String(settings.dedupeHours);
  }
  if (fieldEdits.minIntervalSec === savedEdits.minIntervalSec
      && $("minIntervalSec").value.toString().trim() === minInterval) {
    $("minIntervalSec").value = String(settings.minIntervalSec);
  }
  if (fieldEdits.outlinksMaxPerPage === savedEdits.outlinksMaxPerPage
      && $("outlinksMaxPerPage").value.toString().trim() === outlinksMax) {
    $("outlinksMaxPerPage").value = String(settings.outlinksMaxPerPage);
  }
  requestProcessing();
  $("saved").textContent = "保存しました";
  setTimeout(() => ($("saved").textContent = ""), 2000);
});

$("clear").addEventListener("click", async () => {
  try {
    const res = await requestClearState();
    if (!res?.ok) throw new Error("clear failed");
    $("saved").textContent = "クリアしました";
  } catch {
    $("saved").textContent = "クリアに失敗しました";
  }
});

load();
