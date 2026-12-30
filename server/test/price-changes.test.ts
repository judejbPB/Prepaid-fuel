// Fuel price changes set by Bandari for many companies at once, with a second approver and a start time.
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as funding from '../src/services/funding.js';
import * as prices from '../src/services/price-changes.js';
import * as red from '../src/services/redemption.js';
import { wallet } from '../src/services/reports.js';
import { heartbeat } from '../src/services/station-offline.js';

const HTG = (n: number) => Math.round(n * 100);
const PIN = '2468';

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const [a, b] = ['Acme', 'Beta'].map((name) => admin.createCompany(ctx, null, { name, approvalThreshold: 10_000_000 }));
  admin.setContractPrice(ctx, null, { companyId: a.id, grade: 'diesel', priceMinor: HTG(500) });
  admin.setContractPrice(ctx, null, { companyId: b.id, grade: 'diesel', priceMinor: HTG(480) }); // negotiated discount
  admin.setContractPrice(ctx, null, { companyId: a.id, grade: 'gasoline', priceMinor: HTG(450) });
  const distAdmin = as(mk('Admin', 'dist_admin'));
  const distAdmin2 = as(mk('Admin Two', 'dist_admin'));
  const approver = as(mk('Approver', 'dist_approver'));
  const treasury = as(mk('Treasury', 'dist_treasury'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: a.id }));
  const coApprover = as(mk('CoApp', 'co_approver', { companyId: a.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  red.openShift(ctx, attendant);
  const emp = admin.createEmployee(ctx, null, { companyId: a.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);
  const f = funding.createFunding(ctx, preparer, { companyId: a.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, approver, f.id);
  return { ctx, a, b, distAdmin, distAdmin2, approver, preparer, coApprover, attendant, emp, employee, phone };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const price = (companyId: number, grade = 'diesel') =>
  ctx.db.get('SELECT price_minor FROM contracts WHERE company_id = ? AND grade = ? AND active = 1', companyId, grade)?.price_minor;
const refused = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const propose = (extra: Partial<prices.PriceChangeInput> = {}) =>
  prices.proposeChange(ctx, t.distAdmin, { grade: 'diesel', mode: 'set', valueMinor: HTG(550), companyIds: null, effectiveAt: null, note: 'Official price', ...extra });

describe('price changes', () => {
  it('sets a new price for every company once a second person approves', () => {
    const c = propose();
    expect(c.status).toBe('pending');
    expect(c.preview.map((p: any) => [p.name, p.before_minor, p.after_minor])).toEqual([['Acme', HTG(500), HTG(550)], ['Beta', HTG(480), HTG(550)]]);
    expect(price(t.a.id)).toBe(HTG(500));
    expect(refused(() => prices.decideChange(ctx, t.distAdmin, c.id, true))).toBe('forbidden');
    expect(prices.decideChange(ctx, t.approver, c.id, true).status).toBe('applied');
    expect([price(t.a.id), price(t.b.id), price(t.a.id, 'gasoline')]).toEqual([HTG(550), HTG(550), HTG(450)]);
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'price.apply'").n).toBe(1);
  });

  it('moves every price by the same amount, keeping each company’s discount', () => {
    const c = propose({ mode: 'shift', valueMinor: HTG(-25) });
    prices.decideChange(ctx, t.distAdmin2, c.id, true);
    expect([price(t.a.id), price(t.b.id)]).toEqual([HTG(475), HTG(455)]);
  });

  it('changes only the chosen companies', () => {
    const c = propose({ companyIds: [t.b.id] });
    prices.decideChange(ctx, t.approver, c.id, true);
    expect([price(t.a.id), price(t.b.id)]).toEqual([HTG(500), HTG(550)]);
  });

  it('waits for its start time, and can be cancelled before', () => {
    const later = new Date(Date.now() + 3600_000).toISOString().replace('T', ' ').slice(0, 19);
    const c = propose({ effectiveAt: later });
    expect(prices.decideChange(ctx, t.approver, c.id, true).status).toBe('scheduled');
    expect(prices.applyDue(ctx)).toBe(0);
    expect(price(t.a.id)).toBe(HTG(500));
    // Notices: the company sees its own before and after.
    expect(prices.notices(ctx, t.employee)).toMatchObject([{ status: 'scheduled', before_minor: HTG(500), after_minor: HTG(550) }]);
    expect(prices.applyDue(ctx, new Date(Date.now() + 2 * 3600_000).toISOString().replace('T', ' ').slice(0, 19))).toBe(1);
    expect(price(t.a.id)).toBe(HTG(550));
    expect(prices.notices(ctx, t.coApprover)[0].status).toBe('applied');
    const d = propose({ effectiveAt: later });
    prices.cancelChange(ctx, t.distAdmin, d.id);
    expect(refused(() => prices.decideChange(ctx, t.approver, d.id, true))).toBe('bad_state');
  });

  it('refuses a price that would fall to zero or below, and a missing reason', () => {
    expect(refused(() => propose({ mode: 'shift', valueMinor: HTG(-490) }))).toBe('bad_price');
    expect(refused(() => propose({ note: '' }))).toBe('note_required');
    expect(refused(() => prices.proposeChange(ctx, t.approver, { grade: 'diesel', mode: 'set', valueMinor: 1, companyIds: null, effectiveAt: null, note: 'xxx' }))).toBe('forbidden');
  });

  it('rolls out: wallet prices, the terminal’s refresh signal and a phone approval signed at the old price', () => {
    const b = alloc.createBatch(ctx, t.preparer, { companyId: t.a.id, title: 'x', lines: [{ employeeId: t.emp.id, amount: 20_000 }] });
    alloc.submitBatch(ctx, t.preparer, b.id);
    const r = red.createRequest(ctx, t.attendant, { grade: 'diesel', pump: 1, gallons: 10 });
    const token = t.phone.approve(r.challenge, PIN, () => HTG(500)); // the phone still has the old price
    expect(heartbeat(ctx, t.attendant, { queued: 0, queuedMinor: 0, oldestQueuedAt: null }).prices_changed_at).toBeNull();
    prices.decideChange(ctx, t.approver, propose().id, true);
    expect(wallet(ctx, t.employee).prices.find((p: any) => p.grade === 'diesel').price_minor).toBe(HTG(550));
    expect(heartbeat(ctx, t.attendant, { queued: 0, queuedMinor: 0, oldestQueuedAt: null }).prices_changed_at).toBeTruthy();
    expect(refused(() => red.authorizeRequest(ctx, t.attendant, r.id, token))).toBe('price_changed');
  });

  it('values a draft allocation in gallons at the price on the day it posts', () => {
    const b = alloc.createBatch(ctx, t.preparer, { companyId: t.a.id, title: 'x', lines: [{ employeeId: t.emp.id, grade: 'diesel', gallons: 10 }] });
    expect(b.lines[0].amount_minor).toBe(HTG(5000));
    prices.decideChange(ctx, t.approver, propose().id, true);
    const posted = alloc.submitBatch(ctx, t.preparer, b.id);
    expect(posted.lines[0].amount_minor).toBe(HTG(5500));
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(5500) });
  });
});
