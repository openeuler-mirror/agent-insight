import { ChoiceSelect } from '@/components/shared/ui/choice-select';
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
    <ChoiceSelect label={label} id={id} className="w-full" value={value} disabled={disabled} required={required} onValueChange={onChange}>
      {children}
    </ChoiceSelect>
  </label>;
}
