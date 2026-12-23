import {
  ArchiveXIcon, CheckIcon, ClockIcon, RotateCcwIcon, SendIcon, TimerResetIcon, Trash2Icon, UndoIcon, type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { explorerApi, type MessageDto } from "@/lib/api";
import { msgKey, useStore } from "@/store";

export type MessageAction = {
  id: string;
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
  run: () => void;
};

export function useMessageActions(target: string, isDlq: boolean) {
  const store = useStore();

  return (msg: MessageDto, locked: boolean): MessageAction[] => {
    const token = msg.lockToken!;
    const settle = (label: string, fn: () => Promise<string>) => async () => {
      try {
        const done = await fn();
        store.untrack(target, msgKey(msg));
        toast.success(done);
        await store.refresh();
      } catch (e) {
        toast.error(`${label} failed: ${(e as Error).message}`);
      }
    };
    const action = (id: string, label: string, icon: LucideIcon, run: () => unknown, destructive?: boolean): MessageAction => ({
      id, label, icon, destructive, run: () => void run(),
    });

    if (isDlq) {
      return [
        ...(msg.sequenceNumber != null
          ? [action("resend", "Resend", SendIcon, () => store.setDialog({ type: "resend", target, sequenceNumbers: [msg.sequenceNumber!] }))]
          : []),
        ...(locked
          ? [
              action("requeue", "Requeue", RotateCcwIcon, settle("Requeue", async () => {
                const r = await explorerApi.requeue(store.conn, target, token);
                return `Requeued to ${r.target}`;
              })),
              action("delete", "Delete", Trash2Icon, () =>
                store.setDialog({
                  type: "confirm",
                  title: "Delete this dead-lettered message?",
                  description: "The message is completed off the dead-letter queue and permanently removed.",
                  destructive: true,
                  confirmLabel: "Delete",
                  action: async () => {
                    await explorerApi.complete(store.conn, target, token);
                    store.untrack(target, msgKey(msg));
                    toast.success("Deleted");
                    await store.refresh();
                  },
                }), true),
            ]
          : []),
      ];
    }

    if (!locked) return [];
    return [
      action("complete", "Complete", CheckIcon, settle("Complete", async () => {
        await explorerApi.complete(store.conn, target, token);
        return "Completed";
      })),
      action("abandon", "Abandon", UndoIcon, settle("Abandon", async () => {
        await explorerApi.abandon(store.conn, target, token);
        return "Abandoned";
      })),
      action("renew", "Renew lock", TimerResetIcon, async () => {
        try {
          const r = await explorerApi.renew(store.conn, target, token);
          store.updateLockedUntil(target, msgKey(msg), r.renewedUntil);
          toast.success(`Lock renewed until ${new Date(r.renewedUntil).toLocaleTimeString()}`);
        } catch (e) {
          toast.error(`Renew failed: ${(e as Error).message}`);
        }
      }),
      action("defer", "Defer", ClockIcon, settle("Defer", async () => {
        const r = await explorerApi.defer(store.conn, target, token);
        return `Deferred as sequence ${r.sequenceNumber}`;
      })),
      action("deadletter", "Dead-letter", ArchiveXIcon, () => store.setDialog({ type: "deadletter", target, lockTokens: [token] }), true),
    ];
  };
}
