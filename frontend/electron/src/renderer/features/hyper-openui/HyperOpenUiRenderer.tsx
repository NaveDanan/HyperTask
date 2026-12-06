import { Component, useCallback, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from 'react';
import {
  BuiltinActionType,
  Renderer,
  type ActionEvent,
  type OpenUIError,
  type RendererProps,
} from '@openuidev/react-lang';
import { DirectionProvider, useDirection } from '@base-ui/react/direction-provider';
import { hyperOpenUiSourceProblems } from '@shared/HyperOpenUiSpec';
import { cn } from '@/lib/utils';
import {
  HyperOpenUiActionSourceContext,
  hyperOpenUiChatReactLibrary,
  hyperOpenUiDocumentReactLibrary,
} from './HyperOpenUiLibrary';
import { useTr } from '@/i18n';

export type HyperOpenUiSurface = 'chat' | 'document';

export interface HyperOpenUiActionEvent extends ActionEvent {
  /**
   * Program identity of the clicked Button or ListItem: its statement id, or the parser's component id
   * (`stmt.N`) for inline and conditional nodes.
   */
  sourceStatementId?: string;
}

export interface HyperOpenUiProps {
  code: string;
  surface: HyperOpenUiSurface;
  direction?: 'ltr' | 'rtl';
  isStreaming?: boolean;
  onAction?: (event: HyperOpenUiActionEvent) => void;
  onNavigateView?: (viewId: string, label?: string) => void;
  toolProvider?: RendererProps['toolProvider'];
  initialState?: Record<string, unknown>;
  onStateUpdate?: (state: Record<string, unknown>) => void;
  onError?: (errors: OpenUIError[]) => void;
  className?: string;
}

function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/** Shown instead of model UI that cannot be displayed, with the raw OpenUI Lang source for reference. */
function HyperOpenUiFallback({ source }: { source: string }) {
  const { tr } = useTr();
  return (
    <div role="alert" data-hyper-openui-fallback className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs">
      <p className="m-0 text-destructive">{tr('hyperOpenBot.interactive.viewFailed')}</p>
      <details className="mt-1">
        <summary className="cursor-pointer text-muted-foreground">{tr('hyperOpenBot.interactive.showRawContent')}</summary>
        <pre dir="ltr" className="mt-1 text-start max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-foreground">
          {source}
        </pre>
      </details>
    </div>
  );
}

/** Catches render errors from untrusted model UI and shows the raw OpenUI Lang source instead. */
export class HyperOpenUiErrorBoundary extends Component<
  { resetKey: string; source: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error boundary prevents untrusted/malformed model UI from crashing the chat or document surface.
  }

  render() {
    if (this.state.failed) return <HyperOpenUiFallback source={this.props.source} />;
    return this.props.children;
  }
}

/** True when a rendered panel shows nothing: no text, controls, or graphics. */
function renderedNothing(element: HTMLElement): boolean {
  if (element.textContent?.trim()) return false;
  return !element.querySelector('input, textarea, select, button, svg, img, canvas, [role="progressbar"], [role="separator"], hr');
}

export function HyperOpenUi({
  code,
  surface,
  direction,
  isStreaming = false,
  onAction,
  onNavigateView,
  toolProvider,
  initialState,
  onStateUpdate,
  onError,
  className,
}: HyperOpenUiProps) {
  const inheritedDirection = useDirection();
  const sourceStatementIdRef = useRef<string | undefined>(undefined);
  const library = surface === 'document' ? hyperOpenUiDocumentReactLibrary : hyperOpenUiChatReactLibrary;
  // Chat replies are complete programs: anything the lenient parser would guess at is shown as the fallback.
  // Every surface is held to the expansion budget, which bounds the work of rendering.
  const strict = surface === 'chat' && !isStreaming;
  const problems = useMemo(() => hyperOpenUiSourceProblems(code, { syntax: strict }), [code, strict]);
  const panel = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState<string | null>(null);

  // A chat panel that renders nothing on its first display (e.g. every component failed validation) shows
  // the fallback instead of an empty box. Later updates may legitimately hide content.
  useLayoutEffect(() => {
    if (!strict || problems.length || !panel.current) return;
    setEmpty(renderedNothing(panel.current) ? code : null);
  }, [code, strict, problems]);

  const handleAction = useCallback(
    (event: ActionEvent) => {
      // Read, not cleared: every step of a multi-step action comes from the same click.
      const sourceStatementId = sourceStatementIdRef.current;

      if (event.type === BuiltinActionType.OpenUrl) {
        const safeUrl = safeExternalUrl(event.params?.url);
        if (safeUrl && typeof window !== 'undefined') {
          void window.hypertask?.shell?.openExternal?.(safeUrl);
        }
        return;
      }

      if (event.type === 'NavigateView') {
        const viewId = typeof event.params?.viewId === 'string' ? event.params.viewId.trim() : '';
        const label = typeof event.params?.label === 'string' ? event.params.label : undefined;
        if (viewId) onNavigateView?.(viewId, label);
        return;
      }

      onAction?.({ ...event, ...(sourceStatementId ? { sourceStatementId } : {}) });
    },
    [onAction, onNavigateView],
  );

  if (!code.trim()) return null;

  return (
    <div
      data-hyper-openui={surface}
      dir={direction ?? 'auto'}
      className={cn('hyper-openui min-w-0', surface === 'document' && 'hyper-openui--document', className)}
    >
      {problems.length || empty === code ? (
        <HyperOpenUiFallback source={code} />
      ) : (
        <HyperOpenUiErrorBoundary resetKey={`${surface}:${code}`} source={code}>
          <HyperOpenUiActionSourceContext.Provider value={sourceStatementIdRef}>
            <div ref={panel} className="contents">
              <DirectionProvider direction={direction ?? inheritedDirection}><Renderer
                library={library}
                response={code}
                isStreaming={isStreaming}
                onAction={handleAction}
                toolProvider={surface === 'document' ? (toolProvider ?? null) : null}
                initialState={initialState}
                onStateUpdate={onStateUpdate}
                onError={onError}
                publishObservability={false}
              /></DirectionProvider>
            </div>
          </HyperOpenUiActionSourceContext.Provider>
        </HyperOpenUiErrorBoundary>
      )}
    </div>
  );
}
