import type { CannedMessage } from "./api.ts";

export type PropRow = { key: string; value: string };

export type MessageDraft = {
  body: string;
  messageId: string;
  correlationId: string;
  subject: string;
  contentType: string;
  replyTo: string;
  to: string;
  sessionId: string;
  partitionKey: string;
  ttl: string;
  delay: string;
  props: PropRow[];
  count: string;
  strategy: "ATONCE" | "PARALLEL";
};

export const EMPTY_DRAFT: MessageDraft = {
  body: "",
  messageId: "",
  correlationId: "",
  subject: "",
  contentType: "",
  replyTo: "",
  to: "",
  sessionId: "",
  partitionKey: "",
  ttl: "",
  delay: "",
  props: [],
  count: "1",
  strategy: "ATONCE",
};

export const orNull = (v: string) => (v.trim() === "" ? null : v);

export const positiveIntOrNull = (v: string) => {
  const p = parseInt(v, 10);
  return Number.isFinite(p) && p > 0 ? p : null;
};

export const copies = (draft: MessageDraft) => Math.max(1, parseInt(draft.count, 10) || 1);

export function collectProperties(rows: PropRow[]): Record<string, string> | null {
  const collected: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key) collected[key] = row.value;
  }
  return Object.keys(collected).length > 0 ? collected : null;
}

export function draftFromCanned(m: CannedMessage): MessageDraft {
  return {
    body: m.body ?? "",
    messageId: m.messageId ?? "",
    correlationId: m.correlationId ?? "",
    subject: m.subject ?? "",
    contentType: m.contentType ?? "",
    replyTo: m.replyTo ?? "",
    to: m.to ?? "",
    sessionId: m.sessionId ?? "",
    partitionKey: m.partitionKey ?? "",
    ttl: m.timeToLiveSeconds ? String(m.timeToLiveSeconds) : "",
    delay: m.scheduledDelaySeconds ? String(m.scheduledDelaySeconds) : "",
    props: Object.entries(m.properties ?? {}).map(([key, value]) => ({ key, value })),
    count: String(m.count ?? 1),
    strategy: m.strategy === "PARALLEL" ? "PARALLEL" : "ATONCE",
  };
}

export function draftToCanned(draft: MessageDraft, name: string, targetEntity: string): CannedMessage {
  return {
    name,
    targetEntity,
    body: orNull(draft.body),
    messageId: orNull(draft.messageId),
    correlationId: orNull(draft.correlationId),
    subject: orNull(draft.subject),
    contentType: orNull(draft.contentType),
    replyTo: orNull(draft.replyTo),
    to: orNull(draft.to),
    sessionId: orNull(draft.sessionId),
    partitionKey: orNull(draft.partitionKey),
    timeToLiveSeconds: positiveIntOrNull(draft.ttl),
    scheduledDelaySeconds: positiveIntOrNull(draft.delay),
    properties: collectProperties(draft.props),
    count: copies(draft),
    strategy: draft.strategy,
  };
}
