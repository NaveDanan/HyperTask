import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { tr } from '@/i18n';
import type { PluginArguments } from '@/features/tabs/plugin';

export function useHyperReminderRow(
  request: PluginArguments | undefined,
  ready: boolean,
  rows: readonly string[],
  open: (id: string) => void,
) {
  const handled = useRef<PluginArguments | undefined>(undefined);
  useEffect(() => {
    if (!request?.rowId || !ready || handled.current === request) return;
    handled.current = request;
    if (rows.includes(request.rowId)) open(request.rowId);
    else toast.error(tr('reminders.targetMissing'));
  }, [request, ready, rows, open]);
}
