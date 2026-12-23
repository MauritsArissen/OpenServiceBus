import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { TextField } from "@/components/common/fields";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { brokerHost } from "@/lib/format";
import { useStore } from "@/store";

const STATUS = {
  disconnected: { label: "Disconnected", className: "text-muted-foreground" },
  pending: { label: "Connecting", className: "text-warning" },
  ok: { label: "Connected", className: "text-success" },
  err: { label: "Connection failed", className: "text-destructive" },
} as const;

export function ConnectionPopover() {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const status = STATUS[store.status];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="min-w-0 shrink gap-2 px-2" aria-label={`Connection: ${status.label}`}>
          <span className="hidden truncate font-mono text-xs md:inline">{brokerHost(store.conn)}</span>
          <span className={cn("truncate text-xs", status.className)}>{status.label}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(28rem,calc(100vw-1.5rem))] gap-3 p-4">
        <div className="space-y-3">
          <TextField label="Connection string" value={store.conn} onChange={store.setConn} mono disabled={store.demoMode} />
          <TextField label="Management URL" value={store.mgmt} onChange={store.setMgmt} mono disabled={store.demoMode} />
          {store.demoMode ? (
            <p className="text-xs text-muted-foreground">The connection is fixed in the live demo.</p>
          ) : (
            <Button className="w-full" onClick={() => void store.connect()}>
              Connect
            </Button>
          )}
        </div>
        {store.pingResult && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 border-t pt-3 text-xs">
            <Probe label="Management API" value={store.pingResult.management} />
            <Probe label="AMQP" value={store.pingResult.serviceBus} />
            <Probe label="ATOM admin API" value={store.pingResult.atomManagement} />
            {store.pingResult.broker?.version && <Probe label="Broker version" value={store.pingResult.broker.version} />}
          </dl>
        )}
      </PopoverContent>
    </Popover>
  );
}

function Probe({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn("min-w-0 font-mono break-words", value.startsWith("error") && "text-destructive")}>{value}</dd>
    </>
  );
}
