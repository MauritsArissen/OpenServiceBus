import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function EditorFrame({
  title, dirty, isNew, busy, actions, onBack, onRevert, onSave, children,
}: {
  title: string;
  dirty: boolean;
  isNew: boolean;
  busy: boolean;
  actions?: React.ReactNode;
  onBack: () => void;
  onRevert: () => void;
  onSave: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b py-1.5 pr-3 pl-2 md:pl-4">
        <Button variant="ghost" size="icon" className="md:hidden" onClick={onBack} aria-label="Back to list">
          <ArrowLeftIcon />
        </Button>
        <h2 className="min-w-0 flex-1 truncate font-semibold">
          {title}
          {dirty && <span className="ml-2 text-xs font-normal text-warning">Unsaved changes</span>}
        </h2>
        {actions}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      <div className="flex shrink-0 justify-end gap-2 border-t bg-sidebar px-4 py-2.5">
        <Button variant="outline" disabled={!isNew && (!dirty || busy)} onClick={isNew ? onBack : onRevert}>
          {isNew ? "Cancel" : "Revert"}
        </Button>
        <Button disabled={busy || (!isNew && !dirty)} onClick={onSave}>{busy ? "Saving" : "Save"}</Button>
      </div>
    </div>
  );
}
