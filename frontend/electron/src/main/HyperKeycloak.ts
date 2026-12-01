import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { HyperKeycloakSession, HyperKeycloakSettings } from '@shared/HyperKeycloak';
import { validateServerUrl } from '@shared/self-hosted-policy';

const callbackUrl = 'hypertask-flutter://keycloak-callback';
const callbackPrefix = /^hypertask-flutter:\/\/keycloak-callback(?:[/?#:@]|$)/i;
const loginTimeout = 5 * 60 * 1000;
const settingsSchema = z.object({
  external: z.object({ keycloak: z.boolean(), email: z.boolean().optional() }),
});
const sessionSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  expires_at: z.number().int().optional(),
});

interface HyperKeycloakAttempt {
  origin: string;
  state: string;
  verifier: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  exchanging: boolean;
  resolve: (session: HyperKeycloakSession | null) => void;
  reject: (error: Error) => void;
}

export class HyperKeycloak {
  private origin: string | null = null;
  private attempt: HyperKeycloakAttempt | null = null;

  constructor(
    private readonly openBrowser: (url: string) => Promise<void>,
    private readonly fetch: (url: string, init: RequestInit) => Promise<Response>,
  ) {}

  setServer(server: string | null) {
    this.cancel();
    this.origin = null;
    if (!server) return;
    try {
      validateServerUrl(server);
      const url = new URL(server);
      if (url.protocol === 'https:') this.origin = url.origin;
    } catch { /* Local mode and invalid settings have no Keycloak endpoint. */ }
  }

  async settings(): Promise<HyperKeycloakSettings | null> {
    const origin = this.origin;
    if (!origin) return null;
    try {
      const response = await this.fetch(origin + '/gotrue/settings', {
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) return null;
      const { external } = settingsSchema.parse(await response.json());
      if (this.origin !== origin) return null;
      return { keycloak: external.keycloak, email: external.email !== false };
    } catch {
      return null;
    }
  }

  start(): Promise<HyperKeycloakSession | null> {
    if (!this.origin) throw new Error('Keycloak sign-in requires a configured HTTPS server.');
    if (this.attempt) throw new Error('Keycloak sign-in is already in progress.');

    const origin = this.origin;
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    const redirect = new URL(callbackUrl);
    redirect.searchParams.set('attempt', state);
    const authorize = new URL('/gotrue/authorize', origin);
    authorize.search = new URLSearchParams({
      provider: 'keycloak',
      redirect_to: redirect.href,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 's256',
    }).toString();

    return new Promise((resolve, reject) => {
      const attempt: HyperKeycloakAttempt = {
        origin, state, verifier, resolve, reject, controller: new AbortController(), exchanging: false,
        timer: setTimeout(() => this.finish(attempt, new Error('Keycloak sign-in timed out. Try again.')), loginTimeout),
      };
      this.attempt = attempt;
      void this.openBrowser(authorize.href).catch(() => this.finish(attempt, new Error('Could not open the sign-in page in your browser.')));
    });
  }

  cancel() {
    if (this.attempt) this.finish(this.attempt, null);
  }

  handleCallback(raw: string): boolean {
    if (!callbackPrefix.test(raw)) return false;
    const attempt = this.attempt;
    if (!attempt || attempt.exchanging) return true;
    const url = URL.canParse(raw) ? new URL(raw) : null;
    if (!url || url.protocol !== 'hypertask-flutter:' || url.host !== 'keycloak-callback' ||
        url.username || url.password || url.pathname || url.hash ||
        url.searchParams.getAll('attempt').length !== 1 || url.searchParams.get('attempt') !== attempt.state) return true;

    const codes = url.searchParams.getAll('code');
    if (codes.length !== 1 || !codes[0] || codes[0].length > 512 || url.searchParams.has('error')) {
      this.finish(attempt, new Error('Keycloak sign-in did not complete. Try again.'));
    } else {
      attempt.exchanging = true;
      void this.exchange(attempt, codes[0]);
    }
    return true;
  }

  private async exchange(attempt: HyperKeycloakAttempt, code: string) {
    try {
      const response = await this.fetch(attempt.origin + '/gotrue/token?grant_type=pkce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_code: code, code_verifier: attempt.verifier }),
        redirect: 'error',
        signal: attempt.controller.signal,
      });
      if (!response.ok) throw new Error('GoTrue rejected the authorization code');
      const session = sessionSchema.parse(await response.json());

      this.finish(attempt, {
        origin: attempt.origin,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        expiresIn: session.expires_in,
        expiresAt: session.expires_at ?? Math.floor(Date.now() / 1000) + session.expires_in,
      });
    } catch {
      this.finish(attempt, new Error('The server could not complete Keycloak sign-in. Check your connection and try again.'));
    }
  }

  private finish(attempt: HyperKeycloakAttempt, result: HyperKeycloakSession | Error | null) {
    if (this.attempt !== attempt) return;
    this.attempt = null;
    clearTimeout(attempt.timer);
    attempt.controller.abort();
    if (result instanceof Error) attempt.reject(result);
    else attempt.resolve(result);
  }
}
