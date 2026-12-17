import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createCtx, type Ctx } from '../src/context.js';
import { DEMO_PASSWORD, seedDemo } from '../src/demo.js';
import { base32Decode, base32Encode, currentStep, matchStep, totpAt } from '../src/two-step.js';

let ctx: Ctx;
let app: ReturnType<typeof buildApp>;
const IP = '203.0.113.9';

const call = async (method: string, url: string, opts: { body?: unknown; token?: string; ip?: string } = {}) => {
  const res = await app.inject({
    method: method as any, url, payload: opts.body as any, remoteAddress: opts.ip ?? IP,
    headers: { 'x-lang': 'en', 'x-device-id': 'dev-1', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
  });
  return { status: res.statusCode, json: res.json() as any };
};
const signIn = (login: string, password = DEMO_PASSWORD) => call('POST', '/api/auth/login', { body: { login, password } });
const codeFor = (secret: string, offset = 0) => totpAt(secret, currentStep() + offset);

/** Signs in, sets up two-step sign-in and returns the secret, the recovery codes and the session. */
async function enroll(login: string) {
  const token = (await signIn(login)).json.token;
  const setup = (await call('POST', '/api/auth/two-step/setup', { token })).json;
  const enabled = await call('POST', '/api/auth/two-step/enable', { token, body: { code: codeFor(setup.secret) } });
  expect(enabled.status).toBe(200);
  return { token, secret: setup.secret as string, recovery: enabled.json.recoveryCodes as string[], uri: setup.uri as string };
}

beforeEach(() => {
  ctx = createCtx(':memory:');
  seedDemo(ctx);
  app = buildApp(ctx);
});

describe('authenticator codes', () => {
  it('matches the RFC 6238 test vector and round-trips base32', () => {
    // RFC 6238 appendix B, SHA-1 secret "12345678901234567890", T = 59 s → 94287082 (8 digits); 6 digits: 287082.
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, 1)).toBe('287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
  });

  it('accepts one step of clock drift and never the same code twice', () => {
    const secret = base32Encode(Buffer.from('abcdefghijklmnopqrst'));
    const now = Date.now();
    const s = currentStep(now);
    expect(matchStep(secret, totpAt(secret, s - 1), null, now)).toBe(s - 1);
    expect(matchStep(secret, totpAt(secret, s + 2), null, now)).toBeNull();
    expect(matchStep(secret, totpAt(secret, s), s, now)).toBeNull();
    expect(matchStep(secret, 'abc123', null, now)).toBeNull();
  });
});

describe('two-step sign-in', () => {
  it('sets up with a code, then asks for a code after the password', async () => {
    const { secret, recovery, uri } = await enroll('treasury@bousol');
    expect(uri).toMatch(/^otpauth:\/\/totp\/ALFA%3Atreasury%40bousol\?secret=/);
    expect(recovery).toHaveLength(10);

    const first = await signIn('treasury@bousol');
    expect(first.json.token).toBeUndefined();
    expect(first.json.twoStep).toBe('code');
    const ok = await call('POST', '/api/auth/two-step/verify', { body: { ticket: first.json.ticket, code: codeFor(secret, 1) } });
    expect(ok.status).toBe(200);
    expect((await call('GET', '/api/me', { token: ok.json.token })).status).toBe(200);
    // The ticket is single-use.
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: first.json.ticket, code: codeFor(secret, 1) } })).json.error).toBe('ticket_expired');
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'two_step.enable'").n).toBe(1);
  });

  it('refuses a wrong setup code and a reused code', async () => {
    const token = (await signIn('admin@bousol')).json.token;
    const setup = (await call('POST', '/api/auth/two-step/setup', { token })).json;
    expect((await call('POST', '/api/auth/two-step/enable', { token, body: { code: '000000' } })).status).toBe(401);
    const code = codeFor(setup.secret);
    expect((await call('POST', '/api/auth/two-step/enable', { token, body: { code } })).status).toBe(200);
    // The same code cannot be replayed at sign-in.
    const t = (await signIn('admin@bousol')).json.ticket;
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t, code } })).json.error).toBe('bad_code');
  });

  it('locks the account after 5 wrong codes, across tickets', async () => {
    const { secret } = await enroll('approver@bousol');
    for (let i = 0; i < 5; i++) {
      const t = (await signIn('approver@bousol')).json.ticket;
      expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t, code: '123456' } })).status).toBe(401);
    }
    const locked = await signIn('approver@bousol');
    expect(locked.status).toBe(429);
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'login.locked'").n).toBe(1);
    ctx.db.run("UPDATE auth_throttle SET locked_until = datetime('now', '-1 minute')");
    const t = (await signIn('approver@bousol')).json.ticket;
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t, code: codeFor(secret, 1) } })).status).toBe(200);
  });

  it('lets a recovery code in once', async () => {
    const { recovery } = await enroll('treasury@bousol');
    const t1 = (await signIn('treasury@bousol')).json.ticket;
    const ok = await call('POST', '/api/auth/two-step/verify', { body: { ticket: t1, code: recovery[0].toUpperCase() } });
    expect([ok.status, ok.json.usedRecoveryCode]).toEqual([200, true]);
    const status = (await call('GET', '/api/auth/two-step', { token: ok.json.token })).json;
    expect(status.recoveryCodesLeft).toBe(9);
    const t2 = (await signIn('treasury@bousol')).json.ticket;
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t2, code: recovery[0] } })).status).toBe(401);
  });

  it('expires a ticket after 5 minutes', async () => {
    const { secret } = await enroll('treasury@bousol');
    const t = (await signIn('treasury@bousol')).json.ticket;
    ctx.db.run("UPDATE two_step_tickets SET expires_at = datetime('now', '-1 second')");
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t, code: codeFor(secret, 1) } })).json.error).toBe('ticket_expired');
  });
});

