import { XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { fetchLatestRelease, isNewerVersion, type LatestRelease } from "@/lib/version";
import { useStore } from "@/store";

const SS_SHOWN = "osb-update-notice-shown";

export function UpdateNotice() {
  const { version } = useStore();
  const [release, setRelease] = useState<LatestRelease | null>(null);

  useEffect(() => {
    if (!version || sessionStorage.getItem(SS_SHOWN)) return;
    let cancelled = false;
    void fetchLatestRelease().then((latest) => {
      if (cancelled || !latest || !isNewerVersion(latest.version, version)) return;
      sessionStorage.setItem(SS_SHOWN, "1");
      setRelease(latest);
    });
    return () => {
      cancelled = true;
    };
  }, [version]);

  if (!release) return null;
  return (
    <div role="status" className="flex shrink-0 items-center gap-3 border-b bg-selection py-1 pr-2 pl-3 text-xs">
      <span>
        Version {release.version} is available, you are running {version}.{" "}
        <a href={release.url} target="_blank" rel="noreferrer" className="font-medium text-primary underline underline-offset-2">
          Release notes
        </a>
      </span>
      <Button variant="ghost" size="icon-xs" className="ml-auto" onClick={() => setRelease(null)} aria-label="Dismiss update notice">
        <XIcon />
      </Button>
    </div>
  );
}
