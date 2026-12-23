import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KIND_ICON, KIND_LABEL } from "@/components/common/kind";
import { type QueueInfo } from "@/lib/api";
import { displayName, formatSize, type Selected } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";

export function NamespaceView() {
  const store = useStore();
  const byName = (a: QueueInfo, b: QueueInfo) => a.name.localeCompare(b.name);
  const rows: { sel: Selected; info: QueueInfo }[] = [
    ...[...store.queues].sort(byName).map((q) => ({ sel: { kind: "queue" as const, name: q.name }, info: q })),
    ...[...store.topics].sort(byName).flatMap((t) => [
      { sel: { kind: "topic" as const, name: t.name }, info: t },
      ...[...(store.subsByTopic[t.name] ?? [])]
        .sort(byName)
        .map((s) => ({ sel: { kind: "subscription" as const, name: t.name, sub: s.name }, info: s })),
    ]),
  ];

  return (
    <main className="min-w-0 flex-1 overflow-y-auto">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <h1 className="mr-auto text-base font-semibold">Namespace</h1>
        <Button variant="outline" onClick={() => store.setDialog({ type: "createQueue" })}>New queue</Button>
        <Button variant="outline" onClick={() => store.setDialog({ type: "createTopic" })}>New topic</Button>
      </div>
      {rows.length === 0 ? (
        <Empty />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <Head className="pl-4">Entity</Head>
              <Head className="hidden sm:table-cell">Type</Head>
              <Head className="text-right">Active</Head>
              <Head className="text-right">Dead-lettered</Head>
              <Head className="hidden text-right lg:table-cell">Size</Head>
              <Head className="hidden pr-4 pl-8 md:table-cell">Status</Head>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ sel, info }) => {
              const Icon = KIND_ICON[sel.kind];
              const topic = sel.kind === "topic";
              return (
                <TableRow key={`${sel.kind}:${displayName(sel)}`} className="cursor-pointer" onClick={() => store.select(sel)}>
                  <TableCell className={cn("max-w-0 w-full py-1.5 pl-4 sm:w-auto sm:max-w-md", sel.kind === "subscription" && "pl-9")}>
                    <button className="flex max-w-full items-center gap-2 outline-none focus-visible:underline">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{sel.sub ?? sel.name}</span>
                    </button>
                  </TableCell>
                  <TableCell className="hidden py-1.5 text-muted-foreground sm:table-cell">{KIND_LABEL[sel.kind]}</TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums">{topic ? "" : (info.activeMessageCount ?? "?")}</TableCell>
                  <TableCell className={cn("py-1.5 pr-4 text-right tabular-nums sm:pr-2", !!info.deadLetterMessageCount && "font-medium text-destructive")}>
                    {topic ? "" : (info.deadLetterMessageCount ?? "?")}
                  </TableCell>
                  <TableCell className="hidden py-1.5 text-right text-muted-foreground tabular-nums lg:table-cell">
                    {info.sizeInBytes != null ? formatSize(info.sizeInBytes) : ""}
                  </TableCell>
                  <TableCell className={cn("hidden py-1.5 pr-4 pl-8 text-muted-foreground md:table-cell", info.status && info.status !== "Active" && "text-warning")}>
                    {info.status ?? ""}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </main>
  );
}

function Empty() {
  const { status, loading } = useStore();
  const text =
    status === "ok" && !loading
      ? { title: "This namespace is empty", detail: "Create a queue or a topic to start sending messages." }
      : status === "err"
        ? { title: "Not connected", detail: "Open the connection menu in the top bar, check the connection string and connect again." }
        : { title: "Loading entities", detail: "" };
  return (
    <div className="px-4 py-10">
      <p className="font-medium">{text.title}</p>
      <p className="mt-1 text-muted-foreground">{text.detail}</p>
    </div>
  );
}

function Head({ className, ...props }: React.ComponentProps<"th">) {
  return <TableHead className={cn("h-8 text-xs text-muted-foreground", className)} {...props} />;
}
