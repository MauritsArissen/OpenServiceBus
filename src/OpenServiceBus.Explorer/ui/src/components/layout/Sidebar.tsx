import { ChevronRightIcon, EllipsisVerticalIcon, EraserIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { KIND_ICON } from "@/components/common/kind";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { explorerApi, type QueueInfo } from "@/lib/api";
import { DLQ_SUFFIX, entityAddress, type Selected } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";
import { ResizeHandle, useStoredWidth } from "./ResizeHandle";
import { VIEWS } from "./Topbar";

export function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useStore();
  const [width, setWidth] = useStoredWidth("osb-explorer-sidebar-width", 300, 240);

  return (
    <>
      {open && (
        <button
          aria-label="Close navigation"
          className="absolute inset-0 z-30 bg-black/45 md:hidden"
          onClick={onClose}
        />
      )}
      <aside
        style={{ "--sidebar-width": `${width}px` } as React.CSSProperties}
        className={cn(
          "absolute inset-y-0 left-0 z-40 flex w-[min(20rem,88vw)] flex-col border-r bg-sidebar text-sidebar-foreground transition-transform duration-200",
          "md:relative md:z-auto md:w-(--sidebar-width) md:shrink-0 md:translate-x-0 md:transition-none",
          open ? "visible translate-x-0" : "invisible -translate-x-full md:visible",
          store.view !== "entity" && "md:hidden",
        )}
      >
        <nav className="border-b p-2 md:hidden" aria-label="Main">
          <div className="mb-1 flex items-center justify-between pl-2">
            <span className="font-semibold">OpenServiceBus</span>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close navigation">
              <XIcon />
            </Button>
          </div>
          {VIEWS.map((v) => (
            <button
              key={v.id}
              aria-current={store.view === v.id ? "page" : undefined}
              className={cn("block h-9 w-full rounded-md px-2 text-left", store.view === v.id && "bg-selection font-medium")}
              onClick={() => {
                if (v.id === "entity") store.select(null);
                else store.setView(v.id);
                onClose();
              }}
            >
              {v.label}
            </button>
          ))}
        </nav>
        <EntityTree onNavigate={onClose} />
        <ResizeHandle side="right" width={width} onResize={setWidth} label="Resize entity list" className="hidden md:block" />
      </aside>
    </>
  );
}

function EntityTree({ onNavigate }: { onNavigate: () => void }) {
  const store = useStore();
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const f = filter.trim().toLowerCase();
  const matches = (name: string) => !f || name.toLowerCase().includes(f);
  const byName = (a: QueueInfo, b: QueueInfo) => a.name.localeCompare(b.name);
  const subsOf = (topic: string) => store.subsByTopic[topic] ?? [];

  const queues = store.queues.filter((q) => matches(q.name)).sort(byName);
  const topics = store.topics.filter((t) => matches(t.name) || subsOf(t.name).some((s) => matches(s.name))).sort(byName);

  const select = (sel: Selected) => {
    store.select(sel);
    onNavigate();
  };

  const toggle = (topic: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(topic)) next.add(topic);
      return next;
    });

  const purgeAll = () =>
    store.setDialog({
      type: "confirm",
      title: "Purge all messages?",
      description:
        "Every message on every queue, subscription and dead-letter queue is removed. Entities and live consumers are untouched.",
      destructive: true,
      confirmLabel: "Purge all",
      action: async () => {
        const r = await explorerApi.purge(store.conn, store.mgmt, {});
        toast.success(`Purged ${r.purged} message(s) across ${r.entities ?? 0} entities`);
        await store.refresh();
      },
    });

  return (
    <>
      <div className="flex items-center gap-1 p-2">
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter entities"
            aria-label="Filter entities"
            className="bg-background pl-7"
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" aria-label="Create entity" title="Create entity">
              <PlusIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onClick={() => store.setDialog({ type: "createQueue" })}>
              <KIND_ICON.queue /> New queue
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => store.setDialog({ type: "createTopic" })}>
              <KIND_ICON.topic /> New topic
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                if (store.topics.length === 0) toast.error("Create a topic first.");
                else store.setDialog({ type: "createSubscription" });
              }}
            >
              <KIND_ICON.subscription /> New subscription
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Namespace actions" title="Namespace actions">
              <EllipsisVerticalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            <DropdownMenuItem variant="destructive" disabled={!store.purgeCapable} onClick={purgeAll}>
              <EraserIcon /> Purge all messages
            </DropdownMenuItem>
            {!store.purgeCapable && (
              <p className="px-2 py-1 text-xs text-muted-foreground">
                Purge is specific to OpenServiceBus and unavailable on this connection.
              </p>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex h-6 shrink-0 items-center border-y bg-sidebar pr-3 pl-3 text-xs text-muted-foreground">
        <span className="flex-1">Name</span>
        <span className="w-12 text-right">Active</span>
        <span className="w-11 text-right" title="Dead-lettered messages">DLQ</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <Section label="Queues" count={queues.length} empty={f ? "No matching queues" : store.status === "err" ? "Not connected" : "No queues yet"}>
          {queues.map((q) => (
            <EntityRow key={q.name} sel={{ kind: "queue", name: q.name }} label={q.name} info={q} onSelect={select} />
          ))}
        </Section>
        <Section label="Topics" count={topics.length} empty={f ? "No matching topics" : store.status === "err" ? "Not connected" : "No topics yet"}>
          {topics.map((t) => {
            const subs = subsOf(t.name).filter((s) => matches(s.name) || matches(t.name)).sort(byName);
            const expanded = !!f || !collapsed.has(t.name);
            return (
              <div key={t.name}>
                <EntityRow
                  sel={{ kind: "topic", name: t.name }}
                  label={t.name}
                  info={t}
                  subscriptions={subsOf(t.name)}
                  expanded={expanded}
                  onToggle={() => toggle(t.name)}
                  onSelect={select}
                />
                {expanded &&
                  subs.map((s) => (
                    <EntityRow
                      key={s.name}
                      sel={{ kind: "subscription", name: t.name, sub: s.name }}
                      label={s.name}
                      info={s}
                      onSelect={select}
                    />
                  ))}
              </div>
            );
          })}
        </Section>
      </div>
    </>
  );
}

