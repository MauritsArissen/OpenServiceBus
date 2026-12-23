using OpenServiceBus.Core.Messaging;

namespace OpenServiceBus.Core.Storage;

/// <summary>
/// Per-entity message persistence and peek-lock boundary. The in-memory implementation
/// lives in <c>OpenServiceBus.InMemoryStorage</c>; a SQLite-backed implementation arrives post-MVP
/// without breaking call sites.
/// </summary>
public interface IMessageStore
{
    /// <summary>Allocate the storage for a queue. Called once at queue creation.</summary>
    Task CreateQueueAsync(string queueName, CancellationToken cancellationToken = default);

    /// <summary>Remove a queue and discard its messages. Called once at queue deletion.</summary>
    Task DeleteQueueAsync(string queueName, CancellationToken cancellationToken = default);

    /// <summary>
    /// Names of every queue the store currently has rows for. Used at broker startup by
    /// persistent stores so the in-memory <c>QueueManager</c> can rehydrate after a
    /// restart - without this the queues exist in the backing file but the registry has
    /// forgotten about them.
    /// </summary>
    IReadOnlyCollection<string> ListQueueNames();

    /// <summary>
    /// Persist an opaque descriptor snapshot (JSON) for a queue, replacing any previous
    /// snapshot. Persistent stores keep it so <c>LoadQueueDescriptors</c> can restore full
    /// descriptors (status, lock duration, ...) after a restart; the in-memory default is a
    /// no-op.
    /// </summary>
    Task SaveQueueDescriptorAsync(string queueName, string descriptorJson, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>Descriptor snapshots by queue name, as persisted by <see cref="SaveQueueDescriptorAsync"/>.</summary>
    IReadOnlyDictionary<string, string> LoadQueueDescriptors() =>
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Persist an opaque descriptor snapshot (JSON) for a topic, replacing any previous
    /// snapshot. Persistent stores keep it so <see cref="LoadTopicDescriptors"/> can restore
    /// full topic descriptors (status, TTL, duplicate detection) after a restart; the
    /// in-memory default is a no-op.
    /// </summary>
    Task SaveTopicDescriptorAsync(string topicName, string descriptorJson, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>
    /// Remove a topic's persisted descriptor snapshot (topic deletion), along with the
    /// subscription and rule snapshots hanging off it - nothing under a deleted topic may
    /// survive to be rehydrated later.
    /// </summary>
    Task DeleteTopicDescriptorAsync(string topicName, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>Descriptor snapshots by topic name, as persisted by <see cref="SaveTopicDescriptorAsync"/>.</summary>
    IReadOnlyDictionary<string, string> LoadTopicDescriptors() =>
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Persist an opaque descriptor snapshot (JSON) for a subscription, replacing any previous
    /// snapshot. Without this a restart can only recover the handful of settings the backing
    /// queue mirrors; the subscription-only ones (session flag, forwarding, auto-delete,
    /// metadata) are gone. The in-memory default is a no-op.
    /// </summary>
    Task SaveSubscriptionDescriptorAsync(string topicName, string subscriptionName, string descriptorJson, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>
    /// Remove a subscription's persisted descriptor snapshot AND every rule snapshot attached
    /// to it - a subscription's rules cannot outlive it, so persistent stores cascade here
    /// rather than leaving orphaned rows behind.
    /// </summary>
    Task DeleteSubscriptionDescriptorAsync(string topicName, string subscriptionName, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>
    /// Descriptor snapshots by subscription address (<c>&lt;topic&gt;/Subscriptions/&lt;sub&gt;</c>,
    /// see <c>EntityNames.SubscriptionAddress</c>), as persisted by
    /// <see cref="SaveSubscriptionDescriptorAsync"/>.
    /// </summary>
    IReadOnlyDictionary<string, string> LoadSubscriptionDescriptors() =>
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Persist an opaque snapshot (JSON) of a single subscription rule - filter, optional
    /// action and their parameters - replacing any previous snapshot under the same rule name.
    /// The in-memory default is a no-op.
    /// </summary>
    Task SaveSubscriptionRuleAsync(string topicName, string subscriptionName, string ruleName, string ruleJson, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>Remove a single persisted rule snapshot (rule deletion).</summary>
    Task DeleteSubscriptionRuleAsync(string topicName, string subscriptionName, string ruleName, CancellationToken cancellationToken = default) =>
        Task.CompletedTask;

    /// <summary>
    /// Rule snapshots grouped by subscription address (<c>&lt;topic&gt;/Subscriptions/&lt;sub&gt;</c>),
    /// as persisted by <see cref="SaveSubscriptionRuleAsync"/>.
    /// </summary>
    IReadOnlyDictionary<string, IReadOnlyList<string>> LoadSubscriptionRules() =>
        new Dictionary<string, IReadOnlyList<string>>(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Topic-level duplicate detection: atomically checks whether <paramref name="messageId"/>
    /// was published to <paramref name="topicName"/> within the sliding
    /// <paramref name="window"/> and records/refreshes the id. Returns true when the id is a
    /// duplicate - the caller must silently drop the publish BEFORE fan-out, so a duplicate
    /// reaches zero subscriptions. Unlike queue dedup this is keyed on the topic itself, not
    /// on a queue with messages, hence the dedicated entry point.
    /// </summary>
    Task<bool> CheckTopicDuplicateAsync(string topicName, string messageId, TimeSpan window, CancellationToken cancellationToken = default);

    /// <summary>Discard a topic's duplicate-detection history (topic deletion and purge).</summary>
    Task ClearTopicDedupHistoryAsync(string topicName, CancellationToken cancellationToken = default);

    /// <summary>
    /// Enqueue an encoded message. The returned record carries the assigned sequence number.
    /// </summary>
    /// <param name="expiresAt">
    /// Absolute UTC deadline after which the message is considered expired. Null = no TTL.
    /// The caller is responsible for computing this from per-message TTL and queue-default TTL.
    /// </param>
    /// <param name="scheduledEnqueueTime">
    /// Absolute UTC time at which the message becomes available for delivery. Null or
    /// past = available immediately. The store assigns a sequence number even for scheduled
    /// messages so callers (and the SDK) can reference them for cancellation.
    /// </param>
    /// <param name="messageId">The send-side message id. Required for duplicate detection.</param>
    /// <param name="duplicateDetectionWindow">
    /// When non-null, the broker checks whether the same <paramref name="messageId"/> was
    /// enqueued within this sliding window and silently drops the duplicate. The returned
    /// <see cref="StoredMessage"/> in that case is the *original* one. Null disables dedup
    /// for this send regardless of any queue configuration.
    /// </param>
    /// <param name="enqueuedSequenceNumber">
    /// The sequence number the message was assigned by the entity it was ORIGINALLY sent to.
    /// Null for fresh sends (the store sets it equal to the newly assigned sequence number);
    /// forward/fan-out/dead-letter re-enqueues pass the original value so it survives the copy.
    /// </param>
    Task<StoredMessage> EnqueueAsync(
        string queueName,
        byte[] encodedMessage,
        DateTimeOffset? expiresAt = null,
        DateTimeOffset? scheduledEnqueueTime = null,
        string? sessionId = null,
        string? messageId = null,
        TimeSpan? duplicateDetectionWindow = null,
        int deliveryCount = 0,
        long? enqueuedSequenceNumber = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bump the entity's sequence counter and return the allocated number WITHOUT storing a
    /// message. The router uses this to mint the publish-side sequence number on the original
    /// entity when a send is transparently redirected (auto-forward) or fanned out (topics),
    /// so <see cref="StoredMessage.EnqueuedSequenceNumber"/> reflects the entity the client
    /// actually sent to. Creates the counter on first use for entities (topics) that have
    /// never stored a message.
    /// </summary>
    Task<long> AllocateSequenceNumberAsync(string entityName, CancellationToken cancellationToken = default);

    /// <summary>
    /// Move any scheduled messages whose <see cref="StoredMessage.ScheduledEnqueueTime"/>
    /// has arrived into the available pool. Returns the number activated.
    /// </summary>
    int ActivateScheduled(string queueName, DateTimeOffset now);

    /// <summary>
    /// Cancel a scheduled message before it activates. Returns true if a scheduled message
    /// with that sequence number was found and removed. Returns false for unknown sequence
    /// numbers OR for messages that have already activated (the caller should use the normal
    /// disposition path to remove them).
    /// </summary>
    Task<bool> TryCancelScheduledAsync(
        string queueName,
        long sequenceNumber,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Remove and return any non-locked messages whose <see cref="StoredMessage.ExpiresAt"/>
    /// has passed. Locked messages are not touched; they re-enter expiration eligibility when
    /// abandoned or when their lock expires.
    /// </summary>
    IReadOnlyList<StoredMessage> ExpireMessages(string queueName, DateTimeOffset now);

    /// <summary>
    /// <see cref="ExpireMessages"/> across every queue in one store operation, keyed by queue
    /// name. The background TTL sweeper calls this once per tick instead of once per queue,
    /// so the cost of an idle broker stays flat regardless of how many entities exist. The
    /// default implementation loops the per-queue API for source compatibility - stores
    /// should override it with a single scan.
    /// </summary>
    StoreSweep<IReadOnlyList<StoredMessage>> ExpireMessagesAll(DateTimeOffset now)
    {
        Dictionary<string, IReadOnlyList<StoredMessage>>? byQueue = null;
        foreach (var queueName in ListQueueNames())
        {
            var expired = ExpireMessages(queueName, now);
            if (expired.Count > 0)
            {
                (byQueue ??= new(StringComparer.OrdinalIgnoreCase))[queueName] = expired;
            }
        }
        return byQueue is null
            ? StoreSweep<IReadOnlyList<StoredMessage>>.Empty(hasPending: true)
            : new(byQueue, HasPending: true);
    }

    /// <summary>
    /// <see cref="ActivateScheduled"/> across every queue (including topic holding queues) in
    /// one store operation, keyed by queue name with the number activated. Same contract and
    /// rationale as <see cref="ExpireMessagesAll"/>.
    /// </summary>
    StoreSweep<int> ActivateScheduledAll(DateTimeOffset now)
    {
        Dictionary<string, int>? byQueue = null;
        foreach (var queueName in ListQueueNames())
        {
            var activated = ActivateScheduled(queueName, now);
            if (activated > 0)
            {
                (byQueue ??= new(StringComparer.OrdinalIgnoreCase))[queueName] = activated;
            }
        }
        return byQueue is null
            ? StoreSweep<int>.Empty(hasPending: true)
            : new(byQueue, HasPending: true);
    }

    /// <summary>The number of currently enqueued messages on the queue (active + locked, but not yet completed).</summary>
    Task<long> CountAsync(string queueName, CancellationToken cancellationToken = default);

    /// <summary>
    /// The number of messages currently waiting on their scheduled enqueue time. Feeds the
    /// management API's <c>ScheduledMessageCount</c>; both built-in stores answer with a
    /// counter query instead of materializing messages. The default implementation derives
    /// the count from <see cref="Peek"/> so external stores stay source-compatible, at the
    /// cost of a full scan - override it.
    /// </summary>
    long CountScheduled(string queueName) =>
        Peek(queueName, 0, int.MaxValue).Count(m => m.ScheduledEnqueueTime is not null);

    /// <summary>
    /// Total encoded bytes currently stored on the queue (active + locked + scheduled +
    /// deferred). Feeds quota enforcement and the management API's <c>SizeInBytes</c>.
    /// Returns 0 for unknown queues.
    /// </summary>
    long GetSizeInBytes(string queueName) => 0;

    /// <summary>
    /// Cumulative process-lifetime counters for a queue, for metrics/throughput. Default
    /// implementation returns zeros so stores that don't track them stay compatible.
    /// <list type="bullet">
    ///   <item><c>Enqueued</c> - messages that have ever landed in the queue (new arrivals;
    ///     the enqueue into a <c>…/$DeadLetterQueue</c> doubles as its parent's dead-letter count).</item>
    ///   <item><c>Completed</c> - messages successfully completed (settled) off the queue.</item>
    /// </list>
    /// </summary>
    (long Enqueued, long Completed) LifetimeCounters(string queueName) => (0, 0);

    /// <summary>
    /// Remove every message-shaped thing from a queue while keeping the queue itself:
    /// active, locked, scheduled and deferred messages, message locks, session state and
    /// duplicate-detection history. Session locks are left in place so live session
    /// receivers keep their exclusivity and simply observe an empty session. Returns the
    /// number of messages removed. Default implementation is a no-op for stores that do
    /// not support purging.
    /// </summary>
    Task<long> PurgeAsync(string queueName, CancellationToken cancellationToken = default) => Task.FromResult(0L);

    /// <summary>
    /// <see cref="PurgeAsync"/> for the whole store in one operation: every message, message
    /// lock, session state blob and duplicate-detection history entry (queue and topic level)
    /// goes; queues, topics, their settings and held session locks stay. Returns the number
    /// of messages removed. The default implementation loops the per-queue API and cannot
    /// reach topic-level dedup history - stores should override it with bulk deletes so a
    /// broker-wide purge is not O(entities) store calls.
    /// </summary>
    async Task<long> PurgeAllAsync(CancellationToken cancellationToken = default)
    {
        long purged = 0;
        foreach (var queueName in ListQueueNames())
        {
            purged += await PurgeAsync(queueName, cancellationToken).ConfigureAwait(false);
        }
        return purged;
    }

    /// <summary>
    /// Wait for and lock the next available message under peek-lock for <paramref name="lockDuration"/>.
    /// Returns <c>null</c> only on cancellation.
    /// </summary>
    /// <param name="associatedLinkName">
    /// Optional: the receiver link name that's taking the lock. When set, renew-lock requests
    /// for this token must declare the same link name in <c>associated-link-name</c> - matches
    /// Service Bus's lock-link affinity.
    /// </param>
    Task<LockedMessage?> TryDequeueAsync(
        string queueName,
        TimeSpan lockDuration,
        string? associatedLinkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>Complete a locked message. Returns false if the lock token is unknown (e.g. already expired or completed).</summary>
    Task<bool> TryCompleteAsync(
        string queueName,
        Guid lockToken,
        CancellationToken cancellationToken = default);

    /// <summary>Abandon a locked message - release the lock and make it available for redelivery.</summary>
    Task<bool> TryAbandonAsync(
        string queueName,
        Guid lockToken,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Return a locked message the receiver never acted on (the AMQP <c>released</c> outcome):
    /// release the lock and make it available for redelivery like <see cref="TryAbandonAsync"/>,
    /// but without counting a delivery attempt. Stores that do not override this fall back to
    /// <see cref="TryAbandonAsync"/>.
    /// </summary>
    Task<bool> TryReleaseAsync(
        string queueName,
        Guid lockToken,
        CancellationToken cancellationToken = default)
        => TryAbandonAsync(queueName, lockToken, cancellationToken);

    /// <summary>
    /// Expire any locks whose deadlines have passed. Returns the number of locks released.
    /// Tests can call this directly to drive expiration deterministically.
    /// </summary>
    int ExpireLocks(string queueName, DateTimeOffset now);

    /// <summary>
    /// <see cref="ExpireLocks"/> across every queue in one store operation, keyed by queue
    /// name with the number of locks released. Called periodically by <c>LockManager</c>;
    /// same contract and rationale as <see cref="ExpireMessagesAll"/>.
    /// </summary>
    StoreSweep<int> ExpireLocksAll(DateTimeOffset now)
    {
        Dictionary<string, int>? byQueue = null;
        foreach (var queueName in ListQueueNames())
        {
            var expired = ExpireLocks(queueName, now);
            if (expired > 0)
            {
                (byQueue ??= new(StringComparer.OrdinalIgnoreCase))[queueName] = expired;
            }
        }
        return byQueue is null
            ? StoreSweep<int>.Empty(hasPending: true)
            : new(byQueue, HasPending: true);
    }

    /// <summary>
    /// Extend a peek-lock by another <paramref name="lockDuration"/> from now.
    /// Returns the new locked-until timestamp, or <c>null</c> if the lock token is unknown
    /// (e.g. already completed or expired) - or if <paramref name="requestingLinkName"/>
    /// doesn't match the link that originally took the lock.
    /// </summary>
    Task<DateTimeOffset?> TryRenewLockAsync(
        string queueName,
        Guid lockToken,
        TimeSpan lockDuration,
        string? requestingLinkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Atomically remove a locked message - releases the lock AND removes the stored message,
    /// returning what was stored so the caller can re-enqueue it elsewhere (e.g. to the DLQ).
    /// Returns <c>null</c> if the lock token is unknown.
    /// </summary>
    Task<StoredMessage?> TryRemoveLockedAsync(
        string queueName,
        Guid lockToken,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Read messages without locking or removing them. Returns up to <paramref name="maxCount"/>
    /// messages with <c>SequenceNumber &gt;= fromSequenceNumber</c>, ordered by sequence number.
    /// Includes both Active and Scheduled messages - callers (the peek handler) flag the state
    /// to consumers. Locked messages ARE visible to Peek.
    /// </summary>
    IReadOnlyList<StoredMessage> Peek(string queueName, long fromSequenceNumber, int maxCount);

    /// <summary>
    /// Defer a locked message. Removes the lock, marks the message as deferred, and keeps
    /// it in storage. Deferred messages are invisible to <see cref="TryDequeueAsync"/>; the only
    /// way to retrieve one is by sequence number via <see cref="TryReceiveDeferredAsync"/>.
    /// </summary>
    Task<bool> TryDeferAsync(string queueName, Guid lockToken, CancellationToken cancellationToken = default);

    /// <summary>
    /// Snapshot of a currently-locked message by lock token, without settling it. Null when
    /// the token is unknown or the lock has been released. Used by settlement paths that
    /// need the stored payload (e.g. merging PropertiesToModify) before deciding the outcome.
    /// </summary>
    Task<StoredMessage?> TryGetLockedAsync(string queueName, Guid lockToken, CancellationToken cancellationToken = default);

    /// <summary>
    /// Replace the stored payload of a currently-locked message, keeping its sequence number,
    /// delivery count and every other attribute. The caller must hold the lock; returns false
    /// when the token is unknown or the lock has been released. Persistent stores write
    /// through so the change survives a restart. Used to apply PropertiesToModify from
    /// abandon/defer dispositions before the settle re-exposes the message.
    /// </summary>
    Task<bool> TryUpdateLockedPayloadAsync(string queueName, Guid lockToken, byte[] encodedMessage, CancellationToken cancellationToken = default);

    /// <summary>
    /// Retrieve a deferred message by sequence number and place it under a fresh peek-lock.
    /// Returns <c>null</c> if no deferred message with that sequence number exists.
    /// Dispositions on the returned lock token go through the <c>$management</c> update-disposition
    /// path (the original receiver link is long gone); abandon brings the message back to Deferred.
    /// </summary>
    Task<LockedMessage?> TryReceiveDeferredAsync(
        string queueName,
        long sequenceNumber,
        TimeSpan lockDuration,
        string? associatedLinkName = null,
        CancellationToken cancellationToken = default);

    // ── Sessions ──

    /// <summary>
    /// Claim an exclusive lock on a specific session. Returns the lock on success, or null
    /// if another receiver already holds it. The lock makes only messages with this
    /// <paramref name="sessionId"/> visible to subsequent <see cref="TryDequeueFromSessionAsync"/>
    /// calls under the same lock.
    /// </summary>
    Task<SessionLock?> TryAcceptSessionAsync(
        string queueName,
        string sessionId,
        TimeSpan lockDuration,
        string? linkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Claim a lock on the next session that has at least one available message and isn't
    /// already locked. Returns null if no such session exists.
    /// </summary>
    Task<SessionLock?> TryAcceptNextSessionAsync(
        string queueName,
        TimeSpan lockDuration,
        string? linkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Wait for and lock the next message belonging to <paramref name="sessionId"/>. Only
    /// callable while a session lock is held; returns null on cancellation or if the lock
    /// has expired / been released. The message has no lock duration of its own: its lock
    /// shares the session lock's deadline and moves with it on every session renew.
    /// </summary>
    /// <param name="messageLockDuration">Not used by the built-in stores; the session lock's deadline applies.</param>
    Task<LockedMessage?> TryDequeueFromSessionAsync(
        string queueName,
        string sessionId,
        TimeSpan messageLockDuration,
        string? linkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>Extend a session lock. Returns the new locked-until, or null if the lock is unknown / mismatched link.</summary>
    Task<DateTimeOffset?> TryRenewSessionLockAsync(
        string queueName,
        string sessionId,
        TimeSpan lockDuration,
        string? requestingLinkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Release a session lock so another receiver can claim the session. No-op if not held.
    /// When <paramref name="expectedLinkName"/> is provided, the lock is released only if it is
    /// currently held by that link - this prevents a stale receiver's late detach from releasing
    /// a lock another receiver has since acquired for the same session.
    /// </summary>
    Task ReleaseSessionAsync(
        string queueName,
        string sessionId,
        string? expectedLinkName = null,
        CancellationToken cancellationToken = default);

    /// <summary>Set the opaque per-session state blob. Passing null clears the state.</summary>
    Task SetSessionStateAsync(
        string queueName,
        string sessionId,
        byte[]? state,
        CancellationToken cancellationToken = default);

    /// <summary>Read the per-session state blob. Returns null when never set or after a clear.</summary>
    Task<byte[]?> GetSessionStateAsync(
        string queueName,
        string sessionId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// True while the session lock is currently held and unexpired - and, when
    /// <paramref name="linkName"/> is provided, held by that link. Read-only; used by the
    /// settlement paths to distinguish a lost message lock from a lost session lock.
    /// </summary>
    Task<bool> IsSessionLockHeldAsync(string queueName, string sessionId, string? linkName = null, CancellationToken cancellationToken = default);

    /// <summary>
    /// Enumerate session ids on the queue, ordered by session id (ordinal ascending) so
    /// skip-based paging is deterministic. When <paramref name="stateUpdatedAfter"/> is null,
    /// returns sessions that have at least one available message OR a non-null stored state.
    /// When it is set, returns only sessions whose stored state was set or updated after that
    /// instant. <paramref name="skip"/> and <paramref name="top"/> select one page of the
    /// ordered result; a non-positive <paramref name="top"/> yields an empty page.
    /// </summary>
    IReadOnlyList<string> ListSessions(
        string queueName,
        DateTimeOffset? stateUpdatedAfter = null,
        int skip = 0,
        int top = int.MaxValue);
}
