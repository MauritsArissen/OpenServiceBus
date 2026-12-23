using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using OpenServiceBus.Amqp.Hosting;
using OpenServiceBus.Host;

namespace OpenServiceBus.IntegrationTests;

public class ManagementApiGuardTests
{
    private const string KeyName = "RootManageSharedAccessKey";
    private const string Key = "SAS_KEY_VALUE";
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    private static async Task<int> SendAsync(
        string method, string path, bool requireSas = false, string? authorization = null, string? origin = null, string? fetchSite = null)
    {
        var options = new AmqpListenerOptions { RequireSasAuth = requireSas };
        options.SasKeys[KeyName] = Key;
        var guard = new ManagementApiGuard(
            context => { context.Response.StatusCode = StatusCodes.Status204NoContent; return Task.CompletedTask; },
            Options.Create(options), new FakeTimeProvider(Now));
        var context = new DefaultHttpContext();
        context.Request.Method = method;
        context.Request.Path = path;
        context.Request.Host = new HostString("localhost", 5300);
        if (authorization is not null) context.Request.Headers.Authorization = authorization;
        if (origin is not null) context.Request.Headers.Origin = origin;
        if (fetchSite is not null) context.Request.Headers["Sec-Fetch-Site"] = fetchSite;
        await guard.InvokeAsync(context);
        return context.Response.StatusCode;
    }

    private static string Token(string key, DateTimeOffset expiresAt)
    {
        var audience = WebUtility.UrlEncode("http://localhost:5300");
        var expiry = expiresAt.ToUnixTimeSeconds();
        var signature = Convert.ToBase64String(HMACSHA256.HashData(Encoding.UTF8.GetBytes(key), Encoding.UTF8.GetBytes($"{audience}\n{expiry}")));
        return new AuthenticationHeaderValue("SharedAccessSignature",
            $"sr={audience}&sig={WebUtility.UrlEncode(signature)}&se={expiry}&skn={KeyName}").ToString();
    }

    [Theory]
    [InlineData("GET", "/queues/")]
    [InlineData("GET", "/topics/")]
    [InlineData("PUT", "/queues/orders")]
    [InlineData("POST", "/purge")]
    [InlineData("GET", "/health/../queues/")]
    public async Task InvokeAsync_SasRequired_RejectsMissingWrongAndExpiredTokens(string method, string path)
    {
        (await SendAsync(method, path, requireSas: true)).ShouldBe(401);
        (await SendAsync(method, path, requireSas: true, authorization: Token("WRONG", Now.AddMinutes(5)))).ShouldBe(401);
        (await SendAsync(method, path, requireSas: true, authorization: Token(Key, Now.AddMinutes(-1)))).ShouldBe(401);
        (await SendAsync(method, path, requireSas: true, authorization: Token(Key, Now.AddMinutes(5)))).ShouldBe(204);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/health")]
    public async Task InvokeAsync_SasRequired_KeepsProbesOpen(string path) =>
        (await SendAsync("GET", path, requireSas: true)).ShouldBe(204);

    [Fact]
    public async Task InvokeAsync_SasNotRequired_AcceptsAnonymousRequests() =>
        (await SendAsync("POST", "/purge")).ShouldBe(204);

    [Theory]
    [InlineData("https://evil.example", null, 403)]
    [InlineData("null", null, 403)]
    [InlineData("http://localhost:3000", null, 403)]
    [InlineData(null, "cross-site", 403)]
    [InlineData(null, "same-site", 403)]
    [InlineData("http://localhost:5300", null, 204)]
    [InlineData("http://localhost:5300", "same-origin", 204)]
    [InlineData(null, "none", 204)]
    public async Task InvokeAsync_BrowserWrite_OnlyAllowsTheSameOrigin(string? origin, string? fetchSite, int expected)
    {
        (await SendAsync("POST", "/purge", origin: origin, fetchSite: fetchSite)).ShouldBe(expected);
        (await SendAsync("DELETE", "/queues/orders", origin: origin, fetchSite: fetchSite)).ShouldBe(expected);
        (await SendAsync("GET", "/queues/", origin: origin, fetchSite: fetchSite)).ShouldBe(204);
    }
}
