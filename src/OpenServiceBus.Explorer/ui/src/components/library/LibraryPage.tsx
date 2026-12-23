import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ResizeHandle, useStoredWidth } from "@/components/layout/ResizeHandle";
import { Button } from "@/components/ui/button";
import type { CannedImportSummary } from "@/lib/api";
import { downloadBlob } from "@/lib/download";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";

export type FileBacking = { configured: boolean; writable: boolean; path: string | null } | null;

export type LibraryEditorProps<T> = {
  edit?: T;
  onClose: () => void;
  onSaved: (name: string) => void;
  onDeleted: () => void;
};

export function LibraryPage<T extends { name: string }>({
  title, noun, description, empty, items, file, fileSetting, apiPath, exportName, importItems, refresh, renderMeta, renderEditor, headerExtra,
}: {
  title: string;
  noun: string;
  description: string;
  empty: string;
  items: T[];
  file: FileBacking;
  fileSetting: string;
  apiPath: string;
  exportName: string;
  importItems: (items: T[], mode: "replace" | "skip") => Promise<CannedImportSummary>;
  refresh: () => Promise<void>;
  renderMeta: (item: T) => React.ReactNode;
  renderEditor: (props: LibraryEditorProps<T>) => React.ReactNode;
  headerExtra?: React.ReactNode;
}) {
  const store = useStore();
  const desktop = useMediaQuery("(min-width: 768px)");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [width, setWidth] = useStoredWidth("osb-explorer-sidebar-width", 300, 240);
  const fileInput = useRef<HTMLInputElement>(null);

  const selected = creating ? null : (items.find((i) => i.name === selectedName) ?? (desktop ? (items[0] ?? null) : null));
  const editorOpen = creating || selected !== null;

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const importFile = async (f: File) => {
    try {
      const parsed: unknown = JSON.parse(await f.text());
      const list = (Array.isArray(parsed) ? parsed : [parsed]) as T[];
      if (list.length === 0 || list.some((i) => typeof i?.name !== "string" || i.name.trim() === "")) {
        toast.error(`The file must hold ${noun}s as JSON, each with a name.`);
        return;
      }
      const summary = await importItems(list, "skip");
      await refresh();
      if (summary.skipped === 0) {
        toast.success(`Imported ${summary.added} ${noun}(s)`);
        return;
      }
      toast.warning(`Imported ${summary.added}, skipped ${summary.skipped} existing`, {
        duration: 15000,
        action: {
          label: "Replace existing",
          onClick: () =>
            void importItems(list, "replace")
              .then(async (r) => {
                await refresh();
                toast.success(`Replaced ${r.replaced} ${noun}(s)`);
              })
              .catch((e: Error) => toast.error("Import failed: " + e.message)),
        },
      });
    } catch (e) {
      toast.error("Import failed: " + (e as Error).message);
    }
  };

  const exportLibrary = async () => {
    try {
      const res = await fetch(`${apiPath}/export`);
      if (!res.ok) throw new Error(res.statusText);
      downloadBlob(await res.blob(), exportName);
    } catch (e) {
      toast.error("Export failed: " + (e as Error).message);
    }
  };

  const reload = () =>
    store.setDialog({
      type: "confirm",
      title: `Reload ${title.toLowerCase()} from the file?`,
      description: "Changes made since the file was last written are discarded and its current contents are loaded.",
      destructive: true,
      confirmLabel: "Reload",
      action: async () => {
        const res = await fetch(`${apiPath}/reset`, { method: "POST" });
        if (!res.ok) throw new Error(res.statusText);
        setSelectedName(null);
        await refresh();
        toast.success(`${title} reloaded from file`);
      },
    });

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5">
        <div className="min-w-0 flex-1 basis-72">
          <h1 className="text-base font-semibold">{title}</h1>
          <p className="text-xs text-muted-foreground">
            {description} <FileStatus file={file} setting={fileSetting} />
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {headerExtra}
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importFile(f);
            }}
          />
          <Button variant="outline" onClick={() => fileInput.current?.click()}>Import</Button>
          <Button variant="outline" onClick={() => void exportLibrary()}>Export</Button>
          {file?.configured && <Button variant="outline" onClick={reload}>Reload</Button>}
          <Button onClick={() => { setCreating(true); setSelectedName(null); }}>New</Button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <div
          style={{ "--list-width": `${width}px` } as React.CSSProperties}
          className={cn("relative w-full bg-sidebar md:w-(--list-width) md:shrink-0 md:border-r", editorOpen && "hidden md:block")}
        >
          <ul className="h-full overflow-y-auto py-1">
            {items.length === 0 && <li className="px-4 py-3 text-muted-foreground">{empty}</li>}
            {items.map((item) => {
              const current = selected?.name === item.name;
              return (
                <li key={item.name}>
                  <button
                    aria-current={current ? "true" : undefined}
                    className={cn(
                      "flex h-9 w-full items-center gap-3 px-4 text-left outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:h-8",
                      current && "bg-selection font-medium hover:bg-selection",
                    )}
                    onClick={() => { setCreating(false); setSelectedName(item.name); }}
                  >
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="max-w-[45%] shrink-0 truncate text-xs font-normal text-muted-foreground tabular-nums">{renderMeta(item)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <ResizeHandle side="right" width={width} onResize={setWidth} label="Resize list" className="hidden md:block" />
        </div>
        <div className={cn("min-w-0 flex-1", !editorOpen && "hidden md:block")}>
          {editorOpen ? (
            <div key={creating ? "new" : `edit:${selected!.name}`} className="h-full">
              {renderEditor({
                edit: selected ?? undefined,
                onClose: () => { setCreating(false); setSelectedName(null); },
                onSaved: (name) => { setCreating(false); setSelectedName(name); },
                onDeleted: () => setSelectedName(null),
              })}
            </div>
          ) : (
            <p className="p-4 text-muted-foreground">Nothing selected.</p>
          )}
        </div>
      </div>
    </main>
  );
}

function FileStatus({ file, setting }: { file: FileBacking; setting: string }) {
  if (!file?.configured) {
    return <>Kept in memory only. Set <code className="font-mono">{setting}</code> to save them to a file.</>;
  }
  if (!file.writable) {
    return <span className="text-warning">The file is read-only, so edits last until a restart or reload.</span>;
  }
  return <>Saved to {file.path ? <code className="font-mono break-all">{file.path}</code> : "the configured file"}.</>;
}
