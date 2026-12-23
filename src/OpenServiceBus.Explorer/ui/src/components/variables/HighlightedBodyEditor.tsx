import { useRef } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { tokenizeVariables, type VariableToken } from "@/lib/variables";

const TEXT = "block h-full w-full px-2.5 py-2 font-mono text-base leading-5 break-words whitespace-pre-wrap [scrollbar-gutter:stable] md:text-xs md:leading-5";

const tokenClass = (t: VariableToken) => {
  if (!t.valid) return "text-warning underline decoration-wavy underline-offset-2";
  return t.kind === "env" ? "text-primary bg-primary/10" : "text-success bg-success/10";
};

export function HighlightedBodyEditor({
  value, onChange, placeholder, env = null, className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  env?: Record<string, string> | null;
  className?: string;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const focusAt = (start: number, end: number) => {
    textarea.current?.focus();
    textarea.current?.setSelectionRange(start, end);
  };

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const token of tokenizeVariables(value, env)) {
    if (token.start > cursor) parts.push(value.slice(cursor, token.start));
    parts.push(
      <Tooltip key={token.start}>
        <TooltipTrigger asChild>
          <span
            className={cn("pointer-events-auto cursor-text rounded-sm font-medium", tokenClass(token))}
            onMouseDown={(e) => {
              e.preventDefault();
              focusAt(token.end, token.end);
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              focusAt(token.start, token.end);
            }}
          >
            {token.raw}
          </span>
        </TooltipTrigger>
        <TooltipContent className="block">
          {token.kind === "env" && token.valid ? (
            <>
              <span className="block opacity-75">Active environment value</span>
              <span className="block font-mono break-all">{token.description}</span>
            </>
          ) : (
            token.description
          )}
        </TooltipContent>
      </Tooltip>,
    );
    cursor = token.end;
  }
  parts.push(value.slice(cursor));

  return (
    <div
      className={cn(
        "relative h-56 rounded-lg border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/20",
        className,
      )}
    >
      <textarea
        ref={textarea}
        value={value}
        placeholder={placeholder}
        aria-label="Message body"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => {
          if (overlay.current) overlay.current.scrollTop = e.currentTarget.scrollTop;
        }}
        className={cn(TEXT, "absolute inset-0 resize-none overflow-y-auto bg-transparent text-transparent caret-foreground outline-none placeholder:text-muted-foreground")}
      />
      <div ref={overlay} aria-hidden className={cn(TEXT, "pointer-events-none absolute inset-0 overflow-hidden")}>
        {parts}
        {"\n"}
      </div>
    </div>
  );
}
