namespace OpenServiceBus.Core.Filters.Sql;

internal sealed class SqlLikePattern
{
    private enum TokenKind { Literal, AnyCharacter, AnySequence }

    private readonly record struct Token(TokenKind Kind, char Character);

    private readonly List<Token> _tokens;

    private SqlLikePattern(List<Token> tokens) => _tokens = tokens;

    public static SqlLikePattern Parse(string pattern, char? escapeChar)
    {
        var tokens = new List<Token>(pattern.Length);
        for (var i = 0; i < pattern.Length; i++)
        {
            var c = pattern[i];
            if (c == escapeChar)
            {
                if (i + 1 >= pattern.Length)
                {
                    throw new FormatException($"LIKE pattern \"{pattern}\" ends with the escape character '{c}'.");
                }
                tokens.Add(new Token(TokenKind.Literal, pattern[++i]));
                continue;
            }
            tokens.Add(c switch
            {
                '%' => new Token(TokenKind.AnySequence, c),
                '_' => new Token(TokenKind.AnyCharacter, c),
                _ => new Token(TokenKind.Literal, c),
            });
        }
        return new SqlLikePattern(tokens);
    }

    public bool IsMatch(string value)
    {
        var position = 0;
        var token = 0;
        var resumeToken = -1;
        var resumePosition = 0;

        while (position < value.Length)
        {
            if (token < _tokens.Count && _tokens[token].Kind == TokenKind.AnySequence)
            {
                resumeToken = ++token;
                resumePosition = position;
            }
            else if (token < _tokens.Count
                && (_tokens[token].Kind == TokenKind.AnyCharacter || _tokens[token].Character == value[position]))
            {
                token++;
                position++;
            }
            else if (resumeToken >= 0)
            {
                token = resumeToken;
                position = ++resumePosition;
            }
            else
            {
                return false;
            }
        }

        while (token < _tokens.Count && _tokens[token].Kind == TokenKind.AnySequence) token++;
        return token == _tokens.Count;
    }
}
