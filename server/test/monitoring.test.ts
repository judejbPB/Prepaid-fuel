import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { encodeChallenge } from '../src/offline.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import { localDay } from '../src/restrictions.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as funding from '../src/services/funding.js';
import * as mon from '../src/services/monitoring.js';
import * as red from '../src/services/redemption.js';
import { heartbeat, offlinePack, syncOfflineSales, type OfflineSale } from '../src/services/station-offline.js';

const PIN = '2468';
const HTG = (n: number) => Math.round(n * 100);
const DIESEL = HTG(500);

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const company = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 1_000_000 });
  admin.setContractPrice(ctx, null, { companyId: company.id, grade: 'diesel', priceMinor: DIESEL });
  const treasury = as(mk('Treasury', 'dist_treasury'));
  const approver = as(mk('Approver', 'dist_approver'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  const shift = red.openShift(ctx, attendant);
  const emp = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const noPhone = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Marie', phone: '50930000002', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);
  const f = funding.createFunding(ctx, preparer, { companyId: company.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, approver, f.id);
  const b = alloc.createBatch(ctx, preparer, { companyId: company.id, title: 'benefit', lines: [{ employeeId: emp.id, amount: 20_000 }] });
  alloc.submitBatch(ctx, preparer, b.id);

  const fuel = (htg: number, complete = true) => {
    const r = red.createRequest(ctx, attendant, { grade: 'diesel', pump: 1, amount: htg });
    red.authorizeRequest(ctx, attendant, r.id, phone.approve(r.challenge, PIN, () => DIESEL));
    return complete ? red.completeRequest(ctx, attendant, r.id, { amount: htg }) : red.getRedemption(ctx, r.id);
  };
  const offlineSale = (htg: number): OfflineSale => {
    const code = `OF${terminal.id}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const nonce = randomBytes(9).toString('base64url');
    const challenge = encodeChallenge({ c: code, n: nonce, s: station.name, p: 1, g: 'diesel', a: HTG(htg), q: null });
    const token = phone.approve(challenge, PIN, () => DIESEL);
    const now = new Date().toISOString();
    const mgal = Math.floor((HTG(htg) * 1000) / DIESEL);
    return {
      clientId: randomUUID(), code, nonce, shiftId: shift.id, grade: 'diesel', pump: 1, requestedMinor: HTG(htg), requestedMgal: null,
      priceMinor: DIESEL, currency: 'HTG', approvedMinor: HTG(htg), approvedMgal: mgal, dispensedMgal: mgal, chargedMinor: HTG(htg),
      token, approvedAt: now, completedAt: now,
    };
  };
  return { ctx, company, station, terminal, attendant, emp, noPhone, treasury, preparer, fuel, offlineSale };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const code = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const today = () => localDay(new Date());

describe('console monitoring', () => {
  it('lists fuelings with no checks when the records agree, online and offline', () => {
    const a = t.fuel(1000);
    const b = t.fuel(333.33); // amount sale: gallons round down, still within tolerance
    const [res] = syncOfflineSales(ctx, t.attendant, [t.offlineSale(800)]).results;
    expect(res.status).toBe('posted');
    const tx = mon.transactions(ctx, t.treasury, { from: today(), to: today() });
    expect(tx).toMatchObject({ total: 3, completed: 3, offline: 1, mismatches: 0, attention: 0, charged_minor: HTG(2133.33) });
    expect(tx.rows.map((r: any) => r.id)).toContain(a.id);
    expect(tx.rows.find((r: any) => r.id === b.id)).toMatchObject({ checks: [], phone_approved: true, employee_name: 'Jean' });
    expect(mon.transactions(ctx, t.treasury, { q: a.code.slice(0, 6) }).rows.map((r: any) => r.id)).toEqual([a.id]);
    expect(mon.transactions(ctx, t.treasury, { offline: true }).total).toBe(1);
    expect(mon.transactions(ctx, t.treasury, { to: '2020-01-01' }).total).toBe(0);
  });

  it('flags records that disagree: ledger, gallons × price, approval, phone signature, stuck and late sync', () => {
    const a = t.fuel(1000);
    const b = t.fuel(600);
    const c = t.fuel(400, false); // approved, never completed
    syncOfflineSales(ctx, t.attendant, [t.offlineSale(500)]);
    const off = ctx.db.get('SELECT id FROM redemptions WHERE offline = 1');
    ctx.db.run('UPDATE redemptions SET charged_minor = charged_minor + 50000 WHERE id = ?', a.id); // receipt says more than the ledger
    ctx.db.run('UPDATE redemptions SET device_key_id = NULL WHERE id = ?', b.id);
    ctx.db.run("UPDATE redemptions SET approved_at = datetime('now', '-45 minutes') WHERE id = ?", c.id);
    ctx.db.run("UPDATE offline_sync_log SET synced_at = datetime('now', '+30 hours')");

    const tx = mon.transactions(ctx, t.treasury, {});
    const by = (id: number) => tx.rows.find((r: any) => r.id === id).checks.map((x: any) => x.code);
    expect(by(a.id)).toEqual(['ledger_differs', 'price_math', 'over_approved']);
    expect(by(b.id)).toEqual(['no_phone_approval']);
    expect(by(c.id)).toEqual(['stuck']);
    expect(by(off.id)).toEqual(['late_sync']);
    expect(tx).toMatchObject({ mismatches: 2, attention: 2 });
    expect(mon.transactions(ctx, t.treasury, { flagged: 'mismatch' }).rows.map((r: any) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(mon.summary(ctx, t.treasury)).toMatchObject({ mismatches_30d: 2, attention_30d: 2 });
  });

  it('shows terminal health from its heartbeat, offline queue and pack', () => {
    let [term] = mon.terminals(ctx, t.treasury);
    expect(term.issues.map((i: any) => i.code)).toEqual(['never_seen']);

    offlinePack(ctx, t.attendant);
    heartbeat(ctx, t.attendant, { queued: 0, queuedMinor: 0, oldestQueuedAt: null });
    [term] = mon.terminals(ctx, t.treasury);
    expect(term).toMatchObject({ health: 'ok', issues: [], attendant_name: 'Att' });
    expect(term.pack_at).toBeTruthy();

    heartbeat(ctx, t.attendant, { queued: 2, queuedMinor: HTG(1500), oldestQueuedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    [term] = mon.terminals(ctx, t.treasury);
    expect(term.health).toBe('warn');
    expect(term.issues).toEqual([{ code: 'queued', count: 2, minor: HTG(1500), oldest_hours: 3 }]);

    // Quiet for an hour with a shift open and sales still on it: needs a call.
    ctx.db.run("UPDATE terminals SET heartbeat_at = datetime('now', '-60 minutes'), pack_valid_until = datetime('now', '-2 hours')");
    [term] = mon.terminals(ctx, t.treasury);
    expect(term.health).toBe('bad');
    expect(term.issues.map((i: any) => i.code)).toEqual(['silent', 'queued', 'pack_expired']);
    expect(term.issues[0]).toMatchObject({ minutes: 60, shift_open: true });
    expect(mon.summary(ctx, t.treasury).terminals).toMatchObject({ total: 1, bad: 1, queued: 2 });
  });

  it('lists drivers’ phones and flags missing, often-changed and locked ones', () => {
    t.fuel(100);
    let list = mon.phones(ctx, t.treasury);
    expect(list.find((p: any) => p.employee_id === t.emp.id)).toMatchObject({ has_phone: true, approvals_30d: 1, issues: [] });
    expect(list.find((p: any) => p.employee_id === t.noPhone.id)!.issues).toEqual([{ code: 'no_phone' }]);

    for (let i = 0; i < 2; i++) {
      ctx.db.run("INSERT INTO employee_devices (employee_id, device_id, public_key_jwk, pin_key, status) VALUES (?, ?, '{}', 'x', 'revoked')", t.emp.id, `old-${i}`);
    }
    ctx.db.run("UPDATE employees SET pin_locked_until = datetime('now', '+10 minutes') WHERE id = ?", t.emp.id);
    list = mon.phones(ctx, t.treasury);
    expect(list.find((p: any) => p.employee_id === t.emp.id)!.issues).toEqual([{ code: 'changed_often', count: 3 }, { code: 'pin_locked' }]);
    expect(mon.summary(ctx, t.treasury).phones).toEqual({ drivers: 2, without: 1, flagged: 1 });
  });

  it('checks a receipt against the record, and reports a code that is not on record', () => {
    const a = t.fuel(1000);
    expect(mon.checkReceipt(ctx, t.treasury, { code: ` ${a.code.toLowerCase()} `, amount: 1000, gallons: 2 }))
      .toMatchObject({ found: true, verdict: 'match', compare: [{ field: 'amount', match: true }, { field: 'gallons', match: true }] });
    const wrong = mon.checkReceipt(ctx, t.treasury, { code: a.code, amount: 1500 });
    expect(wrong).toMatchObject({ verdict: 'mismatch', compare: [{ field: 'amount', shown: HTG(1500), recorded: HTG(1000), match: false }] });
    expect(mon.checkReceipt(ctx, t.treasury, { code: 'FAKE1234' })).toEqual({ found: false, code: 'FAKE1234' });
    expect(code(() => mon.checkReceipt(ctx, t.treasury, { code: 'x' }))).toBe('bad_code');
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'monitor.receipt_check'").n).toBe(3);
  });

  it('is for the distributor only', () => {
    for (const fn of [
      () => mon.transactions(ctx, t.preparer, {}), () => mon.terminals(ctx, t.preparer), () => mon.phones(ctx, t.preparer),
      () => mon.checkReceipt(ctx, t.preparer, { code: 'ABCD1234' }), () => mon.summary(ctx, t.attendant),
    ]) expect(code(fn)).toBe('forbidden');
    expect(code(() => heartbeat(ctx, t.treasury, { queued: 0, queuedMinor: 0, oldestQueuedAt: null }))).toBe('forbidden');
  });
});
