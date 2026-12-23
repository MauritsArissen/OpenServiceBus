using OpenServiceBus.Amqp.Hosting;
using OpenServiceBus.Management.Client;

namespace OpenServiceBus.Explorer.Tests;

public class ManagementSasTokenTests
{
    private const string Endpoint = "Endpoint=sb://localhost:5672;UseDevelopmentEmulator=true";
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 0, 0, 0, TimeSpan.Zero);

    [Fact]
    public void Create_FromSharedKey_IsAcceptedByTheBrokerValidator()
    {
        var header = ManagementSasToken.Create(
            Endpoint + ";SharedAccessKeyName=team key;SharedAccessKey=a+b/c==", "http://localhost:5300", Now);

        var keys = new Dictionary<string, string> { ["team key"] = "a+b/c==" };
        SasTokenValidator.Validate(header!.ToString(), keys, Now).IsValid.ShouldBeTrue();
        SasTokenValidator.Validate(header.ToString(), keys, Now.AddMinutes(6)).IsValid.ShouldBeFalse();
    }

    [Fact]
    public void Create_FromSharedAccessSignature_PassesItThrough()
    {
        const string sas = "SharedAccessSignature sr=x&sig=y&se=1&skn=z";

        ManagementSasToken.Create($"{Endpoint};SharedAccessSignature={sas}", "http://localhost:5300", Now)!
            .ToString().ShouldBe(sas);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not a connection string")]
    [InlineData(Endpoint)]
    public void Create_WithoutCredentials_ReturnsNull(string? connectionString) =>
        ManagementSasToken.Create(connectionString, "http://localhost:5300", Now).ShouldBeNull();
}
