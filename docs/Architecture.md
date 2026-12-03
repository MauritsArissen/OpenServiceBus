# Architecture

The broker is split across small, single-purpose assemblies so consumers can pick exactly
what they need (e.g. just `OpenServiceBus.Testing` for tests, no Web/Kestrel deps).

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                              OpenServiceBus.Host                             │
│  ASP.NET Core (Kestrel) - management REST + /health · binds storage mode    │
└─────┬──────────────────────────────────────────────────────────────────┬─────┘
      │                                                                  │
┌─────▼─────────────────────────────────────────────────┐  ┌─────────────▼────────┐
│             OpenServiceBus.Management                 │  │ OpenServiceBus.Amqp  │
│  REST endpoints for queues/topics/subscriptions/rules │  │ AMQP 1.0 listener,   │
└─────┬─────────────────────────────────────────────────┘  │ $cbs, $management,   │
      │                                                    │ link routing,        │
┌─────▼──────────────────────────────────────┐             │ WebSocket bridge,    │
│       OpenServiceBus.InMemoryStorage       │             │ OTel hooks           │
│  InMemoryMessageStore, QueueManager,       │◄────────────┤                      │
│  TopicManager, LockManager, MessageRouter, │             └──────┬───────────────┘
│  TransactionManager                        │                    │
└─────┬──────────────────────────────────────┘  ┌─────────────────▼──────────────┐
      │                                          │     OpenServiceBus.SqliteStorage│
      │  IMessageStore / IQueueRegistry /        │     SQLite IMessageStore        │
      │  ITopicRegistry / IMessageRouter /       │     (alternative to in-memory)  │
      │  ITransactionManager                     │                                 │
      └────────────────┬─────────────────────────┴────────────────┬────────────────┘
                       │                                          │
                ┌──────▼──────────────────────────────────────────▼──────┐
                │              OpenServiceBus.Core                       │
                │  Domain types: StoredMessage, QueueDescriptor,         │
                │  TopicDescriptor, SubscriptionDescriptor, RuleDescriptor│
                │  Filters, EmulatorConfig, OpenServiceBusDiagnostics    │
                └─────────────────────────────────────────────────────────┘
                       ▲
                       │
        ┌──────────────┴────────────────┐
        │     OpenServiceBus.Testing    │
        │  OpenServiceBusTestHost       │
        │  (one-call broker for tests)  │
        └───────────────────────────────┘
