import { ChevronDownIcon, VariableIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useStore } from "@/store";

const NONE = "";

export function EnvironmentSwitcher() {
  const { environments, activeEnvironment, setActiveEnvironment, setView } = useStore();
  if (environments.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="max-w-52 gap-1.5 px-2" aria-label="Active environment" title="Active environment">
          <VariableIcon className="text-muted-foreground sm:hidden" />
          <span className="hidden text-muted-foreground lg:inline">Environment</span>
          <span className="hidden truncate sm:inline">{activeEnvironment ?? "None"}</span>
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Active environment</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={activeEnvironment ?? NONE}
          onValueChange={(v) => setActiveEnvironment(v === NONE ? null : v)}
        >
          <DropdownMenuRadioItem value={NONE}>None</DropdownMenuRadioItem>
          {environments.map((e) => (
            <DropdownMenuRadioItem key={e.name} value={e.name}>
              <span className="truncate">{e.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setView("environments")}>Manage environments</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
