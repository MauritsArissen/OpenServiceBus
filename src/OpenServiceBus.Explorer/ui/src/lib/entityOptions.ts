import { secondsToTimeSpan, type EntityKind } from "./format.ts";

export type EntityForm = {
  maxDelivery: string;
  lockDuration: string;
  ttl: string;
  idleDelete: string;
  dedupWindow: string;
  deadLetterOnExpiry: boolean;
  sessions: boolean;
  dedup: boolean;
  forwardTo: string;
  forwardDeadLettersTo: string;
};

export const NEW_ENTITY_FORM: EntityForm = {
  maxDelivery: "10",
  lockDuration: "60",
  ttl: "",
  idleDelete: "",
  dedupWindow: "",
  deadLetterOnExpiry: false,
  sessions: false,
  dedup: false,
  forwardTo: "",
  forwardDeadLettersTo: "",
};

const timeSpan = (value: string) => {
  const seconds = parseInt(value, 10);
  return seconds > 0 ? secondsToTimeSpan(seconds) : undefined;
};

export function buildEntityOptions(kind: EntityKind, form: EntityForm): Record<string, unknown> {
  const options: Record<string, unknown> = {
    defaultMessageTimeToLive: timeSpan(form.ttl),
    autoDeleteOnIdle: timeSpan(form.idleDelete),
  };
  if (kind !== "subscription" && form.dedup) {
    options.requiresDuplicateDetection = true;
    options.duplicateDetectionHistoryTimeWindow = timeSpan(form.dedupWindow);
  }
  if (kind !== "topic") {
    options.maxDeliveryCount = parseInt(form.maxDelivery, 10) || 10;
    options.lockDuration = timeSpan(form.lockDuration) ?? secondsToTimeSpan(60);
    options.deadLetteringOnMessageExpiration = form.deadLetterOnExpiry;
    options.requiresSession = form.sessions;
    options.forwardTo = form.forwardTo.trim() || undefined;
    options.forwardDeadLetteredMessagesTo = form.forwardDeadLettersTo.trim() || undefined;
  }
  return Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined));
}
