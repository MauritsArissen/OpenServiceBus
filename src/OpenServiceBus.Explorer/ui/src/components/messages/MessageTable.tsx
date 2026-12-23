import { EllipsisVerticalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type MessageDto } from "@/lib/api";
import { formatCountdown, formatTime } from "@/lib/format";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import type { MessageAction } from "./useMessageActions";

export type MessageRow = { msg: MessageDto; locked: boolean; key: string };

const HEAD = "sticky top-0 z-10 h-8 bg-background px-2 text-left text-xs font-medium whitespace-nowrap text-muted-foreground shadow-[inset_0_-1px_0_var(--border)]";
const CELL = "h-8 px-2 whitespace-nowrap";

export function MessageTable({
  rows, isDlq, compact, checked, allChecked, openKey, onOpen, onToggle, onToggleAll, actionsFor,
}: {
  rows: MessageRow[];
  isDlq: boolean;
  compact: boolean;
  checked: Set<string>;
  allChecked: boolean;
  openKey: string | null;
  onOpen: (key: string | null) => void;
  onToggle: (key: string, range: boolean) => void;
  onToggleAll: () => void;
  actionsFor: (msg: MessageDto, locked: boolean) => MessageAction[];
}) {
  const now = useNow(rows.some((r) => r.locked));
  const wide = cn("hidden", !compact && "xl:table-cell");
  const medium = cn("hidden md:table-cell", compact && "md:max-xl:hidden");

  const moveFocus = (e: React.KeyboardEvent<HTMLTableRowElement>, key: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (e.key === " ") onToggle(key, e.shiftKey);
      else onOpen(key);
      return;
    }
    if (e.key === "Escape") return onOpen(null);
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const next = e.key === "ArrowDown" ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling;
    if (!(next instanceof HTMLElement)) return;
    e.preventDefault();
    next.focus();
    if (openKey !== null && next.dataset.key) onOpen(next.dataset.key);
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-separate border-spacing-0">
        <thead>
          <tr>
            <th className={cn(HEAD, "w-10 pl-4")}>
              <Checkbox
                checked={allChecked ? true : checked.size > 0 ? "indeterminate" : false}
                onCheckedChange={onToggleAll}
                aria-label="Select all messages"
              />
            </th>
            <th className={cn(HEAD, "text-right")}>Seq</th>
            <th className={HEAD}>Message ID</th>
            <th className={cn(HEAD, "hidden sm:table-cell")}>{isDlq ? "Reason" : "Subject"}</th>
            <th className={cn(HEAD, medium)}>Enqueued</th>
            <th className={cn(HEAD, "text-right", medium)} title="Delivery count">Deliveries</th>
            <th className={HEAD}>Lock</th>
            <th className={cn(HEAD, "w-full", wide)}>Body</th>
            <th className={cn(HEAD, "w-9")}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ msg, locked, key }) => {
            const actions = actionsFor(msg, locked);
            const isOpen = key === openKey;
            const left = locked ? formatCountdown(msg.lockedUntil, now) : "";
            return (
              <tr
                key={key}
                data-key={key}
                tabIndex={0}
                aria-selected={isOpen}
                onClick={() => onOpen(isOpen ? null : key)}
                onKeyDown={(e) => moveFocus(e, key)}
                className={cn(
                  "group cursor-pointer outline-none [&>td]:border-b [&>td]:border-border/60 hover:bg-muted focus-visible:shadow-[inset_2px_0_0_var(--primary)]",
                  checked.has(key) && "bg-muted",
                  isOpen && "bg-selection hover:bg-selection",
                )}
              >
                <td className={cn(CELL, "pl-4")} onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={checked.has(key)}
                    onMouseDown={(e) => e.shiftKey && e.preventDefault()}
                    onClick={(e) => {
                      e.preventDefault();
                      onToggle(key, e.shiftKey);
                    }}
                    aria-label={`Select message ${msg.messageId ?? msg.sequenceNumber}`}
                  />
                </td>
                <td className={cn(CELL, "text-right text-muted-foreground tabular-nums")}>{msg.sequenceNumber ?? ""}</td>
                <td className={cn(CELL, "max-w-36 truncate font-mono text-xs md:max-w-56")} title={msg.messageId ?? undefined}>
                  {msg.messageId ?? <span className="text-muted-foreground">(none)</span>}
                </td>
                <td className={cn(CELL, "hidden max-w-44 truncate sm:table-cell")}>{isDlq ? msg.deadLetterReason : msg.subject}</td>
                <td className={cn(CELL, "text-muted-foreground tabular-nums", medium)} title={msg.enqueuedTime ? new Date(msg.enqueuedTime).toLocaleString() : undefined}>
                  {formatTime(msg.enqueuedTime)}
                </td>
                <td className={cn(CELL, "text-right tabular-nums", medium, (msg.deliveryCount ?? 0) > 1 && "font-medium text-warning")}>
                  {msg.deliveryCount ?? ""}
                </td>
                <td className={cn(CELL, "text-xs tabular-nums", locked ? "text-warning" : "text-muted-foreground")}>
                  {locked ? (left === "expired" ? "Expired" : left || "Locked") : "None"}
                </td>
                <td className={cn(CELL, "max-w-0 truncate font-mono text-xs text-muted-foreground", wide)}>
                  {(msg.body ?? "").slice(0, 300).replace(/\s+/g, " ")}
                </td>
                <td className={cn(CELL, "px-1")} onClick={(e) => e.stopPropagation()}>
                  {actions.length > 0 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-xs" aria-label="Message actions" className="text-muted-foreground">
                          <EllipsisVerticalIcon />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        {actions.map((a) => (
                          <DropdownMenuItem key={a.id} variant={a.destructive ? "destructive" : "default"} onClick={a.run}>
                            <a.icon /> {a.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
