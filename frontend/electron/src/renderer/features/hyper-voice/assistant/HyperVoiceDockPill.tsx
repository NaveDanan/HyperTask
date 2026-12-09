import { Maximize2 } from 'lucide-react';
import { useTr } from '@/i18n';
import { HyperVoiceSphere, type HyperVoiceSpherePhase } from './HyperVoiceSphere';
import { HYPER_VOICE_DOCK_PILL, type HyperVoiceDockSignal } from './HyperVoiceDock';

const SIGNAL_LABEL_KEYS: Record<HyperVoiceDockSignal, string> = {
  thinking: 'hyperVoice.assistant.dock.thinking',
  done: 'hyperVoice.assistant.dock.done',
  'needs-you': 'hyperVoice.assistant.dock.needsYou',
  failed: 'hyperVoice.assistant.dock.failed',
};

/**
 * The semi-collapsed voice overlay in the screen corner while Hyper-Bot works: a small sphere, a short status, and an
 * expand control. A pulsing dot marks an answer or a request that needs the owner. Clicking anywhere on it expands it.
 */
export function HyperVoiceDockPill(props: {
  readonly phase: HyperVoiceSpherePhase;
  readonly signal: HyperVoiceDockSignal | null;
  readonly botName: string | null;
  readonly onExpand: () => void;
}) {
  const { tr } = useTr();
  const signal = props.signal ?? 'thinking';
  const attention = signal !== 'thinking';
  const { width, height, inset } = HYPER_VOICE_DOCK_PILL;

  return (
    <div
      className="hva-dock"
      data-signal={signal}
      // Pinned to the window's bottom-right (also in RTL), where main shrinks and grows the window around it.
      style={{ width: width - inset * 2, height: height - inset * 2, right: inset, bottom: inset }}
      onClick={props.onExpand}
    >
      <span className="hva-dock__sphere">
        <HyperVoiceSphere phase={props.phase} size={34} decorative />
        {attention && <span className="hva-dock__dot" data-signal={signal} aria-hidden="true" />}
      </span>
      <span className="hva-dock__text" role="status" aria-live="polite">
        <span key={signal} className="hva-dock__label">{tr(SIGNAL_LABEL_KEYS[signal])}</span>
        {props.botName && (
          <span className="hva-dock__bot" dir="auto">
            {props.botName}
          </span>
        )}
      </span>
      <button
        type="button"
        className="hva-dock__expand"
        aria-label={tr('hyperVoice.assistant.dock.expand')}
        title={tr('hyperVoice.assistant.dock.expand')}
        onClick={(event) => {
          event.stopPropagation();
          props.onExpand();
        }}
      >
        <Maximize2 className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
