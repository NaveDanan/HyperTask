import { useEffect, useId, useRef, useState } from 'react';
import { Check, PenLine, Plus, Signature, Trash2 } from 'lucide-react';
import { HYPER_SIGNATURE_CAPACITY, HYPER_SIGNATURE_LENGTH, hyperEditSignature, hyperSignatureImages, hyperSignatureText, hyperShiftSignatureImages,
  type HyperSignature, type HyperSignatureChange, type HyperSignatureImage, type HyperSignaturePart, type HyperSignatureSettings } from '@shared/HyperOutlookSignatures';
import { useTr } from '@/i18n';
import { SettingsGroup, SettingsRow, SettingsSection } from '@/components/app/settings-layout';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { HyperSignatureImages } from './HyperSignatureImages';

function SignaturePreview({ parts }: { parts: HyperSignaturePart[] }) {
  const { tr } = useTr();
  return <div dir="auto" className="max-h-56 select-text overflow-auto rounded-md border bg-white px-3 py-2 text-sm whitespace-pre-wrap text-black [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
    {parts.map(({ text, href, bold, italic, underline, color, logo }, index) =>
      <span key={index} title={href} style={{ color: color ?? (href ? '#185abd' : undefined), fontWeight: bold ? 700 : undefined,
        fontStyle: italic ? 'italic' : undefined, textDecoration: underline || href ? 'underline' : undefined }}>
        {logo && <img className="inline-block max-h-40 max-w-full object-contain" alt={tr('hyperSettings.signatures.logo')}
          src={'data:' + logo.mime + ';base64,' + logo.data} width={logo.width} />}
        {text}
      </span>)}
  </div>;
}

