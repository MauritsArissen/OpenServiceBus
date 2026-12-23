import { PencilIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { explorerApi, type RuleInfo } from "@/lib/api";
import { useStore } from "@/store";

const FILTER_LABEL: Record<string, string> = { sql: "SQL", correlation: "Correlation", true: "True", false: "False" };
const HEAD = "h-8 text-xs text-muted-foreground";
const CELL = "py-2 align-top whitespace-normal";

export function RulesTab({ topic, sub }: { topic: string; sub: string }) {
  const { conn, dialog, setDialog } = useStore();
  const [rules, setRules] = useState<RuleInfo[] | null>(null);

  const load = useCallback(async () => {
    try {
      setRules(await explorerApi.listRules(conn, topic, sub));
    } catch (e) {
      toast.error("Loading rules failed: " + (e as Error).message);
    }
  }, [conn, topic, sub]);

  const dialogOpen = dialog !== null;
  useEffect(() => {
    if (!dialogOpen) void load();
  }, [dialogOpen, load]);

  const remove = (name: string) =>
    setDialog({
      type: "confirm",
      title: `Delete rule '${name}'?`,
      description: "Messages matching only this rule will no longer be delivered to the subscription.",
      destructive: true,
      confirmLabel: "Delete",
      action: async () => {
        await explorerApi.deleteRule(conn, topic, sub, name);
        toast.success(`Deleted rule '${name}'`);
      },
    });

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
        <p className="text-muted-foreground">A message is delivered when any rule matches.</p>
        <Button onClick={() => setDialog({ type: "rule", topic, sub })}>Add rule</Button>
      </div>
      {rules === null ? (
        <p className="p-4 text-muted-foreground">Loading rules</p>
      ) : rules.length === 0 ? (
        <div className="px-4 py-10">
          <p className="font-medium">This subscription has no rules</p>
          <p className="mt-1 text-muted-foreground">No messages are delivered until you add one.</p>
        </div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={`${HEAD} pl-4`}>Rule</TableHead>
              <TableHead className={HEAD}>Filter</TableHead>
              <TableHead className={`${HEAD} w-full`}>Matches</TableHead>
              <TableHead className={HEAD}><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rules.map((r) => (
              <TableRow key={r.name}>
                <TableCell className={`${CELL} pr-6 pl-4 font-medium sm:whitespace-nowrap`}>
                  {r.name}
                  {r.name === "$Default" && <span className="block text-xs font-normal text-muted-foreground">Created with the subscription</span>}
                </TableCell>
                <TableCell className={`${CELL} text-muted-foreground`}>{FILTER_LABEL[(r.filterType ?? "sql").toLowerCase()] ?? r.filterType}</TableCell>
                <TableCell className={CELL}>
                  <RuleBody rule={r} />
                  {r.sqlActionExpression && (
                    <p className="mt-1 text-xs">
                      <span className="text-muted-foreground">Then </span>
                      <code className="font-mono break-words">{r.sqlActionExpression}</code>
                    </p>
                  )}
                </TableCell>
                <TableCell className={`${CELL} pr-3`}>
                  <div className="flex">
                    <Button variant="ghost" size="icon-sm" aria-label={`Edit rule ${r.name}`} title="Edit" onClick={() => setDialog({ type: "rule", topic, sub, edit: r })}>
                      <PencilIcon />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`Delete rule ${r.name}`} title="Delete" onClick={() => remove(r.name)}>
                      <Trash2Icon />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function RuleBody({ rule }: { rule: RuleInfo }) {
  const type = (rule.filterType ?? "sql").toLowerCase();
  if (type === "sql") return <code className="font-mono text-xs break-words">{rule.sqlExpression || "(empty)"}</code>;
  if (type === "true") return <span className="text-muted-foreground">Every message</span>;
  if (type === "false") return <span className="text-muted-foreground">No message</span>;
  const constraints = (
    [
      ["MessageId", rule.messageId], ["CorrelationId", rule.correlationId], ["Subject", rule.subject],
      ["To", rule.to], ["ReplyTo", rule.replyTo], ["ReplyToSessionId", rule.replyToSessionId],
      ["SessionId", rule.sessionId], ["ContentType", rule.contentType],
      ...Object.entries(rule.properties ?? {}),
    ] as [string, string | null | undefined][]
  ).filter(([, v]) => v);
  if (constraints.length === 0) return <span className="text-muted-foreground">Every message, no constraints set</span>;
  return (
    <ul className="space-y-0.5 font-mono text-xs">
      {constraints.map(([k, v]) => (
        <li key={k}>
          <span className="text-muted-foreground">{k} = </span>{v}
        </li>
      ))}
    </ul>
  );
}
