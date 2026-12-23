// Typed client for the Explorer backend (/api/*). The contract mirrors the original
// vanilla-JS explorer exactly: camelCase JSON bodies, managementUrl as a query-string
// parameter on GET/DELETE proxies and a body field on PUT proxies.

export type QueueInfo = {
  name: string;
  activeMessageCount?: number;
  deadLetterMessageCount?: number;
  transferDeadLetterMessageCount?: number;
  maxDeliveryCount?: number;
  lockDuration?: string;
  defaultMessageTimeToLive?: string | null;
  deadLetteringOnMessageExpiration?: boolean;
  requiresSession?: boolean;
  requiresDuplicateDetection?: boolean;
  duplicateDetectionHistoryTimeWindow?: string | null;
  forwardTo?: string | null;
  forwardDeadLetteredMessagesTo?: string | null;
  backingQueueName?: string;
  topicName?: string;
  status?: string;
  autoDeleteOnIdle?: string | null;
  maxSizeInMegabytes?: number;
  maxMessageSizeInKilobytes?: number;
  sizeInBytes?: number | null;
};

export type RuleInfo = {
  name: string;
  filterType?: string;
  sqlExpression?: string | null;
  sqlActionExpression?: string | null;
  messageId?: string | null;
  correlationId?: string | null;
  subject?: string | null;
  to?: string | null;
  replyTo?: string | null;
  replyToSessionId?: string | null;
  sessionId?: string | null;
  contentType?: string | null;
  properties?: Record<string, string> | null;
};

export type MessageDto = {
  received: boolean;
  sequenceNumber: number | null;
  messageId: string | null;
  correlationId: string | null;
  subject: string | null;
  contentType: string | null;
  enqueuedTime: string | null;
  lockedUntil: string | null;
  expiresAt: string | null;
  timeToLive: string | null;
  deliveryCount: number | null;
  lockToken: string | null;
  body: string;
  applicationProperties: Record<string, string | null> | null;
  deadLetterReason: string | null;
  deadLetterErrorDescription: string | null;
  deadLetterSource: string | null;
};

export type SendPayload = {
  connectionString: string;
  queue: string;
  body: string | null;
  messageId: string | null;
  correlationId: string | null;
  subject: string | null;
  contentType: string | null;
  replyTo: string | null;
  to: string | null;
  sessionId: string | null;
  partitionKey: string | null;
  timeToLiveSeconds: number | null;
  scheduledEnqueueTime: string | null;
  properties: Record<string, string> | null;
  count: number;
  strategy: string;
  environment?: string | null;
};

async function api<T = unknown>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    ...options,
  });
  let json: Record<string, unknown> = {};
  try {
    json = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    throw new Error(
      (json.error as string) || (json.title as string) || res.status + " " + res.statusText,
    );
  }
  return json as T;
}

// Entity CRUD is served by the backend's ServiceBusAdministrationClient, which needs the
// broker CONNECTION STRING (the ATOM management API lives on the AMQP port), not the
// JSON management URL - that one is still used for /health pings and metrics sampling.
const cs = (connectionString: string) => "?connectionString=" + encodeURIComponent(connectionString);
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const put = (body: unknown): RequestInit => ({ method: "PUT", body: JSON.stringify(body) });

export type BrokerInfo = {
  name?: string | null;
  version?: string | null;
  capabilities?: string[] | null;
};

export type PingResult = {
  management: string;
  serviceBus: string;
  atomManagement: string;
  broker?: BrokerInfo | null;
};

