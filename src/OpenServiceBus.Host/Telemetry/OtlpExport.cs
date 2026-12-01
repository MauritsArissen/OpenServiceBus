using System.Reflection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using OpenTelemetry.Metrics;
using OpenTelemetry.Resources;
using OpenTelemetry.Trace;

namespace OpenServiceBus.Telemetry;

internal static class OtlpExport
{
    public const string EndpointKey = "OTEL_EXPORTER_OTLP_ENDPOINT";
    public const string ServiceNameKey = "OTEL_SERVICE_NAME";
    public const string DefaultServiceName = "openservicebus";

    public static bool IsEnabled(IConfiguration configuration) =>
        !string.IsNullOrWhiteSpace(configuration[EndpointKey]);

    public static string ServiceName(IConfiguration configuration, string suffix = "")
    {
        var name = configuration[ServiceNameKey];
        return (string.IsNullOrWhiteSpace(name) ? DefaultServiceName : name.Trim()) + suffix;
    }

    public static bool AddOpenServiceBusOtlpExport(
        this IHostApplicationBuilder builder,
        string serviceName,
        params string[] sources)
    {
        if (!IsEnabled(builder.Configuration))
            return false;

        var version = Assembly.GetEntryAssembly()?.GetName().Version?.ToString();

        builder.Services.AddOpenTelemetry()
            .ConfigureResource(r => r.AddService(serviceName, serviceVersion: version))
            .WithTracing(t => t.AddSource(sources).AddOtlpExporter())
            .WithMetrics(m => m.AddMeter(sources).AddOtlpExporter());

        return true;
    }
}
