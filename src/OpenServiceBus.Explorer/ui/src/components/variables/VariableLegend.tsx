import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { LEGEND_GROUPS } from "@/lib/variables";

export function VariableLegend() {
  const copy = (syntax: string) =>
    void navigator.clipboard?.writeText(syntax).then(() => toast.success(`Copied ${syntax}`));

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="text-muted-foreground">Variables</Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="border-b p-4 pr-12">
          <DialogTitle>Variables</DialogTitle>
          <DialogDescription>
            Replaced with real values when a message is sent, separately for each copy. They work in the body, the system
            properties and application property values. Click a variable to copy it.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-5 overflow-y-auto p-4">
          {LEGEND_GROUPS.map((group) => (
            <section key={group.title}>
              <h3 className="mb-1 font-semibold">{group.title}</h3>
              {group.entries.map((entry) => (
                <div key={entry.syntax} className="grid gap-x-4 border-t py-1.5 sm:grid-cols-[17rem_1fr]">
                  <button
                    className={cn(
                      "self-start rounded-sm text-left font-mono text-xs leading-5 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring",
                      group.title === "Environment" ? "text-primary" : "text-success",
                    )}
                    onClick={() => copy(entry.syntax)}
                    title="Copy"
                  >
                    {entry.syntax}
                  </button>
                  <div className="min-w-0">
                    <p>{entry.description}</p>
                    <p className="font-mono text-xs break-all text-muted-foreground">{entry.example}</p>
                  </div>
                </div>
              ))}
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
