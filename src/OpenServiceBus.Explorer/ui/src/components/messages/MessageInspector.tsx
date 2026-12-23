import { ArrowLeftIcon, CopyIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { type MessageDto } from "@/lib/api";
import { formatCountdown, formatTime, humanTime } from "@/lib/format";
import { useNow } from "@/lib/useNow";
import { cn } from "@/lib/utils";
import { JsonText } from "./JsonText";
import type { MessageAction } from "./useMessageActions";

export function MessageInspector({
  msg, locked, actions, onClose,
}: {
  msg: MessageDto;
  locked: boolean;
  actions: MessageAction[];
  onClose: () => void;
}) {
  const now = useNow(locked);
  const properties = Object.entries(msg.applicationProperties ?? {});
  const left = formatCountdown(msg.lockedUntil, now);
  const stamp = (iso: string | null) => (iso ? `${new Date(iso).toLocaleString()} (${formatTime(iso)})` : null);

  const copy = (text: string, what: string) =>
    void navigator.clipboard?.writeText(text).then(() => toast.success(`Copied ${what}`));

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b py-2 pr-2 pl-2 lg:pl-4">
        <Button variant="ghost" size="icon" className="lg:hidden" onClick={onClose} aria-label="Back to messages">
          <ArrowLeftIcon />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-mono text-xs font-semibold" title={msg.messageId ?? undefined}>{msg.messageId ?? "(no message ID)"}</h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            Sequence {msg.sequenceNumber ?? "unknown"}
            {locked && (
              <span className="text-warning">{left === "expired" ? ", lock expired" : left ? `, locked for ${left}` : ", locked"}</span>
            )}
          </p>
        </div>
        <Button variant="ghost" size="icon" className="max-lg:hidden" onClick={onClose} aria-label="Close message details">
          <XIcon />
        </Button>
      </div>
      {actions.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1.5 border-b px-4 py-2">
          {actions.map((a) => (
            <Button key={a.id} variant="outline" size="sm" onClick={a.run} className={cn(a.destructive && "text-destructive hover:text-destructive")}>
              {a.label}
            </Button>
          ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {(msg.deadLetterReason || msg.deadLetterErrorDescription || msg.deadLetterSource) && (
          <Section title="Dead-lettered">
            <Rows
              rows={[
                ["Reason", msg.deadLetterReason],
                ["Description", msg.deadLetterErrorDescription],
                ["Source", msg.deadLetterSource],
              ]}
            />
          </Section>
        )}
        <Section
          title="Body"
          action={
            msg.body ? (
              <Button variant="ghost" size="icon-xs" onClick={() => copy(msg.body, "body")} aria-label="Copy body" title="Copy body">
                <CopyIcon />
              </Button>
            ) : undefined
          }
        >
          {msg.body ? (
            <pre className="rounded-md border bg-muted/50 p-2.5 font-mono text-xs break-words whitespace-pre-wrap">
              <JsonText text={msg.body} />
            </pre>
          ) : (
            <p className="text-muted-foreground">Empty body</p>
          )}
        </Section>
        {properties.length > 0 && (
          <Section title="Application properties">
            <Rows rows={properties.map(([k, v]) => [k, v ?? "null"])} mono />
          </Section>
        )}
        <Section title="System properties">
          <Rows
            rows={[
              ["CorrelationId", msg.correlationId],
              ["Subject", msg.subject],
              ["ContentType", msg.contentType],
              ["Enqueued", stamp(msg.enqueuedTime)],
              ["Expires", stamp(msg.expiresAt)],
              ["TimeToLive", msg.timeToLive ? humanTime(msg.timeToLive) : null],
              ["DeliveryCount", msg.deliveryCount != null ? String(msg.deliveryCount) : null],
            ]}
          />
        </Section>
      </div>
    </>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="px-4 pt-3 pb-1 last:pb-6">
      <div className="mb-1 flex h-6 items-center justify-between">
        <h3 className="font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Rows({ rows, mono }: { rows: [string, string | null | undefined][]; mono?: boolean }) {
  return (
    <dl>
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <div key={k} className="flex gap-3 border-t border-border/60 py-1 first:border-t-0">
          <dt className={cn("w-28 shrink-0 break-words text-muted-foreground", mono && "font-mono text-xs leading-5")}>{k}</dt>
          <dd className={cn("min-w-0 break-words", mono && "font-mono text-xs leading-5")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
