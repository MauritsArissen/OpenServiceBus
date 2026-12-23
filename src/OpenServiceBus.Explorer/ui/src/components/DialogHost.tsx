import { Dialog } from "@/components/ui/dialog";
import { useStore } from "@/store";
import { ConfirmDialog } from "./dialogs/ConfirmDialog";
import { CreateEntityDialog } from "./dialogs/CreateEntityDialog";
import { DeadLetterDialog } from "./dialogs/DeadLetterDialog";
import { ResendDialog } from "./dialogs/ResendDialog";
import { RuleDialog } from "./dialogs/RuleDialog";
import { SaveCannedDialog } from "./dialogs/SaveCannedDialog";

export function DialogHost() {
  const { dialog, setDialog } = useStore();
  if (dialog?.type === "confirm") return <ConfirmDialog dialog={dialog} />;
  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
      {dialog?.type === "createQueue" && <CreateEntityDialog kind="queue" />}
      {dialog?.type === "createTopic" && <CreateEntityDialog kind="topic" />}
      {dialog?.type === "createSubscription" && <CreateEntityDialog kind="subscription" presetTopic={dialog.topic} />}
      {dialog?.type === "rule" && <RuleDialog topic={dialog.topic} sub={dialog.sub} edit={dialog.edit} />}
      {dialog?.type === "deadletter" && <DeadLetterDialog target={dialog.target} lockTokens={dialog.lockTokens} />}
      {dialog?.type === "resend" && <ResendDialog target={dialog.target} sequenceNumbers={dialog.sequenceNumbers} />}
      {dialog?.type === "saveCanned" && <SaveCannedDialog draft={dialog.draft} />}
    </Dialog>
  );
}
