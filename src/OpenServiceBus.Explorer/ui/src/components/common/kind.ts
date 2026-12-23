import { GitForkIcon, ListEndIcon, RssIcon, type LucideIcon } from "lucide-react";
import type { EntityKind } from "@/lib/format";

export const KIND_ICON: Record<EntityKind, LucideIcon> = {
  queue: ListEndIcon,
  topic: GitForkIcon,
  subscription: RssIcon,
};

export const KIND_LABEL: Record<EntityKind, string> = {
  queue: "Queue",
  topic: "Topic",
  subscription: "Subscription",
};
