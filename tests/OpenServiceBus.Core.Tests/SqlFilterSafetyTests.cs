using System.Diagnostics;
using OpenServiceBus.Core.Filters;

namespace OpenServiceBus.Core.Tests;

public class SqlFilterSafetyTests
{
    private const int SecondaryThreadStackBytes = 1536 * 1024;

    private static MessageFilterContext Message(string key, object? value) =>
        new() { EnqueuedTimeUtc = DateTimeOffset.UnixEpoch, ApplicationProperties = new Dictionary<string, object?> { [key] = value } };

    [Theory]
    [InlineData("%a%a%a%a%a%a%a%a%a%a%b")]
    [InlineData("%_a%_a%_a%_a%_a%_a%_a%b")]
    public void Matches_ManyWildcardsAgainstLongNonMatchingValue_FinishesQuickly(string pattern)
    {
        var filter = new SqlFilter($"code LIKE '{pattern}'");
        var message = Message("code", new string('a', 100_000));

        var stopwatch = Stopwatch.StartNew();
        var matched = filter.Matches(message);

        matched.ShouldBeFalse();
        stopwatch.Elapsed.ShouldBeLessThan(TimeSpan.FromSeconds(2));
    }

    [Theory]
    [InlineData("%", "", true)]
    [InlineData("_", "", false)]
    [InlineData("a", "", false)]
    [InlineData("%%", "abc", true)]
    [InlineData("a%c", "abcbc", true)]
    [InlineData("a%c", "abcb", false)]
    [InlineData("%ab%ab", "abab", true)]
    [InlineData("%ab%ab", "aab", false)]
    [InlineData("%a_c%", "xxabcxx", true)]
    [InlineData("a%_", "a", false)]
    [InlineData("a%_", "ab", true)]
    [InlineData("abc", "ABC", false)]
    [InlineData("a.c", "abc", false)]
    [InlineData("(a+)+$", "(a+)+$", true)]
    [InlineData("a%c", "a\nb\nc", true)]
    [InlineData("abc", "abc\n", false)]
    public void Matches_LikePattern_FollowsSqlSemantics(string pattern, string value, bool expected) =>
        new SqlFilter($"code LIKE '{pattern}'").Matches(Message("code", value)).ShouldBe(expected);

    public static TheoryData<string> TooDeep => new()
    {
        new string('(', 20_000) + "a = 1" + new string(')', 20_000),
        string.Concat(Enumerable.Repeat("NOT ", 20_000)) + "a = 1",
        "a = " + string.Concat(Enumerable.Repeat("- ", 20_000)) + "1",
        "a = " + string.Concat(Enumerable.Repeat("+ ", 20_000)) + "1",
        "EXISTS(a) AND " + string.Concat(Enumerable.Repeat("p('' + ", 20_000)) + "'a'" + new string(')', 20_000) + " = 1",
        "a = 1" + string.Concat(Enumerable.Repeat(" AND a = 1", 20_000)),
        "a = 1" + string.Concat(Enumerable.Repeat(" OR a = 1", 20_000)),
        "a = 1" + string.Concat(Enumerable.Repeat(" + 1", 20_000)),
        "a = 1" + string.Concat(Enumerable.Repeat(" * 1", 20_000)),
    };

    [Theory]
    [MemberData(nameof(TooDeep))]
    public void Constructor_ExcessivelyComplexExpression_IsRejected(string expression) =>
        Should.Throw<FormatException>(() => new SqlFilter(expression));

    public static TheoryData<string> AtTheLimit => new()
    {
        new string('(', 512) + "a = 1" + new string(')', 512),
        string.Concat(Enumerable.Repeat("NOT ", 512)) + "a = 1",
        string.Concat(Enumerable.Repeat("NOT (", 256)) + "a = 1" + new string(')', 256),
        "a = 1" + string.Concat(Enumerable.Repeat(" AND a = 1", 4096)),
        string.Concat(Enumerable.Repeat("p('' + ", 512)) + "'a'" + new string(')', 512) + " = 1 OR a = 1",
    };

    [Theory]
    [MemberData(nameof(AtTheLimit))]
    public void Matches_ExpressionAtTheLimit_RunsOnASmallStack(string expression)
    {
        var matched = false;
        var thread = new Thread(() => matched = new SqlFilter(expression).Matches(Message("a", 1)), SecondaryThreadStackBytes);

        thread.Start();
        thread.Join();

        matched.ShouldBeTrue();
    }

    [Fact]
    public void Matches_LongInList_IsNotLimited()
    {
        var filter = new SqlFilter($"a IN ({string.Join(", ", Enumerable.Range(1, 10_000))})");

        filter.Matches(Message("a", 10_000)).ShouldBeTrue();
        filter.Matches(Message("a", 10_001)).ShouldBeFalse();
    }
}
