import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";

export function FormDialog({
  title, description, submitLabel, destructive, busy, disabled, onSubmit, className, children,
}: {
  title: string;
  description?: React.ReactNode;
  submitLabel: string;
  destructive?: boolean;
  busy: boolean;
  disabled?: boolean;
  onSubmit: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const { setDialog } = useStore();
  return (
    <DialogContent
      className={cn("max-h-[90dvh] gap-0 p-0 sm:max-w-lg", className)}
      {...(description ? {} : { "aria-describedby": undefined })}
    >
      <form
        className="flex max-h-[90dvh] min-h-0 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !disabled) onSubmit();
        }}
      >
        <DialogHeader className="gap-1 border-b p-4 pr-12">
          <DialogTitle className="leading-5 font-semibold">{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4">{children}</div>
        <DialogFooter className="m-0 flex-row justify-end rounded-b-xl px-4 py-3">
          <Button type="button" variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
          <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={busy || disabled}>{submitLabel}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
