import { describe, expect, it } from 'vitest';
import { buildApp, nativeApp } from '../src/app.js';
import { appReleasesFromEnv, createCtx } from '../src/context.js';

const WALLET = (build: number) => `Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36 ALFA-Wallet/${build}`;

function make(env: Record<string, string> = {}) {
  const ctx = createCtx(':memory:', { apps: appReleasesFromEnv(env) });
  return buildApp(ctx);
}

describe('Android app versions', () => {
  it('reads the app and build from the user agent', () => {
    expect(nativeApp(WALLET(42))).toEqual({ kind: 'wallet', build: 42 });
    expect(nativeApp('Mozilla/5.0 ALFA-Station/7')).toEqual({ kind: 'station', build: 7 });
    expect(nativeApp('Mozilla/5.0 Chrome/131')).toBeNull();
    expect(nativeApp(undefined)).toBeNull();
  });

  it('turns away builds older than the minimum, in French by default', async () => {
    const app = make({ MIN_WALLET_BUILD: '10' });
    const old = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'user-agent': WALLET(9) }, payload: { login: 'x', password: 'y' } });
    expect(old.statusCode).toBe(426);
    expect(old.json()).toMatchObject({ error: 'update_required', message: expect.stringContaining('mise à jour') });
    // The current build, a browser and the station app (no minimum set) go through to sign-in as usual.
    for (const ua of [WALLET(10), 'Mozilla/5.0 Chrome/131', 'Mozilla/5.0 ALFA-Station/1']) {
      const r = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'user-agent': ua }, payload: { login: 'x', password: 'y' } });
      expect(r.statusCode).toBe(401);
    }
  });

  it('keeps the update information and health check open to old builds', async () => {
    const app = make({ MIN_WALLET_BUILD: '10', WALLET_APK_URL: 'https://example.test/wallet.apk' });
    const info = await app.inject({ method: 'GET', url: '/api/app', headers: { 'user-agent': WALLET(3) } });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ current: { kind: 'wallet', build: 3 }, apps: { wallet: { minBuild: 10, downloadUrl: 'https://example.test/wallet.apk' } } });
    expect((await app.inject({ method: 'GET', url: '/api/health', headers: { 'user-agent': WALLET(3) } })).statusCode).toBe(200);
  });

  it('lets every build in when no minimum is set, and ignores a malformed minimum', () => {
    expect(appReleasesFromEnv({}).wallet.minBuild).toBe(0);
    expect(appReleasesFromEnv({ MIN_WALLET_BUILD: 'ten' }).wallet.minBuild).toBe(0);
    expect(appReleasesFromEnv({}).wallet.downloadUrl).toMatch(/ALFA-Wallet\.apk$/);
  });
});
