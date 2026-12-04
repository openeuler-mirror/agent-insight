'use client';

import { createContext, useCallback, useContext, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';

const ListSession = createContext<{
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
  filtersOpen: boolean | undefined;
  setFiltersOpen(value: boolean): void;
  bindAccount(key: string): void;
} | null>(null);

export function TraceListSession({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState<boolean>();
  const account = useRef<string>(undefined);
  const bindAccount = useCallback((key: string) => {
    if (account.current !== undefined && account.current !== key) {
      setSelected([]);
      setFiltersOpen(undefined);
    }
    account.current = key;
  }, []);
  return <ListSession.Provider value={{ selected, setSelected, filtersOpen, setFiltersOpen, bindAccount }}>
    {children}
  </ListSession.Provider>;
}

export function useTraceListSession() {
  const session = useContext(ListSession);
  if (!session) throw new Error('Trace list state requires the Trace layout.');
  return session;
}
