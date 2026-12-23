import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatSize, humanTime, type Selected } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";

type Row = [string, React.ReactNode];

export function OverviewTab({ sel, onGoto }: { sel: Selected; onGoto: (tab: string) => void }) {
  const store = useStore();
  const d = store.descriptorFor(sel);
  const subs = sel.kind === "topic" ? (store.subsByTopic[sel.name] ?? []) : [];
  const ttl = d?.defaultMessageTimeToLive ? humanTime(d.defaultMessageTimeToLive) : "Unlimited";
  const yesNo = (v?: boolean) => (v ? "Yes" : "No");
  const dedup = d?.requiresDuplicateDetection
    ? `Yes, ${humanTime(d.duplicateDetectionHistoryTimeWindow)} window`
    : "No";
  const idle = d?.autoDeleteOnIdle ? `After ${humanTime(d.autoDeleteOnIdle)}` : "Never";

  const groups: { title: string; rows: Row[] }[] =
    sel.kind === "topic"
      ? [
          { title: "General", rows: [["Name", sel.name], ["Subscriptions", subs.length], ["Status", d?.status ?? "Active"]] },
          { title: "Lifetime", rows: [["Default TTL", ttl], ["Auto-delete when idle", idle], ["Duplicate detection", dedup]] },
        ]
      : [
          {
            title: "General",
            rows: [
              ["Name", sel.sub ?? sel.name],
              ...(sel.kind === "subscription" ? [["Topic", sel.name] as Row] : []),
              ["Active messages", d?.activeMessageCount ?? "?"],
              ["Dead-lettered", d?.deadLetterMessageCount ?? "?"],
              ...(d?.sizeInBytes != null ? [["Size", `${formatSize(d.sizeInBytes)} of ${d.maxSizeInMegabytes ?? "?"} MB`] as Row] : []),
              ["Status", d?.status ?? "Active"],
              ...(d?.backingQueueName ? [["Backing queue", d.backingQueueName] as Row] : []),
            ],
          },
          {
            title: "Delivery",
            rows: [
              ["Lock duration", humanTime(d?.lockDuration)],
              ["Max delivery count", d?.maxDeliveryCount ?? "?"],
              ["Sessions required", yesNo(d?.requiresSession)],
              ...(sel.kind === "queue" ? [["Duplicate detection", dedup] as Row] : []),
            ],
          },
          {
            title: "Lifetime",
            rows: [
              ["Default TTL", ttl],
              ["Dead-letter on expiry", yesNo(d?.deadLetteringOnMessageExpiration)],
              ["Auto-delete when idle", idle],
            ],
          },
          {
            title: "Forwarding",
            rows: [
              ["Messages to", d?.forwardTo || "Not forwarded"],
              ["Dead letters to", d?.forwardDeadLetteredMessagesTo || "Own dead-letter queue"],
            ],
          },
        ];

  return (
    <div className="space-y-6 p-4">
      <div className="flex flex-wrap gap-2">
        {sel.kind !== "subscription" && <Button onClick={() => onGoto("send")}>Send message</Button>}
        {sel.kind !== "topic" && (
          <Button variant={sel.kind === "subscription" ? "default" : "outline"} onClick={() => onGoto("receive")}>
            Receive messages
          </Button>
        )}
        {sel.kind === "subscription" && <Button variant="outline" onClick={() => onGoto("rules")}>Manage rules</Button>}
        {sel.kind === "topic" && (
          <Button variant="outline" onClick={() => store.setDialog({ type: "createSubscription", topic: sel.name })}>
            New subscription
          </Button>
        )}
      </div>

      <div className="grid max-w-5xl gap-x-12 gap-y-6 lg:grid-cols-2">
        {groups.map((g) => (
          <section key={g.title}>
            <h2 className="mb-1 font-semibold">{g.title}</h2>
            <dl>
              {g.rows.map(([k, v]) => (
                <div key={k} className="flex gap-4 border-t py-1.5">
                  <dt className="w-44 shrink-0 text-muted-foreground">{k}</dt>
                  <dd className="min-w-0 break-words tabular-nums">{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>

      {sel.kind === "topic" && subs.length > 0 && (
        <section className="max-w-5xl">
          <h2 className="mb-1 font-semibold">Subscriptions</h2>
          <Table>
            <TableHeader>
              <TableRow className="border-t hover:bg-transparent">
                <TableHead className="h-8 pl-0 text-xs text-muted-foreground">Name</TableHead>
                <TableHead className="h-8 text-right text-xs text-muted-foreground">Active</TableHead>
                <TableHead className="h-8 text-right text-xs text-muted-foreground">Dead-lettered</TableHead>
                <TableHead className="h-8 pl-8 text-xs text-muted-foreground">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {subs.map((s) => (
                <TableRow
                  key={s.name}
                  className="cursor-pointer"
                  onClick={() => store.select({ kind: "subscription", name: sel.name, sub: s.name })}
                >
                  <TableCell className="py-1.5 pl-0">
                    <button className="outline-none focus-visible:underline">{s.name}</button>
                  </TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums">{s.activeMessageCount ?? "?"}</TableCell>
                  <TableCell className={cn("py-1.5 text-right tabular-nums", !!s.deadLetterMessageCount && "font-medium text-destructive")}>
                    {s.deadLetterMessageCount ?? "?"}
                  </TableCell>
                  <TableCell className="py-1.5 pl-8 text-muted-foreground">{s.status ?? "Active"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
