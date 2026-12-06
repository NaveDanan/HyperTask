import { tr as translateNow, useTr } from '@/i18n';
import { useEffect, useRef, useState } from 'react';
import type { CompanyCertificate, IpcResult } from '@shared/api';
import { showDialog } from '@/ui';
import { ShieldCheck, Trash2, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { SettingsPageHeader, SettingsSection, SettingsGroup, SettingsRow } from '@/components/app/settings-layout';
import { useAppStore } from '@/startup/app-store';
import type { SettingsPageProps } from '../page-props';
import { localIsoDate } from '../workspace/appearance-utils';

class CertificateError extends Error {
  constructor(
    message: string,
    readonly kind: 'format' | 'state' | 'unsupported' | 'other',
  ) {
    super(message);
  }
}

function unwrap<T>(result: IpcResult<T>): T {
  if (result.ok) return result.value;
  throw new CertificateError(result.message, result.kind);
}

/** _failed: FormatException → message; anything else → 'Could not update certificates. ${error.toString()}'. */
function errorText(error: unknown): string {
  if (error instanceof CertificateError) {
    if (error.kind === 'format') return error.message;
    // Dart toString(): StateError → "Bad state: …", UnsupportedError → "Unsupported operation: …".
    const prefix = error.kind === 'state' ? 'Bad state: ' : error.kind === 'unsupported' ? 'Unsupported operation: ' : '';
    return `Could not update certificates. ${prefix}${error.message}`;
  }
  return `Could not update certificates. ${error instanceof Error ? error.message : String(error)}`;
}

/** AlertDialog('Remove company certificate?') → true when Remove is pressed. */
function confirmRemove(certificate: CompanyCertificate): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    showDialog(
      (close) => {
        const answer = (value: boolean) => {
          answered = true;
          resolve(value);
          close();
        };
        return (
          <div className="flex w-[min(26rem,calc(100vw-2rem))] flex-col gap-4 rounded-xl bg-popover p-4 text-popover-foreground shadow-xl ring-1 ring-foreground/10">
            <h2 className="text-base font-medium">{translateNow('hyperSettings.certificatesPage.removeCompanyCertificate')}</h2>
            <p className="text-sm text-muted-foreground">{certificate.installedByApp
              ? translateNow('hyperSettings.certificatesPage.thisRemovesValueFromYourWindows', { namedArgs: { value: String(certificate.subject) } })
              : translateNow('hyperSettings.certificatesPage.thisRemovesValueFromHypertaskS', { namedArgs: { value: String(certificate.subject) } })}</p>
            <div className="-mx-4 -mb-4 flex justify-end gap-2 rounded-b-xl border-t bg-muted/50 p-4">
              <Button variant="outline" onClick={() => answer(false)}>{translateNow('button.cancel')}</Button>
              <Button className="bg-destructive text-white hover:bg-destructive/90" onClick={() => answer(true)}>{translateNow('hyperSettings.certificatesPage.remove')}</Button>
            </div>
          </div>
        );
      },
      { onClosed: () => !answered && resolve(false) },
    );
  });
}

/** _CertificateDetails */
function CertificateDetails({ certificate }: { certificate: CompanyCertificate }) {
  const { tr } = useTr();
  return <CollapsibleContent className="px-4 pb-3"><dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 font-mono text-xs">
    <dt>{tr('hyperSettings.certificatesPage.shaFingerprint')}</dt><dd className="break-all select-text">{certificate.sha256}</dd>
  </dl></CollapsibleContent>;
}

