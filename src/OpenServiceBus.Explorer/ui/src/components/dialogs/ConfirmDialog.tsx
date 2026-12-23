import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useStore, type DialogState } from "@/store";

type Confirm = Extract<DialogState, { type: "confirm" }>;

export function ConfirmDialog({ dialog }: { dialog: Confirm }) {
  const { setDialog } = useStore();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      await dialog.action();
      setDialog(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open onOpenChange={(open) => !open && setDialog(null)}>
      <AlertDialogContent className="data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-md">
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle className="font-semibold break-words">{dialog.title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{dialog.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-row justify-end px-4 py-3">
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button variant={dialog.destructive ? "destructive" : "default"} onClick={() => void run()} disabled={busy}>
            {dialog.confirmLabel ?? "Confirm"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
