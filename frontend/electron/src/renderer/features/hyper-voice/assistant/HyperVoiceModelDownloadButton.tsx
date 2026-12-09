// The setup card's Whisper button: starts the download, then becomes its stop control while the progress stays visible.
import { LoaderCircle, Square } from 'lucide-react';
import { useTr } from '@/i18n';
import { Button } from '@/components/ui/button';
import type { HyperVoiceModelDownloadView } from './HyperVoiceModelDownload';

export function HyperVoiceModelDownloadButton(props: {
  readonly view: HyperVoiceModelDownloadView;
  readonly onStart: () => void;
  readonly onStop: () => void;
}) {
  const { tr } = useTr();
  const { view } = props;
  if (view.kind === 'idle') {
    // The stopped state lives in the button, so the fixed-size overlay card never grows.
    return (
      <>
        <Button type="button" size="sm" onClick={props.onStart}>
          {view.stopped ? (
            <>
              <Square className="size-3 fill-current" aria-hidden="true" />
              {tr('hyperVoiceAssistant.downloadStopped')}
              <span className="opacity-80">· {tr('hyperVoiceAssistant.clickToDownloadAgain')}</span>
            </>
          ) : (
            tr('hyperVoiceAssistant.enableLocalWhisper')
          )}
        </Button>
        <span role="status" className="sr-only">
          {view.stopped ? tr('hyperVoiceAssistant.downloadStoppedDetail') : ''}
        </span>
      </>
    );
  }
  const stopping = view.kind === 'stopping';
  const label =
    view.kind === 'stopping'
      ? tr('hyperVoiceAssistant.stoppingDownload')
      : view.kind === 'verifying'
        ? tr('hyperVoiceAssistant.verifyingModel')
        : view.percent !== null
          ? tr('hyperVoiceAssistant.downloadingProgress', { namedArgs: { percent: view.percent } })
          : tr('hyperVoiceAssistant.downloadingModel');
  const fill = view.kind === 'downloading' ? view.percent : view.kind === 'verifying' ? 100 : null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="relative overflow-hidden"
      disabled={stopping}
      onClick={props.onStop}
      data-testid="hyper-voice-model-download-stop"
    >
      {fill !== null && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 start-0 bg-primary/25 transition-[width] duration-500"
          style={{ width: `${fill}%` }}
        />
      )}
      <span className="relative inline-flex min-w-0 items-center gap-1.5">
        <LoaderCircle
          className={stopping ? 'size-3.5 animate-spin' : 'size-3.5 animate-spin group-hover/button:hidden group-focus-visible/button:hidden'}
          aria-hidden="true"
        />
        {!stopping && (
          <Square
            className="hidden size-3 fill-current text-destructive group-hover/button:block group-focus-visible/button:block"
            aria-hidden="true"
          />
        )}
        <span className="truncate">{label}</span>
        {!stopping && (
          <span className="shrink-0 text-muted-foreground group-hover/button:text-foreground">
            · {tr('hyperVoiceAssistant.clickToStop')}
          </span>
        )}
      </span>
    </Button>
  );
}
