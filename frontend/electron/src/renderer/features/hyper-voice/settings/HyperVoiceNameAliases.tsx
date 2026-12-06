import { ArrowRight, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { hyperVoiceNameAliasKey, type HyperVoiceNameAlias } from '@shared/HyperVoiceNameAliases';
import { SettingsRow } from '@/features/settings/appearance/appearance-layout';
import { useTr } from '@/i18n';
import { Button } from '../ui/button';

export function HyperVoiceNameAliases() {
  const { tr } = useTr();
  const t = (key: string) => tr('hyperVoiceNameAliases.' + key);
  const api = window.hypertask?.assistant;
  const [aliases, setAliases] = useState<readonly HyperVoiceNameAlias[] | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const revision = useRef(0);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      const current = ++revision.current;
      if (!api) { setError(true); return; }
      void api.listVoiceNames().then(
        names => {
          if (live && current === revision.current) { setAliases(names); setError(false); }
        },
        () => { if (live && current === revision.current) setError(true); },
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { live = false; window.removeEventListener('focus', refresh); };
  }, [api]);

  const remove = async (alias: HyperVoiceNameAlias, index: number) => {
    if (!api) return;
    ++revision.current;
    setPending(true);
    setError(false);
    try {
      setAliases(await api.removeVoiceName(alias.spokenName));
      requestAnimationFrame(() => {
        const buttons = list.current?.querySelectorAll('button');
        (buttons?.[Math.min(index, buttons.length - 1)] ?? heading.current)?.focus();
      });
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <SettingsRow
      title={<span ref={heading} tabIndex={-1}>{t('title')}</span>}
      description={t('description')}
    >
      {aliases && aliases.length > 0 && (
        <ul ref={list} className="mt-3 divide-y divide-border/60 rounded-lg border border-border/70 bg-background/40">
          {aliases.map((alias, index) => (
            <li key={hyperVoiceNameAliasKey(alias.spokenName)} className="flex items-center gap-2 p-2">
              <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 text-sm">
                <bdi className="break-words ps-1 font-medium">{alias.spokenName}</bdi>
                <ArrowRight className="size-3.5 text-muted-foreground hyper-mirror-icon" aria-hidden="true" />
                <div className="min-w-0">
                  <bdi className="block break-words">{alias.name}</bdi>
                  <bdi className="block break-all text-xs text-muted-foreground">{alias.email}</bdi>
                </div>
              </div>
              <Button
                type="button" variant="ghost" size="icon-sm" disabled={pending}
                aria-label={tr('hyperVoiceNameAliases.removeName', { namedArgs: { name: alias.spokenName } })}
                title={t('remove')} onClick={() => void remove(alias, index)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted-foreground empty:hidden" role="status">
        {!error && (aliases === undefined ? t('loading') : aliases === null ? t('signIn') : !aliases.length ? t('empty') : '')}
      </p>
      {error && <p className="mt-2 text-xs text-destructive" role="alert">{t('error')}</p>}
    </SettingsRow>
  );
}
