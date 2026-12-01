import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { HyperKeycloak } from './HyperKeycloak';

const origin = 'https://tasks.example.test';
const token = { access_token: 'go-true-access', refresh_token: 'go-true-refresh', expires_in: 3600, expires_at: 1700000000 };

function setup() {
  const open = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockImplementation(async () => Response.json({ ...token, provider_token: 'private-provider-token' }));
  const login = new HyperKeycloak(open, fetch);
  login.setServer(origin);
  const attempt = () => {
    const session = login.start();
    const authorize = new URL(open.mock.lastCall![0]);
    const callback = new URL(authorize.searchParams.get('redirect_to')!);
    return { session, authorize, callback };
  };
  return { login, fetch, open, attempt };
}

describe('HyperKeycloak', () => {
  it('redeems a valid browser code once, using the matching verifier on the configured origin', async () => {
    const { login, fetch, attempt } = setup();
    const { callback, authorize, session } = attempt();
    expect(authorize.origin + authorize.pathname).toBe(origin + '/gotrue/authorize');
    expect(authorize.searchParams.get('provider')).toBe('keycloak');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('s256');
    expect(login.handleCallback('hypertask-flutter://keycloak-callback?attempt=old&code=ignored')).toBe(true);
    expect(login.handleCallback(callback.href + '&code=ignored#access_token=ignored')).toBe(true);
    expect(login.handleCallback('hypertask-flutter://invitation-callback')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();

    callback.searchParams.set('code', 'one-time-code');
    expect(login.handleCallback(callback.href)).toBe(true);
    expect(login.handleCallback(callback.href)).toBe(true);
    await expect(session).resolves.toEqual({
      origin,
      accessToken: token.access_token, refreshToken: token.refresh_token,
      expiresIn: token.expires_in, expiresAt: token.expires_at,
    });
    expect(login.handleCallback(callback.href)).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, options] = fetch.mock.calls[0];
    const request = JSON.parse(String(options.body));
    expect(url).toBe(origin + '/gotrue/token?grant_type=pkce');
    expect(options.redirect).toBe('error');
    expect(request.auth_code).toBe('one-time-code');
    expect(createHash('sha256').update(request.code_verifier).digest('base64url'))
      .toBe(authorize.searchParams.get('code_challenge'));
  });

  it('aborts an exchange on server change and ignores the earlier callback', async () => {
    const { login, fetch, attempt } = setup();
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    const { callback, session } = attempt();
    callback.searchParams.set('code', 'one-time-code');
    login.handleCallback(callback.href);
    login.setServer('https://new.example.test');
    await expect(session).resolves.toBeNull();
    expect(fetch.mock.calls[0][1].signal?.aborted).toBe(true);
    const next = attempt();
    login.handleCallback(callback.href);
    expect(fetch).toHaveBeenCalledTimes(1);
    login.cancel();
    await expect(next.session).resolves.toBeNull();
  });

  it('reports a provider error and lets the user retry', async () => {
    const { login, fetch, attempt } = setup();
    const { callback, session } = attempt();
    callback.searchParams.set('error', 'access_denied');
    login.handleCallback(callback.href);
    await expect(session).rejects.toThrow('Keycloak sign-in did not complete');
    expect(fetch).not.toHaveBeenCalled();
    const next = attempt();
    login.cancel();
    await expect(next.session).resolves.toBeNull();
  });

  it('reads the enabled sign-in options and refuses an HTTP origin', async () => {
    const { login, fetch, open } = setup();
    fetch.mockResolvedValueOnce(Response.json({ external: { keycloak: true, email: false } }));
    await expect(login.settings()).resolves.toEqual({ keycloak: true, email: false });
    login.setServer('http://tasks.example.test');
    await expect(login.settings()).resolves.toBeNull();
    expect(() => login.start()).toThrow('HTTPS');
    expect(open).not.toHaveBeenCalled();
  });
});
