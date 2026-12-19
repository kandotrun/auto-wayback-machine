import test from "node:test";
import assert from "node:assert/strict";
import { isDuplicate, pruneMap } from "../extension/background/history.js";
import { DEFAULT_SETTINGS } from "../extension/shared/settings.js";

test("legacy defaults remain unchanged and outlinks are opt-in and AI defaults to auto", () => {
  assert.deepEqual(DEFAULT_SETTINGS, {
    enabled: true, aiCheckMode: "auto", aiCheckEndpoint: "http://127.0.0.1:11434",
    aiCheckModel: "qwen3.8:27b-mlx", captureOutlinks: false, outlinksSameDomainOnly: true, outlinksMaxPerPage: 30,
    dedupeHours: 24, minIntervalSec: 8,
    stripTracking: true, skipSensitiveQuery: true,
    excludeHosts: ["localhost", "127.0.0.1", "web.archive.org", "archive.org",
      "accounts.google.com", "mail.google.com"],
    excludePatterns: [],
  });
});
test("dedupe expires at exactly 24 hours, queued URLs always dedupe", () => {
  const now = 200_000_000;
  const url = "https://example.com/";
  assert.equal(isDuplicate(url, { [url]: now - 86400_000 + 1 }, [], 24, now), true);
  assert.equal(isDuplicate(url, { [url]: now - 86400_000 }, [], 24, now), false);
  assert.equal(isDuplicate(url, { [url]: now }, [], 0, now), false);
  assert.equal(isDuplicate(url, {}, [{ url }], 0, now), true);
  assert.equal(isDuplicate(url, {}, [{ url: url + "other" }], 24, now), false);
});
test("history pruning keeps newest 5000 entries and strictly less than 30 days", () => {
  const now = 40 * 86400_000;
  const map = { expired: now - 30 * 86400_000, recent: now };
  assert.deepEqual(pruneMap(map, now), { recent: now });
  assert.equal(Object.keys(map).length, 2);
  const many = Object.fromEntries(Array.from({ length: 5002 }, (_, i) => ["url" + i, now - i]));
  const result = pruneMap(many, now);
  assert.equal(Object.keys(result).length, 5000);
  assert.equal(result.url4999, now - 4999);
  assert.equal(result.url5000, undefined);
});

test("the 5000 most recent saves survive even when history starts with the oldest", () => {
  const now = 40 * 86400_000;
  const history = Object.fromEntries(
    Array.from({ length: 5001 }, (_, i) => ["url" + i, now - 5000 + i]),
  );
  const kept = pruneMap(history, now);
  assert.equal(Object.keys(kept).length, 5000);
  assert.equal(kept.url0, undefined);
  assert.equal(kept.url1, now - 4999);
  assert.equal(kept.url5000, now);
});

test("disabling history deduplication survives a clock rollback", () => {
  const url = "https://example.org/";
  const saved = { [url]: 12000 };
  assert.equal(isDuplicate(url, saved, [], 0, 10000), false);
  assert.equal(isDuplicate(url, saved, [{ url }], 0, 10000), true);
  assert.equal(isDuplicate(url, saved, [], 24, 10000), true);
});