function HyperCertificateRow({ certificate, busy, onRemove }: { certificate: CompanyCertificate; busy: boolean; onRemove?: () => void }) {
  const { tr } = useTr();
  const expired = new Date(certificate.notAfter).getTime() < Date.now();
  return <Collapsible>
    <SettingsRow label={<span className="flex min-w-0 items-center gap-3"><span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted"><ShieldCheck className="size-4 text-muted-foreground" /></span><span className="min-w-0 break-words">{certificate.subject}</span></span>}
      description={<><div>{tr('hyperSettings.certificatesPage.issuedByValue', { namedArgs: { value: String(certificate.issuer) } })}</div><div className={expired ? 'text-destructive' : undefined}>{`${expired ? tr('hyperSettings.certificatesPage.expired') : tr('hyperSettings.certificatesPage.expires')}: ${localIsoDate(certificate.notAfter)}`}</div></>}
      control={<><CollapsibleTrigger render={<Button variant="ghost" size="sm" />}>{tr('hyperSettings.certificatesPage.details')}</CollapsibleTrigger>{onRemove && <Button variant="ghost" size="icon-sm" aria-label={tr('hyperSettings.certificatesPage.remove')} className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive" disabled={busy} onClick={onRemove}><Trash2 className="size-4" /></Button>}</>} />
    <CertificateDetails certificate={certificate} />
  </Collapsible>;
}

/**
 * CompanyCertificatesSettingsView (features/company_certificates/company_certificates_settings_view.dart)
 * [CUSTOM]: hard-coded English; a divider between every child (autoSeparate).
 */
export function CertificatesPage(_: SettingsPageProps) {
  const { tr } = useTr();
  const isWindows = useAppStore((s) => s.info?.platform === 'win32');
  const [certificates, setCertificates] = useState<CompanyCertificate[]>([]);
  const [selected, setSelected] = useState<CompanyCertificate[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const mounted = useRef(true);

  const failed = (e: unknown) => {
    if (!mounted.current) return;
    setBusy(false);
    setError(errorText(e));
  };

  useEffect(() => {
    mounted.current = true;
    void (async () => {
      try {
        const list = unwrap(await window.hypertask.certificates.list());
        if (mounted.current) {
          setCertificates(list);
          setBusy(false);
        }
      } catch (e) {
        failed(e);
      }
    })();
    return () => {
      mounted.current = false;
    };
  }, []);

  const choose = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    setSelected([]);
    try {
      const [file] = await window.hypertask.dialog.pickFiles({
        title: tr('hyperSettings.certificatesPage.chooseAPublicCompanyCaCertificate'),
        filters: [{ name: tr('hyperSettings.certificatesPage.certificates'), extensions: ['cer', 'crt', 'pem'] }],
      });
      const chosen = file ? unwrap(await window.hypertask.certificates.inspectFile(file)) : [];
      if (mounted.current) {
        setSelected(chosen);
        setBusy(false);
      }
    } catch (e) {
      failed(e);
    }
  };

  const importSelected = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const certificate of selected) unwrap(await window.hypertask.certificates.importCertificate(certificate));
      const list = unwrap(await window.hypertask.certificates.list());
      if (!mounted.current) return;
      setCertificates(list);
      setSelected([]);
      setBusy(false);
      setMessage(tr('hyperSettings.certificatesPage.certificateImportedRestartHypertaskToRefresh'));
    } catch (e) {
      failed(e);
    }
  };

  const remove = async (certificate: CompanyCertificate) => {
    if (!(await confirmRemove(certificate)) || !mounted.current) return;
    setBusy(true);
    setError(null);
    try {
      unwrap(await window.hypertask.certificates.removeCertificate(certificate));
      const list = unwrap(await window.hypertask.certificates.list());
      if (mounted.current) {
        setCertificates(list);
        setBusy(false);
        setMessage(tr('hyperSettings.certificatesPage.certificateRemovedRestartHypertaskToRefresh'));
      }
    } catch (e) {
      failed(e);
    }
  };

  return (
    <>
      <SettingsPageHeader title={tr('hyperSettings.certificatesPage.companyCertificates')} description={tr('hyperSettings.certificatesPage.importTheRootOrIntermediateCa')} />
      <SettingsSection title={tr('hyperSettings.certificatesPage.importedCertificates')} actions={isWindows && <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose()}><Plus className="size-4" />{tr('hyperSettings.certificatesPage.chooseCertificateFile')}</Button>}>
        <p className="text-sm text-muted-foreground">{tr('hyperSettings.certificatesPage.certificatesAreTrustedForYourWindows')}</p>
        {!isWindows && <p className="text-sm text-muted-foreground">{tr('hyperSettings.certificatesPage.certificateImportIsAvailableInThe')}</p>}
        {busy && <Spinner />}
        {error !== null && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {message !== null && <Alert variant="success"><AlertDescription>{message}</AlertDescription></Alert>}
        <SettingsGroup>{!busy && certificates.length === 0 && <SettingsRow label={tr('hyperSettings.certificatesPage.noCompanyCertificatesImportedYet')} />}
          {certificates.map((certificate) => <HyperCertificateRow key={certificate.thumbprint} certificate={certificate} busy={busy} onRemove={() => void remove(certificate)} />)}
        </SettingsGroup>
      </SettingsSection>
      {selected.length > 0 && <SettingsSection title={tr('hyperSettings.certificatesPage.reviewBeforeImporting')}><SettingsGroup>
        {selected.map((certificate) => <HyperCertificateRow key={`sel-${certificate.thumbprint}`} certificate={certificate} busy={busy} />)}
      </SettingsGroup><div><Button disabled={busy} onClick={() => void importSelected()}><ShieldCheck className="size-4" />{selected.length === 1 ? tr('hyperSettings.certificatesPage.trustCertificate') : tr('hyperSettings.certificatesPage.trustCertificates')}</Button></div></SettingsSection>}
    </>
  );
}