export const explorerApi = {
  ping: (connectionString: string, managementUrl: string) =>
    api<PingResult>(
      "/api/ping",
      post({ connectionString, managementUrl }),
    ),

  // OpenServiceBus-native: purge messages while keeping topology. Routed through the
  // backend to the broker's JSON management API; only enabled when the ping's broker
  // info advertises the "purge" capability.
  purge: (
    connectionString: string,
    managementUrl: string,
    target: { queue?: string; topic?: string; subscription?: string; deadLetterOnly?: boolean },
  ) => api<{ purged: number; entities?: number }>("/api/purge", post({ connectionString, managementUrl, ...target })),

  listQueues: (conn: string) => api<QueueInfo[]>("/api/queues" + cs(conn)),
  setStatus: (conn: string, kind: string, name: string, subscription: string | null, status: string) =>
    api<{ status: string }>("/api/status", put({ connectionString: conn, kind, name, subscription, status })),
  createQueue: (conn: string, name: string, options: Record<string, unknown>) =>
    api("/api/queues/" + encodeURIComponent(name), put({ connectionString: conn, options })),
  deleteQueue: (conn: string, name: string) =>
    api("/api/queues/" + encodeURIComponent(name) + cs(conn), { method: "DELETE" }),

  listTopics: (conn: string) => api<QueueInfo[]>("/api/topics" + cs(conn)),
  createTopic: (conn: string, name: string, options: Record<string, unknown>) =>
    api("/api/topics/" + encodeURIComponent(name), put({ connectionString: conn, options })),
  deleteTopic: (conn: string, name: string) =>
    api("/api/topics/" + encodeURIComponent(name) + cs(conn), { method: "DELETE" }),

  listSubscriptions: (conn: string, topic: string) =>
    api<QueueInfo[]>(`/api/topics/${encodeURIComponent(topic)}/subscriptions` + cs(conn)),
  createSubscription: (conn: string, topic: string, name: string, options: Record<string, unknown>) =>
    api(
      `/api/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(name)}`,
      put({ connectionString: conn, options }),
    ),
  deleteSubscription: (conn: string, topic: string, name: string) =>
    api(`/api/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(name)}` + cs(conn), {
      method: "DELETE",
    }),

  listRules: (conn: string, topic: string, sub: string) =>
    api<RuleInfo[]>(
      `/api/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(sub)}/rules` + cs(conn),
    ),
  putRule: (conn: string, topic: string, sub: string, name: string, rule: Record<string, unknown>) =>
    api(
      `/api/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(sub)}/rules/${encodeURIComponent(name)}`,
      put({ connectionString: conn, rule }),
    ),
  deleteRule: (conn: string, topic: string, sub: string, name: string) =>
    api(
      `/api/topics/${encodeURIComponent(topic)}/subscriptions/${encodeURIComponent(sub)}/rules/${encodeURIComponent(name)}` +
        cs(conn),
      { method: "DELETE" },
    ),

  send: (payload: SendPayload) =>
    api<{ sent: boolean; sentCount: number; strategy: string; messageId: string; scheduledFor: string | null }>(
      "/api/send",
      post(payload),
    ),
  peek: (connectionString: string, queue: string, maxMessages: number, fromSequenceNumber = 0) =>
    api<{ count: number; messages: MessageDto[] }>(
      "/api/peek",
      post({ connectionString, queue, maxMessages, fromSequenceNumber }),
    ),
  receive: (connectionString: string, queue: string, sessionId: string | null) =>
    api<MessageDto | { received: false }>(
      "/api/receive",
      post({ connectionString, queue, timeoutSeconds: 2, sessionId }),
    ),
  complete: (connectionString: string, queue: string, lockToken: string) =>
    api("/api/complete", post({ connectionString, queue, lockToken })),
  abandon: (connectionString: string, queue: string, lockToken: string) =>
    api("/api/abandon", post({ connectionString, queue, lockToken })),
  deadletter: (connectionString: string, queue: string, lockToken: string, reason: string | null, description: string | null) =>
    api("/api/deadletter", post({ connectionString, queue, lockToken, reason, description })),
  renew: (connectionString: string, queue: string, lockToken: string) =>
    api<{ renewedUntil: string }>("/api/renew", post({ connectionString, queue, lockToken })),
  defer: (connectionString: string, queue: string, lockToken: string) =>
    api<{ deferred: boolean; sequenceNumber: number }>("/api/defer", post({ connectionString, queue, lockToken })),
  requeue: (connectionString: string, queue: string, lockToken: string) =>
    api<{ requeued: boolean; target: string; messageId: string }>("/api/requeue", post({ connectionString, queue, lockToken })),
  bulk: (
    connectionString: string,
    queue: string,
    action: BulkAction,
    lockTokens: string[],
    reason: string | null = null,
    description: string | null = null,
  ) =>
    api<BulkResult>("/api/bulk", post({ connectionString, queue, action, lockTokens, reason, description })),
  resend: (
    connectionString: string,
    queue: string,
    sequenceNumbers: number[],
    destination: string | null,
    keepMessageId: boolean,
  ) =>
    api<ResendResult>("/api/resend", post({ connectionString, queue, sequenceNumbers, destination, keepMessageId })),

  metrics: (entity: string, windowSeconds: number) =>
    api<{ entity: MetricSample[]; dlq: MetricSample[] }>(
      `/api/metrics?entity=${encodeURIComponent(entity)}&windowSeconds=${windowSeconds}`,
    ),

  listCanned: () => api<CannedMessage[]>("/api/canned"),
  createCanned: (message: CannedMessage) => api<CannedMessage>("/api/canned", post(message)),
  updateCanned: (name: string, message: CannedMessage) =>
    api<CannedMessage>(`/api/canned/${encodeURIComponent(name)}`, put(message)),
  deleteCanned: (name: string) =>
    api(`/api/canned/${encodeURIComponent(name)}`, { method: "DELETE" }),
  duplicateCanned: (name: string) =>
    api<CannedMessage>(`/api/canned/${encodeURIComponent(name)}/duplicate`, { method: "POST" }),
  importCanned: (messages: CannedMessage[], conflictMode: "replace" | "skip" | null) =>
    api<CannedImportSummary>("/api/canned/import", post({ messages, conflictMode })),

  listEnvironments: () => api<ExplorerEnvironment[]>("/api/environments"),
  createEnvironment: (environment: ExplorerEnvironment) =>
    api<ExplorerEnvironment>("/api/environments", post(environment)),
  updateEnvironment: (name: string, environment: ExplorerEnvironment) =>
    api<ExplorerEnvironment>(`/api/environments/${encodeURIComponent(name)}`, put(environment)),
  deleteEnvironment: (name: string) =>
    api(`/api/environments/${encodeURIComponent(name)}`, { method: "DELETE" }),
  duplicateEnvironment: (name: string) =>
    api<ExplorerEnvironment>(`/api/environments/${encodeURIComponent(name)}/duplicate`, { method: "POST" }),
  importEnvironments: (environments: ExplorerEnvironment[], conflictMode: "replace" | "skip" | null) =>
    api<CannedImportSummary>("/api/environments/import", post({ environments, conflictMode })),
};

