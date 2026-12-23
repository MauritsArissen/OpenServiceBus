export type JsonToken = { kind: "key" | "string" | "literal" | "plain"; text: string };

const MAX_HIGHLIGHT_LENGTH = 100_000;
const TOKEN = /("(?:\\.|[^"\\])*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;

export function tokenizeJson(text: string): JsonToken[] | null {
  if (text.length > MAX_HIGHLIGHT_LENGTH || !/^\s*[[{]/.test(text)) return null;
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens: JsonToken[] = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > cursor) tokens.push({ kind: "plain", text: text.slice(cursor, match.index) });
    if (match[1]) {
      tokens.push({ kind: match[2] ? "key" : "string", text: match[1] });
      if (match[2]) tokens.push({ kind: "plain", text: match[2] });
    } else {
      tokens.push({ kind: "literal", text: match[0] });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) tokens.push({ kind: "plain", text: text.slice(cursor) });
  return tokens;
}
