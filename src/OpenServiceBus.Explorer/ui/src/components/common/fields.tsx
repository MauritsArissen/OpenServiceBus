import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

const LABEL = "text-xs font-medium text-muted-foreground";

type Common = { label: string; hint?: React.ReactNode; className?: string };

export function LabeledField({
  label, hint, className, children,
}: Common & { children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <Field className={cn("gap-1", className)}>
      <FieldLabel htmlFor={id} className={LABEL}>{label}</FieldLabel>
      {children(id)}
      {hint && <FieldDescription className="text-xs">{hint}</FieldDescription>}
    </Field>
  );
}

export function TextField({
  value, onChange, placeholder, mono, disabled, autoFocus, ...common
}: Common & {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  mono?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <LabeledField {...common}>
      {(id) => (
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          className={cn(mono && "font-mono md:text-xs")}
        />
      )}
    </LabeledField>
  );
}

export function NumberField({
  value, onChange, placeholder, min, max, ...common
}: Common & {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  min?: number;
  max?: number;
}) {
  return (
    <LabeledField {...common}>
      {(id) => (
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="tabular-nums"
        />
      )}
    </LabeledField>
  );
}

export function SelectField({
  value, onChange, options, placeholder, mono, ...common
}: Common & {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  placeholder?: string;
  mono?: boolean;
}) {
  return (
    <LabeledField {...common}>
      {(id) => (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={id} className={cn("w-full", mono && "font-mono text-xs")}>
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value} className={cn(mono && "font-mono text-xs")}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </LabeledField>
  );
}

export function SwitchField({
  label, hint, checked, onChange,
}: Common & { checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <div>
        <label htmlFor={id} className="cursor-pointer">{label}</label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}
