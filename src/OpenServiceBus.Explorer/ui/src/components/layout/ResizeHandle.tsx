import { useCallback, useState } from "react";
import { cn } from "@/lib/utils";

export function useStoredWidth(key: string, initial: number, min: number) {
  const [width, setWidth] = useState(() => {
    const v = Number(localStorage.getItem(key));
    return Number.isFinite(v) && v >= min ? v : initial;
  });
  const update = useCallback(
    (next: number) => {
      const clamped = Math.round(Math.max(min, Math.min(next, window.innerWidth * 0.5)));
      setWidth(clamped);
      localStorage.setItem(key, String(clamped));
    },
    [key, min],
  );
  return [width, update] as const;
}

export function ResizeHandle({
  side, width, onResize, label, className,
}: {
  side: "left" | "right";
  width: number;
  onResize: (width: number) => void;
  label: string;
  className?: string;
}) {
  const sign = side === "right" ? 1 : -1;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => onResize(width + sign * (ev.clientX - startX));
        const stop = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", stop);
          el.removeEventListener("pointercancel", stop);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", stop);
        el.addEventListener("pointercancel", stop);
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        onResize(width + sign * (e.key === "ArrowRight" ? 16 : -16));
      }}
      className={cn(
        "absolute inset-y-0 z-10 w-1.5 cursor-col-resize touch-none outline-none transition-colors hover:bg-primary/40 focus-visible:bg-primary/60 active:bg-primary/60",
        side === "right" ? "-right-[3px]" : "-left-[3px]",
        className,
      )}
    />
  );
}