describe('requirement for distributor staff', () => {
  it('opens only the set-up screens until two-step sign-in is on', async () => {
    ctx.config.requireTwoStep = true;
    const res = await signIn('treasury@bousol');
    expect(res.json.actor.twoStepSetup).toBe(true);
    const token = res.json.token;
    expect((await call('GET', '/api/me', { token })).json.twoStepSetup).toBe(true);
    const blocked = await call('GET', '/api/reports/dashboard', { token });
    expect([blocked.status, blocked.json.error]).toEqual([403, 'two_step_setup_required']);
    expect((await call('GET', '/api/auth/two-step', { token })).json).toMatchObject({ required: true, enabled: false });
    const setup = (await call('POST', '/api/auth/two-step/setup', { token })).json;
    await call('POST', '/api/auth/two-step/enable', { token, body: { code: codeFor(setup.secret) } });
    expect((await call('GET', '/api/me', { token })).json.twoStepSetup).toBeUndefined();
    expect((await call('GET', '/api/reports/dashboard', { token })).status).not.toBe(403);
    // Required: it cannot be turned off.
    expect((await call('POST', '/api/auth/two-step/disable', { token, body: { password: DEMO_PASSWORD } })).status).toBe(403);
  });

  it('is optional for company staff, who can turn it off with their password', async () => {
    ctx.config.requireTwoStep = true;
    const login = await signIn('prep@companya');
    expect(login.json.actor.twoStepSetup).toBeUndefined();
    const { token } = await enroll('prep@companya');
    expect((await call('POST', '/api/auth/two-step/disable', { token, body: { password: 'wrong' } })).status).toBe(403);
    expect((await call('POST', '/api/auth/two-step/disable', { token, body: { password: DEMO_PASSWORD } })).status).toBe(200);
    expect((await signIn('prep@companya')).json.token).toBeDefined();
  });

  it('is not offered to attendants or employees', async () => {
    const emp = ctx.db.get("SELECT login FROM users WHERE role = 'employee' LIMIT 1").login;
    const token = (await signIn(emp)).json.token;
    expect((await call('POST', '/api/auth/two-step/setup', { token })).status).toBe(403);
  });
});

describe('admin reset', () => {
  it('lets a distributor admin reset someone else, signing them out everywhere', async () => {
    const { token: theirs } = await enroll('treasury@bousol');
    const admin = (await signIn('admin@bousol')).json.token;
    const target = ctx.db.get("SELECT id FROM users WHERE login = 'treasury@bousol'").id;
    const me = ctx.db.get("SELECT id FROM users WHERE login = 'admin@bousol'").id;
    expect((await call('POST', `/api/users/${me}/two-step/reset`, { token: admin })).status).toBe(400);
    const approver = (await signIn('approver@bousol')).json.token;
    expect((await call('POST', `/api/users/${target}/two-step/reset`, { token: approver })).status).toBe(403);
    expect((await call('POST', `/api/users/${target}/two-step/reset`, { token: admin })).status).toBe(200);
    expect((await call('GET', '/api/me', { token: theirs })).status).toBe(401);
    expect((await signIn('treasury@bousol')).json.token).toBeDefined();
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'two_step.reset'").n).toBe(1);
  });

  it('new recovery codes need a current code and replace the old ones', async () => {
    const { token, secret, recovery } = await enroll('treasury@bousol');
    expect((await call('POST', '/api/auth/two-step/recovery-codes', { token, body: { code: '000000' } })).status).toBe(401);
    const fresh = await call('POST', '/api/auth/two-step/recovery-codes', { token, body: { code: codeFor(secret, 1) } });
    expect(fresh.json.recoveryCodes).toHaveLength(10);
    const t = (await signIn('treasury@bousol')).json.ticket;
    expect((await call('POST', '/api/auth/two-step/verify', { body: { ticket: t, code: recovery[1] } })).status).toBe(401);
  });
});