```

## Package contracts

| Package                               | Purpose                                                                                                                                                                   | Depends on                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **`OpenServiceBus.Core`**             | Domain types, interfaces, filter language, `config.json` POCOs, OpenTelemetry primitives. **Zero NuGet deps.**                                                            | -                                                                         |
| **`OpenServiceBus.InMemoryStorage`**  | Default in-memory `IMessageStore`, registries, lock manager, message router, transaction manager.                                                                         | Core, MS.Extensions.{Hosting.Abstractions, Logging.Abstractions, Options} |
| **`OpenServiceBus.SqliteStorage`**    | SQLite-backed `IMessageStore`. Drop-in replacement for the in-memory store.                                                                                               | Core, Microsoft.Data.Sqlite, MS.Extensions.\*                             |
| **`OpenServiceBus.Amqp`**             | AMQP 1.0 listener via [AMQPNetLite](https://github.com/Azure/amqpnetlite), `$cbs`, `$management`, sender/receiver processors, link router, WebSocket bridge, diagnostics. | AMQPNetLite, Core                                                         |
| **`OpenServiceBus.Management`**       | ASP.NET Core minimal-API endpoints for queues/topics/subscriptions/rules.                                                                                                 | Core, ASP.NET Core                                                        |
| **`OpenServiceBus.Testing`**          | `OpenServiceBusTestHost` - embeddable broker for test fixtures. Pulls everything together.                                                                                | Amqp, InMemoryStorage                                                     |
| **`OpenServiceBus.Host`** _(app)_     | Standalone executable wiring all of the above behind Kestrel. Reads config / env vars.                                                                                    | All libraries                                                             |
| **`OpenServiceBus.Explorer`** _(app)_ | Browser-based UI for sending/receiving messages and exploring entities.                                                                                                   | None at runtime - talks to the Host's REST API                            |

## Key abstractions in Core

- **`IMessageStore`** - message-level persistence. Implementations: `InMemoryMessageStore`, `SqliteMessageStore`. ~25 methods covering CRUD, peek-lock dispositions, scheduled, defer, sessions, dedup.
- **`IQueueRegistry`** - queue _descriptors_ (settings, not messages). In-memory only today; rehydrates from the store on startup when SQLite is in use.
- **`ITopicRegistry`** - topics + subscriptions + rules. In-memory; subscription backing queues live in `IMessageStore`.
- **`IMessageRouter`** - resolves "where should this message actually land?" Walks `ForwardTo` chains, fans out at topics, caps depth at 4. See [Auto-Forwarding](Auto-Forwarding).
- **`ITransactionManager`** - buffers ops under an AMQP txn-id; commit replays in order, rollback discards. See [Transactions](Transactions).

## AMQP layer

The AMQP listener is a thin shell around `Amqp.Listener.ContainerHost` from AMQPNetLite.
`EntityLinkProcessor` is the single `ILinkProcessor` registered with the host - it inspects
every attach and routes to the right processor:

```
attach (sender)   → /<queue>                  → QueueSenderProcessor
attach (sender)   → /<topic>                  → TopicSenderProcessor (fan-out)
attach (sender)   → Target=Coordinator         → CoordinatorProcessor (transactions)
attach (receiver) → /<queue>                  → QueueReceiverSource (plain peek-lock)
attach (receiver) → /<queue> + SessionFilter   → SessionReceiverSource
attach (receiver) → /<queue>/$DeadLetterQueue  → QueueReceiverSource (DLQ mode)
attach (receiver) → /<topic>/Subscriptions/<s> → QueueReceiverSource on backing queue
$management       → ManagementRequestProcessor (renew, peek, schedule, sessions, rules, …)
<topic>/$management → ManagementRequestProcessor in topic mode (schedule/cancel only)
$cbs              → CbsRequestProcessor (token validation when SAS enabled)
```

Six wire details worth knowing about dispositions and locks, matching real Service Bus:

- A settle or renew against an expired/unknown lock FAILS instead of silently
  succeeding: link dispositions are settled `Rejected` with
  `com.microsoft:message-lock-lost` (or `com.microsoft:session-lock-lost` when the whole
  session lock is gone), the `$management` update-disposition and renew operations reply
  410 with the same condition, a transactional disposition whose lock expires before
  commit fails the discharge, and a session receiver whose session lock is lost is
  detached with the condition instead of going silent. The lock DEADLINE is what counts -
  an expired lock refuses settlement even before the sweeper reclaims it, and the message
  becomes available for redelivery immediately.

- A lock renewal (message or session) always moves the deadline strictly FORWARD at
  millisecond granularity - AMQP timestamps carry milliseconds, so a renew that lands
  within the same millisecond as the previous deadline reports the previous value plus
  1 ms instead of an equal timestamp. Without this, a fast receive-then-renew round trip
  could report an unchanged `LockedUntil` to the SDK.

- Closing a receiver link does NOT abandon its unsettled deliveries: the peek-locks stay
  alive until their deadline and the lock tokens remain settleable through the
  `$management` node, exactly like Azure. The JS and Java SDKs rely on this - both
  recycle the receive link after a drain-terminated batch receive and settle the
  collected messages via `$management` afterwards. A message whose receiver went away
  without settling reappears when its lock expires, with a bumped delivery count.

- A `released` outcome on an open link returns the message for redelivery WITHOUT
  counting a delivery attempt (AMQP 1.0 section 3.4.4: the receiver never acted on it).
  Only abandon (`modified`) and lock expiry count toward `MaxDeliveryCount`. The .NET and
  Java SDKs, and the async Python client, release messages that reach a receiver link
  holding credit while no receive call is pending - a receiver that did one batch receive
  and then sat idle, or a pending receive that timed out. Each such transfer uses up one
  unit of link credit, so the message goes to another receiver (or the next receive call)
  once the idle link's credit is spent, without ever reaching the dead-letter queue.

- Settling a peek-lock disposition ECHOES the receiver's outcome (Rejected for
  dead-letter, Modified for abandon/defer, Accepted for complete) instead of blanket
  Accepted. The Java SDK (proton-j) verifies the echoed outcome type and fails every
  `deadLetter()`/`abandon()`/`defer()` call otherwise; the other SDKs do not check.
- The `DeadLetterReason` / `DeadLetterErrorDescription` entries on a dead-letter
  disposition's error info arrive with Symbol keys from the .NET SDK but plain string
  keys from proton-j. Both shapes are accepted, like the real service does.
- The `PropertiesToModify` map the SDK settlement overloads carry (abandon / defer /
  dead-letter) is merged into the stored message's application properties before the
  settle, last write wins per key - so redeliveries, deferred retrievals and DLQ copies
  carry it, and it survives a restart on the SQLite store. It arrives as the `Modified`
  outcome's message-annotations field, as extra entries in the dead-letter error info,
  or as `properties-to-modify` on the `$management` update-disposition used when
  settling deferred messages. On a dead-letter, the broker-stamped reason/description
  win over a colliding property key. The Python SDK does not expose the parameter.

## Storage swap

The `IMessageStore` interface is the seam between the AMQP/management surface and the
actual data. To switch from in-memory to SQLite, just register a different singleton:

```csharp
// In-memory (default)
services.AddOpenServiceBusInMemoryStorage();

// SQLite-backed
services.AddOpenServiceBusSqliteStorage(opt => opt.DataSource = "/data/broker.db");
services.AddOpenServiceBusInMemoryStorage();  // still needed for the registry + router
```

The in-memory DI registers `IMessageStore` with `TryAddSingleton`, so registering
SQLite first makes it the active store. Registries (queue/topic) stay in-memory in both
modes - `QueueRehydrationHostedService` reads `IMessageStore.ListQueueNames()` at startup
so persistent stores re-surface their queues to the registry.