function Section({
  label, count, empty, children,
}: {
  label: string;
  count: number;
  empty: string;
  children: React.ReactNode;
}) {
  return (
    <section>
      <h2 className="px-3 pt-3 pb-1 text-xs font-semibold">
        {label} <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      </h2>
      {count === 0 ? <p className="px-3 py-1 text-xs text-muted-foreground">{empty}</p> : children}
    </section>
  );
}

function EntityRow({
  sel, label, info, subscriptions, expanded, onToggle, onSelect,
}: {
  sel: Selected;
  label: string;
  info: QueueInfo;
  subscriptions?: QueueInfo[];
  expanded?: boolean;
  onToggle?: () => void;
  onSelect: (sel: Selected) => void;
}) {
  const store = useStore();
  const Icon = KIND_ICON[sel.kind];
  const active =
    store.selected?.kind === sel.kind && store.selected.name === sel.name && store.selected.sub === sel.sub;
  const address = entityAddress(sel);
  const held = store.lockedCount(address) + store.lockedCount(address + DLQ_SUFFIX);
  const sum = (pick: (q: QueueInfo) => number | undefined) =>
    subscriptions ? subscriptions.reduce((n, s) => n + (pick(s) ?? 0), 0) : pick(info);
  const activeCount = sum((q) => q.activeMessageCount);
  const deadCount = sum((q) => q.deadLetterMessageCount);
  const disabled = !!info.status && info.status !== "Active";

  return (
    <div
      className={cn(
        "group relative flex h-8 items-center pr-3 hover:bg-sidebar-accent md:h-7",
        sel.kind === "subscription" ? "pl-9" : "pl-1",
        active && "bg-selection hover:bg-selection",
      )}
    >
      {sel.kind === "topic" ? (
        <button
          className="grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onToggle}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${sel.name}`}
          aria-expanded={expanded}
        >
          <ChevronRightIcon className={cn("size-3.5", expanded && "rotate-90")} />
        </button>
      ) : (
        sel.kind === "queue" && <span className="w-5 shrink-0" />
      )}
      <button
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => onSelect(sel)}
        aria-current={active ? "true" : undefined}
        title={disabled ? `${label} (${info.status})` : label}
      >
        <Icon className={cn("size-3.5 shrink-0 text-muted-foreground", active && "text-primary")} />
        <span className={cn("min-w-0 flex-1 truncate", active && "font-medium", disabled && "text-muted-foreground line-through")}>
          {label}
        </span>
        {held > 0 && (
          <span className="shrink-0 text-xs text-warning tabular-nums" title={`${held} locked in this session`}>
            {held} locked
          </span>
        )}
      </button>
      {sel.kind === "topic" && (
        <Button
          variant="ghost"
          size="icon-xs"
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
          aria-label={`New subscription on ${sel.name}`}
          title="New subscription"
          onClick={() => store.setDialog({ type: "createSubscription", topic: sel.name })}
        >
          <PlusIcon />
        </Button>
      )}
      <Count value={activeCount} className="w-10" />
      <Count value={deadCount} className={cn("w-11", !!deadCount && "font-medium text-destructive")} />
    </div>
  );
}

function Count({ value, className }: { value?: number; className?: string }) {
  return (
    <span className={cn("shrink-0 text-right text-xs tabular-nums", !value && "text-muted-foreground/70", className)}>
      {value ?? "?"}
    </span>
  );
}
