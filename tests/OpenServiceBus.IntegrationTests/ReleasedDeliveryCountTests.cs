using Azure.Messaging.ServiceBus;
using Azure.Messaging.ServiceBus.Administration;
using OpenServiceBus.Core.Entities;
using SdkStatus = Azure.Messaging.ServiceBus.Administration.EntityStatus;

namespace OpenServiceBus.IntegrationTests;

/// <summary>
/// A receiver link that holds credit but has no receive call pending gets the .NET SDK to
/// settle every delivery it is handed as AMQP <c>released</c>. Released means the receiver
/// never acted on the message, so it must not count as a delivery attempt.
/// </summary>
public class ReleasedDeliveryCountTests
{
    [Fact]
    public async Task IdleReceiverWithCredit_ReleasedDeliveries_DoNotCountTowardMaxDeliveryCount()
    {
        // Arrange
        await using var harness = await IntegrationHarness.StartAsync();
        await harness.Queues.CreateAsync(new QueueDescriptor { Name = "idle-credit", MaxDeliveryCount = 10 });
        await using var client = new ServiceBusClient(harness.ConnectionString);
        var idle = client.CreateReceiver("idle-credit");
        (await idle.ReceiveMessagesAsync(25, TimeSpan.FromSeconds(1))).ShouldBeEmpty();

        // Act
        await client.CreateSender("idle-credit").SendMessageAsync(new ServiceBusMessage("held") { MessageId = "ic-1" });
        await Task.Delay(TimeSpan.FromSeconds(2));
        var receiver = client.CreateReceiver("idle-credit");
        var msg = await receiver.ReceiveMessageAsync(TimeSpan.FromSeconds(10));

        // Assert
        msg.ShouldNotBeNull("the idle link released the message, it must not have been dead-lettered");
        msg.MessageId.ShouldBe("ic-1");
        msg.DeliveryCount.ShouldBe(1);
        await receiver.CompleteMessageAsync(msg);
        var dlq = client.CreateReceiver("idle-credit", new ServiceBusReceiverOptions { SubQueue = SubQueue.DeadLetter });
        (await dlq.ReceiveMessageAsync(TimeSpan.FromSeconds(1))).ShouldBeNull();
    }

    [Fact]
    public async Task ReceiveDisabledQueue_ReactivatedWithIdleReceiverAttached_DeliversInsteadOfDeadLettering()
    {
        // Arrange
        await using var harness = await IntegrationHarness.StartAsync();
        await harness.Queues.CreateAsync(new QueueDescriptor { Name = "paused", MaxDeliveryCount = 10 });
        var admin = new ServiceBusAdministrationClient(harness.ConnectionString);
        await using var client = new ServiceBusClient(harness.ConnectionString);
        var idle = client.CreateReceiver("paused");
        (await idle.ReceiveMessagesAsync(25, TimeSpan.FromSeconds(1))).ShouldBeEmpty();
        var delivered = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var processor = client.CreateProcessor("paused", new ServiceBusProcessorOptions { MaxConcurrentCalls = 1 });
        processor.ProcessMessageAsync += args =>
        {
            delivered.TrySetResult(args.Message.DeliveryCount);
            return Task.CompletedTask;
        };
        processor.ProcessErrorAsync += _ => Task.CompletedTask;
        await processor.StartProcessingAsync();
        await SetStatusAsync(admin, "paused", SdkStatus.ReceiveDisabled);
        await Task.Delay(TimeSpan.FromSeconds(1));
        await client.CreateSender("paused").SendMessageAsync(new ServiceBusMessage("waiting") { MessageId = "p-1" });
        await Task.Delay(TimeSpan.FromSeconds(3));
        delivered.Task.IsCompleted.ShouldBeFalse("a ReceiveDisabled queue must not feed attached receivers");

        // Act
        await SetStatusAsync(admin, "paused", SdkStatus.Active);
        var deliveryCount = await delivered.Task.WaitAsync(TimeSpan.FromSeconds(15));

        // Assert
        deliveryCount.ShouldBe(1);
        await processor.StopProcessingAsync();
        var dlq = client.CreateReceiver("paused", new ServiceBusReceiverOptions { SubQueue = SubQueue.DeadLetter });
        (await dlq.ReceiveMessageAsync(TimeSpan.FromSeconds(1))).ShouldBeNull();
    }

    [Fact]
    public async Task IdleReceiver_LockExpiresWithCreditLeft_RedeliversWithOnlyTheExpiryCounted()
    {
        // Arrange
        await using var harness = await IntegrationHarness.StartAsync();
        await harness.Queues.CreateAsync(new QueueDescriptor
        {
            Name = "idle-expiry",
            LockDuration = TimeSpan.FromSeconds(2),
            MaxDeliveryCount = 3,
        });
        await using var client = new ServiceBusClient(harness.ConnectionString);
        await client.CreateSender("idle-expiry").SendMessageAsync(new ServiceBusMessage("once") { MessageId = "ie-1" });
        var receiver = client.CreateReceiver("idle-expiry");
        var first = await receiver.ReceiveMessagesAsync(10, TimeSpan.FromSeconds(5));
        first.Count.ShouldBe(1);
        first[0].DeliveryCount.ShouldBe(1);

        // Act
        await Task.Delay(TimeSpan.FromSeconds(3));
        harness.Store.ExpireLocks("idle-expiry", DateTimeOffset.UtcNow).ShouldBe(1);
        await Task.Delay(TimeSpan.FromSeconds(1));
        var again = await receiver.ReceiveMessagesAsync(10, TimeSpan.FromSeconds(5));

        // Assert
        again.Count.ShouldBe(1, "the redeliveries the idle link released must not dead-letter the message");
        again[0].MessageId.ShouldBe("ie-1");
        again[0].DeliveryCount.ShouldBe(2);
        await receiver.CompleteMessageAsync(again[0]);
    }

    private static async Task SetStatusAsync(ServiceBusAdministrationClient admin, string queue, SdkStatus status)
    {
        QueueProperties props = await admin.GetQueueAsync(queue);
        props.Status = status;
        await admin.UpdateQueueAsync(props);
    }
}
