import { useEffect, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

function secondsToNextReset(intervalSeconds: number): number {
  const now = Math.floor(Date.now() / 1000);
  return Math.max(0, Math.ceil((now + 1) / intervalSeconds) * intervalSeconds - now);
}

export function ResetCountdown({ intervalSeconds }: { intervalSeconds: number }) {
  const [remaining, setRemaining] = useState(() => secondsToNextReset(intervalSeconds));
  useEffect(() => {
    const id = window.setInterval(() => setRemaining(secondsToNextReset(intervalSeconds)), 1000);
    return () => window.clearInterval(id);
  }, [intervalSeconds]);

  const mm = String(Math.floor(remaining / 60)).padStart(2, "0");
  const ss = String(remaining % 60).padStart(2, "0");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("px-2 text-xs whitespace-nowrap text-muted-foreground", remaining <= 60 && "text-warning")}>
          <span className="hidden sm:inline">Demo resets in </span>
          <span className="tabular-nums">{mm}:{ss}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>Resets every {Math.round(intervalSeconds / 60)} min and restores the sample data</TooltipContent>
    </Tooltip>
  );
}
