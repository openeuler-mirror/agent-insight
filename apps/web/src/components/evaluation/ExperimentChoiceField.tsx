import type { ReactNode } from 'react';

export function ExperimentChoiceField({ label, value, children, onChange, disabled, required, id }: {
  label: string;
  value: string;
  children: ReactNode;
  onChange(value: string): void;
  disabled?: boolean;
  required?: boolean;
  id?: string;
}) {
  return <label className="block space-y-1 text-sm" htmlFor={id}>
    <span>{label}</span>
    <select id={id} className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
      value={value} disabled={disabled} required={required} onChange={event => onChange(event.target.value)}>
      {children}
    </select>
  </label>;
}
