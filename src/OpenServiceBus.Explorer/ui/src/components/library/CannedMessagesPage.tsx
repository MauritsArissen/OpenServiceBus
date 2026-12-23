import { useState } from "react";
import { toast } from "sonner";
import { SelectField, TextField } from "@/components/common/fields";
import { CopiesFields, MessageFields } from "@/components/messages/MessageFields";
import { Button } from "@/components/ui/button";
import { HighlightedBodyEditor } from "@/components/variables/HighlightedBodyEditor";
import { VariableLegend } from "@/components/variables/VariableLegend";
import { explorerApi, type CannedMessage } from "@/lib/api";
import { draftFromCanned, draftToCanned, EMPTY_DRAFT, type MessageDraft } from "@/lib/draft";
import { useStore } from "@/store";
import { EditorFrame } from "./EditorFrame";
import { LibraryPage, type LibraryEditorProps } from "./LibraryPage";

const ANY = "*";

export function CannedMessagesPage() {
  const store = useStore();
  return (
    <LibraryPage<CannedMessage>
      title="Canned messages"
      noun="canned message"
      description="Saved messages you can load from the Send tab."
      empty="Nothing saved yet. Create one here or use Save as canned on the Send tab."
      items={store.canned}
      file={store.cannedFile}
      fileSetting="OSB_EXPLORER_CANNED_FILE"
      apiPath="/api/canned"
      exportName="canned-messages.json"
      importItems={explorerApi.importCanned}
      refresh={store.refreshCanned}
      renderMeta={(m) => (m.targetEntity && m.targetEntity !== ANY ? m.targetEntity : "Any entity")}
      renderEditor={(props) => <CannedEditor {...props} />}
      headerExtra={<VariableLegend />}
    />
  );
}

function CannedEditor({ edit, onClose, onSaved, onDeleted }: LibraryEditorProps<CannedMessage>) {
  const store = useStore();
  const initialTarget = edit?.targetEntity || ANY;
  const initialDraft = edit ? draftFromCanned(edit) : EMPTY_DRAFT;
  const [name, setName] = useState(edit?.name ?? "");
  const [target, setTarget] = useState(initialTarget);
  const [draft, setDraft] = useState<MessageDraft>(initialDraft);
  const [busy, setBusy] = useState(false);
  const patch = (change: Partial<MessageDraft>) => setDraft((d) => ({ ...d, ...change }));

  const targets = [...store.queues.map((q) => q.name), ...store.topics.map((t) => t.name)];
  if (target !== ANY && !targets.includes(target)) targets.unshift(target);

  const message = draftToCanned(draft, name.trim(), target);
  const baseline = draftToCanned(initialDraft, edit?.name ?? "", initialTarget);
  const dirty = JSON.stringify(message) !== JSON.stringify(baseline);

  const save = async () => {
    if (message.name === "") return toast.error("A name is required.");
    setBusy(true);
    try {
      if (edit) await explorerApi.updateCanned(edit.name, message);
      else await explorerApi.createCanned(message);
      toast.success(`Saved '${message.name}'`);
      await store.refreshCanned();
      onSaved(message.name);
    } catch (e) {
      toast.error("Save failed: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async () => {
    try {
      const copy = await explorerApi.duplicateCanned(edit!.name);
      await store.refreshCanned();
      onSaved(copy.name);
      toast.success(`Duplicated as '${copy.name}'`);
    } catch (e) {
      toast.error("Duplicate failed: " + (e as Error).message);
    }
  };

  const remove = () =>
    store.setDialog({
      type: "confirm",
      title: `Delete canned message '${edit!.name}'?`,
      description: "It is removed for everyone using this Explorer.",
      destructive: true,
      confirmLabel: "Delete",
      action: async () => {
        await explorerApi.deleteCanned(edit!.name);
        await store.refreshCanned();
        onDeleted();
        toast.success(`Deleted '${edit!.name}'`);
      },
    });

  return (
    <EditorFrame
      title={edit?.name ?? "New canned message"}
      dirty={dirty}
      isNew={!edit}
      busy={busy}
      onBack={onClose}
      onSave={() => void save()}
      onRevert={() => {
        setName(edit?.name ?? "");
        setTarget(initialTarget);
        setDraft(initialDraft);
      }}
      actions={
        edit && (
          <>
            <Button variant="ghost" size="sm" onClick={() => void duplicate()}>Duplicate</Button>
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={remove}>Delete</Button>
          </>
        )
      }
    >
      <div className="grid gap-x-8 gap-y-5 p-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="Name" value={name} onChange={setName} placeholder="order-created" />
            <SelectField
              label="Available on"
              value={target}
              onChange={setTarget}
              options={[{ value: ANY, label: "Any entity" }, ...targets.map((t) => ({ value: t, label: t }))]}
            />
          </div>
          <section>
            <h3 className="mb-1.5 font-semibold">Body</h3>
            <HighlightedBodyEditor
              value={draft.body}
              onChange={(body) => patch({ body })}
              placeholder={'{ "orderId": "{{$guid}}" }'}
              env={store.activeEnvValues}
              className="h-72"
            />
          </section>
          <CopiesFields draft={draft} patch={patch} />
        </div>
        <MessageFields draft={draft} patch={patch} />
      </div>
    </EditorFrame>
  );
}