export type MetricSample = { t: number; active: number; enqueued: number; completed: number };

export type CannedMessage = {
  name: string;
  targetEntity: string | null;
  body: string | null;
  messageId: string | null;
  correlationId: string | null;
  subject: string | null;
  contentType: string | null;
  replyTo: string | null;
  to: string | null;
  sessionId: string | null;
  partitionKey: string | null;
  timeToLiveSeconds: number | null;
  scheduledDelaySeconds: number | null;
  properties: Record<string, string> | null;
  count: number | null;
  strategy: string | null;
};

export type CannedImportSummary = { added: number; replaced: number; skipped: number };

export type EnvironmentValue = { key: string; value: string; enabled: boolean };

export type ExplorerEnvironment = { name: string; values: EnvironmentValue[] };

export type ResendItemResult = { sequenceNumber: number; ok: boolean; messageId: string | null; error: string | null };
export type ResendResult = {
  destination: string;
  keepMessageId: boolean;
  total: number;
  succeeded: number;
  failed: number;
  results: ResendItemResult[];
};

export type BulkAction = "complete" | "abandon" | "deadletter" | "defer" | "requeue";
export type BulkItemResult = { lockToken: string; ok: boolean; lockLost: boolean; error: string | null };
export type BulkResult = {
  action: string;
  total: number;
  succeeded: number;
  failed: number;
  results: BulkItemResult[];
};
