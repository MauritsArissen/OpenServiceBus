import { useMemo } from "react";
import { tokenizeJson } from "@/lib/json";

const CLASS = { key: "text-foreground font-medium", string: "text-success", literal: "text-primary" } as const;

export function JsonText({ text }: { text: string }) {
  const tokens = useMemo(() => tokenizeJson(text), [text]);
  if (!tokens) return text;
  return tokens.map((t, i) =>
    t.kind === "plain" ? <span key={i} className="text-muted-foreground">{t.text}</span> : <span key={i} className={CLASS[t.kind]}>{t.text}</span>,
  );
}
