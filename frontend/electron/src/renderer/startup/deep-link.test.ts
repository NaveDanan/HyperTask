import { create } from '@bufbuild/protobuf';
import { describe, expect, it, vi } from 'vitest';
import { GotrueTokenResponsePBSchema } from '@shared/protobuf/hyper-user/auth_pb';
import { hyperReminderLink } from '@shared/HyperReminders';
import { loginCallbackUrl, startDeepLinks, useDeepLinkStore } from './deep-link';

describe('reminder deep links', () => {
  it('takes the launch reminder in local mode without processing cloud callbacks', async () => {
    const workspaceId = '20c261bb-78f1-4156-9aa4-96b8e4d12050';
    const target = { viewId: 'calendar', itemId: 'event' };
    const stop = vi.fn();
    const deviceId = vi.fn();
    const app = {
      takeLaunchDeepLink: vi.fn().mockResolvedValue(hyperReminderLink(workspaceId, target)),
      onDeepLink: vi.fn((_dispatch: (url: string) => void) => stop),
      deviceId,
    };
    vi.stubGlobal('window', { hypertask: { app } });
    try {
      const dispose = startDeepLinks(false);
      await Promise.resolve();
      expect(useDeepLinkStore.getState().reminder).toEqual({ workspaceId, target });
      app.onDeepLink.mock.calls[0][0]('hypertask-flutter://login-callback#access_token=ignored');
      expect(deviceId).not.toHaveBeenCalled();
      dispose();
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      useDeepLinkStore.setState({ reminder: null });
      vi.unstubAllGlobals();
    }
  });
});

describe('loginCallbackUrl', () => {
  it('orders and encodes the token fields like passGotrueTokenResponse', () => {
    const token = create(GotrueTokenResponsePBSchema, {
      accessToken: 'a b',
      tokenType: 'bearer',
      expiresIn: 3600n,
      expiresAt: 1700000000n,
      refreshToken: 'r',
    });
    expect(loginCallbackUrl(token)).toBe(
      'hypertask-flutter://login-callback#access_token=a%20b&expires_at=1700000000&expires_in=3600&refresh_token=r&token_type=bearer',
    );
  });

  it('returns null when no field is present', () => {
    expect(loginCallbackUrl(create(GotrueTokenResponsePBSchema, {}))).toBeNull();
  });
});
