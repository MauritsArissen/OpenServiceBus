import { MenuIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useStore } from "@/store";
import { ConnectionPopover } from "./ConnectionPopover";
import { EnvironmentSwitcher } from "./EnvironmentSwitcher";
import { RefreshControl } from "./RefreshControl";
import { ResetCountdown } from "./ResetCountdown";
import { ThemeMenu } from "./ThemeMenu";

export const VIEWS = [
  { id: "entity", label: "Entities" },
  { id: "canned", label: "Canned messages" },
  { id: "environments", label: "Environments" },
] as const;

export function Topbar({ onMenuClick }: { onMenuClick: () => void }) {
  const store = useStore();
  return (
    <header className="flex h-11 shrink-0 items-center gap-1 border-b bg-sidebar pr-2 pl-3">
      <Button variant="ghost" size="icon" className="-ml-2 md:hidden" onClick={onMenuClick} aria-label="Open navigation">
        <MenuIcon />
      </Button>
      <button
        className="flex shrink-0 items-center gap-2 rounded-sm pr-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => store.select(null)}
        title="Namespace overview"
      >
        <img src="/favicon.svg" alt="" className="size-5" />
        <span className="hidden font-semibold sm:inline">OpenServiceBus</span>
      </button>
      <nav className="hidden h-full items-stretch md:flex" aria-label="Main">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            aria-current={store.view === v.id ? "page" : undefined}
            onClick={() => store.setView(v.id)}
            className={cn(
              "relative px-2.5 whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent",
              store.view === v.id &&
                "font-medium text-foreground after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5 after:bg-primary",
            )}
          >
            {v.label}
          </button>
        ))}
      </nav>
      <div className="ml-auto flex min-w-0 items-center">
        {store.demoMode && <ResetCountdown intervalSeconds={store.resetIntervalSeconds} />}
        <ConnectionPopover />
        <EnvironmentSwitcher />
        <RefreshControl />
        <ThemeMenu />
      </div>
    </header>
  );
}
