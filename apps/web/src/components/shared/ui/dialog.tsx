'use client';
import { createContext, useContext, useEffect, useId, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { useI18n } from '@/i18n/provider';
const State = createContext<{open: boolean; change(open: boolean): void; title: string; description: string}>({open:false,change(){},title:'',description:''});
export function Dialog({open,onOpenChange,children}: {open: boolean; onOpenChange(open: boolean): void; children: ReactNode}) {
 const id=useId();return <State value={{open,change:onOpenChange,title:id+'-title',description:id+'-description'}}>{children}</State>;
}
export function DialogContent({children,className,onCloseAutoFocus,...props}: HTMLAttributes<HTMLDialogElement> & {onCloseAutoFocus?(event: {preventDefault():void}):void}) {
 const state=useContext(State);const ref=useRef<HTMLDialogElement>(null);const {t}=useI18n();
 const restore=useRef(onCloseAutoFocus);restore.current=onCloseAutoFocus;
 useEffect(()=>{const el=ref.current;if(!el)return;if(state.open&&!el.open)el.showModal();else if(!state.open&&el.open)el.close();return ()=>{if(el.open)el.close();restore.current?.({preventDefault(){}});};},[state.open]);
 if(!state.open)return null;
 return <dialog {...props} ref={ref} aria-labelledby={state.title} aria-describedby={state.description}
  onCancel={event=>{event.preventDefault();state.change(false);}} onClick={event=>{if(event.target!==event.currentTarget)return;const b=event.currentTarget.getBoundingClientRect();if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)state.change(false);}}
  className={cn('fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-card-border bg-card p-6 text-foreground shadow-lg backdrop:bg-black/40 open:grid open:gap-4',className)}>
  {children}<button type="button" aria-label={t('common.close')} onClick={()=>state.change(false)} className="absolute right-3 top-3 rounded-sm p-1 text-foreground-muted hover:bg-background-secondary"><X size={16}/></button>
 </dialog>;
}
export function DialogHeader(props: HTMLAttributes<HTMLDivElement>){return <div {...props} className={cn('flex flex-col gap-2',props.className)}/>;}
export function DialogFooter(props: HTMLAttributes<HTMLDivElement>){return <div {...props} className={cn('flex justify-end gap-2',props.className)}/>;}
export function DialogTitle(props: HTMLAttributes<HTMLHeadingElement>){const s=useContext(State);return <h2 {...props} id={s.title} className={cn('text-lg font-semibold',props.className)}/>;}
export function DialogDescription(props: HTMLAttributes<HTMLParagraphElement>){const s=useContext(State);return <p {...props} id={s.description} className={cn('text-sm text-foreground-secondary',props.className)}/>;}
