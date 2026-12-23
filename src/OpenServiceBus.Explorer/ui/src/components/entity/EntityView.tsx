import { CheckIcon, EllipsisVerticalIcon, EraserIcon, Trash2Icon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { toast } from "sonner";
import { KIND_LABEL } from "@/components/common/kind";
import { MessagesTab } from "@/components/messages/MessagesTab";
import { SendTab } from "@/components/messages/SendTab";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { explorerApi, type QueueInfo } from "@/lib/api";
import { displayName, dlqAddress, entityAddress, formatSize, humanTime, transferDlqAddress, type Selected } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";
import { OverviewTab } from "./OverviewTab";
import { RulesTab } from "./RulesTab";

const ENTITY_STATUSES = [
  { value: "Active", label: "Active" },
  { value: "SendDisabled", label: "Send disabled" },
  { value: "ReceiveDisabled", label: "Receive disabled" },
  { value: "Disabled", label: "Disabled" },
];

type TabId = "overview" | "send" | "receive" | "deadletter" | "transferdlq" | "rules" | "metrics";

const TABS: Record<Selected["kind"], TabId[]> = {
  queue: ["overview", "send", "receive", "deadletter", "transferdlq", "metrics"],
  topic: ["overview", "send", "metrics"],
  subscription: ["overview", "receive", "deadletter", "transferdlq", "rules", "metrics"],
};

const TAB_LABEL: Record<TabId, string> = {
  overview: "Overview",
  send: "Send",
  receive: "Receive",
  deadletter: "Dead-letter",
  transferdlq: "Transfer DLQ",
  rules: "Rules",
  metrics: "Metrics",
};

const MetricsTab = lazy(() => import("./MetricsTab").then((m) => ({ default: m.MetricsTab })));

const PANE = "min-h-0 overflow-y-auto";

export function EntityView({ sel }: { sel: Selected }) {
  const store = useStore();
  const [wanted, setWanted] = useState<TabId>("overview");
  const tabs = TABS[sel.kind];
  const tab = tabs.includes(wanted) ? wanted : "overview";
  const d = store.descriptorFor(sel);
  const address = entityAddress(sel);

  const counts: Partial<Record<TabId, { value: number; className: string }>> = {
    receive: { value: store.lockedCount(address), className: "text-warning" },
    deadletter: { value: d?.deadLetterMessageCount ?? 0, className: "text-destructive" },
    transferdlq: { value: d?.transferDeadLetterMessageCount ?? 0, className: "text-destructive" },
  };

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col" key={address}>
      <EntityHeader sel={sel} info={d} />
      <Tabs value={tab} onValueChange={(v) => setWanted(v as TabId)} className="min-h-0 flex-1 gap-0">
        <div className="shrink-0 overflow-x-auto overflow-y-hidden border-b px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsList variant="line" className="gap-0 p-0 group-data-horizontal/tabs:h-9">
            {tabs.map((t) => {
              const count = counts[t];
              return (
                <TabsTrigger
                  key={t}
                  value={t}
                  className="h-9 flex-none px-2.5 font-normal after:bg-primary group-data-horizontal/tabs:after:inset-x-2.5 group-data-horizontal/tabs:after:bottom-0 data-active:font-medium"
                >
                  {TAB_LABEL[t]}
                  {!!count?.value && <span className={cn("text-xs tabular-nums", count.className)}>{count.value}</span>}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>
        <TabsContent value="overview" className={PANE}>
          <OverviewTab sel={sel} onGoto={(t) => setWanted(t as TabId)} />
        </TabsContent>
        {tabs.includes("send") && (
          <TabsContent value="send" forceMount className="min-h-0 data-[state=inactive]:hidden">
            <SendTab sel={sel} />
          </TabsContent>
        )}
        {tabs.includes("receive") && (
          <>
            <TabsContent value="receive" className="min-h-0">
              <MessagesTab key={address} sel={sel} target={address} />
            </TabsContent>
            <TabsContent value="deadletter" className="min-h-0">
              <MessagesTab key={dlqAddress(sel)} sel={sel} target={dlqAddress(sel)} isDlq />
            </TabsContent>
            <TabsContent value="transferdlq" className="min-h-0">
              <MessagesTab key={transferDlqAddress(sel)} sel={sel} target={transferDlqAddress(sel)} isDlq />
            </TabsContent>
          </>
        )}
        {tabs.includes("rules") && (
          <TabsContent value="rules" className={PANE}>
            <RulesTab topic={sel.name} sub={sel.sub!} />
          </TabsContent>
        )}
        <TabsContent value="metrics" className={PANE}>
          <Suspense fallback={<p className="p-4 text-muted-foreground">Loading charts</p>}>
            <MetricsTab sel={sel} />
          </Suspense>
        </TabsContent>
      </Tabs>
    </main>
  );
}

function EntityHeader({ sel, info: d }: { sel: Selected; info: QueueInfo | undefined }) {
  const store = useStore();
  const address = entityAddress(sel);
  const label = sel.kind === "subscription" ? `${sel.name}/${sel.sub}` : sel.name;
  const status = d?.status ?? "Active";
  const subs = sel.kind === "topic" ? (store.subsByTopic[sel.name] ?? []) : [];
  const deadLettered =
    sel.kind === "topic" ? subs.reduce((n, s) => n + (s.deadLetterMessageCount ?? 0), 0) : d?.deadLetterMessageCount;

  const setStatus = async (next: string) => {
    try {
      await explorerApi.setStatus(store.conn, sel.kind, sel.name, sel.sub ?? null, next);
      toast.success(`${label} is now ${ENTITY_STATUSES.find((s) => s.value === next)?.label.toLowerCase()}`);
      await store.refresh();
    } catch (e) {
      toast.error("Status change failed: " + (e as Error).message);
    }
  };

  const remove = () => {
    const detail = {
      queue: "The queue, its dead-letter queue and all messages are removed.",
      topic: "The topic and all its subscriptions are removed.",
      subscription: "The subscription and its messages are removed.",
    }[sel.kind];
    store.setDialog({
      type: "confirm",
      title: `Delete ${sel.kind} '${label}'?`,
      description: detail,
      destructive: true,
      confirmLabel: "Delete",
      action: async () => {
        if (sel.kind === "queue") await explorerApi.deleteQueue(store.conn, sel.name);
        else if (sel.kind === "topic") await explorerApi.deleteTopic(store.conn, sel.name);
        else await explorerApi.deleteSubscription(store.conn, sel.name, sel.sub!);
        store.clearEntityLocal(address);
        for (const s of subs) store.clearEntityLocal(`${sel.name}/Subscriptions/${s.name}`);
        store.select(null);
        toast.success(`Deleted ${sel.kind} '${label}'`);
        await store.refresh();
      },
    });
  };

  const purge = () =>
    store.setDialog({
      type: "confirm",
      title: `Purge '${label}'?`,
      description:
        sel.kind === "topic"
          ? "Every message on every subscription of this topic, including their dead-letter queues, is removed. The topology stays."
          : "Every message (active, scheduled, deferred, locked and dead-lettered) is removed. The entity itself stays.",
      destructive: true,
      confirmLabel: "Purge",
      action: async () => {
        const target =
          sel.kind === "queue" ? { queue: sel.name }
          : sel.kind === "topic" ? { topic: sel.name }
          : { topic: sel.name, subscription: sel.sub! };
        const r = await explorerApi.purge(store.conn, store.mgmt, target);
        store.clearEntityLocal(address);
        for (const s of subs) store.clearEntityLocal(`${sel.name}/Subscriptions/${s.name}`);
        toast.success(`Purged ${r.purged} message(s) from '${label}'`);
        await store.refresh();
      },
    });

  const purgeHint = store.purgeCapable
    ? "Remove every message but keep the entity"
    : "Purge is specific to OpenServiceBus and unavailable on this connection";

  const traits = [
    KIND_LABEL[sel.kind],
    d?.requiresSession && "sessions",
    d?.requiresDuplicateDetection && "duplicate detection",
    d?.deadLetteringOnMessageExpiration && "dead-letters expired messages",
    d?.autoDeleteOnIdle && `auto-deletes after ${humanTime(d.autoDeleteOnIdle)} idle`,
    d?.forwardTo && `forwards to ${d.forwardTo}`,
    d?.forwardDeadLetteredMessagesTo && `forwards dead letters to ${d.forwardDeadLetteredMessagesTo}`,
  ].filter(Boolean);

  const ttl = d?.defaultMessageTimeToLive ? humanTime(d.defaultMessageTimeToLive) : "Unlimited";

  return (
    <header className="shrink-0 px-4 pt-3 pb-2">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base leading-6 font-semibold" title={displayName(sel)}>{displayName(sel)}</h1>
          <p className="text-xs text-muted-foreground">
            {d ? traits.join(", ") : "Loading"}
            {status !== "Active" && (
              <span className="text-warning">, {ENTITY_STATUSES.find((s) => s.value === status)?.label.toLowerCase() ?? status}</span>
            )}
          </p>
        </div>
        <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
          <Select value={status} onValueChange={(v) => void setStatus(v)}>
            <SelectTrigger className="w-36" aria-label="Entity status"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ENTITY_STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <span title={purgeHint}>
            <Button variant="outline" onClick={purge} disabled={!store.purgeCapable}>Purge</Button>
          </span>
          <Button variant="outline" className="text-destructive hover:text-destructive" onClick={remove}>Delete</Button>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="sm:hidden" aria-label="Entity actions"><EllipsisVerticalIcon /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuLabel>Status</DropdownMenuLabel>
            {ENTITY_STATUSES.map((s) => (
              <DropdownMenuItem key={s.value} onClick={() => void setStatus(s.value)}>
                <CheckIcon className={cn(status !== s.value && "invisible")} /> {s.label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={!store.purgeCapable} onClick={purge}><EraserIcon /> Purge</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onClick={remove}><Trash2Icon /> Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <dl className="mt-2.5 flex flex-wrap gap-x-7 gap-y-1.5">
        {sel.kind === "topic" ? (
          <Fact label="Subscriptions" value={subs.length} />
        ) : (
          <Fact label="Active" value={d?.activeMessageCount ?? "?"} />
        )}
        <Fact label="Dead-lettered" value={deadLettered ?? "?"} valueClassName={cn(!!deadLettered && "text-destructive")} />
        {sel.kind !== "topic" && (
          <>
            <Fact label="Lock duration" value={humanTime(d?.lockDuration)} className="max-sm:hidden" />
            <Fact label="Max delivery" value={d?.maxDeliveryCount ?? "?"} className="max-sm:hidden" />
            {d?.sizeInBytes != null && (
              <Fact label="Size" value={`${formatSize(d.sizeInBytes)} of ${d.maxSizeInMegabytes ?? "?"} MB`} className="max-sm:hidden" />
            )}
          </>
        )}
        <Fact label="Default TTL" value={ttl} className="max-sm:hidden" />
      </dl>
    </header>
  );
}

function Fact({ label, value, className, valueClassName }: {
  label: string; value: React.ReactNode; className?: string; valueClassName?: string;
}) {
  return (
    <div className={cn("flex items-baseline gap-1.5", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-medium tabular-nums", valueClassName)}>{value}</dd>
    </div>
  );
}
