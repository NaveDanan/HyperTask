// Ported from t3code (apps/web/src/components/files/BrowserDocumentFrame.tsx), Copyright (c) 2026 T3 Tools Inc., MIT License. See NOTICE.md.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HYPER_HTML_PREVIEW_ALLOW, HYPER_HTML_PREVIEW_SANDBOX } from '@shared/HyperHtmlPreview';
import { useTr } from '@/i18n';
import { HyperFilePreviewFailure, HyperFilePreviewLoading } from './HyperFilePreviewChrome';
import { hyperWatchHtmlPreviewFocus } from './HyperHtmlPreviewFocus';

/** HTML files open as a rendered page, with a toggle to their source, as in the reference viewer. */
export function hyperFilePreviewIsHtml(name: string) {
  return /\.html?$/i.test(name);
}

type HyperHtmlPage = { readonly data: Uint8Array; readonly url?: string; readonly failed?: true };

/**
 * Shows an HTML file as a page. The file may come from a model or from anywhere the owner found it, so it runs
 * isolated (shared/HyperHtmlPreview.ts): its scripts run with an opaque origin and nothing from outside the file
 * loads. Unlike the reference viewer, pages cannot reach the network, so the panel says so.
 */
export default function HyperFilePreviewHtml({ data, name }: { readonly data: Uint8Array; readonly name: string }) {
  const { tr } = useTr();
  // The whole file renders (reads are already capped), not only the part the source view shows.
  const html = useMemo(() => new TextDecoder('utf-8').decode(data), [data]);
  const [page, setPage] = useState<HyperHtmlPage | null>(null);
  const [retry, setRetry] = useState(0);
  // A page that pulled the keyboard away from the owner starts again, without the standing a click gave it.
  const [reloads, setReloads] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const reload = useCallback(() => setReloads(value => value + 1), []);

  useEffect(() => {
    let live = true, opened: string | undefined;
    const api = window.hypertask?.hyperApps;
    // Main ends the page's process if it is still running after the frame is gone (a page stuck in a loop).
    const close = (url: string) => { void api?.closeHtmlPreview?.({ url }).catch(() => undefined); };
    if (!api?.openHtmlPreview) { setPage({ data, failed: true }); return; }
    void api.openHtmlPreview({ html }).then(
      result => {
        if (result.ok && !live) { close(result.value.url); return; }
        if (result.ok) opened = result.value.url;
        if (live) setPage(result.ok ? { data, url: result.value.url } : { data, failed: true });
      },
      () => { if (live) setPage({ data, failed: true }); },
    );
    return () => { live = false; if (opened) close(opened); };
  }, [data, html, retry]);

  const current = page?.data === data ? page : null;
  const shown = current && !current.failed ? current.url : undefined;
  useEffect(() => frame.current && shown ? hyperWatchHtmlPreviewFocus(frame.current, reload) : undefined, [shown, reloads, reload]);
  if (!current) return <HyperFilePreviewLoading />;
  if (current.failed || !current.url) {
    return <HyperFilePreviewFailure message={tr('hyperBots.preview.htmlError')} onRetry={() => { setPage(null); setRetry(value => value + 1); }} />;
  }
  return <div className="flex min-h-0 flex-1 flex-col outline-none" tabIndex={-1}>
    <p role="note" className="shrink-0 border-b border-border/60 px-3 py-1.5 text-[0.6875rem] text-muted-foreground" dir="auto">
      {tr('hyperBots.preview.htmlOffline')}
    </p>
    <iframe
      ref={frame}
      key={`${current.url}#${reloads}`}
      src={current.url}
      title={tr('hyperBots.preview.contentOf', { namedArgs: { name } })}
      // Never allow-same-origin: the opaque origin keeps the page out of HyperTask's storage and bridge.
      sandbox={HYPER_HTML_PREVIEW_SANDBOX}
      allow={HYPER_HTML_PREVIEW_ALLOW}
      referrerPolicy="no-referrer"
      data-hyper-html-preview=""
      className="min-h-0 w-full flex-1 border-0"
      // Pages are written for a light canvas; a transparent page over a dark panel would be unreadable.
      style={{ colorScheme: 'light', backgroundColor: '#ffffff' }}
    />
  </div>;
}
