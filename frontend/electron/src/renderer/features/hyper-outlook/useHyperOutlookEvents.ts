import { useI18nStore } from '@/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createStore, useStore } from 'zustand';
import { HyperOutlookClosed } from '@shared/HyperOutlookPresence';
import type { HyperOutlookEvent, HyperOutlookStatus } from '@shared/api';
import type { EventCalendarRangeInfo } from '@/components/reui/event-calendar/event-calendar-types';
import { hyperCalendarError } from '@/features/hyper-database/views/calendar/HyperCalendarData';
import { hyperOutlookClient } from './hyper-outlook-client';
import { hyperOutlookMapEvents } from './HyperOutlookData';
import { HyperOutlookUnavailable } from './HyperOutlookReason';
interface HyperOutlookState { items: HyperOutlookEvent[]; status: HyperOutlookStatus | null; error: string | null; refreshing: boolean; lastSyncedAt: Date | null }
const hyperOutlookVisible = () => true;
export function useHyperOutlookEvents(viewId: string, enabled: boolean, timeZone: string, visible = hyperOutlookVisible) {
  const [store] = useState(() => createStore<HyperOutlookState>(() => ({ items: [], status: null, error: null, refreshing: false, lastSyncedAt: null })));
  const state = useStore(store);
  const [shown, setShown] = useState(() => { try { return localStorage.getItem(`hyper.calendar.outlook.${viewId}`) !== 'false'; } catch { return true; } });
  const [range, setRange] = useState<EventCalendarRangeInfo | null>(null);
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  // Every Outlook read is served by Outlook's UI thread. Only an explicit refresh (the button, a save) asks Outlook to
  // scan again; waking up (focus, visibility, reconnection) reuses a scan that Outlook's change token still vouches for.
  const forced = useRef(false);
  const refresh = useCallback(() => { forced.current = true; setRevision(value => value + 1); }, []);
  const wake = useCallback(() => setRevision(value => value + 1), []);
  const toggle = useCallback((value: boolean) => { setShown(value); try { localStorage.setItem(`hyper.calendar.outlook.${viewId}`, String(value)); } catch { /* Session toggle still works. */ } }, [viewId]);
  const onRangeChange = useCallback((info: EventCalendarRangeInfo) => setRange(previous => previous?.range.start.getTime() === info.range.start.getTime() && previous.range.end.getTime() === info.range.end.getTime() ? previous : info), []);
  useEffect(() => {
    if (!enabled) return;
    const version = ++request.current;
    let stop: (() => void) | undefined;
    store.setState({ refreshing: true });
    void (async () => {
      const status = await hyperOutlookClient.status();
      if (request.current !== version) return;
      store.setState({ status });
      if (!status.available) { store.setState({ error: status.reason ?? HyperOutlookUnavailable, items: [] }); return; }
      if (shown && range) {
        const force = forced.current; forced.current = false;
        stop = hyperOutlookClient.subscribe({ start: range.range.start.toISOString(), end: range.range.end.toISOString() },
          items => { if (request.current === version) store.setState({ items, lastSyncedAt: new Date(), refreshing: false, error: null, status }); },
          error => { if (request.current === version) store.setState({ items: [], error: hyperCalendarError(error), refreshing: false,
            status: { available: false, userName: '', email: '', reason: hyperCalendarError(error) } }); }, force);
      }
      if (request.current === version && !stop) store.setState({ error: null });
    })().catch(error => { if (request.current === version) store.setState({ error: hyperCalendarError(error), status: { available: false, userName: '', email: '', reason: hyperCalendarError(error) } }); })
      .finally(() => { if (request.current === version && !stop) store.setState({ refreshing: false }); });
    return () => { stop?.(); if (request.current === version) request.current++; };
  }, [enabled, range, shown, revision, store]);
  useEffect(() => {
    if (!enabled) return;
    const tick = () => { if (document.visibilityState === 'visible' && visible() && !store.getState().refreshing) wake(); };

    window.addEventListener('focus', tick); document.addEventListener('visibilitychange', tick);
    return () => { window.removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, [enabled, wake, visible, store]);
  useEffect(() => {
    if (!enabled) return;
    return window.hypertask?.outlook?.onPresence?.(presence => {
      if (presence.connected) wake();
      else if (!presence.running) {
        request.current++;
        store.setState({ items: [], refreshing: false, error: HyperOutlookClosed, status: { available: false, userName: '', email: '', reason: HyperOutlookClosed } });
      }
    });
  }, [enabled, wake, store]);
  // Private and untitled items get their fallback title while mapping, so a language switch remaps them.
  const locale = useI18nStore(i18n => i18n.locale);
  const events = useMemo(() => enabled && shown ? hyperOutlookMapEvents(state.items, timeZone) : [], [enabled, shown, state.items, timeZone, locale]);
  // A write returns the event as Outlook now holds it; swapping it in updates the chip without a list round trip.
  const replace = useCallback((item: HyperOutlookEvent) => store.setState(current => ({ items: current.items.map(row => row.id === item.id ? item : row) })), [store]);
  return { ...state, events, shown, toggle, refresh, onRangeChange, replace };
}
