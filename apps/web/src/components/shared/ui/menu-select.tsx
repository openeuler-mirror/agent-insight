'use client';

import { Check, ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/shared/utils';

interface MenuChoice {
  value: string;
  label: string;
}

const optionSelector = 'button[role="menuitemradio"]';

export function MenuSelect({ title, value, choices, change, active = false, disabled = false }: {
  title: string; value: string; choices: readonly MenuChoice[]; change(value: string): void; active?: boolean; disabled?: boolean;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<'menu' | 'first' | 'last'>('menu');
  const typeahead = useRef({ text: '', at: 0 });
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const button = trigger.current;
    const panel = menu.current;
    if (!open || !button || !panel) return;

    function position() {
      if (!button || !panel) return;
      const { clientWidth, clientHeight } = document.documentElement;
      const anchor = button.getBoundingClientRect();
      const gap = 4;
      const edge = 8;
      const below = clientHeight - anchor.bottom - gap - edge;
      const above = anchor.top - gap - edge;
      const opensAbove = panel.scrollHeight > below && above > below;
      const left = Math.max(edge, Math.min(anchor.left, clientWidth - panel.offsetWidth - edge));
      Object.assign(panel.style, {
        left: left + 'px',
        top: opensAbove ? 'auto' : anchor.bottom + gap + 'px',
        bottom: opensAbove ? clientHeight - anchor.top + gap + 'px' : 'auto',
        maxHeight: Math.max(0, opensAbove ? above : below) + 'px',
      });
    }

    position();
    const items = panel.querySelectorAll<HTMLButtonElement>(optionSelector);
    const initial = focusOnOpen.current === 'first' ? items[0]
      : focusOnOpen.current === 'last' ? items[items.length - 1] : panel;
    panel.scrollTop = focusOnOpen.current === 'last' ? panel.scrollHeight : 0;
    initial?.focus({ preventScroll: true });
    typeahead.current = { text: '', at: 0 };
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  function close() {
    menu.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(optionSelector));
    const current = items.findIndex(item => item === document.activeElement);
    let next: HTMLButtonElement | undefined;
    switch (event.key) {
      case 'ArrowDown': next = items[(current + 1) % items.length]; break;
      case 'ArrowUp': next = items[current <= 0 ? items.length - 1 : current - 1]; break;
      case 'Home': next = items[0]; break;
      case 'End': next = items[items.length - 1]; break;
      default: {
        if (event.key.length !== 1 || event.key === ' ' || event.metaKey || event.ctrlKey || event.altKey) return;
        const now = Date.now();
        const previous = typeahead.current;
        const text = (now - previous.at < 750 ? previous.text : '') + event.key.toLocaleLowerCase();
        typeahead.current = { text, at: now };
        const prefix = [...text].every(letter => letter === text[0]) ? text[0] : text;
        const start = prefix.length === 1 ? current + 1 : Math.max(current, 0);
        next = [...items.slice(start), ...items.slice(0, start)]
          .find(item => item.textContent?.toLocaleLowerCase().startsWith(prefix));
      }
    }
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  return <>
    <button ref={trigger} type="button" disabled={disabled} aria-label={title} aria-haspopup="menu" aria-expanded={open}
      aria-controls={menuId} popoverTarget={menuId} onClick={event => { focusOnOpen.current = event.detail === 0 ? 'first' : 'menu'; }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        focusOnOpen.current = event.key === 'ArrowUp' ? 'last' : 'first';
        menu.current?.showPopover();
      }}
      className={cn('inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
        active ? 'border-primary-border bg-primary-subtle text-primary' : 'border-border bg-card text-foreground hover:bg-background-secondary')}>
      <span className={cn('font-medium', !active && 'text-foreground-muted')}>{title}</span>
      <span className="max-w-56 truncate">{choices.find(choice => choice.value === value)?.label ?? value}</span>
      <ChevronDown className="size-3 shrink-0 text-foreground-muted" aria-hidden />
    </button>
    <div ref={menu} id={menuId} role="menu" aria-label={title} tabIndex={-1} popover="auto"
      onToggle={event => setOpen(event.newState === 'open')} onKeyDown={navigate}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
      }}
      className={cn('fixed inset-auto m-0 w-max min-w-40 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-md border border-card-border bg-card p-1 text-foreground shadow-md outline-none backdrop:pointer-events-auto backdrop:bg-transparent',
        !open && 'invisible')}>
      <div role="group">
        {choices.map(choice => <button key={choice.value} type="button" role="menuitemradio"
          aria-checked={choice.value === value} tabIndex={-1} onPointerMove={event => {
            if (event.pointerType === 'mouse') event.currentTarget.focus({ preventScroll: true });
          }}
          onClick={() => {
            close();
            if (choice.value !== value) change(choice.value);
          }}
          className="relative flex w-full cursor-pointer items-center gap-2 rounded-sm py-1.5 pl-8 pr-2 text-left text-sm outline-none focus:bg-primary-subtle focus:text-primary">
          {choice.value === value && <Check className="absolute left-2 size-3.5" aria-hidden />}
          <span className="truncate">{choice.label}</span>
        </button>)}
      </div>
    </div>
  </>;
}
