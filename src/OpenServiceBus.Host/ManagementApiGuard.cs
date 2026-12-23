using Microsoft.Extensions.Options;
using OpenServiceBus.Amqp.Hosting;

namespace OpenServiceBus.Host;

public sealed class ManagementApiGuard(
    RequestDelegate next, IOptions<AmqpListenerOptions> options, TimeProvider timeProvider)
{
    private readonly AmqpListenerOptions _options = options.Value;

    public Task InvokeAsync(HttpContext context)
    {
        var request = context.Request;
        if (IsCrossSiteWrite(request))
        {
            return RejectAsync(context, StatusCodes.Status403Forbidden,
                "Cross-site browser requests cannot change the broker.");
        }
        if (_options.RequireSasAuth && !IsPublic(request.Path)
            && !SasTokenValidator.Validate(request.Headers.Authorization, _options.SasKeys, timeProvider.GetUtcNow()).IsValid)
        {
            return RejectAsync(context, StatusCodes.Status401Unauthorized,
                "A valid SharedAccessSignature is required in the Authorization header.");
        }
        return next(context);
    }

    private static bool IsPublic(PathString path) =>
        path.Value is null or "" or "/" || path.Equals("/health", StringComparison.OrdinalIgnoreCase);

    private static bool IsCrossSiteWrite(HttpRequest request)
    {
        if (HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method) || HttpMethods.IsOptions(request.Method))
        {
            return false;
        }

        var fetchSite = request.Headers["Sec-Fetch-Site"].ToString();
        if (fetchSite.Length > 0)
        {
            return fetchSite is not ("same-origin" or "none");
        }

        var origin = request.Headers.Origin.ToString();
        return origin.Length > 0
            && !(Uri.TryCreate(origin, UriKind.Absolute, out var uri)
                && string.Equals(uri.Authority, request.Host.Value, StringComparison.OrdinalIgnoreCase));
    }

    private static Task RejectAsync(HttpContext context, int statusCode, string error)
    {
        context.Response.StatusCode = statusCode;
        if (statusCode == StatusCodes.Status401Unauthorized)
        {
            context.Response.Headers.WWWAuthenticate = "SharedAccessSignature";
        }
        return context.Response.WriteAsJsonAsync(new { error }, context.RequestAborted);
    }
}
