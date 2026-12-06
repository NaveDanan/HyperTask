import { create } from '@bufbuild/protobuf';
import { GotrueTokenResponsePBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import type { HyperKeycloakSettings } from '@shared/HyperKeycloak';
import { passGotrueTokenResponse, useDeepLinkStore } from '@/startup/deep-link';
import { HyperEntraSignIn } from '@/features/hyper-entra/HyperEntraSignIn';
import { useHyperEntraStore } from '@/features/hyper-entra/HyperEntraStore';
import { forwardRef, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Eye, EyeOff, Mail, Settings, VenetianMask } from 'lucide-react';
import { TitleBar } from '@/components/app/window-controls';
import { Button } from '@/components/ui/button';
import { Field, FieldTitle } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { HyperLogo } from '@/ui/HyperLogo';
import { useTr } from '@/i18n';
import { isAuthEnabled, isLocalType } from '@/startup/cloud-env';
import { useAppStore } from '@/startup/app-store';
import { AFTextField, showToast, type AFTextFieldHandle, type AFTextFieldProps } from '@/ui';
import { SimpleSettingsDialog } from './SimpleSettingsDialog';
import { showDialog } from '@/ui/Dialog';
import { signInActions, useSignInStore } from './sign-in-store';

const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

type Page =
  | { name: 'main' }
  | { name: 'magicLink'; email: string }
  | { name: 'password'; email: string }
  | { name: 'forgotPassword'; email: string }
  | { name: 'resetPassword'; email: string };

const hyperAuthScreenClass =
  'flex h-full flex-col bg-background bg-[radial-gradient(60rem_30rem_at_50%_-10%,color-mix(in_oklch,var(--muted)_100%,transparent),transparent)]';

function HyperTitleLogo({ title, description, info, mail = false }: { title: string; description?: string; info?: ReactNode; mail?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3">
      <HyperLogo size={40} />
      {mail && <div className="flex size-12 items-center justify-center rounded-xl bg-muted"><Mail className="size-5 text-muted-foreground" /></div>}
      <h1 className="text-center text-2xl font-semibold tracking-tight">{title}</h1>
      {description && <p className="text-center text-sm text-muted-foreground">{description}</p>}
      {info && <div className="text-center text-sm text-muted-foreground">{info}</div>}
    </div>
  );
}

// Keep AFTextField's imperative validation, focus, obscuring and keyboard behavior.
const HyperAuthField = forwardRef<AFTextFieldHandle, AFTextFieldProps & { passcode?: boolean; label?: string }>(function HyperAuthField(
  { passcode, label, ...props },
  ref,
) {
  return (
    <Field className={cn('[&_input]:h-10', passcode && '[&_input]:text-center [&_input]:font-mono [&_input]:tracking-[0.5em]')}>
      {label && <FieldTitle className="text-xs text-muted-foreground">{label}</FieldTitle>}
      <AFTextField ref={ref} {...props} />
    </Field>
  );
});

function HyperSubmitButton({ text, submitting, onTap }: { text: string; submitting: boolean; onTap: () => void }) {
  const { tr } = useTr();
  return (
    <Button size="lg" className="h-10 w-full" disabled={submitting} onClick={onTap}>
      {submitting && <Spinner className="size-4" />}
      {submitting ? tr('hyperWorkspace.auth.verifying') : text}
    </Button>
  );
}

function HyperLinkButton({ text, onTap, align = 'center' }: { text: string; onTap: () => void; align?: 'center' | 'flex-start' }) {
  return (
    <div className={cn('flex', align === 'center' ? 'justify-center' : 'justify-start')}>
      <Button variant="link" className="h-auto p-0 text-sm text-muted-foreground hover:text-foreground" onClick={onTap}>{text}</Button>
    </div>
  );
}

function HyperBackButton({ onTap }: { onTap: () => void }) {
  const { tr } = useTr();
  return <Button variant="ghost" size="sm" className="self-start text-muted-foreground" onClick={onTap}><ArrowLeft className="size-4 hyper-mirror-icon" />{tr('hyperWorkspace.auth.backToLogin')}</Button>;
}

function HyperFormColumn({ children }: { children: ReactNode }) {
  return <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 overflow-y-auto px-6 py-6">{children}</div>;
}

/** SignInScreen (desktop_sign_in_screen.dart, modified): email/password sign-in to the user's server. */
export function SignInScreen() {
  const [stack, setStack] = useState<Page[]>([{ name: 'main' }]);
  const push = (page: Page) => setStack((s) => [...s, page]);
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  const popTo = (name: Page['name']) =>
    setStack((s) => {
      const index = s.map((p) => p.name).lastIndexOf(name);
      return index >= 0 ? s.slice(0, index + 1) : s;
    });
  const page = stack[stack.length - 1];

  return (
    <div className={hyperAuthScreenClass}>
      <TitleBar />
      {page.name === 'main' && <MainPage push={push} />}
      {page.name === 'magicLink' && <MagicLinkPage email={page.email} pop={pop} />}
      {page.name === 'password' && <PasswordPage email={page.email} pop={pop} push={push} />}
      {page.name === 'forgotPassword' && <ForgotPasswordPage email={page.email} pop={pop} push={push} />}
      {page.name === 'resetPassword' && <ResetPasswordPage email={page.email} pop={pop} done={() => popTo('password')} />}
    </div>
  );
}

function MainPage({ push }: { push: (page: Page) => void }) {
  const { tr } = useTr();
  const env = useAppStore((s) => s.env);
  const entraBusy = useHyperEntraStore(state => ['broker', 'exchange', 'handoff'].includes(state.phase));
  const origin = env && isAuthEnabled(env) ? env.hypertaskCloudConfig.base_url : '';
  const [providers, setProviders] = useState<{ origin: string; settings: HyperKeycloakSettings | null }>();
  const [keycloakPhase, setKeycloakPhase] = useState<'idle' | 'browser' | 'handoff'>('idle');
  const [keycloakError, setKeycloakError] = useState('');
  const [discovery, setDiscovery] = useState(0);
  const keycloakPending = useRef<symbol | null>(null);
  const keycloakBusy = keycloakPhase !== 'idle';
  const supportsKeycloak = /^https:/i.test(origin);
  const providersReady = !supportsKeycloak || providers?.origin === origin;
  const settings = providersReady ? providers?.settings : null;
  const discoveryFailed = supportsKeycloak && providersReady && !settings;
  const emailRef = useRef<AFTextFieldHandle>(null);
  const emailError = useSignInStore((s) => s.emailError);
  const successOrFail = useSignInStore((s) => s.successOrFail);
  const isSubmitting = useSignInStore((s) => s.isSubmitting);

  useEffect(() => {
    if (successOrFail?.ok === false) emailRef.current?.syncError(successOrFail.message);
    else if (emailError) emailRef.current?.syncError(emailError);
    else if (!isSubmitting) emailRef.current?.clearError();
  }, [emailError, successOrFail, isSubmitting]);

  useEffect(() => {
    if (!supportsKeycloak) return;
    let active = true;
    const update = (settings: HyperKeycloakSettings | null) => {
      if (active) setProviders({ origin, settings });
    };
    void window.hypertask.auth.keycloakSettings().then(update, () => update(null));
    return () => {
      active = false;
      if (keycloakPending.current) {
        keycloakPending.current = null;
        void window.hypertask.auth.keycloakCancel().catch(() => {});
      }
    };
  }, [origin, supportsKeycloak, discovery]);

  const signInWithKeycloak = async () => {
    if (keycloakPending.current) return;
    const attempt = Symbol();
    const launchId = useAppStore.getState().launchId;
    keycloakPending.current = attempt;
    setKeycloakError('');
    setKeycloakPhase('browser');
    try {
      const session = await window.hypertask.auth.keycloakStart();
      if (!session || keycloakPending.current !== attempt) return;
      // A server switch restarts the app; the session belongs only to the server that issued it.
      const current = useAppStore.getState();
      if (current.launchId !== launchId || !current.env || !isAuthEnabled(current.env) ||
          new URL(current.env.hypertaskCloudConfig.base_url).origin !== session.origin) {
        setKeycloakError(tr('hyperWorkspace.auth.serverChanged'));
        return;
      }
      setKeycloakPhase('handoff');
      await passGotrueTokenResponse(create(GotrueTokenResponsePBSchema, {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        expiresIn: BigInt(session.expiresIn),
        expiresAt: BigInt(session.expiresAt),
        tokenType: 'bearer',
      }));
      if (useDeepLinkStore.getState().state === 'error') setKeycloakError(tr('hyperWorkspace.auth.workspaceUnavailable'));
    } catch {
      if (keycloakPending.current === attempt) setKeycloakError(tr('hyperWorkspace.auth.keycloakFailed'));
    } finally {
      if (keycloakPending.current === attempt) {
        keycloakPending.current = null;
        setKeycloakPhase('idle');
      }
    }
  };

  const withValidEmail = (next: (email: string) => void) => {
    const email = emailRef.current?.value().trim() ?? '';
    if (!isEmail(email)) {
      emailRef.current?.syncError(tr('signIn.invalidEmail'));
      return;
    }
    next(email);
  };
  const continueWithEmail = () =>
    withValidEmail((email) => {
      void signInActions.signInWithMagicLink(email);
      push({ name: 'magicLink', email });
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <HyperFormColumn>
        <HyperTitleLogo title={tr('welcomeText')} description={env && isAuthEnabled(env) ? tr('hyperWorkspace.auth.collaborationSignIn') : undefined} />
        {!providersReady && <p className="text-center text-sm text-muted-foreground" role="status">{tr('hyperWorkspace.auth.checkingSignIn')}</p>}
        {discoveryFailed && (
          <div className="flex items-center gap-2">
            <p className="flex-1 text-sm text-muted-foreground" role="status">{tr('hyperWorkspace.auth.signInOptionsFailed')}</p>
            <Button variant="ghost" size="sm" onClick={() => { setProviders(undefined); setDiscovery(n => n + 1); }}>{tr('hyperWorkspace.auth.retry')}</Button>
          </div>
        )}
        {providersReady && <div className="contents" inert={keycloakBusy}><HyperEntraSignIn /></div>}
        {settings?.keycloak && (
          <div className="flex flex-col gap-2">
            {keycloakBusy ? (
              <div className="flex items-center gap-2">
                <Spinner className="size-4 shrink-0" />
                <p className="flex-1 text-sm" role="status">{keycloakPhase === 'browser' ? tr('hyperWorkspace.auth.finishInBrowser') : tr('hyperWorkspace.auth.openingWorkspace')}</p>
                <Button variant="ghost" size="sm" disabled={keycloakPhase === 'handoff'} onClick={() => void window.hypertask.auth.keycloakCancel()}>{tr('button.cancel')}</Button>
              </div>
            ) : (
              <Button size="lg" className="h-10 w-full" disabled={entraBusy || isSubmitting} onClick={() => void signInWithKeycloak()}>{tr('hyperWorkspace.auth.signInWithKeycloak')}</Button>
            )}
            {keycloakError && <p className="text-sm text-destructive" role="alert">{keycloakError}</p>}
          </div>
        )}
        {providersReady && settings?.email !== false && (
          <div className="flex flex-col gap-3" inert={entraBusy || keycloakBusy}>
            <HyperAuthField ref={emailRef} hintText={tr('signIn.pleaseInputYourEmail')} type="email" autoComplete="email" onSubmitted={continueWithEmail} />
            <Button size="lg" className="h-10 w-full" onClick={continueWithEmail}>{tr('hyperWorkspace.auth.continueWithEmail')}</Button>
            <Button variant="outline" size="lg" className="h-10 w-full" onClick={() => withValidEmail((email) => push({ name: 'password', email }))}>{tr('hyperWorkspace.auth.continueWithPassword')}</Button>
          </div>
        )}
      </HyperFormColumn>
      <div className="flex h-14 shrink-0 items-center justify-center gap-2">
        <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={keycloakBusy} onClick={() => showDialog((close) => <SimpleSettingsDialog close={close} />)}>
          <Settings className="size-4" />{tr('signIn.settings')}
        </Button>
        {env && !isLocalType(env.authenticatorType) && <AnonymousModeButton disabled={keycloakBusy} />}
      </div>
    </div>
  );
}

/** SignInAnonymousButtonV2: opens the existing anonymous user or creates a guest. */
function AnonymousModeButton({ disabled }: { disabled: boolean }) {
  const { tr } = useTr();
  return (
    <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={disabled}
      onClick={async () => {
        const { UserEventGetAnonUser, UserEventOpenAnonUser } = await import('@/backend/events');
        const anon = await UserEventGetAnonUser();
        if (anon.ok) {
          const opened = await UserEventOpenAnonUser();
          if (opened.ok) {
            const { runHypertask } = await import('@/startup/launcher');
            await runHypertask();
          }
        } else {
          await signInActions.signInAsGuest();
        }
      }}
    >
      <VenetianMask className="size-4" />{tr('hyperWorkspace.auth.anonymousMode')}
    </Button>
  );
}

function MagicLinkPage({ email, pop }: { email: string; pop: () => void }) {
  const { tr } = useTr();
  const [enteringPasscode, setEnteringPasscode] = useState(false);
  const codeRef = useRef<AFTextFieldHandle>(null);
  const isSubmitting = useSignInStore((s) => s.isSubmitting);
  const successOrFail = useSignInStore((s) => s.successOrFail);

  useEffect(() => {
    if (successOrFail?.ok === false) codeRef.current?.syncError(tr('hyperWorkspace.auth.tokenHasExpiredOrInvalid'));
  }, [successOrFail, tr]);

  const submit = () => {
    const code = codeRef.current?.value().trim() ?? '';
    if (!code) {
      codeRef.current?.syncError(tr('hyperWorkspace.auth.invalidVerificationCode'));
      return;
    }
    void signInActions.signInWithPasscode(email, code);
  };
  const back = () => {
    signInActions.clearErrors();
    pop();
  };

  return (
    <HyperFormColumn>
      <HyperBackButton onTap={back} />
      {!enteringPasscode ? (
        <>
          <HyperTitleLogo mail title={tr('hyperWorkspace.auth.checkYourEmail')} description={tr('hyperWorkspace.auth.temporaryVerificationLinkSent')} info={<span className="font-medium text-foreground">{email}</span>} />
          <Button size="lg" className="h-10 w-full" onClick={() => setEnteringPasscode(true)}>{tr('hyperWorkspace.auth.enterCodeManually')}</Button>
        </>
      ) : (
        <>
          <HyperTitleLogo mail title={tr('hyperWorkspace.auth.enterCode')} description={tr('hyperWorkspace.auth.temporaryVerificationCodeSent')} info={<span className="font-medium text-foreground">{email}</span>} />
          <div className="flex flex-col gap-3">
            <HyperAuthField passcode ref={codeRef} hintText={tr('hyperWorkspace.auth.enterCode')} type="number" autoFocus onSubmitted={submit} />
            <HyperSubmitButton text={tr('hyperWorkspace.auth.continueWithLoginCode')} submitting={isSubmitting} onTap={submit} />
          </div>
        </>
      )}
    </HyperFormColumn>
  );
}

function PasswordPage({ email, pop, push }: { email: string; pop: () => void; push: (page: Page) => void }) {
  const { tr } = useTr();
  const passwordRef = useRef<AFTextFieldHandle>(null);
  const isSubmitting = useSignInStore((s) => s.isSubmitting);
  const successOrFail = useSignInStore((s) => s.successOrFail);
  const passwordError = useSignInStore((s) => s.passwordError);

  useEffect(() => {
    if (successOrFail?.ok === false || passwordError) passwordRef.current?.syncError(tr('hyperWorkspace.auth.invalidLoginCredentials'));
    else passwordRef.current?.clearError();
  }, [successOrFail, passwordError, tr]);

  const submit = () => void signInActions.signInWithEmailAndPassword(email, passwordRef.current?.value() ?? '');

  return (
    <HyperFormColumn>
      <HyperBackButton onTap={() => { signInActions.clearErrors(); pop(); }} />
      <HyperTitleLogo title={tr('hyperWorkspace.auth.enterPassword')} info={<>{tr('hyperWorkspace.auth.loginAs')}<span className="font-medium text-foreground"> {email}</span></>} />
      <div className="flex flex-col gap-3">
        <HyperAuthField
          ref={passwordRef}
          hintText={tr('hyperWorkspace.auth.enterPassword')}
          autoFocus
          obscureText
          autoComplete="current-password"
          onSubmitted={submit}
          suffixIcon={(obscured) => (
            <Button variant="ghost" size="icon-sm" aria-label={tr('hyperWorkspace.auth.enterPassword')} onClick={() => passwordRef.current?.syncObscured(!obscured)}>
              {obscured ? <Eye className="size-4 text-muted-foreground" /> : <EyeOff className="size-4 text-muted-foreground" />}
            </Button>
          )}
        />
        <HyperLinkButton align="flex-start" text={tr('signIn.forgotPassword')} onTap={() => push({ name: 'forgotPassword', email })} />
        <HyperSubmitButton text={tr('web.continue')} submitting={isSubmitting} onTap={submit} />
      </div>
    </HyperFormColumn>
  );
}

function ForgotPasswordPage({ email, pop, push }: { email: string; pop: () => void; push: (page: Page) => void }) {
  const { tr } = useTr();
  const fieldRef = useRef<AFTextFieldHandle>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    const value = fieldRef.current?.value().trim() ?? '';
    if (!isEmail(value)) {
      fieldRef.current?.syncError(tr('signIn.invalidEmail'));
      return;
    }
    setSubmitting(true);
    const result = await signInActions.forgotPassword(value);
    setSubmitting(false);
    if (result.ok) push({ name: 'resetPassword', email: value });
    else fieldRef.current?.syncError(result.msg);
  };

  return (
    <HyperFormColumn>
      <HyperBackButton onTap={pop} />
      <HyperTitleLogo title={tr('hyperWorkspace.auth.resetPassword')} description={tr('hyperWorkspace.auth.resetPasswordDescription')} />
      <div className="flex flex-col gap-3">
        <HyperAuthField ref={fieldRef} initialText={email} hintText={tr('signIn.pleaseInputYourEmail')} autoFocus onSubmitted={() => void submit()} />
        <HyperSubmitButton text={tr('hyperWorkspace.auth.submit')} submitting={submitting} onTap={() => void submit()} />
      </div>
    </HyperFormColumn>
  );
}

function ResetPasswordPage({ email, pop, done }: { email: string; pop: () => void; done: () => void }) {
  const { tr } = useTr();
  const [stage, setStage] = useState<'enterPasscode' | 'setNewPassword'>('enterPasscode');
  const codeRef = useRef<AFTextFieldHandle>(null);
  const newRef = useRef<AFTextFieldHandle>(null);
  const confirmRef = useRef<AFTextFieldHandle>(null);
  const isSubmitting = useSignInStore((s) => s.isSubmitting);

  const validate = async () => {
    const code = codeRef.current?.value().trim() ?? '';
    if (!code) {
      codeRef.current?.syncError(tr('hyperWorkspace.auth.invalidVerificationCode'));
      return;
    }
    if (await signInActions.validateResetPasswordToken(email, code)) setStage('setNewPassword');
    else codeRef.current?.syncError(tr('hyperWorkspace.auth.resetPasswordFailed'));
  };

  const reset = async () => {
    const password = newRef.current?.value() ?? '';
    const confirm = confirmRef.current?.value() ?? '';
    if (!password) return newRef.current?.syncError(tr('hyperWorkspace.auth.newPasswordCannotBeEmpty'));
    if (!confirm) return confirmRef.current?.syncError(tr('hyperWorkspace.auth.confirmPasswordCannotBeEmpty'));
    if (password !== confirm) return confirmRef.current?.syncError(tr('hyperWorkspace.auth.passwordsDoNotMatch'));
    const result = await signInActions.resetPassword(password);
    if (result.ok) {
      showToast({ message: tr('hyperWorkspace.auth.resetPasswordSuccess') });
      done();
    } else if (result.message) {
      newRef.current?.syncError(result.message);
    }
  };

  return (
    <HyperFormColumn>
      <HyperBackButton onTap={pop} />
      {stage === 'enterPasscode' ? (
        <>
          <HyperTitleLogo mail title={tr('hyperWorkspace.auth.checkYourEmail')} description={tr('hyperWorkspace.auth.temporaryVerificationLinkSent')} info={<span className="font-medium text-foreground">{email}</span>} />
          <div className="flex flex-col gap-3">
            <HyperAuthField
              passcode
              ref={codeRef}
              hintText={tr('hyperWorkspace.auth.enterCode')}
              type="number"
              autoFocus
              onSubmitted={(value) => {
                if (!value.trim()) codeRef.current?.syncError(tr('hyperWorkspace.auth.invalidVerificationCode'));
              }}
            />
            <HyperSubmitButton text={tr('hyperWorkspace.auth.continueToResetPassword')} submitting={isSubmitting} onTap={() => void validate()} />
          </div>
        </>
      ) : (
        <>
          <HyperTitleLogo title={tr('hyperWorkspace.auth.resetPassword')} info={<>{tr('hyperWorkspace.auth.enterNewPasswordFor')}<span className="font-medium text-foreground">{email}</span></>} />
          <div className="flex flex-col gap-3">
            <HyperAuthField label={tr('hyperWorkspace.auth.newPassword')} ref={newRef} hintText={tr('hyperWorkspace.auth.enterNewPassword')} obscureText autoComplete="new-password" />
            <HyperAuthField label={tr('hyperWorkspace.auth.confirmPassword')} ref={confirmRef} hintText={tr('hyperWorkspace.auth.confirmNewPassword')} obscureText autoComplete="new-password" onSubmitted={() => void reset()} />
            <HyperSubmitButton text={tr('hyperWorkspace.auth.resetPassword')} submitting={isSubmitting} onTap={() => void reset()} />
          </div>
        </>
      )}
    </HyperFormColumn>
  );
}
