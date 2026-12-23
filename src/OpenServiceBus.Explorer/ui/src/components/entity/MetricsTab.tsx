import { useEffect, useMemo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { explorerApi, type MetricSample } from "@/lib/api";
import { entityAddress, type Selected } from "@/lib/format";
import { bucketize, type Bucket } from "@/lib/metrics";
import { cn } from "@/lib/utils";

const WINDOWS = [
  { label: "Last 30 minutes", seconds: 1800 },
  { label: "Last hour", seconds: 3600 },
  { label: "Last 4 hours", seconds: 14400 },
  { label: "Last 12 hours", seconds: 43200 },
  { label: "Last 24 hours", seconds: 86400 },
];

type Series = { key: keyof Bucket; label: string; color: string };

const FLOW: Series[] = [
  { key: "newMessages", label: "Arrived", color: "var(--chart-1)" },
  { key: "completed", label: "Completed", color: "var(--chart-2)" },
  { key: "deadLettered", label: "Dead-lettered", color: "var(--chart-3)" },
];

const LEVELS: Series[] = [
  { key: "active", label: "Active", color: "var(--chart-1)" },
  { key: "dlqActive", label: "Dead-lettered", color: "var(--chart-3)" },
];

const configOf = (series: Series[]): ChartConfig =>
  Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]));

const time = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

const axes = (
  <>
    <CartesianGrid vertical={false} />
    <XAxis dataKey="t" tickFormatter={time} tickLine={false} axisLine={false} tickMargin={8} minTickGap={48} />
    <YAxis allowDecimals={false} domain={[0, (max: number) => Math.max(max, 4)]} width={36} tickLine={false} axisLine={false} />
  </>
);

const tooltip = (
  <ChartTooltip
    isAnimationActive={false}
    content={
      <ChartTooltipContent
        labelFormatter={(_, payload) => new Date(Number(payload?.[0]?.payload?.t) * 1000).toLocaleString()}
      />
    }
  />
);

export function MetricsTab({ sel }: { sel: Selected }) {
  const address = entityAddress(sel);
  const [windowSeconds, setWindowSeconds] = useState(1800);
  const [raw, setRaw] = useState<{ entity: MetricSample[]; dlq: MetricSample[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const r = await explorerApi.metrics(address, windowSeconds).catch(() => ({ entity: [], dlq: [] }));
      if (!cancelled) setRaw(r);
    };
    void load();
    const id = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [address, windowSeconds]);

  const buckets = useMemo<Bucket[]>(
    () => (raw ? bucketize(raw.entity, raw.dlq, windowSeconds, Math.floor(Date.now() / 1000)) : []),
    [raw, windowSeconds],
  );

  return (
    <div className="max-w-6xl space-y-6 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={String(windowSeconds)} onValueChange={(v) => setWindowSeconds(Number(v))}>
          <SelectTrigger className="w-44" aria-label="Time range"><SelectValue /></SelectTrigger>
          <SelectContent>
            {WINDOWS.map((w) => <SelectItem key={w.seconds} value={String(w.seconds)}>{w.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">Sampled every 15 seconds while this Explorer runs.</p>
      </div>

      <Chart title="Throughput" detail="messages per interval" series={FLOW}>
        {(visible) => (
          <BarChart data={buckets} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barCategoryGap={1}>
            {axes}
            {tooltip}
            {visible.map((s) => (
              <Bar key={s.key} dataKey={s.key} fill={s.color} stackId="flow" isAnimationActive={false} stroke="var(--background)" strokeWidth={1} />
            ))}
          </BarChart>
        )}
      </Chart>

      <Chart title="Message count" detail="in the entity at each moment" series={LEVELS}>
        {(visible) => (
          <AreaChart data={buckets} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            {axes}
            {tooltip}
            {visible.map((s) => (
              <Area key={s.key} dataKey={s.key} type="stepAfter" stroke={s.color} strokeWidth={2} fill={s.color} fillOpacity={0.1} dot={false} isAnimationActive={false} />
            ))}
          </AreaChart>
        )}
      </Chart>
    </div>
  );
}

function Chart({
  title, detail, series, children,
}: {
  title: string;
  detail: string;
  series: Series[];
  children: (visible: Series[]) => React.ComponentProps<typeof ChartContainer>["children"];
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2>
          <span className="font-semibold">{title}</span> <span className="text-muted-foreground">{detail}</span>
        </h2>
        <div className="flex gap-4">
          {series.map((s) => (
            <button
              key={s.key}
              aria-pressed={!hidden.has(s.key)}
              title={hidden.has(s.key) ? `Show ${s.label}` : `Hide ${s.label}`}
              onClick={() => toggle(s.key)}
              className={cn(
                "flex items-center gap-1.5 rounded-sm text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                hidden.has(s.key) && "text-muted-foreground line-through opacity-60",
              )}
            >
              <span className="h-0.5 w-3" style={{ background: s.color }} />
              {s.label}
            </button>
          ))}
        </div>
      </div>
      <ChartContainer config={configOf(series)} className="aspect-auto h-56 w-full">
        {children(series.filter((s) => !hidden.has(s.key)))}
      </ChartContainer>
    </section>
  );
}
