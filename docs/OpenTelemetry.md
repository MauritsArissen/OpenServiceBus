# OpenTelemetry

OpenServiceBus emits **traces** and **metrics** through the standard .NET diagnostic
primitives (`System.Diagnostics.ActivitySource` + `System.Diagnostics.Metrics.Meter`).
**No new dependency** in Core - point your OpenTelemetry pipeline at the source name
`OpenServiceBus` and you're done.

## Hook it up

```csharp
using OpenTelemetry;
using OpenTelemetry.Trace;
using OpenTelemetry.Metrics;
using OpenServiceBus.Core.Diagnostics;

services.AddOpenTelemetry()
    .WithTracing(b => b
        .AddSource(OpenServiceBusDiagnostics.SourceName)
        .AddOtlpExporter())
    .WithMetrics(b => b
        .AddMeter(OpenServiceBusDiagnostics.SourceName)
        .AddOtlpExporter());
```

The constant `OpenServiceBusDiagnostics.SourceName` is `"OpenServiceBus"` - same name for
both ActivitySource and Meter. Standard `OTEL_EXPORTER_OTLP_*` env vars route the data to
Jaeger, Tempo, Honeycomb, Grafana, Datadog, etc.

## Built-in export from the standalone host and Docker image

The standalone host (`OpenServiceBus.Host`) and the Docker image ship with the
OpenTelemetry SDK and the OTLP exporter. Export is **off by default**: it switches on when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set, and then sends the `OpenServiceBus` spans and
metrics described below to that endpoint. Without the variable nothing is registered and
the broker behaves exactly as before.

```bash
docker run -d --name openservicebus \
  -p 5672:5672 -p 5300:5300 -p 5400:5400 \
  -e OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4317 \
  mauritsarissen/openservicebus:latest
```

| Variable                      | Default          | Notes                                                                                  |
| ----------------------------- | ---------------- | -------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | -                | Turns export on. Base URL of the OTLP receiver (collector, Aspire dashboard, Jaeger)    |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `grpc`           | `grpc` or `http/protobuf`. With `http/protobuf` the exporter appends `/v1/traces` etc. |
| `OTEL_EXPORTER_OTLP_HEADERS`  | -                | Extra headers, e.g. `x-otlp-api-key=...` for an Aspire dashboard with an API key        |
| `OTEL_SERVICE_NAME`           | `openservicebus` | `service.name` of the broker. The Explorer reports as `<service name>-explorer`        |
| `OTEL_RESOURCE_ATTRIBUTES`    | -                | Extra resource attributes, e.g. `deployment.environment=local`                         |
| `OTEL_METRIC_EXPORT_INTERVAL` | `60000`          | Metric export interval in milliseconds; lower it for a live dashboard                  |

