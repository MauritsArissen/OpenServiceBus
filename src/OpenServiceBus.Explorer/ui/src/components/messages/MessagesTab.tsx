import {
  ArchiveXIcon, CheckIcon, ClockIcon, EllipsisVerticalIcon, RotateCcwIcon, SendIcon, Trash2Icon, UndoIcon, type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ResizeHandle, useStoredWidth } from "@/components/layout/ResizeHandle";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { explorerApi, type BulkAction, type BulkResult, type MessageDto } from "@/lib/api";
import { downloadJson } from "@/lib/download";
import { type Selected } from "@/lib/format";
import { cn } from "@/lib/utils";
import { msgKey, useStore } from "@/store";
import { MessageInspector } from "./MessageInspector";
import { MessageTable, type MessageRow } from "./MessageTable";
import { useMessageActions } from "./useMessageActions";

const exportShape = (m: MessageDto) => ({
  sequenceNumber: m.sequenceNumber,
  messageId: m.messageId,
  correlationId: m.correlationId,
  subject: m.subject,
  contentType: m.contentType,
  enqueuedTime: m.enqueuedTime,
  expiresAt: m.expiresAt,
  timeToLive: m.timeToLive,
  deliveryCount: m.deliveryCount,
  deadLetterReason: m.deadLetterReason,
  deadLetterErrorDescription: m.deadLetterErrorDescription,
  deadLetterSource: m.deadLetterSource,
  applicationProperties: m.applicationProperties,
  body: m.body,
});

type BulkItem = { id: string; label: string; icon: LucideIcon; destructive?: boolean; disabled: boolean; run: () => void };

