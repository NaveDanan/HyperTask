import { useI18nStore, useTr } from '@/i18n';
import { hyperDatabaseCellDateLabel, hyperDatabaseCheckboxLabel } from '../../HyperCellCodec';
import { HyperMentionInput } from '@/features/hyper-people/HyperMentionInput';
import { HyperMentionText } from '@/features/hyper-people/HyperMentionText';
import { HyperPeopleTextProperty } from '@/features/hyper-people/HyperPeopleTextProperty';
import { HyperReminderButton } from '@/features/hyper-reminders/HyperReminderButton';
import { useEffect, useRef, useState } from 'react';
import { useHyperUnsavedGuard } from '@/features/tabs/HyperTabGuards';
import { CalendarDays, CheckSquare, Clock, Copy, Hash, Link, Link2, ListChecks, Paperclip, Tags, Trash2, Type } from 'lucide-react';
import { FieldType } from '@shared/protobuf/hyper-database2/field_entities_pb';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/reui/badge';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { hyperMediaFileMime } from '../HyperMediaFileMime';
import { hyperBoardOptionColor } from './hyperBoardColors';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';
import type { HyperDatabaseController } from '../../HyperDatabaseController';
import type { HyperDatabaseState } from '../../HyperDatabaseTypes';
import { hyperBoardTitle } from './hyperBoardModel';

