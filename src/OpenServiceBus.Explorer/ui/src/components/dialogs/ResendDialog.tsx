import { useState } from "react";
import { toast } from "sonner";
import { SelectField, SwitchField } from "@/components/common/fields";
import { explorerApi } from "@/lib/api";
import { useStore } from "@/store";
import { FormDialog } from "./FormDialog";

const deriveDestination = (dlqAddress: string): string | null => {
  const stripped = dlqAddress.endsWith("/$Transfer/$DeadLetterQueue")
    ? dlqAddress.slice(0, -"/$Transfer/$DeadLetterQueue".length)
    : dlqAddress.endsWith("/$DeadLetterQueue")
      ? dlqAddress.slice(0, -"/$DeadLetterQueue".length)
      : null;
  if (stripped == null) return null;
  const idx = stripped.indexOf("/Subscriptions/");
  return idx > 0 ? stripped.slice(0, idx) : stripped;
};

export function ResendDialog({ target, sequenceNumbers }: { target: string; sequenceNumbers: number[] }) {
  const store = useStore();
  const derived = deriveDestination(target);
  const [destination, setDestination] = useState(derived ?? "");
  const [keepMessageId, setKeepMessageId] = useState(false);
  const [busy, setBusy] = useState(false);
  const many = sequenceNumbers.length > 1;

  const options = Array.from(
    new Set([...(derived ? [derived] : []), ...store.queues.map((q) => q.name), ...store.topics.map((t) => t.name)]),
  );

  const submit = async () => {
    setBusy(true);
    try {
      const r = await explorerApi.resend(store.conn, target, sequenceNumbers, destination || null, keepMessageId);
      if (r.failed === 0) {
        toast.success(
          many ? `Resent ${r.succeeded}/${r.total} to ${r.destination}` : `Resent to ${r.destination}`,
        );
      } else {
        const firstError = r.results.find((x) => !x.ok)?.error ?? "unknown error";
        toast.warning(`Resend: ${r.succeeded} succeeded, ${r.failed} failed (${firstError})`);
      }
      store.setDialog(null);
      await store.refresh();
    } catch (e) {
      toast.error("Resend failed: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      title={many ? `Resend ${sequenceNumbers.length} messages` : "Resend message"}
      description={`Sends a new copy with the same body and properties. The original${many ? "s stay" : " stays"} in the dead-letter queue.`}
      submitLabel="Resend"
      busy={busy}
      disabled={destination === ""}
      onSubmit={() => void submit()}
    >
      <SelectField
        label="Destination"
        value={destination}
        onChange={setDestination}
        placeholder="Select an entity"
        options={options.map((name) => ({ value: name, label: name === derived ? `${name} (source)` : name }))}
      />
      <SwitchField
        label="Keep the original MessageId"
        hint={
          keepMessageId
            ? "On entities with duplicate detection the broker drops a MessageId it has seen recently. The resend then reports success, but nothing arrives."
            : undefined
        }
        checked={keepMessageId}
        onChange={setKeepMessageId}
      />
    </FormDialog>
  );
}
