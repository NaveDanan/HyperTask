import type { HyperBotsFileCheck } from '@shared/HyperBots';
import { useTr } from '@/i18n';

const DESIGN_ITEMS = new Set(['pictures', 'shapes', 'headers', 'footers', 'tables', 'frames', 'borders', 'styles']);
/** Faults on the rendered pages (HyperWordPages), each worded with the page it is on (`value`) where it has one. */
const PAGE_FAULTS = new Set(['pictures_lost', 'colour_lost', 'fills_lost', 'border_lost', 'blank', 'text_off']);

/** Whether a reply hands over a Word file HyperTask found faults in: its own words then replace the model's. */
export const hyperBotHasFileFaults = (checks: readonly HyperBotsFileCheck[] | undefined) => Boolean(checks?.some(check => check.faults.length));

/**
 * What HyperTask itself checked in the Word files a reply hands over, in the owner's language: the faults of a file it
 * delivered marked for review (a lost design, lines not translated, other review faults), or that a file kept the
 * original's design, or that it could not be checked.
 */
export function HyperBotFileChecks({ checks }: { checks: readonly HyperBotsFileCheck[] }) {
  const { tr } = useTr();
  const faulty = checks.filter(check => check.faults.length);
  const fault = (row: HyperBotsFileCheck['faults'][number], check: HyperBotsFileCheck) => {
    if (row.code === 'design_missing') {
      const item = tr(`hyperBots.fileCheck.items.${row.value && DESIGN_ITEMS.has(row.value) ? row.value : 'other'}`);
      return tr('hyperBots.fileCheck.designMissing', { namedArgs: { item, source: check.designSource ?? '' } });
    }
    if (row.code === 'not_edited') return tr('hyperBots.fileCheck.notEdited');
    if (row.code.startsWith('page_')) {
      const kind = row.code.slice(5);
      return tr(`hyperBots.fileCheck.page.${PAGE_FAULTS.has(kind) ? kind : 'other'}`, { namedArgs: { page: row.value ?? '?' } });
    }
    const namedArgs = { line: row.block || '?', text: row.text ?? '' };
    if (row.code === 'frame_changed') return tr('hyperBots.fileCheck.frameChanged', { namedArgs: { ...namedArgs, value: row.value ?? '' } });
    const key = row.code === 'untranslated' ? 'untranslated' : row.code === 'placeholder' ? 'placeholder' : 'problem';
    return tr(`hyperBots.fileCheck.${key}`, { namedArgs });
  };
  // Translated lines in frames keep left-to-right paragraph direction, so Word keeps the frames in place.
  // A Word file built anew while an attached one has a logo or layout it lacks: said under the reply, never instead of it.
  const newDocument = (check: HyperBotsFileCheck) => tr('hyperBots.fileCheck.newDocument', { namedArgs: { name: check.name, source: check.newFrom ?? '' } });
  const framedLeft = (check: HyperBotsFileCheck) => tr('hyperBots.fileCheck.framedLeft', { namedArgs: { name: check.name, count: check.framedLeft ?? 0 } });
  if (faulty.length) {
    return <div className="hb-file-checks is-fault" role="note">
      {/* A file is attached marked only when one has a fault of its own; otherwise no changed copy was saved. */}
      <p dir="auto">{tr(faulty.some(check => check.faults.some(row => row.code !== 'not_edited')) ? 'hyperBots.fileCheck.faultIntro' : 'hyperBots.fileCheck.notEditedIntro')}</p>
      {faulty.map(check => <div key={check.digest + check.name}>
        <p dir="auto"><bdi>{check.name}</bdi></p>
        <ul>
          {check.faults.map((row, index) => <li key={index} dir="auto">{fault(row, check)}</li>)}
          {check.more > 0 && <li dir="auto">{tr('hyperBots.fileCheck.more', { namedArgs: { count: check.more } })}</li>}
        </ul>
      </div>)}
      {/* Another file of the same reply that could not be checked keeps its notice. */}
      {checks.filter(check => !check.faults.length && check.unchecked).map(check =>
        <p key={'unchecked' + check.digest + check.name} dir="auto">{tr('hyperBots.fileCheck.unchecked', { namedArgs: { name: check.name } })}</p>)}
      {checks.filter(check => check.framedLeft).map(check => <p key={'framed' + check.digest + check.name} dir="auto">{framedLeft(check)}</p>)}
      {checks.filter(check => check.newFrom).map(check => <p key={'new' + check.digest + check.name} dir="auto">{newDocument(check)}</p>)}
    </div>;
  }
  const lines = checks.flatMap(check => [...check.unchecked ? [tr('hyperBots.fileCheck.unchecked', { namedArgs: { name: check.name } })]
    : [...check.designSource ? [tr('hyperBots.fileCheck.designKept', { namedArgs: { name: check.name, source: check.designSource } })] : [],
      ...check.framedLeft ? [framedLeft(check)] : []], ...check.newFrom ? [newDocument(check)] : []]);
  return lines.length ? <div className="hb-file-checks" role="note">{lines.map((line, index) => <p key={index} dir="auto">{line}</p>)}</div> : null;
}
