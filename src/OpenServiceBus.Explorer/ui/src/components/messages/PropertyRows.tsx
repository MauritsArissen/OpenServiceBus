import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PropRow } from "@/lib/draft";

export function PropertyRows({ rows, onChange }: { rows: PropRow[]; onChange: (rows: PropRow[]) => void }) {
  const patch = (i: number, change: Partial<PropRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="font-semibold">Application properties</h3>
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...rows, { key: "", value: "" }])}>Add property</Button>
      </div>
      {rows.length === 0 && <p className="text-xs text-muted-foreground">None</p>}
      <div className="space-y-1.5">
        {rows.map((row, i) => (
          <div key={i} className="flex gap-1.5">
            <Input value={row.key} placeholder="Key" aria-label="Property key" onChange={(e) => patch(i, { key: e.target.value })} className="font-mono md:text-xs" />
            <Input value={row.value} placeholder="Value" aria-label="Property value" onChange={(e) => patch(i, { value: e.target.value })} className="font-mono md:text-xs" />
            <Button type="button" variant="ghost" size="icon" onClick={() => onChange(rows.filter((_, j) => j !== i))} aria-label="Remove property">
              <XIcon />
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
