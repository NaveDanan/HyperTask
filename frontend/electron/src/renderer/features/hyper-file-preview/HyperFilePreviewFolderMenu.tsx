// The folder menu of the preview's breadcrumbs: the folder's files, the one on show checked. Follows t3code
// (apps/web/src/components/files/FileBreadcrumbs.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { HyperBotFileTarget } from '@shared/HyperBotFiles';
import { useTr } from '@/i18n';
import { HyperFileTypeIcon } from '@/components/HyperFileTypeIcon';
import { HyperBotFileNameText } from '@/features/hyper-bots/HyperBotFileCard';
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { hyperFilePreviewFileKey, hyperFilePreviewSiblings, type HyperFilePreviewEntry, type HyperFilePreviewFiles } from './HyperFilePreviewFiles';

export function HyperFilePreviewFolderMenu({ files, folder, target, onOpen }: {
  files: HyperFilePreviewFiles;
  /** The folder's name, as the breadcrumb shows it. */
  folder: string;
  target: HyperBotFileTarget;
  onOpen: (entry: HyperFilePreviewEntry) => void;
}) {
  const { tr } = useTr();
  const [open, setOpen] = useState(false);
  const siblings = hyperFilePreviewSiblings(files, target);
  const current = hyperFilePreviewFileKey(target);
  const byKey = new Map((siblings ?? []).map(entry => [hyperFilePreviewFileKey(entry.target), entry]));
  return <DropdownMenu open={open} onOpenChange={next => {
    setOpen(next);
    // A list that failed or was never read is read again when its menu opens.
    if (next && (files.errorKey || files.entries === null) && !files.loading) files.refresh();
  }}>
    <DropdownMenuTrigger render={<button type="button" className="hfp-crumbs__menu" aria-label={tr('hyperBots.preview.browseFolder', { namedArgs: { folder } })} />}>
      <ChevronRight className="hyper-mirror-icon" aria-hidden="true" />
    </DropdownMenuTrigger>
    {open && <DropdownMenuContent align="start" className="hfp-crumbs__popup w-auto max-w-80 min-w-48">
      <DropdownMenuGroup>
        {siblings === null && files.loading ? <DropdownMenuItem disabled>{tr('hyperBots.preview.loadingFolder')}</DropdownMenuItem>
          : siblings === null || (files.errorKey && siblings.length === 0) ? <DropdownMenuItem closeOnClick={false} onClick={files.refresh}>{tr('hyperBots.preview.retryFolder')}</DropdownMenuItem>
          : siblings.length === 0 ? <DropdownMenuItem disabled>{tr('hyperBots.preview.folderEmpty')}</DropdownMenuItem>
          : <DropdownMenuRadioGroup value={current} onValueChange={value => {
            const entry = byKey.get(String(value));
            setOpen(false);
            if (entry) onOpen(entry);
          }}>
            {siblings.map(entry => {
              const key = hyperFilePreviewFileKey(entry.target);
              return <DropdownMenuRadioItem key={key} value={key} closeOnClick aria-current={key === current ? 'page' : undefined}>
                <HyperFileTypeIcon name={entry.target.name} size={14} variant="inline" />
                <span className="min-w-0 flex-1 truncate"><HyperBotFileNameText name={entry.target.name} /></span>
              </DropdownMenuRadioItem>;
            })}
          </DropdownMenuRadioGroup>}
      </DropdownMenuGroup>
    </DropdownMenuContent>}
  </DropdownMenu>;
}