function hyperBoardFieldIcon(type: FieldType) {
  switch (type) {
    case FieldType.SingleSelect: case FieldType.MultiSelect: return Tags;
    case FieldType.DateTime: case FieldType.CreatedTime: case FieldType.LastEditedTime: return CalendarDays;
    case FieldType.Checkbox: return CheckSquare;
    case FieldType.Checklist: return ListChecks;
    case FieldType.Number: return Hash;
    case FieldType.URL: return Link2;
    case FieldType.Relation: return Link;
    case FieldType.Media: return Paperclip;
    case FieldType.Time: return Clock;
    default: return Type;
  }
}
export function HyperBoardCardDetail({ controller, state, rowId, sourceLink, returnFocus, onClose }: { controller: HyperDatabaseController; state: HyperDatabaseState; rowId: string | null; /** Read-only source of a Task Hub mirror, kept out of the editable fields. */ sourceLink?: string; returnFocus: HTMLElement | null; onClose: () => void }) {
  const { tr } = useTr();
  const locale = useI18nStore(state => state.locale);
  const primary = state.fields.find(field => field.isPrimary);
  const titleCell = rowId && primary ? state.cells[rowId]?.[primary.id] : undefined;
  const titleReady = Boolean(titleCell && !titleCell.error);
  const title = rowId ? hyperBoardTitle(state, rowId) : '';
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);
  const dirty = useRef(false);
  const draftRow = useRef(rowId);
  useHyperUnsavedGuard(busy || (rowId !== null && draft !== title), controller.viewId);
  useEffect(() => {
    if (draftRow.current !== rowId) { draftRow.current = rowId; dirty.current = false; }
    if (!dirty.current) setDraft(title);
  }, [rowId, title]);
  useEffect(() => { if (rowId) void controller.loadRows([rowId]).catch(() => toast.error(tr('hyperDatabase.loadCardPropertiesError'))); }, [controller, rowId, state.fields]);
  useEffect(() => { if (rowId && state.status === 'ready' && !state.rows[rowId]) onClose(); }, [rowId, state.rows, state.status, onClose]);
  const saveTitle = async () => {
    if (!dirty.current || !rowId || !primary || !titleReady || busy) return;
    setBusy(true);
    try { await controller.updateCell(rowId, primary.id, { kind: 'text', text: draft }); if (draftRow.current === rowId) dirty.current = false; }
    catch { toast.error(tr('hyperDatabase.saveCardTitleError')); }
    finally { setBusy(false); }
  };
  return <Sheet open={Boolean(rowId)} onOpenChange={open => { if (!open) onClose(); }}>
    <SheetContent side="right" className="w-[480px] max-w-full sm:max-w-[480px] data-[side=right]:w-[480px] data-[side=right]:sm:max-w-[480px]" finalFocus={() => returnFocus}>
      <SheetHeader className="pe-12"><SheetTitle className="sr-only">{tr('hyperDatabase.cardDetails')}</SheetTitle><SheetDescription className="sr-only">{tr('hyperDatabase.cardProperties')}</SheetDescription><HyperMentionInput aria-label={tr('hyperDatabase.cardTitle')} className="h-10 border-0 px-0 text-xl font-semibold shadow-none focus-visible:ring-0 md:text-xl dark:bg-transparent" placeholder={tr('hyperDatabase.untitled')} disabled={busy || !titleReady} value={draft} onChange={event => { setDraft(event.target.value); dirty.current = true; }} onBlur={() => void saveTitle()} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.blur(); } }} /></SheetHeader>
      <div className="grid grid-cols-[140px_1fr] items-start gap-x-3 gap-y-1 overflow-y-auto px-4 text-sm">
        {state.fields.filter(field => !field.isPrimary).map(field => { const Icon = hyperBoardFieldIcon(field.type); const cell = rowId ? state.cells[rowId]?.[field.id] : undefined; return <div key={field.id} className="contents"><div className="flex min-h-8 items-center gap-2 text-muted-foreground"><Icon className="size-4 shrink-0" /><span className="truncate" dir="auto">{field.name}</span></div><div className="flex min-h-8 flex-wrap items-center gap-1 break-words py-1" title={cell?.error}>{cell ? cell.error ? <span className="text-destructive">{cell.error}</span> : cell.kind === 'text' && rowId ? <HyperPeopleTextProperty controller={controller} rowId={rowId} field={field} value={cell.text} /> : (cell.kind === 'singleSelect' || cell.kind === 'multiSelect') && cell.selected.length ? cell.selected.map(option => <Badge key={option.id} size="sm" className={hyperBoardOptionColor(option.color).badge}><bdi>{option.name}</bdi></Badge>) : cell.kind === 'media' && cell.files.length ? cell.files.map(file => <span key={file.id || file.name} title={file.name} className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs"><HyperFileTypeIcon name={file.name} mimeType={hyperMediaFileMime(file.fileType)} size={14} /><span dir="auto" className="truncate">{file.name}</span></span>) : cell.display ? <bdi><HyperMentionText value={cell.kind === 'checkbox' ? hyperDatabaseCheckboxLabel(cell.display, tr) : hyperDatabaseCellDateLabel(cell, field.proto, locale)} /></bdi> : <span className="text-muted-foreground">{tr('hyperDatabase.empty')}</span> : <Skeleton className="h-4 w-3/4" />}</div></div>; })}
        {sourceLink && <div className="contents"><div className="flex min-h-8 items-center gap-2 text-muted-foreground"><Link2 className="size-4 shrink-0" /><span className="truncate">{tr('hyperDatabase.source')}</span></div><div className="flex min-h-8 min-w-0 items-center py-1">{/^https?:\/\//i.test(sourceLink) ? <button type="button" className="min-w-0 truncate text-start text-primary underline-offset-4 hover:underline focus-visible:underline" title={sourceLink} dir="ltr" onClick={() => void window.hypertask.shell.openExternal(sourceLink).catch(() => toast.error(tr('hyperDatabase.openSourceError')))}>{sourceLink}</button> : <span className="min-w-0 select-text break-all" dir="ltr">{sourceLink}</span>}</div></div>}
      </div>
      <SheetFooter className="flex-row flex-wrap border-t border-border">{rowId && <HyperReminderButton reminder={{ kind: 'task', title: draft, target: { viewId: controller.viewId, itemId: rowId } }} />}<Button variant="outline" size="sm" disabled={busy} onClick={async () => { if (!rowId) return; setBusy(true); try { await controller.duplicateRow(rowId); toast.success(tr('hyperDatabase.cardDuplicated')); } catch { toast.error(tr('hyperDatabase.duplicateCardError')); } finally { setBusy(false); } }}><Copy className="size-4" />{tr('hyperDatabase.duplicate')}</Button><Button variant="destructive" size="sm" disabled={busy} onClick={async () => { if (!rowId) return; setBusy(true); try { await controller.deleteRows([rowId]); onClose(); } catch { toast.error(tr('hyperDatabase.deleteCardError')); } finally { setBusy(false); } }}><Trash2 className="size-4" />{tr('hyperDatabase.delete')}</Button></SheetFooter>
    </SheetContent>
  </Sheet>;
}
