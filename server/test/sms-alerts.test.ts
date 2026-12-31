// SMS alerts to drivers: recipients, opt-out, text, the worker (recorded only without a provider), retries.
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import * as admin from '../src/services/admin.js';
import * as notify from '../src/services/notifications.js';
import * as outbox from '../src/services/sms-outbox.js';
import { setRules } from '../src/restrictions.js';
import { e164, segments, type SmsProvider } from '../src/sms.js';

function setup(provider?: SmsProvider) {
  const ctx = createCtx(':memory:', provider ? { sms: provider } : {});
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    as(admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra }));
  const a = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 1 });
  const b = admin.createCompany(ctx, null, { name: 'Beta', approvalThreshold: 1 });
  const s1 = admin.createStation(ctx, null, { name: 'Station 1' });
  const s2 = admin.createStation(ctx, null, { name: 'Station 2' });
  const emp = (company: number, name: string, phone: string) => {
    const e = admin.createEmployee(ctx, null, { companyId: company, name, phone, password: 'password1' });
    return { e, actor: as({ id: e.user_id }) };
  };
  return {
    ctx, a, b, s1, s2,
    dist: mk('Bandari Admin', 'dist_admin'),
    coA: mk('Acme Prep', 'co_preparer', { companyId: a.id }),
    jean: emp(a.id, 'Jean', '3700-0001'),
    marie: emp(a.id, 'Marie', '50937000002'),
    paul: emp(b.id, 'Paul', '+509 3700 0003'),
  };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const outboxRows = () => ctx.db.all('SELECT employee_id, phone, body, status, provider FROM sms_outbox ORDER BY id');

describe('SMS alerts', () => {
  it('normalizes Haitian numbers and counts message parts', () => {
    expect(e164('3700-0001')).toBe('+50937000001');
    expect(e164('509 3700 0001')).toBe('+50937000001');
    expect(e164('+1 305 555 0100')).toBe('+13055550100');
    expect(e164('12')).toBeNull();
    expect(segments('a'.repeat(160))).toBe(1);
    expect(segments('a'.repeat(161))).toBe(2);
    expect(segments('Fête à 6h'.padEnd(80, '.'))).toBe(2); // ê is not in the basic SMS alphabet
  });

  it('queues one SMS per driver reached, skips opted-out drivers, and records them without a provider', async () => {
    outbox.setSmsAlerts(ctx, t.marie.actor, false);
    const p = notify.previewSms(ctx, t.dist, { kind: 'announcement', title: 'New hours', body: 'Open 6h-22h from Monday', companyIds: null });
    expect(p).toMatchObject({ recipients: 2, opted_out: 1, parts: 1, live: false, provider: 'log', text: 'ALFA: New hours - Open 6h-22h from Monday' });
    const n = notify.send(ctx, t.dist, { kind: 'announcement', title: 'New hours', body: 'Open 6h-22h from Monday', toDrivers: true, sms: true });
    expect(outboxRows().map((r: any) => r.phone)).toEqual(['+50937000001', '+50937000003']);
    expect(await outbox.flush(ctx)).toEqual({ sent: 0, failed: 0, logged: 2 });
    expect(outboxRows().every((r: any) => r.status === 'logged' && r.provider === 'log')).toBe(true);
    expect(notify.sent(ctx, t.dist).find((x: any) => x.id === n.id).sms).toEqual({ logged: 2 });
    // In-app is unchanged: Marie still sees it in her wallet.
    expect(notify.inbox(ctx, t.marie.actor).items).toHaveLength(1);
  });

  it('follows the same audience as the inbox: chosen companies, chosen drivers, station limits', () => {
    setRules(ctx, t.dist, t.jean.e.id, { stationIds: [t.s2.id] } as any);
    notify.send(ctx, t.dist, { kind: 'station_closed', title: 'Station 1 closed', stationId: t.s1.id, toDrivers: true, companyIds: [t.a.id], sms: true });
    expect(outboxRows().map((r: any) => r.employee_id)).toEqual([t.marie.e.id]);
    notify.send(ctx, t.coA, { kind: 'company', title: 'Receipts', employeeIds: [t.jean.e.id], sms: true });
    expect(outboxRows().slice(1)).toEqual([expect.objectContaining({ employee_id: t.jean.e.id, body: 'Acme: Receipts' })]);
  });

  it('sends with a live provider, retries a failure up to three times, and withdrawing stops what is not sent', async () => {
    const calls: string[] = [];
    let fail = true;
    const live: SmsProvider = { name: 'test', live: true, send: async (to) => { calls.push(to); if (fail && to.endsWith('3')) throw new Error('busy'); return { id: `m-${calls.length}` }; } };
    t = setup(live); ctx = t.ctx;
    notify.send(ctx, t.dist, { kind: 'announcement', title: 'Hello all', toDrivers: true, sms: true });
    expect(await outbox.flush(ctx)).toEqual({ sent: 2, failed: 0, logged: 0 });
    await outbox.flush(ctx);
    expect(await outbox.flush(ctx)).toEqual({ sent: 0, failed: 1, logged: 0 });
    expect(ctx.db.all('SELECT status, attempts, error FROM sms_outbox WHERE phone = ?', '+50937000003')).toEqual([{ status: 'failed', attempts: 3, error: 'busy' }]);
    // Withdrawn before the worker runs: nothing leaves.
    const n = notify.send(ctx, t.dist, { kind: 'announcement', title: 'Oops', toDrivers: true, sms: true });
    notify.withdraw(ctx, t.dist, n.id);
    calls.length = 0;
    await outbox.flush(ctx);
    expect(calls).toEqual([]);
  });

  it('waits for a promotion’s start, refuses SMS without drivers, and limits the text length', async () => {
    const later = new Date(Date.now() + 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    notify.send(ctx, t.dist, { kind: 'promotion', title: 'Weekend wash', toDrivers: true, startsAt: later, sms: true });
    expect(await outbox.flush(ctx)).toEqual({ sent: 0, failed: 0, logged: 0 });
    let code = null;
    try { notify.send(ctx, t.dist, { kind: 'announcement', title: 'Staff only', toStations: true, sms: true }); } catch (e: any) { code = e.code; }
    expect(code).toBe('sms_drivers_only');
    expect(outbox.smsText({ sender: 'distributor' }, 'x', 'y'.repeat(500)).length).toBe(320);
  });

  it('lets only the driver turn their own SMS alerts off and on', () => {
    expect(outbox.setSmsAlerts(ctx, t.jean.actor, false)).toEqual({ sms_alerts: false });
    expect(ctx.db.get('SELECT sms_opt_out FROM employees WHERE id = ?', t.jean.e.id).sms_opt_out).toBe(1);
    outbox.setSmsAlerts(ctx, t.jean.actor, true);
    expect(() => outbox.setSmsAlerts(ctx, t.coA, false)).toThrow();
  });
});
