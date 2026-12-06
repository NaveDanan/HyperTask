import { tr, useI18nStore } from '@/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import type { EventCalendarRangeInfo } from '@/components/reui/event-calendar/event-calendar-types';
import { HyperGeneralCalendarOverlay, hyperProjectCalendarDisplayEvents, type HyperProjectCalendarItem } from './HyperGeneralCalendarOverlay';
import { hyperCalendarSeconds } from './HyperCalendarData';

export function useHyperProjectCalendarEvents(enabled: boolean, views: readonly ViewPB[], timeZone: string, generalDatabaseId: string) {
  const [state, setState] = useState<{ events: HyperProjectCalendarItem[]; error: string | null }>({ events: [], error: null });
  const overlay = useMemo(() => new HyperGeneralCalendarOverlay(timeZone, (events, error) => setState({ events, error })), [timeZone]);
  useEffect(() => { if (!enabled) return; overlay.start(); return () => overlay.dispose(); }, [enabled, overlay]);
  useEffect(() => { if (enabled) overlay.setSources(views); }, [enabled, overlay, views]);
  const onRangeChange = useCallback((info: EventCalendarRangeInfo) => overlay.setRange(hyperCalendarSeconds(info.range.start), hyperCalendarSeconds(info.range.end)), [overlay]);
  const refresh = useCallback(() => overlay.refresh(), [overlay]);
  // The cache keeps raw titles; untitled rows get their fallback here, so a language switch relabels them at once.
  const locale = useI18nStore(store => store.locale);
  const events = useMemo(() => enabled ? hyperProjectCalendarDisplayEvents(state.events.filter(event => event.data?.databaseId !== generalDatabaseId), tr('hyperDatabase.untitled')) : [], [enabled, state.events, generalDatabaseId, locale]);
  return { events, error: enabled ? state.error : null, refresh, onRangeChange };
}
