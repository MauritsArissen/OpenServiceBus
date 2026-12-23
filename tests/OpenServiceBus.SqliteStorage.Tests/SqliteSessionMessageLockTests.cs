using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;

namespace OpenServiceBus.SqliteStorage.Tests;

public class SqliteSessionMessageLockTests
{
    [Fact]
    public async Task SessionMessageLock_FollowsEverySessionRenew()
    {
        var time = new FakeTimeProvider();
        await using var store = new SqliteMessageStore(
            new SqliteStorageOptions { DataSource = ":memory:" }, time, NullLogger<SqliteMessageStore>.Instance);
        await store.CreateQueueAsync("q");
        await store.EnqueueAsync("q", [1], sessionId: "s");
        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "link");
        time.Advance(TimeSpan.FromSeconds(10));
        var locked = await store.TryDequeueFromSessionAsync("q", "s", TimeSpan.FromSeconds(30), "link");
        locked.ShouldNotBeNull();
        locked.LockedUntil.ShouldBe(time.GetUtcNow() + TimeSpan.FromSeconds(20), TimeSpan.FromMilliseconds(1));

        for (var i = 0; i < 3; i++)
        {
            time.Advance(TimeSpan.FromSeconds(15));
            (await store.TryRenewSessionLockAsync("q", "s", TimeSpan.FromSeconds(30), "link")).ShouldNotBeNull();
        }
        time.Advance(TimeSpan.FromSeconds(29));

        store.ExpireLocks("q", time.GetUtcNow()).ShouldBe(0);
        (await store.TryCompleteAsync("q", locked.LockToken)).ShouldBeTrue();
    }

    [Fact]
    public async Task SessionMessageLock_ExpiresWithTheSessionLock()
    {
        var time = new FakeTimeProvider();
        await using var store = new SqliteMessageStore(
            new SqliteStorageOptions { DataSource = ":memory:" }, time, NullLogger<SqliteMessageStore>.Instance);
        await store.CreateQueueAsync("q");
        await store.EnqueueAsync("q", [1], sessionId: "s");
        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "a");
        var locked = await store.TryDequeueFromSessionAsync("q", "s", TimeSpan.FromMinutes(5), "a");
        time.Advance(TimeSpan.FromSeconds(31));

        (await store.TryCompleteAsync("q", locked!.LockToken)).ShouldBeFalse();
        store.ExpireLocks("q", time.GetUtcNow());

        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "b");
        var again = await store.TryDequeueFromSessionAsync("q", "s", TimeSpan.FromSeconds(30), "b");
        again.ShouldNotBeNull();
        again.Message.DeliveryCount.ShouldBe(1);
    }

    [Fact]
    public async Task SessionRenew_LeavesLocksOfOtherSessionsAndEarlierHoldersAlone()
    {
        var time = new FakeTimeProvider();
        await using var store = new SqliteMessageStore(
            new SqliteStorageOptions { DataSource = ":memory:" }, time, NullLogger<SqliteMessageStore>.Instance);
        await store.CreateQueueAsync("q");
        await store.EnqueueAsync("q", [1], sessionId: "s");
        await store.EnqueueAsync("q", [2], sessionId: "other");
        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "a");
        var earlier = await store.TryDequeueFromSessionAsync("q", "s", TimeSpan.FromSeconds(30), "a");
        await store.TryAcceptSessionAsync("q", "other", TimeSpan.FromSeconds(30), "c");
        var other = await store.TryDequeueFromSessionAsync("q", "other", TimeSpan.FromSeconds(30), "c");
        await store.ReleaseSessionAsync("q", "s", "a");
        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "b");
        time.Advance(TimeSpan.FromSeconds(20));
        await store.TryRenewSessionLockAsync("q", "s", TimeSpan.FromSeconds(30), "b");
        time.Advance(TimeSpan.FromSeconds(11));

        (await store.TryGetLockedAsync("q", earlier!.LockToken)).ShouldBeNull();
        (await store.TryGetLockedAsync("q", other!.LockToken)).ShouldBeNull();
    }

    [Fact]
    public async Task DeferredSessionMessage_FollowsTheSessionLock()
    {
        var time = new FakeTimeProvider();
        await using var store = new SqliteMessageStore(
            new SqliteStorageOptions { DataSource = ":memory:" }, time, NullLogger<SqliteMessageStore>.Instance);
        await store.CreateQueueAsync("q");
        await store.EnqueueAsync("q", [1], sessionId: "s");
        await store.TryAcceptSessionAsync("q", "s", TimeSpan.FromSeconds(30), "link");
        var first = await store.TryDequeueFromSessionAsync("q", "s", TimeSpan.FromSeconds(30), "link");
        await store.TryDeferAsync("q", first!.LockToken);
        var deferred = await store.TryReceiveDeferredAsync("q", first.Message.SequenceNumber, TimeSpan.FromSeconds(30), "link");
        time.Advance(TimeSpan.FromSeconds(20));
        await store.TryRenewSessionLockAsync("q", "s", TimeSpan.FromSeconds(30), "link");
        time.Advance(TimeSpan.FromSeconds(20));

        (await store.TryCompleteAsync("q", deferred!.LockToken)).ShouldBeTrue();
    }
}
