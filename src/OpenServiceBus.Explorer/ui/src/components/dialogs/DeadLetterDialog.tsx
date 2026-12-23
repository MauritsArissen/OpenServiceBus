import { useState } from "react";
import { toast } from "sonner";
import { TextField } from "@/components/common/fields";
import { explorerApi } from "@/lib/api";
import { useStore } from "@/store";
import { FormDialog } from "./FormDialog";

export function DeadLetterDialog({ target, lockTokens }: { target: string; lockTokens: string[] }) {
  const store = useStore();
  const [reason, setReason] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const many = lockTokens.length > 1;

  const submit = async () => {
    setBusy(true);
    try {
      const r = await explorerApi.bulk(
        store.conn, target, "deadletter", lockTokens, reason.trim() || null, description.trim() || null,
      );
      const gone = new Set(r.results.filter((x) => x.ok || x.lockLost).map((x) => x.lockToken));
      const map = store.locked[target] ?? {};
      store.untrackMany(target, Object.keys(map).filter((k) => gone.has(map[k].lockToken ?? "")));
      if (r.failed === 0) {
        toast.success(many ? `Dead-lettered ${r.succeeded}/${r.total}` : "Dead-lettered");
      } else {
        const firstError = r.results.find((x) => !x.ok)?.error ?? "unknown error";
        toast.warning(`Dead-letter: ${r.succeeded} succeeded, ${r.failed} failed (${firstError})`);
      }
      store.setDialog(null);
      await store.refresh();
    } catch (e) {
      toast.error("Dead-letter failed: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      title={many ? `Dead-letter ${lockTokens.length} messages` : "Dead-letter message"}
      description={many ? "The reason applies to every selected message." : "Moves the message to the entity's dead-letter queue."}
      submitLabel="Dead-letter"
      destructive
      busy={busy}
      onSubmit={() => void submit()}
    >
      <TextField label="Reason (optional)" value={reason} onChange={setReason} placeholder="InvalidPayload" autoFocus />
      <TextField label="Description (optional)" value={description} onChange={setDescription} />
    </FormDialog>
  );
}