type Draft = { item?: HyperSignature; name: string; text: string; plain: boolean; images: HyperSignatureImage[] };
export function HyperSignatureSettingsPanel({ connected, checking }: { connected: boolean; checking: boolean }) {
  const { tr } = useTr();
  const [settings, setSettings] = useState<HyperSignatureSettings>();
  const [draft, setDraft] = useState<Draft>();
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const id = useId();

  useEffect(() => {
    if (!connected) return;
    const request = ++generation.current;
    setBusy(true);
    setError('');
    void window.hypertask.outlook.signatures().then(result => {
      if (request !== generation.current) return;
      if (result.ok) setSettings(result.value);
      else setError('load');
    }).catch(() => { if (request === generation.current) setError('load'); })
      .finally(() => { if (request === generation.current) setBusy(false); });
    return () => { generation.current++; };
  }, [connected, revision]);

  async function change(update: HyperSignatureChange) {
    if (busy) return;
    setBusy(true);
    setError('');
    const request = ++generation.current;
    try {
      const result = await window.hypertask.outlook.signatures(update);
      if (request !== generation.current) return;
      if (!result.ok) { setError(result.kind === 'state' ? 'changed' : 'failed'); return; }
      setSettings(result.value);
      setDraft(undefined);
      setRemoving(undefined);
    } catch { if (request === generation.current) setError('failed'); }
    finally { if (request === generation.current) setBusy(false); }
  }

  const locked = busy || !!draft || !!removing;
  const preview = draft ? hyperEditSignature(draft.item?.parts ?? [], draft.text, draft.plain, draft.images) : [];
  const duplicate = draft && settings?.items.some(s => s.id !== draft.item?.id && s.name.toLowerCase() === draft.name.trim().toLowerCase());
  const canSave = draft?.name.trim() && !duplicate && (draft.text.trim() || preview.some(p => p.logo));
  const editor = settings && draft && <form className="flex flex-col gap-3" onSubmit={event => {
    event.preventDefault();
    if (canSave && !processing) void change({ action: 'save', revision: settings.revision, id: draft.item?.id, name: draft.name.trim(), text: draft.text,
      plain: draft.plain, images: draft.images });
  }}>
    <label htmlFor={id + '-name'} className="text-sm font-medium">{tr('hyperSettings.signatures.name')}</label>
    <Input id={id + '-name'} required maxLength={100} autoFocus dir="auto" value={draft.name} aria-invalid={!!duplicate} disabled={busy || processing}
      onChange={event => setDraft({ ...draft, name: event.currentTarget.value })} />
    {duplicate && <p role="alert" className="text-xs text-destructive">{tr('hyperSettings.signatures.duplicate')}</p>}
    <label htmlFor={id + '-text'} className="text-sm font-medium">{tr('hyperSettings.signatures.text')}</label>
    <Textarea ref={textarea} id={id + '-text'} maxLength={HYPER_SIGNATURE_LENGTH} rows={4} className="max-h-64" value={draft.text}
      dir="auto" disabled={busy || processing} onChange={event => {
        const text = event.currentTarget.value;
        setDraft({ ...draft, text, images: hyperShiftSignatureImages(draft.images, draft.text, text) });
      }} />
    <HyperSignatureImages images={draft.images} disabled={busy || processing} cursor={() => textarea.current?.selectionStart ?? draft.text.length}
      onProcessing={setProcessing} onChange={images => setDraft({ ...draft, images })} />
    {draft.item?.parts.some(part => part.bold || part.italic || part.underline || part.color || part.href) &&
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={draft.plain} disabled={busy || processing}
        onChange={event => setDraft({ ...draft, plain: event.currentTarget.checked })} />{tr('hyperSettings.signatures.plain')}</label>}
    {(draft.text || draft.images.length > 0) && <><span className="text-xs text-muted-foreground">{tr('hyperSettings.signatures.preview')}</span><SignaturePreview parts={preview} /></>}
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={busy || processing} onClick={() => setDraft(undefined)}>{tr('hyperSettings.signatures.cancel')}</Button>
      <Button type="submit" size="sm" disabled={busy || processing || !canSave}>{tr('hyperSettings.signatures.save')}</Button>
    </div>
  </form>;

  const title = tr('hyperSettings.signatures.enable');
  return <SettingsSection title={tr('hyperSettings.signatures.title')}>
    <SettingsGroup>
      <SettingsRow label={title} description={connected && settings
        ? <>{tr('hyperSettings.signatures.description')} <bdi>{settings.account}</bdi></>
        : tr(checking || busy ? 'hyperSettings.signatures.loading' : connected ? 'hyperSettings.signatures.unavailable' : 'hyperSettings.signatures.connect')}
        control={<Switch aria-label={title} checked={settings?.enabled ?? true} disabled={!connected || !settings || locked}
          onCheckedChange={enabled => settings && void change({ action: 'enable', enabled, revision: settings.revision })} />}>
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          {tr('hyperSettings.signatures.' + error)}
          <Button size="sm" variant="outline" disabled={busy || processing} onClick={() => {
            setSettings(undefined); setDraft(undefined); setRemoving(undefined); setRevision(value => value + 1);
          }}>{tr('hyperSettings.signatures.reload')}</Button>
        </div>}
      </SettingsRow>
      {connected && settings?.enabled && <>
        <SettingsRow label={tr('hyperSettings.signatures.mine')} description={tr('hyperSettings.signatures.local')}
          control={<Button size="sm" variant="outline" disabled={locked || settings.items.length >= HYPER_SIGNATURE_CAPACITY}
            onClick={() => setDraft({ name: '', text: '', plain: false, images: [] })}><Plus />{tr('hyperSettings.signatures.new')}</Button>}>
          {draft && !draft.item ? editor : !settings.items.length
            ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Signature className="size-4" />{tr('hyperSettings.signatures.empty')}</p>
            : !settings.defaultId && <p role="status" className="text-sm text-muted-foreground">{tr('hyperSettings.signatures.choose')}</p>}
        </SettingsRow>
        {settings.items.map(item => <div key={item.id} className="flex min-w-0 flex-col gap-2 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <bdi className="min-w-0 flex-1 [overflow-wrap:anywhere] text-sm font-medium">{item.name}</bdi>
            {settings.defaultId === item.id ? <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
              <Check className="size-3" />{tr('hyperSettings.signatures.default')}</span>
              : <Button variant="outline" size="xs" disabled={locked} onClick={() => void change({ action: 'select', id: item.id, revision: settings.revision })}>
                {tr('hyperSettings.signatures.select')}</Button>}
            <Button size="icon-sm" variant="ghost" disabled={locked} aria-label={tr('hyperSettings.signatures.edit') + ' ' + item.name} title={tr('hyperSettings.signatures.edit')}
              onClick={() => setDraft({ item, name: item.name, text: hyperSignatureText(item.parts), plain: false, images: hyperSignatureImages(item.parts) })}><PenLine /></Button>
            <Button size="icon-sm" variant="ghost" disabled={locked} aria-label={tr('hyperSettings.signatures.delete') + ' ' + item.name} title={tr('hyperSettings.signatures.delete')}
              onClick={() => setRemoving(item.id)}><Trash2 /></Button>
          </div>
          {draft?.item?.id === item.id ? editor : <SignaturePreview parts={item.parts} />}
          {removing === item.id && <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 text-sm">{tr('hyperSettings.signatures.confirm')}</span>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setRemoving(undefined)}>{tr('hyperSettings.signatures.cancel')}</Button>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => void change({ action: 'delete', id: item.id, revision: settings.revision })}>
              {tr('hyperSettings.signatures.delete')}</Button>
          </div>}
        </div>)}
      </>}
    </SettingsGroup>
  </SettingsSection>;
}
