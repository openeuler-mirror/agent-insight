'use client';

import { Check, ChevronDown, Search, X } from 'lucide-react';
import {
  Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent, type ReactNode,
} from 'react';
import { useI18n } from '@/i18n/provider';
import { cn } from '@/lib/shared/utils';

interface Choice {
  value: string;
  label: string;
  description?: string;
  detail?: string;
  keywords?: string;
  disabled?: boolean;
}

interface TriggerProps {
  label: string;
  id?: string;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  onOpenChange?(open: boolean): void;
}

interface PopupProps extends TriggerProps {
  text: string;
  badge?: ReactNode;
  listId?: string;
  panelClassName?: string;
  children(close: () => void): ReactNode;
}

// Keep popups inside their owning dialog, but out of the layout and clipping ancestors.
export function ChoicePopup({ label, id, className, disabled, required, onOpenChange,
  text, badge, listId, panelClassName, children }: PopupProps) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const panel = popup.current;
    const button = trigger.current;
    if (!open || !panel || !button) return;
    function position() {
      if (!panel || !button) return;
      const rect = button.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      const below = clientHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const up = below < Math.min(288, panel.scrollHeight + 2) && above > below;
      panel.style.minWidth = Math.min(clientWidth - 16, Math.max(180, rect.width)) + 'px';
      panel.style.maxHeight = Math.max(0, Math.min(288, up ? above : below)) + 'px';
      panel.style.left = Math.max(8, Math.min(rect.left, clientWidth - panel.offsetWidth - 8)) + 'px';
      panel.style.top = up ? 'auto' : rect.bottom + 4 + 'px';
      panel.style.bottom = up ? clientHeight - rect.top + 4 + 'px' : 'auto';
    }
    position();
    const initial = panel.querySelector<HTMLElement>('[data-initial-focus]') ?? panel;
    initial.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(button);
    observer.observe(panel);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  function close() {
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }
  return <>
    <button type="button" ref={trigger} id={id} disabled={disabled} title={text}
      role={listId ? 'combobox' : undefined} aria-label={label} aria-expanded={open}
      aria-haspopup={listId ? 'listbox' : 'dialog'} aria-controls={open && listId ? listId : panelId}
      aria-required={listId && required ? true : undefined} popoverTarget={panelId}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          popup.current?.showPopover();
        }
      }}
      className={cn('inline-flex h-9 min-w-0 max-w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input-border bg-input px-2.5 text-left text-sm font-normal text-foreground hover:border-border-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50', className)}>
      <span className="min-w-0 truncate">{text}</span>
      {badge}
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-foreground-muted" />
    </button>
    <div ref={popup} id={panelId} tabIndex={-1} popover="auto" role={listId ? undefined : 'dialog'} aria-label={label}
      onToggle={event => {
        const visible = event.newState === 'open';
        setOpen(visible);
        onOpenChange?.(visible);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'Tab' && listId) {
          const more = event.currentTarget.querySelector<HTMLButtonElement>('[data-more]');
          if (more && !event.shiftKey && event.target !== more) {
            event.preventDefault();
            more.focus();
          } else if (!event.shiftKey || !more || event.target !== more) close();
        }
      }}
      className={cn('fixed inset-auto m-0 max-h-72 w-max max-w-[min(30rem,calc(100vw-1rem))] overflow-auto overscroll-contain rounded-lg border border-border bg-card p-1 text-left text-sm font-normal text-foreground shadow-lg outline-none',
        open ? 'flex flex-col overflow-hidden' : 'invisible', panelClassName)}>
      {open && children(close)}
    </div>
  </>;
}

// Support the existing form fields, including fragments of localized <option> elements.
function optionList(children: ReactNode): Choice[] {
  const result: Choice[] = [];
  Children.forEach(children, child => {
    if (!isValidElement<{ children?: ReactNode; value?: string | number; disabled?: boolean }>(child)) return;
    if (child.type === Fragment) result.push(...optionList(child.props.children));
    if (child.type === 'option') {
      const label = Children.toArray(child.props.children).join('');
      result.push({ value: String(child.props.value ?? label), label, disabled: child.props.disabled });
    }
  });
  return result;
}

