using Azure.Messaging.ServiceBus;
using OpenServiceBus.Core.Entities;
using OpenServiceBus.Testing;

namespace OpenServiceBus.IntegrationTests;

public class RenewWithinSameMillisecondTests
{
    private sealed class FrozenClock : TimeProvider
    {
        private readonly DateTimeOffset _now = DateTimeOffset
            .FromUnixTimeMilliseconds(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
            .AddTicks(9999);

        public override DateTimeOffset GetUtcNow() => _now;
    }

    private static async Task<OpenServiceBusTestHost> StartFrozenHostAsync()
    {
        var host = await OpenServiceBusTestHost.StartAsync(o => o.TimeProvider = new FrozenClock());
        await host.Queues.CreateAsync(new QueueDescriptor { Name = "q", LockDuration = TimeSpan.FromMinutes(1) });
        return host;
    }

    [Fact]
    public async Task ReceivedMessage_RenewedInTheSameMillisecond_HasALaterLockedUntil()
    {
        await using var host = await StartFrozenHostAsync();
        await using var client = new ServiceBusClient(host.ConnectionString);
        await client.CreateSender("q").SendMessageAsync(new ServiceBusMessage("m"));
        var receiver = client.CreateReceiver("q");
        var message = await receiver.ReceiveMessageAsync(TimeSpan.FromSeconds(5));
        message.ShouldNotBeNull();
        var delivered = message.LockedUntil;

        await receiver.RenewMessageLockAsync(message);

        message.LockedUntil.ShouldBeGreaterThan(delivered);
    }

    [Fact]
    public async Task DeferredMessage_RenewedInTheSameMillisecond_HasALaterLockedUntil()
    {
        await using var host = await StartFrozenHostAsync();
        await using var client = new ServiceBusClient(host.ConnectionString);
        await client.CreateSender("q").SendMessageAsync(new ServiceBusMessage("m"));
        var receiver = client.CreateReceiver("q");
        var message = await receiver.ReceiveMessageAsync(TimeSpan.FromSeconds(5));
        message.ShouldNotBeNull();
        await receiver.DeferMessageAsync(message);
        var deferred = await receiver.ReceiveDeferredMessageAsync(message.SequenceNumber);
        var delivered = deferred.LockedUntil;

        await receiver.RenewMessageLockAsync(deferred);

        deferred.LockedUntil.ShouldBeGreaterThan(delivered);
    }
}
