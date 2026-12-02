import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ViewPB } from '@shared/protobuf/hyper-folder/view_pb';
import type { EventCalendarRangeInfo } from '@/components/reui/event-calendar/event-calendar-types';
import { HyperGeneralCalendarOverlay, type HyperProjectCalendarItem } from './HyperGeneralCalendarOverlay';
import { hyperCalendarSeconds } from './HyperCalendarData';

export function useHyperProjectCalendarEvents(enabled: boolean, views: readonly ViewPB[], timeZone: string, generalDatabaseId: string) {
  const [state, setState] = useState<{ events: HyperProjectCalendarItem[]; error: string | null }>({ events: [], error: null });
  const overlay = useMemo(() => new HyperGeneralCalendarOverlay(timeZone, (events, error) => setState({ events, error })), [timeZone]);
  useEffect(() => { if (!enabled) return; overlay.start(); return () => overlay.dispose(); }, [enabled, overlay]);
  useEffect(() => { if (enabled) overlay.setSources(views); }, [enabled, overlay, views]);
  const onRangeChange = useCallback((info: EventCalendarRangeInfo) => overlay.setRange(hyperCalendarSeconds(info.range.start), hyperCalendarSeconds(info.range.end)), [overlay]);
  const refresh = useCallback(() => overlay.refresh(), [overlay]);
  const events = useMemo(() => enabled ? state.events.filter(event => event.data?.databaseId !== generalDatabaseId) : [], [enabled, state.events, generalDatabaseId]);
  return { events, error: enabled ? state.error : null, refresh, onRangeChange };
}
