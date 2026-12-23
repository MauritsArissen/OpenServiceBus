import { useState } from "react";
import { toast } from "sonner";
import { SelectField, TextField } from "@/components/common/fields";
import { explorerApi, type CannedMessage } from "@/lib/api";
import { useStore } from "@/store";
import { FormDialog } from "./FormDialog";

export function SaveCannedDialog({ draft }: { draft: CannedMessage }) {
  const store = useStore();
  const [name, setName] = useState(draft.name);
  const [scope, setScope] = useState(draft.targetEntity && draft.targetEntity !== "*" ? "entity" : "any");
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const trimmed = name.trim();
    if (trimmed === "") return toast.error("A name is required.");
    setBusy(true);
    try {
      const message: CannedMessage = {
        ...draft,
        name: trimmed,
        targetEntity: scope === "entity" ? draft.targetEntity : "*",
      };
      if (overwrite) {
        await explorerApi.updateCanned(trimmed, message);
      } else {
        await explorerApi.createCanned(message);
      }
      toast.success(`Saved canned message '${trimmed}'`);
      store.setDialog(null);
      await store.refreshCanned();
    } catch (e) {
      const msg = (e as Error).message;
      if (!overwrite && msg.includes("already exists")) {
        setOverwrite(true);
        toast.warning(`'${trimmed}' already exists - save again to overwrite it.`);
      } else {
        toast.error("Save failed: " + msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const target = draft.targetEntity && draft.targetEntity !== "*" ? draft.targetEntity : null;
  return (
    <FormDialog
      title="Save as canned message"
      description="Keeps the current message, variables included, for reuse."
      submitLabel={busy ? "Saving" : overwrite ? "Overwrite" : "Save"}
      destructive={overwrite}
      busy={busy}
      onSubmit={() => void save()}
    >
      <TextField
        label="Name"
        value={name}
        onChange={(v) => {
          setName(v);
          setOverwrite(false);
        }}
        placeholder="order-created"
        autoFocus
      />
      <SelectField
        label="Available on"
        value={scope}
        onChange={setScope}
        options={[...(target ? [{ value: "entity", label: `Only ${target}` }] : []), { value: "any", label: "Any entity" }]}
      />
    </FormDialog>
  );
}
