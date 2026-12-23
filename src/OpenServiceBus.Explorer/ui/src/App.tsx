import { useState } from "react";
import { DialogHost } from "@/components/DialogHost";
import { EntityView } from "@/components/entity/EntityView";
import { NamespaceView } from "@/components/entity/NamespaceView";
import { Sidebar } from "@/components/layout/Sidebar";
import { StatusBar } from "@/components/layout/StatusBar";
import { Topbar } from "@/components/layout/Topbar";
import { UpdateNotice } from "@/components/layout/UpdateNotice";
import { CannedMessagesPage } from "@/components/library/CannedMessagesPage";
import { EnvironmentsPage } from "@/components/library/EnvironmentsPage";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { StoreProvider, useStore } from "@/store";

export default function App() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const desktopToasts = useMediaQuery("(min-width: 640px)");

  return (
    <StoreProvider>
      <TooltipProvider delayDuration={300}>
        <div className="flex h-full flex-col pb-[env(safe-area-inset-bottom)]">
          <Topbar onMenuClick={() => setDrawerOpen((v) => !v)} />
          <UpdateNotice />
          <div className="relative flex min-h-0 flex-1">
            <MainView drawerOpen={drawerOpen} closeDrawer={() => setDrawerOpen(false)} />
          </div>
          <StatusBar />
        </div>
        <DialogHost />
        <Toaster
          position={desktopToasts ? "bottom-right" : "top-center"}
          offset={{ bottom: 88, right: 16 }}
          closeButton
        />
      </TooltipProvider>
    </StoreProvider>
  );
}

function MainView({ drawerOpen, closeDrawer }: { drawerOpen: boolean; closeDrawer: () => void }) {
  const { view, selected } = useStore();
  return (
    <>
      <Sidebar open={drawerOpen} onClose={closeDrawer} />
      {view === "canned" && <CannedMessagesPage />}
      {view === "environments" && <EnvironmentsPage />}
      {view === "entity" && (selected ? <EntityView sel={selected} /> : <NamespaceView />)}
    </>
  );
}
