// Messages for write-back outcomes (M5 E1.5, E1.10). The wording follows the spec's tables; every message
// names the write's own source.
import type { HyperHubStatusPreview, HyperHubStatusRejectCode, HyperHubWriteSource } from '@shared/HyperTaskHub';
import { tr } from '@/i18n';

const name: Record<HyperHubWriteSource, string> = { jira: 'Jira', newsletter: 'Newsletter' };

/** Why a preview or a send was refused. */
export function hyperWriteRejectText(code: HyperHubStatusRejectCode | 'rejected' | (string & {}), source: HyperHubWriteSource): string {
  const s = name[source];
  switch (code) {
    case 'disabled': return tr('hyperTaskHub.writeback.disabled', { namedArgs: { source: s } });
    case 'offline': return tr('hyperTaskHub.writeback.offline', { namedArgs: { source: s } });
    case 'forbidden': return tr('hyperTaskHub.writeback.forbidden', { namedArgs: { source: s } });
    case 'reconnect': return tr('hyperTaskHub.writeback.reconnect', { namedArgs: { source: s } });
    case 'not-found': return tr(source === 'jira' ? 'hyperTaskHub.writeback.jiraItemUnavailable' : 'hyperTaskHub.writeback.newsletterItemUnavailable');
    case 'not-leaf': return tr('hyperTaskHub.writeback.parentRow');
    case 'unsupported': return tr('hyperTaskHub.writeback.unsupported', { namedArgs: { source: s } });
    case 'held': return tr('hyperTaskHub.writeback.stillWaiting', { namedArgs: { source: s } });
    case 'no-actions': return tr('hyperTaskHub.writeback.noActions', { namedArgs: { source: s } });
    case 'scope-changed': return tr('hyperTaskHub.writeback.scopeChanged');
    case 'revision-conflict': return tr('hyperTaskHub.page.revisionConflict');
    case 'access-denied': return tr('hyperTaskHub.writeback.recordUnavailable', { namedArgs: { source: s } });
    case 'unavailable': return tr('hyperTaskHub.writeback.serviceUnavailable');
    case 'rejected': return tr('hyperTaskHub.writeback.refused', { namedArgs: { source: s } });
    case 'invalid': return tr('hyperTaskHub.page.invalid');
    default: return `${s} could not be updated.`;
  }
}

/** The conflict alert (E1.10): the source changed between the preview and the send. */
export function hyperWriteConflictText(preview: HyperHubStatusPreview): string {
  const label = preview.target.key ?? preview.target.title;
  return tr('hyperTaskHub.writeback.statusChanged', { namedArgs: { label, source: name[preview.source], status: preview.current.name } });
}
