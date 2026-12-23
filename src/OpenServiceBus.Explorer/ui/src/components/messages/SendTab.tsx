import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { HighlightedBodyEditor } from "@/components/variables/HighlightedBodyEditor";
import { VariableLegend } from "@/components/variables/VariableLegend";
import { explorerApi } from "@/lib/api";
import { collectProperties, copies, draftFromCanned, draftToCanned, EMPTY_DRAFT, orNull, positiveIntOrNull, type MessageDraft } from "@/lib/draft";
import { entityAddress, formatTime, type Selected } from "@/lib/format";
import { collectVariables } from "@/lib/variables";
import { useStore } from "@/store";
import { CopiesFields, MessageFields } from "./MessageFields";

export function SendTab({ sel }: { sel: Selected }) {
  const store = useStore();
  const target = entityAddress(sel);
  const [draft, setDraft] = useState<MessageDraft>(EMPTY_DRAFT);
  const [sending, setSending] = useState(false);
  const patch = (change: Partial<MessageDraft>) => setDraft((d) => ({ ...d, ...change }));
  const n = copies(draft);

  const canned = store.canned.filter((m) => !m.targetEntity || m.targetEntity === "*" || m.targetEntity === target);

  const send = async () => {
    setSending(true);
    try {
      const delay = positiveIntOrNull(draft.delay);
      const result = await explorerApi.send({
        connectionString: store.conn,
        queue: target,
        body: orNull(draft.body),
        messageId: orNull(draft.messageId),
        correlationId: orNull(draft.correlationId),
        subject: orNull(draft.subject),
        contentType: orNull(draft.contentType),
        replyTo: orNull(draft.replyTo),
        to: orNull(draft.to),
        sessionId: orNull(draft.sessionId),
        partitionKey: orNull(draft.partitionKey),
        timeToLiveSeconds: positiveIntOrNull(draft.ttl),
        scheduledEnqueueTime: delay ? new Date(Date.now() + delay * 1000).toISOString() : null,
        properties: collectProperties(draft.props),
        count: n,
        strategy: draft.strategy,
        environment: store.activeEnvironment,
      });
      const what = result.sentCount === 1 ? "1 message" : `${result.sentCount} messages`;
      toast.success(
        result.scheduledFor ? `Scheduled ${what} on ${target}, ${formatTime(result.scheduledFor)}` : `Sent ${what} to ${target}`,
        { description: result.sentCount === 1 && result.messageId ? `MessageId ${result.messageId}` : undefined },
      );
      await store.refresh();
    } catch (e) {
      toast.error("Send failed: " + (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const submit = async () => {
    const unresolved = collectVariables(
      {
        Body: draft.body, MessageId: draft.messageId, CorrelationId: draft.correlationId, Subject: draft.subject,
        ReplyTo: draft.replyTo, To: draft.to, SessionId: draft.sessionId, PartitionKey: draft.partitionKey,
        ...Object.fromEntries(draft.props.filter((r) => r.key.trim()).map((r) => [`prop ${r.key}`, r.value])),
      },
      store.activeEnvValues,
    ).filter((t) => !t.valid);
    if (unresolved.length === 0) return send();
    const listed = unresolved.map((t) => `${t.raw} (${t.kind === "env" ? "no environment value" : "not recognized"})`).join(", ");
    store.setDialog({
      type: "confirm",
      title: unresolved.length === 1 ? "1 variable will not resolve" : `${unresolved.length} variables will not resolve`,
      description: `${listed}. The text is sent as is instead of a value.`,
      confirmLabel: "Send anyway",
      action: () => void send(),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
        <Select
          value=""
          onValueChange={(name) => {
            const m = canned.find((c) => c.name === name);
            if (m) setDraft(draftFromCanned(m));
          }}
        >
          <SelectTrigger className="w-64 max-w-full" disabled={canned.length === 0} aria-label="Load a canned message">
            <SelectValue placeholder={canned.length === 0 ? "No canned messages for this entity" : `Load canned message (${canned.length})`} />
          </SelectTrigger>
          <SelectContent>
            {canned.map((m) => <SelectItem key={m.name} value={m.name}>{m.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={() => store.setDialog({ type: "saveCanned", draft: draftToCanned(draft, "", target) })}>
          Save as canned
        </Button>
        <Button variant="ghost" onClick={() => store.setView("canned")}>Manage</Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <div className="flex min-w-0 flex-col p-4 max-lg:shrink-0 lg:flex-1">
          <div className="mb-1.5 flex h-7 items-center justify-between">
            <h3 className="font-semibold">Body</h3>
            <VariableLegend />
          </div>
          <HighlightedBodyEditor
            value={draft.body}
            onChange={(body) => patch({ body })}
            placeholder={'{ "orderId": "{{$guid}}" }'}
            env={store.activeEnvValues}
            className="h-64 lg:h-auto lg:min-h-0 lg:flex-1"
          />
        </div>
        <div className="p-4 max-lg:border-t lg:w-96 lg:shrink-0 lg:overflow-y-auto lg:border-l">
          <MessageFields draft={draft} patch={patch} />
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-end gap-3 border-t bg-sidebar px-4 py-2.5">
        <CopiesFields draft={draft} patch={patch} />
        <Button onClick={() => void submit()} disabled={sending} className="min-w-24">
          {sending ? "Sending" : n > 1 ? `Send ${n}` : "Send"}
        </Button>
        <p className="self-center text-xs text-muted-foreground max-sm:hidden">
          {n > 1 && (draft.strategy === "PARALLEL" ? `${n} concurrent sends, each its own AMQP transfer. ` : `A single batch of ${n}. `)}
          {n > 1 && draft.messageId.trim() !== "" && `MessageId gets a suffix from -0 to -${n - 1}. `}
          {sel.kind === "topic" && "Each subscription's rules decide who receives it."}
        </p>
      </div>
    </div>
  );
}