export function MessagesTab({ sel, target, isDlq = false }: { sel: Selected; target: string; isDlq?: boolean }) {
  const store = useStore();
  const actionsFor = useMessageActions(target, isDlq);
  const requiresSession = !isDlq && !!store.descriptorFor(sel)?.requiresSession;

  const [mode, setMode] = useState<"peek" | "lock">("peek");
  const [count, setCount] = useState("25");
  const [sessionId, setSessionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [inspectorWidth, setInspectorWidth] = useStoredWidth("osb-explorer-inspector-width", 460, 320);
  const anchor = useRef<string | null>(null);

  const n = Math.min(100, Math.max(1, parseInt(count, 10) || 1));
  const lockedMap = store.locked[target] ?? {};
  const cursor = store.peekCursor[target];
  const peeked = (store.peeked[target] ?? []).filter((m) => !lockedMap[msgKey(m)]);
  const rows: MessageRow[] = [
    ...Object.values(lockedMap).reverse().map((m) => ({ msg: m, locked: true, key: msgKey(m) })),
    ...peeked.map((m) => ({ msg: m, locked: false, key: msgKey(m) })),
  ];
  const open = rows.find((r) => r.key === openKey) ?? null;

  useEffect(() => {
    const available = new Set(rows.map((r) => r.key));
    setChecked((prev) => {
      const next = new Set([...prev].filter((k) => available.has(k)));
      return next.size === prev.size ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.locked[target], store.peeked[target]]);

  const selected = rows.filter((r) => checked.has(r.key));
  const allChecked = rows.length > 0 && selected.length === rows.length;
  const lockTokens = selected.filter((r) => r.locked).map((r) => r.msg.lockToken!);
  const sequenceNumbers = selected.map((r) => r.msg.sequenceNumber).filter((s): s is number => s != null);
  const includesUnlocked = selected.some((r) => !r.locked);

  const toggle = (key: string, range: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      const keys = rows.map((r) => r.key);
      if (range && anchor.current != null && keys.includes(anchor.current)) {
        const [lo, hi] = [keys.indexOf(anchor.current), keys.indexOf(key)].sort((a, b) => a - b);
        for (let i = lo; i <= hi; i++) next.add(keys[i]);
      } else {
        if (!next.delete(key)) next.add(key);
        anchor.current = key;
      }
      return next;
    });

  const toggleAll = () => {
    anchor.current = null;
    setChecked(allChecked ? new Set() : new Set(rows.map((r) => r.key)));
  };

  const peek = async (from: number, append: boolean) => {
    const r = await explorerApi.peek(store.conn, target, n, from);
    store.setPeekedFor(target, r.messages, { append });
    if (r.count > 0) {
      store.setPeekCursor(target, Math.max(...r.messages.map((m) => m.sequenceNumber ?? 0)) + 1);
    } else if (append) {
      toast.info(`No more messages from sequence ${from}`);
    } else {
      store.setPeekCursor(target, null);
      toast.info("No messages to peek");
    }
  };

  const lock = async () => {
    if (requiresSession && sessionId.trim() === "") {
      toast.error("Enter a session ID. This entity requires sessions.");
      return;
    }
    let got = 0;
    try {
      for (; got < n; got++) {
        const r = await explorerApi.receive(store.conn, target, requiresSession ? sessionId.trim() : null);
        if (!("lockToken" in r) || !r.received) break;
        store.trackLocked(target, r);
      }
    } finally {
      if (got > 0) void store.refresh();
    }
    if (got === 0) toast.info("No messages available to lock");
    else toast.success(`Locked ${got} message${got === 1 ? "" : "s"}`);
  };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(`${mode === "peek" ? "Peek" : "Receive"} failed: ` + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const applyBulkResult = (r: BulkResult, label: string) => {
    const gone = new Set(r.results.filter((x) => x.ok || x.lockLost).map((x) => x.lockToken));
    store.untrackMany(target, Object.keys(lockedMap).filter((k) => gone.has(lockedMap[k].lockToken ?? "")));
    if (r.failed === 0) {
      toast.success(`${label}: ${r.succeeded} succeeded`);
    } else {
      const firstError = r.results.find((x) => !x.ok)?.error ?? "unknown error";
      toast.warning(`${label}: ${r.succeeded} succeeded, ${r.failed} failed (${firstError})`);
    }
    void store.refresh();
  };

  const bulk = async (action: BulkAction, label: string) => {
    setBusy(true);
    try {
      applyBulkResult(await explorerApi.bulk(store.conn, target, action, lockTokens), label);
    } catch (e) {
      toast.error(`${label} failed: ` + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const settleDisabled = busy || includesUnlocked;
  const bulkItems: BulkItem[] = isDlq
    ? [
        {
          id: "resend", label: "Resend", icon: SendIcon, disabled: busy || sequenceNumbers.length === 0,
          run: () => store.setDialog({ type: "resend", target, sequenceNumbers }),
        },
        { id: "requeue", label: "Requeue", icon: RotateCcwIcon, disabled: settleDisabled, run: () => void bulk("requeue", "Requeue") },
        {
          id: "delete", label: "Delete", icon: Trash2Icon, destructive: true, disabled: settleDisabled,
          run: () =>
            store.setDialog({
              type: "confirm",
              title: `Delete ${lockTokens.length} dead-lettered message${lockTokens.length === 1 ? "" : "s"}?`,
              description: "The messages are completed off the dead-letter queue and permanently removed.",
              destructive: true,
              confirmLabel: "Delete",
              action: () => bulk("complete", "Delete"),
            }),
        },
      ]
    : [
        { id: "complete", label: "Complete", icon: CheckIcon, disabled: settleDisabled, run: () => void bulk("complete", "Complete") },
        { id: "abandon", label: "Abandon", icon: UndoIcon, disabled: settleDisabled, run: () => void bulk("abandon", "Abandon") },
        { id: "defer", label: "Defer", icon: ClockIcon, disabled: settleDisabled, run: () => void bulk("defer", "Defer") },
        {
          id: "deadletter", label: "Dead-letter", icon: ArchiveXIcon, destructive: true, disabled: settleDisabled,
          run: () => store.setDialog({ type: "deadletter", target, lockTokens }),
        },
      ];

  const exportMessages = () => {
    const items = (selected.length > 0 ? selected : rows).map((r) => exportShape(r.msg));
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const name = `${target.replace(/[^a-zA-Z0-9._-]+/g, "_")}-messages-${stamp}.json`;
    downloadJson(items, name);
    toast.success(`Exported ${items.length} message${items.length === 1 ? "" : "s"} to ${name}`);
  };

  const clearPeeked = () => {
    store.setPeekedFor(target, []);
    store.setPeekCursor(target, null);
  };

  return (
    <div className="flex h-full min-h-0">
      <div className={cn("flex min-w-0 flex-1 flex-col", open && "max-lg:hidden")}>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            value={mode}
            onValueChange={(v) => v && setMode(v as "peek" | "lock")}
            aria-label="Receive mode"
          >
            <ToggleGroupItem value="peek" className="font-normal data-[state=on]:bg-selection data-[state=on]:font-medium">Peek</ToggleGroupItem>
            <ToggleGroupItem value="lock" className="font-normal data-[state=on]:bg-selection data-[state=on]:font-medium">Peek &amp; lock</ToggleGroupItem>
          </ToggleGroup>
          <label className="flex items-center gap-2">
            <span className="text-muted-foreground">Count</span>
            <Input type="number" min={1} max={100} value={count} onChange={(e) => setCount(e.target.value)} className="w-16 tabular-nums" />
          </label>
          {requiresSession && mode === "lock" && (
            <Input
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
              placeholder="Session ID (required)"
              aria-label="Session ID"
              className="w-48"
            />
          )}
          <Button onClick={() => void run(mode === "peek" ? () => peek(0, false) : lock)} disabled={busy}>
            {mode === "peek" ? `Peek ${n}` : `Lock ${n}`}
          </Button>
          {mode === "peek" && cursor != null && (
            <Button variant="outline" onClick={() => void run(() => peek(cursor, true))} disabled={busy}>
              Peek next {n}
            </Button>
          )}
          <p className="text-xs text-muted-foreground max-md:basis-full">
            {mode === "peek"
              ? cursor != null
                ? `Continues from sequence ${cursor}`
                : "Reads without locking"
              : "Locks messages so you can settle them"}
          </p>
        </div>

        {rows.length === 0 ? (
          <div className="px-4 py-10">
            <p className="font-medium">No messages loaded</p>
            <p className="mt-1 max-w-prose text-muted-foreground">
              Peek to look at messages without affecting other receivers. Use peek &amp; lock to{" "}
              {isDlq ? "requeue or delete them" : "complete, abandon, defer or dead-letter them"}.
            </p>
          </div>
        ) : (
          <>
            <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-1 border-b bg-sidebar py-1 pr-2 pl-4">
              <span className="mr-2 text-xs text-muted-foreground tabular-nums">
                {selected.length > 0 ? `${selected.length} of ${rows.length} selected` : `${rows.length} message${rows.length === 1 ? "" : "s"}`}
              </span>
              {selected.length > 0 && (
                <>
                  <div className="hidden items-center sm:flex">
                    {bulkItems.map((b) => (
                      <Button key={b.id} variant="ghost" size="sm" disabled={b.disabled} onClick={b.run} className={cn(b.destructive && "text-destructive hover:text-destructive")}>
                        <b.icon /> {b.label}
                      </Button>
                    ))}
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="sm:hidden" disabled={busy}>
                        Actions <EllipsisVerticalIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-44">
                      {bulkItems.map((b) => (
                        <DropdownMenuItem key={b.id} variant={b.destructive ? "destructive" : "default"} disabled={b.disabled} onClick={b.run}>
                          <b.icon /> {b.label} {selected.length}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
              <div className="ml-auto flex">
                {peeked.length > 0 && (
                  <Button variant="ghost" size="sm" onClick={clearPeeked} disabled={busy} title="Clear peeked messages and restart from the head">
                    Clear
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={exportMessages} disabled={busy}>
                  {selected.length > 0 ? `Export ${selected.length}` : "Export all"}
                </Button>
              </div>
              {includesUnlocked && (
                <p className="basis-full text-xs text-muted-foreground">
                  The selection includes peeked messages, which hold no lock. Use peek &amp; lock to settle them.
                </p>
              )}
            </div>
            <MessageTable
              rows={rows}
              isDlq={isDlq}
              compact={open !== null}
              checked={checked}
              allChecked={allChecked}
              openKey={openKey}
              onOpen={setOpenKey}
              onToggle={toggle}
              onToggleAll={toggleAll}
              actionsFor={actionsFor}
            />
          </>
        )}
      </div>
      {open && (
        <aside
          aria-label="Message details"
          style={{ "--inspector-width": `${inspectorWidth}px` } as React.CSSProperties}
          className="relative flex min-w-0 flex-1 flex-col lg:w-(--inspector-width) lg:flex-none lg:border-l"
        >
          <ResizeHandle side="left" width={inspectorWidth} onResize={setInspectorWidth} label="Resize message details" className="hidden lg:block" />
          <MessageInspector
            key={open.key}
            msg={open.msg}
            locked={open.locked}
            actions={actionsFor(open.msg, open.locked)}
            onClose={() => setOpenKey(null)}
          />
        </aside>
      )}
    </div>
  );
}
