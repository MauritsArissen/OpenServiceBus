import { useStore } from "@/store";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function StatusBar() {
  const store = useStore();
  const subs = Object.values(store.subsByTopic).reduce((n, s) => n + s.length, 0);
  const held = Object.values(store.locked).reduce((n, m) => n + Object.keys(m).length, 0);
  const broker = store.pingResult?.broker;
  return (
    <footer className="hidden h-6 shrink-0 items-center gap-4 border-t bg-sidebar px-3 text-xs text-muted-foreground tabular-nums md:flex">
      <span>
        {plural(store.queues.length, "queue")}, {plural(store.topics.length, "topic")}, {plural(subs, "subscription")}
      </span>
      {held > 0 && <span className="text-warning">{plural(held, "message")} locked in this session</span>}
      <span className="ml-auto" />
      {broker?.name && (
        <span>
          {broker.name}{broker.version ? ` ${broker.version}` : ""}
        </span>
      )}
      {store.version && <span>Explorer {store.version}</span>}
    </footer>
  );
}
