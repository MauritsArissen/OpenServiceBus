import { ChevronDownIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";

const INTERVALS = [0, 1, 3, 5, 15, 30, 60];
const LS_REFRESH = "osb-explorer-refresh-interval";

export function RefreshControl() {
  const { refresh, status, loading } = useStore();
  const latest = useRef({ refresh, status });
  useEffect(() => {
    latest.current = { refresh, status };
  });

  const [seconds, setSeconds] = useState(() => {
    const v = Number(localStorage.getItem(LS_REFRESH));
    return INTERVALS.includes(v) ? v : 0;
  });

  useEffect(() => {
    localStorage.setItem(LS_REFRESH, String(seconds));
    if (!seconds) return;
    let inFlight = false;
    const id = window.setInterval(async () => {
      if (inFlight || latest.current.status !== "ok") return;
      inFlight = true;
      try {
        await latest.current.refresh();
      } finally {
        inFlight = false;
      }
    }, seconds * 1000);
    return () => window.clearInterval(id);
  }, [seconds]);

  return (
    <div className="flex items-center">
      <Button variant="ghost" size="icon" onClick={() => void refresh()} aria-label="Refresh entities" title="Refresh entities">
        <RefreshCwIcon className={cn(loading && !seconds && "animate-spin")} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="gap-1 px-1.5 text-muted-foreground" aria-label="Auto-refresh interval" title="Auto-refresh the entity counts">
            <span className="hidden sm:inline">{seconds ? `Every ${seconds} s` : "Manual"}</span>
            <ChevronDownIcon className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-40">
          <DropdownMenuLabel>Auto-refresh</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(seconds)} onValueChange={(v) => setSeconds(Number(v))}>
            {INTERVALS.map((s) => (
              <DropdownMenuRadioItem key={s} value={String(s)}>
                {s === 0 ? "Off" : s === 1 ? "Every second" : `Every ${s} seconds`}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
