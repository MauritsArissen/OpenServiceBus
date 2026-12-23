import { useState } from "react";
import { toast } from "sonner";
import { NumberField, SelectField, SwitchField, TextField } from "@/components/common/fields";
import { explorerApi } from "@/lib/api";
import { buildEntityOptions, NEW_ENTITY_FORM, type EntityForm } from "@/lib/entityOptions";
import type { EntityKind } from "@/lib/format";
import { useStore } from "@/store";
import { FormDialog } from "./FormDialog";

const COPY: Record<EntityKind, { description: string; placeholder: string }> = {
  queue: { description: "A dead-letter queue is created with it.", placeholder: "orders" },
  topic: { description: "Add subscriptions afterwards to receive its messages.", placeholder: "order-events" },
  subscription: { description: "It starts with a $Default rule that matches every message.", placeholder: "billing" },
};

export function CreateEntityDialog({ kind, presetTopic }: { kind: EntityKind; presetTopic?: string }) {
  const store = useStore();
  const [topic, setTopic] = useState(presetTopic ?? store.topics[0]?.name ?? "");
  const [name, setName] = useState("");
  const [form, setForm] = useState<EntityForm>(NEW_ENTITY_FORM);
  const [busy, setBusy] = useState(false);
  const patch = (change: Partial<EntityForm>) => setForm((f) => ({ ...f, ...change }));

  const create = async () => {
    const entity = name.trim();
    if (kind === "subscription" && topic === "") return toast.error("Select a topic.");
    if (entity === "") return toast.error(`Enter a name for the ${kind}.`);
    setBusy(true);
    try {
      const options = buildEntityOptions(kind, form);
      if (kind === "queue") await explorerApi.createQueue(store.conn, entity, options);
      else if (kind === "topic") await explorerApi.createTopic(store.conn, entity, options);
      else await explorerApi.createSubscription(store.conn, topic, entity, options);
      toast.success(`Created ${kind} '${entity}'`);
      store.setDialog(null);
      await store.refresh();
      store.select(kind === "subscription" ? { kind, name: topic, sub: entity } : { kind, name: entity });
    } catch (e) {
      toast.error("Create failed: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const receives = kind !== "topic";
  return (
    <FormDialog title={`New ${kind}`} description={COPY[kind].description} submitLabel={`Create ${kind}`} busy={busy} onSubmit={() => void create()}>
      {kind === "subscription" && (
        <SelectField label="Topic" value={topic} onChange={setTopic} placeholder="Select a topic" options={store.topics.map((t) => ({ value: t.name, label: t.name }))} />
      )}
      <TextField label="Name" value={name} onChange={setName} placeholder={COPY[kind].placeholder} autoFocus />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {receives && (
          <>
            <NumberField label="Max delivery count" value={form.maxDelivery} onChange={(maxDelivery) => patch({ maxDelivery })} min={1} />
            <NumberField label="Lock duration (seconds)" value={form.lockDuration} onChange={(lockDuration) => patch({ lockDuration })} min={1} />
          </>
        )}
        <NumberField label="Default time to live (seconds)" value={form.ttl} onChange={(ttl) => patch({ ttl })} min={1} placeholder="Unlimited" />
        <NumberField label="Auto-delete when idle (seconds)" value={form.idleDelete} onChange={(idleDelete) => patch({ idleDelete })} min={300} placeholder="Never (minimum 300)" />
        {receives && (
          <>
            <TextField label="Forward messages to" value={form.forwardTo} onChange={(forwardTo) => patch({ forwardTo })} />
            <TextField label="Forward dead letters to" value={form.forwardDeadLettersTo} onChange={(forwardDeadLettersTo) => patch({ forwardDeadLettersTo })} />
          </>
        )}
      </div>
      <div className="divide-y border-y">
        {receives && (
          <>
            <SwitchField label="Require sessions" checked={form.sessions} onChange={(sessions) => patch({ sessions })} />
            <SwitchField label="Dead-letter expired messages" checked={form.deadLetterOnExpiry} onChange={(deadLetterOnExpiry) => patch({ deadLetterOnExpiry })} />
          </>
        )}
        {kind !== "subscription" && (
          <SwitchField label="Detect duplicates" checked={form.dedup} onChange={(dedup) => patch({ dedup })} />
        )}
      </div>
      {kind !== "subscription" && form.dedup && (
        <NumberField label="Duplicate detection window (seconds)" value={form.dedupWindow} onChange={(dedupWindow) => patch({ dedupWindow })} min={1} placeholder="600" />
      )}
    </FormDialog>
  );
}
