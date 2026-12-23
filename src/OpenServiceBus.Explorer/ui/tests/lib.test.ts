import assert from "node:assert/strict";
import { test } from "node:test";
import type { MetricSample } from "../src/lib/api.ts";
import { collectProperties, copies, draftFromCanned, draftToCanned, EMPTY_DRAFT } from "../src/lib/draft.ts";
import { buildEntityOptions, NEW_ENTITY_FORM } from "../src/lib/entityOptions.ts";
import { brokerHost, formatCountdown, formatSize, humanTime } from "../src/lib/format.ts";
import { tokenizeJson } from "../src/lib/json.ts";
import { bucketize } from "../src/lib/metrics.ts";
import { parsePreference, resolveTheme } from "../src/lib/theme.ts";
import { collectVariables, tokenizeVariables } from "../src/lib/variables.ts";

test("theme preference falls back to system for missing or unknown values", () => {
  assert.equal(parsePreference("light"), "light");
  assert.equal(parsePreference("dark"), "dark");
  for (const stored of [null, "system", "", "blue"]) assert.equal(parsePreference(stored), "system");
});

test("only the system preference follows the operating system", () => {
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
});

test("a canned message survives the round trip through the form", () => {
  const canned = draftToCanned(
    {
      ...EMPTY_DRAFT,
      body: "{}", subject: "order.created", ttl: "30", delay: "5", count: "3", strategy: "PARALLEL",
      props: [{ key: " region ", value: "eu" }, { key: "", value: "dropped" }],
    },
    "order-created",
    "orders",
  );
  assert.deepEqual(canned.properties, { region: "eu" });
  assert.equal(canned.messageId, null);
  assert.equal(canned.timeToLiveSeconds, 30);
  assert.equal(canned.count, 3);
  assert.deepEqual(draftToCanned(draftFromCanned(canned), canned.name, "orders"), canned);
});

test("invalid numbers in the form fall back to safe values", () => {
  assert.equal(copies({ ...EMPTY_DRAFT, count: "0" }), 1);
  assert.equal(copies({ ...EMPTY_DRAFT, count: "x" }), 1);
  assert.equal(draftToCanned({ ...EMPTY_DRAFT, ttl: "-4" }, "a", "*").timeToLiveSeconds, null);
  assert.equal(collectProperties([{ key: "  ", value: "x" }]), null);
});

test("entity options carry only what applies to the entity kind", () => {
  const form = {
    ...NEW_ENTITY_FORM,
    ttl: "90", dedup: true, dedupWindow: "120", sessions: true, forwardTo: " archive ",
  };
  assert.deepEqual(buildEntityOptions("queue", form), {
    defaultMessageTimeToLive: "00:01:30",
    requiresDuplicateDetection: true,
    duplicateDetectionHistoryTimeWindow: "00:02:00",
    maxDeliveryCount: 10,
    lockDuration: "00:01:00",
    deadLetteringOnMessageExpiration: false,
    requiresSession: true,
    forwardTo: "archive",
  });
  assert.deepEqual(buildEntityOptions("topic", NEW_ENTITY_FORM), {});
  assert.equal("requiresDuplicateDetection" in buildEntityOptions("subscription", form), false);
});

test("JSON highlighting never changes the text", () => {
  const text = '{ "id": 90071992547409931234, "a\\"b": [true, null, -1.5e3], "s": "x: 1" }';
  const tokens = tokenizeJson(text)!;
  assert.equal(tokens.map((t) => t.text).join(""), text);
  assert.deepEqual(tokens.filter((t) => t.kind === "key").map((t) => t.text), ['"id"', '"a\\"b"', '"s"']);
  assert.ok(tokens.some((t) => t.kind === "literal" && t.text === "90071992547409931234"));
});

test("text that is not JSON is not highlighted", () => {
  for (const text of ["hello", "<a/>", "{ broken", "42", ""]) assert.equal(tokenizeJson(text), null);
});

test("lock countdown and other formatting", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  assert.equal(formatCountdown("2026-01-01T00:00:45Z", now), "45s");
  assert.equal(formatCountdown("2026-01-01T00:02:05Z", now), "2m 05s");
  assert.equal(formatCountdown("2025-12-31T23:59:59Z", now), "expired");
  assert.equal(formatCountdown(null, now), "");
  assert.equal(humanTime("1.00:00:00"), "1d");
  assert.equal(formatSize(1536), "2 KB");
  assert.equal(brokerHost("Endpoint=sb://localhost:5672;SharedAccessKeyName=x"), "localhost:5672");
  assert.equal(brokerHost("garbage"), "No endpoint");
});

test("metrics buckets report deltas and ignore counter resets", () => {
  const sample = (t: number, enqueued: number): MetricSample => ({ t, active: enqueued, enqueued, completed: 0 });
  const buckets = bucketize([sample(100, 5), sample(1000, 9), sample(1700, 1)], [], 1800, 1800);
  assert.equal(buckets.length, 60);
  assert.equal(buckets.reduce((n, b) => n + b.newMessages, 0), 4);
  assert.equal(buckets.at(-1)!.active, 1);
});

test("unresolved variables are reported with the field they came from", () => {
  const found = collectVariables({ Body: "{{$guid}} {{name}} {{nope}}", Subject: "{{nope}}" }, { name: "Alice" });
  assert.deepEqual(found.filter((t) => !t.valid).map((t) => [t.raw, t.fields]), [["{{nope}}", ["Body", "Subject"]]]);
  assert.equal(tokenizeVariables("{{name}}", { name: "Alice" })[0].description, "Alice");
});
