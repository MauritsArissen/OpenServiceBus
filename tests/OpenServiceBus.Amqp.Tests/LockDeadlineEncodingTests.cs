using Amqp;
using Amqp.Framing;
using Amqp.Types;
using OpenServiceBus.Core.Storage;

namespace OpenServiceBus.Amqp.Tests;

public class LockDeadlineEncodingTests
{
    private static readonly Symbol LockedUntil = new("x-opt-locked-until");
    private static readonly DateTimeOffset Base = new(2026, 10, 13, 19, 16, 48, TimeSpan.Zero);

    private static DateTime EncodeAndDecode(DateTime value)
    {
        var message = new Message("payload") { MessageAnnotations = new MessageAnnotations() };
        message.MessageAnnotations.Map[LockedUntil] = value;
        return (DateTime)Message.Decode(message.Encode()).MessageAnnotations.Map[LockedUntil];
    }

    [Theory]
    [InlineData(0)]
    [InlineData(4999)]
    [InlineData(5000)]
    [InlineData(9999)]
    public void RenewWithinTheSameMillisecond_DecodesToAStrictlyLaterDeadline(int subMillisecondTicks)
    {
        var delivered = Base.AddTicks(subMillisecondTicks);
        var renewed = LockDeadlines.Advance(delivered, delivered);

        var decodedDelivery = EncodeAndDecode(LockDeadlines.ToWire(delivered));
        var decodedRenewal = EncodeAndDecode(LockDeadlines.ToWire(renewed));

        decodedRenewal.ShouldBeGreaterThan(decodedDelivery);
    }
}
