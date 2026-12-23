import { NumberField, SelectField, TextField } from "@/components/common/fields";
import type { MessageDraft } from "@/lib/draft";
import { PropertyRows } from "./PropertyRows";

export type PatchDraft = (change: Partial<MessageDraft>) => void;

export function MessageFields({ draft, patch }: { draft: MessageDraft; patch: PatchDraft }) {
  return (
    <div className="space-y-5">
      <section>
        <h3 className="mb-1.5 font-semibold">Properties</h3>
        <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
          <TextField label="MessageId" value={draft.messageId} onChange={(messageId) => patch({ messageId })} placeholder="Generated" className="col-span-2" />
          <TextField label="CorrelationId" value={draft.correlationId} onChange={(correlationId) => patch({ correlationId })} className="col-span-2" />
          <TextField label="Subject" value={draft.subject} onChange={(subject) => patch({ subject })} />
          <TextField label="ContentType" value={draft.contentType} onChange={(contentType) => patch({ contentType })} placeholder="application/json" />
          <TextField label="SessionId" value={draft.sessionId} onChange={(sessionId) => patch({ sessionId })} />
          <TextField label="PartitionKey" value={draft.partitionKey} onChange={(partitionKey) => patch({ partitionKey })} />
          <TextField label="To" value={draft.to} onChange={(to) => patch({ to })} />
          <TextField label="ReplyTo" value={draft.replyTo} onChange={(replyTo) => patch({ replyTo })} />
          <NumberField label="Time to live (seconds)" value={draft.ttl} onChange={(ttl) => patch({ ttl })} min={1} placeholder="Unlimited" />
          <NumberField label="Delay (seconds)" value={draft.delay} onChange={(delay) => patch({ delay })} min={1} placeholder="Send now" />
        </div>
      </section>
      <PropertyRows rows={draft.props} onChange={(props) => patch({ props })} />
    </div>
  );
}

export function CopiesFields({ draft, patch }: { draft: MessageDraft; patch: PatchDraft }) {
  return (
    <div className="flex gap-3">
      <NumberField label="Copies" value={draft.count} onChange={(count) => patch({ count })} min={1} className="w-20" />
      <SelectField
        label="Strategy"
        value={draft.strategy}
        onChange={(v) => patch({ strategy: v as MessageDraft["strategy"] })}
        options={[
          { value: "ATONCE", label: "One batch" },
          { value: "PARALLEL", label: "In parallel" },
        ]}
        className="w-36"
      />
    </div>
  );
}
