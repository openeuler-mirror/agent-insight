'use client';
import { MenuSelect } from './menu-select';
export function Select({label, value, options, onChange, active, className}: {label?: string; className?: string; value: string; options: {value: string; label: string}[]; onChange(value: string): void; active?: boolean}) {
 return <span className={className}><MenuSelect title={label ?? ''} value={value} choices={options} change={onChange} active={active} /></span>;
}
