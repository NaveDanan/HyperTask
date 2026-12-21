import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import type { HyperAppProgram, HyperWidget, HyperWidgetProps } from '@shared/HyperAppProgram';
import type { useHyperAppProjects } from './useHyperAppProjects';
import type { useHyperAppFiles } from './useHyperAppFiles';

export interface HyperAppSession {
  project: ReturnType<typeof useHyperAppProjects>;
  files: ReturnType<typeof useHyperAppFiles>;
  data: Record<string, unknown>;
  change: (key: string, value: unknown) => void | boolean;
}
interface HyperRuntimeSession extends HyperAppSession {
  program: HyperAppProgram;
  selections: Record<string, string | number>;
  select: (id: string, value: string | number) => void;
}
export const HyperAppContext = createContext<HyperRuntimeSession | null>(null);

// The Word preview follows the version/week on screen. Reopening starts at the latest.
export function useHyperSelection<T extends number | string>(id: string | undefined, initial: T): [T, (next: T) => void] {
  const { selections, select } = useContext(HyperAppContext)!;
  const key = id ?? '';
  return [(selections[key] ?? initial) as T, next => select(key, next)];
}

export function useHyperValue<T>(key: string, initial: T): [T, (next: T) => void] {
  const { data, change } = useContext(HyperAppContext)!;
  return [Object.hasOwn(data, key) ? data[key] as T : initial, next => change(key, next)];
}

export function useToday() {
  const [date, set] = useState(() => format(new Date(), 'yyyy-MM-dd'));
  useEffect(() => {
    const timer = setInterval(() => set(format(new Date(), 'yyyy-MM-dd')), 30_000);
    return () => clearInterval(timer);
  }, []);
  return date;
}

export function HyperAppPanel({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return <section className={'ha-panel' + (wide ? ' ha-wide' : '')}>
    <h3 dir="auto">{title}</h3>{children}
  </section>;
}

export type WidgetProps<K extends HyperWidget> = { props: HyperWidgetProps<K>; statementId: string };