The other standard `OTEL_EXPORTER_OTLP_*` and `OTEL_BSP_*` variables of the
[OpenTelemetry .NET OTLP exporter](https://github.com/open-telemetry/opentelemetry-dotnet/tree/main/src/OpenTelemetry.Exporter.OpenTelemetryProtocol)
apply as well. The host reads them through ASP.NET Core configuration, so they can also
be set in `appsettings.json` or on the command line.

The container runs two processes, and both export when the endpoint is set:

- the broker as `service.name` = `openservicebus`, with the `OpenServiceBus` ActivitySource
  and Meter (all spans and metrics on this page, including `osb.queue.depth`);
- the [Explorer](Explorer) as `openservicebus-explorer`, with its own
  `OpenServiceBus.Explorer` ActivitySource (Explorer features such as `explorer.resend`).

Only OpenServiceBus's own telemetry is exported. Logs still go to the console, and no
ASP.NET Core, HTTP client or runtime instrumentation is added.

### Aspire dashboard

The [standalone Aspire dashboard](https://aspire.dev/dashboard/standalone/) accepts OTLP
directly (gRPC on `18889`):

```bash
docker network create osb-otel

docker run -d --name aspire-dashboard --network osb-otel -p 18888:18888 \
  -e ASPIRE_DASHBOARD_UNSECURED_ALLOW_ANONYMOUS=true \
  mcr.microsoft.com/dotnet/aspire-dashboard:latest

docker run -d --name openservicebus --network osb-otel \
  -p 5672:5672 -p 5300:5300 -p 5400:5400 \
  -e OTEL_EXPORTER_OTLP_ENDPOINT=http://aspire-dashboard:18889 \
  -e OTEL_METRIC_EXPORT_INTERVAL=5000 \
  mauritsarissen/openservicebus:latest
```

Open <http://localhost:18888>: `openservicebus` shows up under Traces (`osb.send`,
`osb.receive`, `osb.settle`) and Metrics (`osb.messages.*`, `osb.message.delivery_count`,
`osb.queue.depth`).

## Spans (Activities)

| Span name     | Kind       | Where                                                                                 |
| ------------- | ---------- | ------------------------------------------------------------------------------------- |
| `osb.send`    | `Producer` | Every accepted send (queue and topic - incl. batched and tx-commit-replay)            |
| `osb.receive` | `Consumer` | Every message handed to a consumer under peek-lock                                    |
| `osb.settle`  | `Consumer` | Every disposition (`complete` / `abandon` / `defer` / `deadletter` / `transactional`) |

### Tags

Tag keys follow the OpenTelemetry messaging semantic conventions where they apply, with
Service Bus-specific extensions under `messaging.servicebus.*`:

| Key                                       | Value                                                             |
| ----------------------------------------- | ----------------------------------------------------------------- |
| `messaging.system`                        | `"servicebus"`                                                    |
| `messaging.destination.name`              | queue or topic name                                               |
| `messaging.message.id`                    | `properties.message-id`                                           |
| `messaging.message.conversation_id`       | `properties.correlation-id`                                       |
| `messaging.operation.type`                | `send` / `publish` / `receive` / `settle`                         |
| `messaging.servicebus.delivery_count`     | current redelivery attempt                                        |
| `messaging.servicebus.session_id`         | session id when set                                               |
| `messaging.servicebus.disposition_status` | `complete` / `abandon` / `defer` / `deadletter` / `transactional` |
| `messaging.servicebus.dead_letter_reason` | reason on Rejected dispositions                                   |
| `messaging.servicebus.dead_letter_source` | source entity on DLQ counters                                     |
| `osb.fanout.subscribers`                  | (topic publish only) - number of subscribers the message reached  |

All tag keys are exposed as public constants on
[`OpenServiceBusDiagnostics`](https://github.com/mauritsarissen/OpenServiceBus/blob/main/src/OpenServiceBus.Core/Diagnostics/OpenServiceBusDiagnostics.cs).

## Metrics

### Counters

| Name                         | Unit        | Notes                                                   |
| ---------------------------- | ----------- | ------------------------------------------------------- |
| `osb.messages.sent`          | `{message}` | Tagged with `messaging.destination.name`                |
| `osb.messages.received`      | `{message}` | Tagged with destination                                 |
| `osb.messages.dispositioned` | `{message}` | Tagged with destination + `disposition_status`          |
| `osb.messages.deadlettered`  | `{message}` | Tagged with `dead_letter_source` + `dead_letter_reason` |
| `osb.messages.expired`       | `{message}` | TTL sweeper; tagged with destination                    |

### Histograms

| Name                         | Unit        | Notes                                                            |
| ---------------------------- | ----------- | ---------------------------------------------------------------- |
| `osb.message.delivery_count` | `{attempt}` | Observed delivery count at disposition - spots redelivery storms |

### Observable gauges

| Name              | Unit        | Notes                                                                                                                                          |
| ----------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `osb.queue.depth` | `{message}` | Current message count per queue (active + locked + deferred + scheduled). Tagged with destination. One reading per queue per collection cycle. |

## Cost when nothing's listening

Both `ActivitySource.StartActivity(...)` and `Counter<T>.Add(...)` are designed to be
nearly free when no listener is attached:

- `StartActivity` returns `null` immediately if no `ActivityListener` subscribed to the
  source. The `if (activity is not null)` blocks that follow skip the `SetTag` work.
- `Counter<T>.Add` is a single tag-array allocation + dictionary lookup with no listener;
  the actual recording is a no-op.

So you can leave the instrumentation enabled in production without measurable overhead
until you actually wire up an exporter.

## Tests

- [`tests/OpenServiceBus.IntegrationTests/DiagnosticsTests.cs`](https://github.com/mauritsarissen/OpenServiceBus/blob/main/tests/OpenServiceBus.IntegrationTests/DiagnosticsTests.cs)
  - `ActivityListener` + `MeterListener` captures, asserts the semantic-convention tags
    on `osb.send` / `osb.settle`, the DLQ counter tags, and a forced `osb.queue.depth` gauge
    scrape after enqueue.
- [`tests/OpenServiceBus.IntegrationTests/OtlpExportTests.cs`](https://github.com/mauritsarissen/OpenServiceBus/blob/main/tests/OpenServiceBus.IntegrationTests/OtlpExportTests.cs)
  - the host's built-in export: nothing is registered without `OTEL_EXPORTER_OTLP_ENDPOINT`,
    the service name rules, and an end-to-end run where a fake OTLP/HTTP receiver gets
    `osb.send`, `osb.messages.sent` and `osb.queue.depth` from a real broker.
