// Station corrections when the vehicle could not take all the fuel, authorized by the station manager.
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as corr from '../src/services/fuel-corrections.js';
import * as funding from '../src/services/funding.js';
import * as red from '../src/services/redemption.js';
import { wallet } from '../src/services/reports.js';
import { localDay } from '../src/restrictions.js';
import * as settlement from '../src/services/settlement.js';

const HTG = (n: number) => Math.round(n * 100);
const PIN = '2468';
const PRICE = HTG(500);

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const co = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 10_000_000 });
  admin.setContractPrice(ctx, null, { companyId: co.id, grade: 'diesel', priceMinor: PRICE });
  const treasury = as(mk('Treasury', 'dist_treasury'));
  const approver = as(mk('Approver', 'dist_approver'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: co.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const other = admin.createStation(ctx, null, { name: 'Station 2' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  const manager = as(mk('Manager', 'st_manager', { stationId: station.id }));
  mk('Other Manager', 'st_manager', { stationId: other.id });
  const shift = red.openShift(ctx, attendant);
  const emp = admin.createEmployee(ctx, null, { companyId: co.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);
  const f = funding.createFunding(ctx, preparer, { companyId: co.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, approver, f.id);
  const b = alloc.createBatch(ctx, preparer, { companyId: co.id, title: 'x', lines: [{ employeeId: emp.id, grade: 'diesel', amount: 20_000 }] });
  alloc.submitBatch(ctx, preparer, b.id);
  const fuel = (gallons: number) => {
    const r = red.createRequest(ctx, attendant, { grade: 'diesel', pump: 1, gallons });
    red.authorizeRequest(ctx, attendant, r.id, phone.approve(r.challenge, PIN, () => PRICE));
    return red.completeRequest(ctx, attendant, r.id, { gallons });
  };
  return { ctx, station, attendant, manager, shift, employee, fuel, approver };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const refused = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const balance = () => wallet(ctx, t.employee).available_minor;

describe('fuel corrections', () => {
  it('refunds the fuel that did not go in once the manager authorizes it from the manager view', () => {
    const r = t.fuel(20); // 10,000 HTG charged
    expect(balance()).toBe(HTG(10_000));
    const c = corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 18, reason: 'Tank full at 18 gallons' });
    expect(c).toMatchObject({ status: 'pending', refund_minor: HTG(1000), mgal_after: 18_000 });
    expect(balance()).toBe(HTG(10_000));
    expect(refused(() => red.closeShift(ctx, t.attendant, { pumpTotals: {}, posTotals: {} }))).toBe('corrections_pending');
    expect(corr.decideCorrection(ctx, t.manager, c.id, true).status).toBe('applied');
    expect(balance()).toBe(HTG(11_000));
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(11_000) });
    expect(red.getRedemption(ctx, r.id).correction).toMatchObject({ status: 'applied', refund_minor: HTG(1000) });
    // The shift counts only the 18 gallons that went in.
    const closed = red.closeShift(ctx, t.attendant, { pumpTotals: { diesel: 18 }, posTotals: { diesel: 9000 } });
    expect(closed.status).toBe('closed');
  });

  it('is authorized at once with the manager’s login and password on the terminal', () => {
    const r = t.fuel(10);
    const c = corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 0, reason: 'Wrong vehicle, fuel pumped back', supervisor: { login: 'manager@t', password: 'password1' } });
    expect(c.status).toBe('applied');
    expect(c.decided_by_name).toBe('Manager');
    expect(balance()).toBe(HTG(20_000));
  });

  it('refuses a wrong password, another station’s manager, and the attendant approving', () => {
    const r = t.fuel(10);
    expect(refused(() => corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 5, reason: 'Tank full', supervisor: { login: 'manager@t', password: 'nope' } }))).toBe('bad_credentials');
    expect(refused(() => corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 5, reason: 'Tank full', supervisor: { login: 'othermanager@t', password: 'password1' } }))).toBe('forbidden');
    // Nothing was saved by the refused attempts (all in one transaction).
    expect(ctx.db.get('SELECT COUNT(*) AS n FROM fuel_corrections').n).toBe(0);
    const c = corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 5, reason: 'Tank full' });
    expect(refused(() => corr.decideCorrection(ctx, t.attendant, c.id, true))).toBe('forbidden');
    expect(refused(() => corr.decideCorrection(ctx, t.manager, c.id, false))).toBe('reason_required');
    expect(corr.decideCorrection(ctx, t.manager, c.id, false, 'Pump meter shows 10 gallons').status).toBe('rejected');
    expect(balance()).toBe(HTG(15_000));
  });

  it('refuses more gallons than recorded, a second correction and a late one', () => {
    const r = t.fuel(10);
    expect(refused(() => corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 10, reason: 'Tank full' }))).toBe('bad_gallons');
    corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 8, reason: 'Tank full' });
    expect(refused(() => corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 7, reason: 'Tank full' }))).toBe('already_corrected');
    const old = t.fuel(4);
    ctx.db.run("UPDATE redemptions SET completed_at = datetime('now', '-25 hours') WHERE id = ?", old.id);
    expect(refused(() => corr.requestCorrection(ctx, t.attendant, old.id, { gallons: 2, reason: 'Tank full' }))).toBe('too_late');
  });

  it('is deducted from what the station is owed at settlement', () => {
    const r = t.fuel(20);
    corr.requestCorrection(ctx, t.attendant, r.id, { gallons: 15, reason: 'Tank full', supervisor: { login: 'manager@t', password: 'password1' } });
    red.closeShift(ctx, t.attendant, { pumpTotals: { diesel: 15 }, posTotals: { diesel: 7500 } });
    const p = settlement.preview(ctx, t.approver, t.station.id, localDay(new Date())) // Haiti's date, not UTC's;
    expect(p.net_minor).toBe(HTG(7500));
  });
});
