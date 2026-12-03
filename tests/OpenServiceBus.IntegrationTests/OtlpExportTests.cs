using System.Collections.Concurrent;
using System.Text;
using Azure.Messaging.ServiceBus;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using OpenServiceBus.Core.Diagnostics;
using OpenServiceBus.Core.Entities;
using OpenServiceBus.Telemetry;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;

namespace OpenServiceBus.IntegrationTests;

public class OtlpExportTests
{
    [Fact]
    public void WithoutEndpoint_RegistersNoTelemetryPipeline()
    {
        var builder = Microsoft.Extensions.Hosting.Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());

        var enabled = builder.AddOpenServiceBusOtlpExport("openservicebus", OpenServiceBusDiagnostics.SourceName);

        enabled.ShouldBeFalse();
        using var host = builder.Build();
        host.Services.GetService<TracerProvider>().ShouldBeNull();
        host.Services.GetService<MeterProvider>().ShouldBeNull();
    }

    [Theory]
    [InlineData(null, "", "openservicebus")]
    [InlineData(null, "-explorer", "openservicebus-explorer")]
    [InlineData("  ", "", "openservicebus")]
    [InlineData("servicebus", "", "servicebus")]
    [InlineData("servicebus", "-explorer", "servicebus-explorer")]
    public void ServiceName_DefaultsToOpenServiceBusAndHonoursOtelServiceName(string? configured, string suffix, string expected)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [OtlpExport.ServiceNameKey] = configured })
            .Build();

        OtlpExport.ServiceName(configuration, suffix).ShouldBe(expected);
    }

    [Fact]
    public async Task WithEndpoint_ExportsBrokerSpansAndMetricsOverOtlp()
    {
        await using var sink = await OtlpSink.StartAsync();

        var builder = Microsoft.Extensions.Hosting.Host.CreateEmptyApplicationBuilder(new HostApplicationBuilderSettings());
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            [OtlpExport.EndpointKey] = sink.Endpoint,
            ["OTEL_EXPORTER_OTLP_PROTOCOL"] = "http/protobuf",
            [OtlpExport.ServiceNameKey] = "osb-otlp-test",
        });
        var enabled = builder.AddOpenServiceBusOtlpExport(
            OtlpExport.ServiceName(builder.Configuration),
            OpenServiceBusDiagnostics.SourceName);
        enabled.ShouldBeTrue();

        using var telemetryHost = builder.Build();
        await telemetryHost.StartAsync();
        var tracerProvider = telemetryHost.Services.GetRequiredService<TracerProvider>();
        var meterProvider = telemetryHost.Services.GetRequiredService<MeterProvider>();

        await using (var harness = await IntegrationHarness.StartAsync())
        {
            await harness.Queues.CreateAsync(new QueueDescriptor { Name = "otlp-q" });
            await using var client = new ServiceBusClient(harness.ConnectionString);
            await client.CreateSender("otlp-q").SendMessageAsync(new ServiceBusMessage("hi") { MessageId = "otlp-m1" });

            var traces = await sink.WaitForAsync("/v1/traces", () =>
            {
                tracerProvider.ForceFlush(5000);
                return "otlp-m1";
            });
            traces.ShouldContain(OpenServiceBusDiagnostics.SpanSend);
            traces.ShouldContain("otlp-q");
            traces.ShouldContain("osb-otlp-test");

            var metrics = await sink.WaitForAsync("/v1/metrics", () =>
            {
                meterProvider.ForceFlush(5000);
                return "otlp-q";
            });
            metrics.ShouldContain("osb.messages.sent");
            metrics.ShouldContain("osb.queue.depth");
            metrics.ShouldContain("osb-otlp-test");
        }

        await telemetryHost.StopAsync();
    }

    private sealed class OtlpSink : IAsyncDisposable
    {
        private readonly WebApplication _app;
        private readonly ConcurrentQueue<(string Path, string Body)> _requests = new();

        private OtlpSink(WebApplication app) => _app = app;

        public string Endpoint { get; private set; } = "";

        public static async Task<OtlpSink> StartAsync()
        {
            var builder = WebApplication.CreateSlimBuilder();
            builder.Configuration.Sources.Clear();
            builder.Configuration.AddInMemoryCollection();
            builder.WebHost.UseUrls("http://127.0.0.1:0");
            var app = builder.Build();
            var sink = new OtlpSink(app);
            app.MapPost("/v1/{signal}", async (HttpContext ctx) =>
            {
                using var buffer = new MemoryStream();
                await ctx.Request.Body.CopyToAsync(buffer);
                sink._requests.Enqueue((ctx.Request.Path.Value ?? "", Encoding.UTF8.GetString(buffer.ToArray())));
                ctx.Response.ContentType = "application/x-protobuf";
                return Results.Ok();
            });
            await app.StartAsync();
            var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
            sink.Endpoint = address;
            return sink;
        }

        public async Task<string> WaitForAsync(string path, Func<string> flushAndExpect)
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(15);
            while (true)
            {
                var expected = flushAndExpect();
                var bodies = string.Join("\n", _requests.Where(r => r.Path == path).Select(r => r.Body));
                if (bodies.Contains(expected, StringComparison.Ordinal) || DateTime.UtcNow > deadline)
                    return bodies;
                await Task.Delay(100);
            }
        }

        public async ValueTask DisposeAsync() => await _app.DisposeAsync();
    }
}
