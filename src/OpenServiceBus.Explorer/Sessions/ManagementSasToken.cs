using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Azure.Messaging.ServiceBus;

namespace OpenServiceBus.Management.Client;

internal static class ManagementSasToken
{
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);

    public static AuthenticationHeaderValue? Create(string? connectionString, string managementUrl, DateTimeOffset now)
    {
        if (string.IsNullOrWhiteSpace(connectionString)) return null;

        ServiceBusConnectionStringProperties properties;
        try
        {
            properties = ServiceBusConnectionStringProperties.Parse(connectionString);
        }
        catch (FormatException)
        {
            return null;
        }

        if (!string.IsNullOrEmpty(properties.SharedAccessSignature))
        {
            return AuthenticationHeaderValue.TryParse(properties.SharedAccessSignature, out var supplied) ? supplied : null;
        }
        if (string.IsNullOrEmpty(properties.SharedAccessKeyName) || string.IsNullOrEmpty(properties.SharedAccessKey))
        {
            return null;
        }

        var audience = WebUtility.UrlEncode(managementUrl);
        var expiry = now.Add(Lifetime).ToUnixTimeSeconds();
        var signature = Convert.ToBase64String(HMACSHA256.HashData(
            Encoding.UTF8.GetBytes(properties.SharedAccessKey), Encoding.UTF8.GetBytes($"{audience}\n{expiry}")));
        return new AuthenticationHeaderValue("SharedAccessSignature",
            $"sr={audience}&sig={WebUtility.UrlEncode(signature)}&se={expiry}&skn={WebUtility.UrlEncode(properties.SharedAccessKeyName)}");
    }
}