interface SelectProps extends TriggerProps {
  value?: string | number;
  defaultValue?: string | number;
  name?: string;
  children?: ReactNode;
  options?: readonly Choice[];
  onValueChange?(value: string): void;
  displayValue?: string;
  placeholder?: string;
  emptyText?: string;
  loading?: boolean;
  onSearch?(query: string): void;
  searchPlaceholder?: string;
  onLoadMore?(): void;
  onClear?(): void;
  clearLabel?: string;
  allowCustom?: boolean;
}

export function ChoiceSelect({ value, name, defaultValue, onValueChange, options, children,
  displayValue, placeholder, emptyText, loading, onSearch, searchPlaceholder, onLoadMore,
  onClear, clearLabel, allowCustom, ...trigger }: SelectProps) {
  const listId = useId();
  const id = trigger.id ?? listId + '-trigger';
  const choices = options ?? optionList(children);
  const [local, setLocal] = useState<string>();
  const current = String(value ?? local ?? defaultValue ?? choices.find(item => !item.disabled)?.value ?? '');
  const selected = choices.find(choice => choice.value === current);
  const text = displayValue ?? selected?.label ?? placeholder ?? current;
  const field = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const form = field.current?.form;
    if (!form) return;
    const reset = () => setLocal(undefined);
    form.addEventListener('reset', reset);
    return () => form.removeEventListener('reset', reset);
  }, []);
  function select(next: string) {
    if (value === undefined) setLocal(next);
    if (next !== current) onValueChange?.(next);
  }
  const canClear = !!onClear && !!current && !trigger.disabled;
  const popup = <ChoicePopup {...trigger} id={id} text={text} listId={listId}
    className={cn(trigger.className, canClear && 'w-full [&>span]:pr-6')}>
    {close => <ChoiceList label={trigger.label} id={listId} choices={choices} current={current}
      emptyText={emptyText} loading={loading} onSearch={onSearch} searchPlaceholder={searchPlaceholder}
      onLoadMore={onLoadMore} allowCustom={allowCustom} onSelect={next => { close(); select(next); }} />}
  </ChoicePopup>;
  return <>
    {onClear ? <div className="relative min-w-0">{popup}
      {canClear && <button type="button" aria-label={clearLabel} className="absolute inset-y-0 right-7 px-1 text-foreground-muted hover:text-foreground"
        onClick={onClear}><X size={14} /></button>}
    </div> : popup}
    {(name || trigger.required) && <select ref={field} name={name} value={current} required={trigger.required}
      disabled={trigger.disabled} tabIndex={-1} className="sr-only" aria-hidden="true" onChange={event => select(event.target.value)}
      onInvalid={event => {
        event.preventDefault();
        document.getElementById(id)?.focus();
      }}>
      {choices.map(choice => <option key={choice.value} disabled={choice.disabled} value={choice.value}>{choice.label}</option>)}
    </select>}
  </>;
}

type ListProps = Pick<SelectProps, 'label' | 'emptyText' | 'loading' | 'onSearch' | 'searchPlaceholder' | 'onLoadMore' | 'allowCustom'> & {
  choices: readonly Choice[];
  id: string;
  current: string;
  onSelect(value: string): void;
};

