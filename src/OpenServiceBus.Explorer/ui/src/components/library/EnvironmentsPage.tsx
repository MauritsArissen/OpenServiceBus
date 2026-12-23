import { XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TextField } from "@/components/common/fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { explorerApi, type EnvironmentValue, type ExplorerEnvironment } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";
import { EditorFrame } from "./EditorFrame";
import { LibraryPage, type LibraryEditorProps } from "./LibraryPage";

const BLANK: EnvironmentValue = { key: "", value: "", enabled: true };
const rowsOf = (e?: ExplorerEnvironment) => (e?.values.length ? e.values.map((v) => ({ ...v })) : [{ ...BLANK }]);
const clean = (rows: EnvironmentValue[]) =>
  rows.filter((r) => r.key.trim() !== "").map((r) => ({ key: r.key.trim(), value: r.value, enabled: r.enabled }));

export function EnvironmentsPage() {
  const store = useStore();
  return (
    <LibraryPage<ExplorerEnvironment>
      title="Environments"
      noun="environment"
      description="Named values that messages reference as {{key}}. Postman exports can be imported."
      empty="No environments yet. Create one or import a Postman environment."
      items={store.environments}
      file={store.environmentsFile}
      fileSetting="OSB_EXPLORER_ENVIRONMENTS_FILE"
      apiPath="/api/environments"
      exportName="environments.json"
      importItems={explorerApi.importEnvironments}
      refresh={store.refreshEnvironments}
      renderMeta={(e) => {
        const n = e.values.filter((v) => v.enabled).length;
        return (
          <>
            {store.activeEnvironment === e.name && <span className="font-medium text-primary">Active, </span>}
            {n} value{n === 1 ? "" : "s"}
          </>
        );
      }}
      renderEditor={(props) => <EnvironmentEditor {...props} />}
    />
  );
}

function EnvironmentEditor({ edit, onClose, onSaved, onDeleted }: LibraryEditorProps<ExplorerEnvironment>) {
  const store = useStore();
  const [name, setName] = useState(edit?.name ?? "");
  const [rows, setRows] = useState<EnvironmentValue[]>(() => rowsOf(edit));
  const [busy, setBusy] = useState(false);
  const isActive = edit !== undefined && store.activeEnvironment === edit.name;
  const dirty = name.trim() !== (edit?.name ?? "") || JSON.stringify(clean(rows)) !== JSON.stringify(clean(edit?.values ?? []));

  const patch = (i: number, change: Partial<EnvironmentValue>) =>
    setRows((r) => r.map((row, j) => (j === i ? { ...row, ...change } : row)));

  const save = async () => {
    const environment: ExplorerEnvironment = { name: name.trim(), values: clean(rows) };
    if (environment.name === "") return toast.error("A name is required.");
    setBusy(true);
    try {
      if (edit) {
        await explorerApi.updateEnvironment(edit.name, environment);
        if (isActive && environment.name !== edit.name) store.setActiveEnvironment(environment.name);
      } else {
        await explorerApi.createEnvironment(environment);
      }
      toast.success(`Saved '${environment.name}'`);
      await store.refreshEnvironments();
      onSaved(environment.name);
    } catch (e) {
      toast.error("Save failed: " + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const duplicate = async () => {
    try {
      const copy = await explorerApi.duplicateEnvironment(edit!.name);
      await store.refreshEnvironments();
      onSaved(copy.name);
      toast.success(`Duplicated as '${copy.name}'`);
    } catch (e) {
      toast.error("Duplicate failed: " + (e as Error).message);
    }
  };

  const remove = () =>
    store.setDialog({
      type: "confirm",
      title: `Delete environment '${edit!.name}'?`,
      description: "It is removed for everyone using this Explorer.",
      destructive: true,
      confirmLabel: "Delete",
      action: async () => {
        await explorerApi.deleteEnvironment(edit!.name);
        if (isActive) store.setActiveEnvironment(null);
        await store.refreshEnvironments();
        onDeleted();
        toast.success(`Deleted '${edit!.name}'`);
      },
    });

  return (
    <EditorFrame
      title={edit?.name ?? "New environment"}
      dirty={dirty}
      isNew={!edit}
      busy={busy}
      onBack={onClose}
      onSave={() => void save()}
      onRevert={() => {
        setName(edit?.name ?? "");
        setRows(rowsOf(edit));
      }}
      actions={
        edit && (
          <>
            <Button variant="outline" size="sm" onClick={() => store.setActiveEnvironment(isActive ? null : edit.name)}>
              {isActive ? "Deactivate" : "Set active"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void duplicate()}>Duplicate</Button>
            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={remove}>Delete</Button>
          </>
        )
      }
    >
      <div className="max-w-3xl space-y-5 p-4">
        <TextField label="Name" value={name} onChange={setName} placeholder="Acceptance" className="max-w-sm" />
        <section>
          <div className="mb-1 flex items-center justify-between">
            <h3 className="font-semibold">Values</h3>
            <Button variant="ghost" size="sm" onClick={() => setRows((r) => [...r, { ...BLANK }])}>Add value</Button>
          </div>
          <p className="mb-2 text-xs text-muted-foreground">
            Values may contain variables such as {"{{$guid}}"}. Unchecked values are never filled in.
          </p>
          <div className="space-y-1.5">
            {rows.map((row, i) => (
              <div key={i} className="flex items-center gap-2">
                <Checkbox checked={row.enabled} onCheckedChange={(v) => patch(i, { enabled: v === true })} aria-label={`Enable ${row.key || "value"}`} />
                <Input value={row.key} placeholder="Key" aria-label="Key" onChange={(e) => patch(i, { key: e.target.value })} className={cn("font-mono md:text-xs", !row.enabled && "opacity-50")} />
                <Input value={row.value} placeholder="Value" aria-label="Value" onChange={(e) => patch(i, { value: e.target.value })} className={cn("font-mono md:text-xs", !row.enabled && "opacity-50")} />
                <Button variant="ghost" size="icon" onClick={() => setRows((r) => r.filter((_, j) => j !== i))} aria-label="Remove value">
                  <XIcon />
                </Button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </EditorFrame>
  );
}
