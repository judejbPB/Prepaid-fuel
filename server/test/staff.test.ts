import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createCtx, type Ctx } from '../src/context.js';
import { DEMO_PASSWORD, seedDemo } from '../src/demo.js';

let ctx: Ctx;
let app: ReturnType<typeof buildApp>;
const call = async (method: string, url: string, opts: { body?: unknown; token?: string } = {}) => {
  const res = await app.inject({
    method: method as any, url, payload: opts.body as any, remoteAddress: '203.0.113.5',
    headers: { 'x-lang': 'en', 'x-device-id': 'dev-1', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
  });
  return { status: res.statusCode, json: res.json() as any };
};
const signIn = (login: string, password = DEMO_PASSWORD) => call('POST', '/api/auth/login', { body: { login, password } });
const idOf = (login: string) => ctx.db.get('SELECT id FROM users WHERE login = ?', login).id as number;
let admin: string;

beforeEach(async () => {
  ctx = createCtx(':memory:');
  seedDemo(ctx);
  app = buildApp(ctx);
  admin = (await signIn('admin@bousol')).json.token;
});

describe('staff accounts', () => {
  it('lists staff with their company or station, two-step, lock and last sign-in, for admins only', async () => {
    await signIn('prep@companya');
    for (let i = 0; i < 5; i++) await signIn('manager1@bousol', 'wrong-password');
    const rows = (await call('GET', '/api/users', { token: admin })).json;
    expect(rows.some((r: any) => r.role === 'employee')).toBe(false);
    const prep = rows.find((r: any) => r.login === 'prep@companya');
    expect(prep.company_name).toBeTruthy();
    expect(prep.last_sign_in).toBeTruthy();
    expect(rows.find((r: any) => r.login === 'manager1@bousol').locked_until).toBeTruthy();
    const treasury = (await signIn('treasury@bousol')).json.token;
    expect((await call('GET', '/api/users', { token: treasury })).status).toBe(403);
  });

  it('disables an account, signing it out at once, and enables it again', async () => {
    const theirs = (await signIn('treasury@bousol')).json.token;
    const off = await call('POST', `/api/users/${idOf('treasury@bousol')}/status`, { token: admin, body: { active: false, reason: 'Left the company' } });
    expect(off.json).toEqual({ ok: true, sessionsEnded: 1 });
    expect((await call('GET', '/api/me', { token: theirs })).status).toBe(401);
    expect((await signIn('treasury@bousol')).status).toBe(401);
    await call('POST', `/api/users/${idOf('treasury@bousol')}/status`, { token: admin, body: { active: true } });
    expect((await signIn('treasury@bousol')).status).toBe(200);
    expect(ctx.db.get("SELECT data_json FROM audit_log WHERE action = 'user.disable'").data_json).toMatch(/Left the company/);
  });

  it('never changes the admin’s own account; another admin can', async () => {
    const me = idOf('admin@bousol');
    expect((await call('POST', `/api/users/${me}/status`, { token: admin, body: { active: false } })).json.error).toBe('own_account');
    expect((await call('POST', `/api/users/${me}/password`, { token: admin, body: { temporary: 'Kenscoff-pluie-42' } })).json.error).toBe('own_account');
    expect((await call('POST', `/api/users/${me}/unlock`, { token: admin })).json.error).toBe('own_account');
    ctx.db.run("INSERT INTO users (name, login, password_hash, role) SELECT 'Admin 2', 'admin2@bousol', password_hash, 'dist_admin' FROM users WHERE login = 'admin@bousol'");
    const admin2 = (await signIn('admin2@bousol')).json.token;
    expect((await call('POST', `/api/users/${me}/status`, { token: admin2, body: { active: false } })).status).toBe(200);
    expect((await call('GET', '/api/me', { token: admin })).status).toBe(401);
  });

  it('resets a forgotten password: temporary password, forced change, lock lifted', async () => {
    for (let i = 0; i < 5; i++) await signIn('treasury@bousol', 'wrong-password');
    expect((await signIn('treasury@bousol')).status).toBe(429);
    const id = idOf('treasury@bousol');
    expect((await call('POST', `/api/users/${id}/password`, { token: admin, body: { temporary: 'short' } })).status).toBe(400);
    expect((await call('POST', `/api/users/${id}/password`, { token: admin, body: { temporary: 'Temporaire-2026' } })).status).toBe(200);
    expect((await signIn('treasury@bousol')).status).toBe(401); // the old password no longer works
    const res = await signIn('treasury@bousol', 'Temporaire-2026');
    expect([res.status, res.json.actor.mustChangePassword]).toEqual([200, true]);
    const token = res.json.token;
    const blocked = await call('GET', '/api/companies', { token });
    expect([blocked.status, blocked.json.error]).toEqual([403, 'password_change_required']);
    expect((await call('GET', '/api/me', { token })).json.mustChangePassword).toBe(true);
    expect((await call('POST', '/api/auth/password', { token, body: { current: 'Temporaire-2026', next: 'Ma-propre-phrase-2026' } })).status).toBe(200);
    expect((await call('GET', '/api/me', { token })).json.mustChangePassword).toBeUndefined();
    expect((await call('GET', '/api/companies', { token })).status).toBe(200);
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.password_reset'").n).toBe(1);
  });

  it('unlocks a locked account', async () => {
    for (let i = 0; i < 5; i++) await signIn('manager1@bousol', 'wrong-password');
    expect((await signIn('manager1@bousol')).status).toBe(429);
    expect((await call('POST', `/api/users/${idOf('manager1@bousol')}/unlock`, { token: admin })).status).toBe(200);
    expect((await signIn('manager1@bousol')).status).toBe(200);
  });

  it('makes a new account choose its own password at first sign-in', async () => {
    const station = ctx.db.get('SELECT id FROM stations LIMIT 1').id;
    const made = await call('POST', '/api/users', { token: admin, body: { name: 'New Manager', login: 'new@bousol', password: 'Kenscoff-pluie-42', role: 'st_manager', stationId: station } });
    expect(made.status).toBe(200);
    const token = (await signIn('new@bousol', 'Kenscoff-pluie-42')).json.token;
    expect((await call('GET', '/api/me', { token })).json.mustChangePassword).toBe(true);
    expect((await call('GET', '/api/stations', { token })).json.error).toBe('password_change_required');
    expect((await call('POST', '/api/auth/password', { token, body: { current: 'Kenscoff-pluie-42', next: 'Jacmel-soleil-77' } })).status).toBe(200);
    expect((await call('GET', '/api/me', { token })).json.mustChangePassword).toBeUndefined();
  });
});