export function ChoiceSearch({ value, onChange, label, placeholder, listId, activeId, onKeyDown }: {
  value: string;
  onChange(value: string): void;
  label?: string;
  placeholder?: string;
  listId?: string;
  activeId?: string;
  onKeyDown?(event: KeyboardEvent<HTMLInputElement>): void;
}) {
  const { t } = useI18n();
  const hint = placeholder ?? t('common.choiceSearch');
  return <div className="relative mb-1 shrink-0 border-b border-border bg-card p-1">
    <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-foreground-muted" aria-hidden />
    <input type="search" autoComplete="off" maxLength={200} data-initial-focus
      placeholder={hint} aria-label={label ?? hint} aria-controls={listId} aria-activedescendant={activeId}
      value={value} onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') event.preventDefault();
        onKeyDown?.(event);
      }}
      className="h-8 w-full min-w-48 pl-7! text-sm" />
  </div>;
}

function ChoiceList({ label, id, choices, current, emptyText, loading, onSearch,
  searchPlaceholder, onLoadMore, allowCustom, onSelect }: ListProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(current);
  const term = query.trim().toLocaleLowerCase();
  const matches = term && !onSearch ? choices.filter(item =>
    [item.label, item.detail, item.description, item.keywords].some(part => part?.toLocaleLowerCase().includes(term))) : choices;
  const items = term && allowCustom && !matches.some(item => item.value === query.trim())
    ? [...matches, { label: query.trim(), value: query.trim() }] : matches;
  const enabled = items.filter(item => !item.disabled);
  const active = enabled.find(item => item.value === cursor) ?? enabled[0];
  const activeIndex = active && items.indexOf(active);
  const activeId = activeIndex === undefined ? undefined : id + '-' + activeIndex;

  useLayoutEffect(() => {
    const item = activeId && document.getElementById(activeId);
    const list = item && item.parentElement;
    if (!item || !list) return;
    // The popup may shrink after positioning. Scroll only its list, never the underlying form.
    const reveal = () => {
      const top = item.offsetTop;
      const bottom = top + item.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [activeId, query]);

  function navigate(event: KeyboardEvent) {
    if (loading || !active) return;
    if (event.key === 'Enter') {
      onSelect(active.value);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    setCursor(enabled[(enabled.indexOf(active) + step + enabled.length) % enabled.length].value);
  }

  return <>
    <ChoiceSearch placeholder={searchPlaceholder} listId={id} activeId={activeId} value={query} onKeyDown={navigate}
      onChange={value => { setQuery(value); setCursor(undefined); onSearch?.(value); }} />
    <div id={id} role="listbox" aria-label={label} tabIndex={-1}
      aria-activedescendant={activeId} aria-busy={loading} className="relative overflow-auto overscroll-contain outline-none">
      {items.map((item, index) => <button type="button" role="option" aria-selected={item.value === current}
        id={id + '-' + index} key={item.value} title={item.label} disabled={item.disabled || loading} tabIndex={-1}
        className={cn('relative flex w-full cursor-pointer flex-col rounded-md py-2 pr-2 pl-7 text-left hover:bg-background-secondary disabled:cursor-not-allowed disabled:opacity-50',
          activeIndex === index && 'bg-primary-subtle text-primary')}
        onMouseDown={event => event.preventDefault()} onClick={() => onSelect(item.value)}>
        {item.value === current && <Check className="absolute left-2 top-2.5 size-3.5 text-primary" aria-hidden />}
        <span className="flex w-full items-center gap-2"><span className="min-w-0 flex-1 wrap-anywhere">{item.label}</span>
          {item.detail && <span className="shrink-0 text-xs text-foreground-muted">{item.detail}</span>}
        </span>
        {item.description && <span className="mt-0.5 line-clamp-2 text-xs wrap-anywhere text-foreground-muted">{item.description}</span>}
      </button>)}
    </div>
    {(loading || !items.length) && <div role="status" className="p-2 text-sm text-foreground-muted">
      {loading ? t('common.loading') : emptyText ?? t('common.choiceEmpty')}
    </div>}
    {onLoadMore && !loading && <button type="button" data-more className="block w-full rounded-md p-2 text-primary hover:bg-background-secondary"
      onClick={event => {
        event.currentTarget.parentElement?.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
        onLoadMore();
      }}>{t('common.choiceMore')}</button>}
  </>;
}
