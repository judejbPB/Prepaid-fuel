import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import { localDay } from '../src/restrictions.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as exc from '../src/services/exceptions.js';
import * as funding from '../src/services/funding.js';
import * as red from '../src/services/redemption.js';
import * as stl from '../src/services/settlement.js';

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
  const treasury2 = as(mk('Treasury Two', 'dist_treasury'));
  const approver = as(mk('Approver', 'dist_approver'));
  const approver2 = as(mk('Approver Two', 'dist_approver'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const coApprover = as(mk('CoApp', 'co_approver', { companyId: company.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  red.openShift(ctx, attendant);
  const emp = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);
  const f = funding.createFunding(ctx, preparer, { companyId: company.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, approver, f.id);
  const b = alloc.createBatch(ctx, preparer, { companyId: company.id, title: 'benefit', lines: [{ employeeId: emp.id, amount: 20_000 }] });
  alloc.submitBatch(ctx, preparer, b.id);

  let sold = 0;
  const fuel = (htg: number) => {
    const r = red.createRequest(ctx, attendant, { grade: 'diesel', pump: 1, amount: htg });
    const token = phone.approve(r.challenge, PIN, () => DIESEL);
    red.authorizeRequest(ctx, attendant, r.id, token);
    sold += htg;
    return red.completeRequest(ctx, attendant, r.id, { amount: htg });
  };
  /** Closes the shift with pump and till totals that match (or miss by `off` HTG), then opens the next one. */
  const closeShift = (off = 0) => {
    red.closeShift(ctx, attendant, { pumpTotals: { diesel: sold / 500 }, posTotals: { diesel: sold + off } });
    sold = 0;
    red.openShift(ctx, attendant);
  };
  return { ctx, station, attendant, emp, employee, treasury, treasury2, approver, approver2, coApprover, fuel, closeShift };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const today = () => localDay(new Date());
const code = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const clearing = () => ctx.db.get(
  "SELECT COALESCE(SUM(credit - debit), 0) AS m FROM journal_lines WHERE account = ?", `stn:${t.station.id}:clearing`,
).m;
const receipt = (id: number) => red.listRedemptions(ctx, { employeeId: t.emp.id }).find((r: any) => r.id === id);
const reverse = (redemptionId: number, htg: number) => {
  const d = exc.raiseDispute(ctx, t.employee, redemptionId, 'Pump stopped early');
  exc.propose(ctx, t.approver, d.id, { action: 'reverse', amount: htg, note: 'Meter confirms' });
  exc.decide(ctx, t.approver2, d.id, true);
};

describe('station settlement', () => {
  it('settles reconciled fuelings through prepare, a second approver and a recorded payment, without touching the ledger', () => {
    const a = t.fuel(1000);
    const b = t.fuel(500);
    t.closeShift();
    const c = t.fuel(250); // still on the open shift

    const p = stl.preview(ctx, t.treasury, t.station.id, today());
    expect(p.net_minor).toBe(HTG(1500));
    expect(p.sales_count).toBe(2);
    expect(p.held_count).toBe(1);
    expect(p.items.find((i: any) => i.redemption_id === c.id)).toMatchObject({ status: 'held', hold_reason: 'shift_open' });

    const before = clearing();
    const s = stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today() });
    expect(s).toMatchObject({ status: 'prepared', net_minor: HTG(1500), sales_count: 2, held_count: 1 });
    expect(receipt(a.id).settlement_status).toBe('prepared');
    expect(code(() => stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today() }))).toBe('settlement_open');

    // maker-checker on approval, then on payment
    expect(code(() => stl.approve(ctx, t.treasury, s.id))).toBe('forbidden');
    stl.approve(ctx, t.approver, s.id);
    expect(code(() => stl.markPaid(ctx, t.approver, s.id, 'WIRE-1'))).toBe('forbidden');
    expect(code(() => stl.markPaid(ctx, t.treasury, s.id, ''))).toBe('reference_required');
    const paid = stl.markPaid(ctx, t.treasury, s.id, 'WIRE-1');
    expect(paid).toMatchObject({ status: 'paid', payment_reference: 'WIRE-1' });
    expect(receipt(b.id).settlement_status).toBe('paid');
    expect(receipt(c.id).settlement_status).toBeNull();
    expect(red.getRedemption(ctx, a.id).settlement_status).toBe('paid'); // the phone's receipt reads this
    expect(clearing()).toBe(before); // settlement is its own record: the station's fuel sales stay as they were

    // The held fueling settles next time, once its shift closes; settled ones never come back.
    t.closeShift();
    const next = stl.preview(ctx, t.treasury, t.station.id, today());
    expect(next.items.map((i: any) => i.redemption_id)).toEqual([c.id]);
    expect(next.held_count).toBe(0);
    const actions = ctx.db.all("SELECT action FROM audit_log WHERE entity = 'settlement' ORDER BY id").map((r: any) => r.action);
    expect(actions).toEqual(['settlement.prepare', 'settlement.approve', 'settlement.pay']);
  });

  it('holds disputed fuelings and unexplained shift variance; an override needs a note and is flagged for the approver', () => {
    const a = t.fuel(1000);
    const b = t.fuel(400);
    t.closeShift();
    exc.raiseDispute(ctx, t.employee, a.id, 'Wrong amount');
    const c = t.fuel(300);
    t.closeShift(2000); // till is 2,000 HTG off: the shift is held

    const p = stl.preview(ctx, t.treasury, t.station.id, today());
    const by = (id: number) => p.items.find((i: any) => i.redemption_id === id);
    expect(by(a.id)).toMatchObject({ status: 'held', hold_reason: 'dispute_open', hold_label: 'Dispute under review' });
    expect(by(b.id)?.status).toBe('included');
    expect(by(c.id)).toMatchObject({ status: 'held', hold_reason: 'shift_variance' });

    expect(code(() => stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today(), overrides: [c.id] }))).toBe('override_note');
    expect(code(() => stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today(), overrides: [b.id], overrideNote: 'Manager confirmed' })))
      .toBe('bad_override');
    const s = stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today(), overrides: [c.id], overrideNote: 'Manager counted the till again' });
    expect(s).toMatchObject({ net_minor: HTG(700), sales_count: 2, held_count: 1, held_minor: HTG(1000), override_note: 'Manager counted the till again' });
    expect(s.items.find((i: any) => i.redemption_id === c.id)).toMatchObject({ status: 'included', override: 1 });
    expect(stl.listSettlements(ctx, t.approver)[0].overrides).toBe(1);
    stl.approve(ctx, t.approver, s.id);
    expect(receipt(a.id).settlement_status).toBeNull();
  });

  it('nets refunds made before settling and deducts refunds made after it from the next settlement', () => {
    const a = t.fuel(1000);
    const b = t.fuel(600);
    t.closeShift();
    reverse(a.id, 200); // before settling: settles at 800

    const s1 = stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today() });
    expect(s1).toMatchObject({ gross_minor: HTG(1600), reversals_minor: HTG(200), net_minor: HTG(1400) });
    stl.approve(ctx, t.approver, s1.id);
    stl.markPaid(ctx, t.treasury, s1.id, 'WIRE-1');

    reverse(b.id, 100); // after settling: deducted next time
    t.fuel(300);
    t.closeShift();
    const s2 = stl.prepare(ctx, t.treasury2, { stationId: t.station.id, periodEnd: today() });
    expect(s2).toMatchObject({ gross_minor: HTG(300), reversals_minor: HTG(100), net_minor: HTG(200), sales_count: 1 });
    expect(s2.items.find((i: any) => i.kind === 'reversal')).toMatchObject({ redemption_id: b.id, amount_minor: -HTG(100) });
  });

  it('refuses to approve a settlement that changed since it was prepared; cancelling frees its fuelings', () => {
    const a = t.fuel(1000);
    t.fuel(500);
    t.closeShift();
    const s = stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today() });
    exc.raiseDispute(ctx, t.employee, a.id, 'Never got the fuel');
    expect(code(() => stl.approve(ctx, t.approver, s.id))).toBe('settlement_changed');

    expect(code(() => stl.cancel(ctx, t.approver, s.id, ''))).toBe('reason_required');
    stl.cancel(ctx, t.approver, s.id, 'Dispute opened');
    expect(code(() => stl.approve(ctx, t.approver, s.id))).toBe('bad_state');
    const again = stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: today() });
    expect(again).toMatchObject({ net_minor: HTG(500), held_count: 1 });
    stl.approve(ctx, t.approver, again.id);
    expect(code(() => stl.cancel(ctx, t.approver, again.id, 'oops'))).toBeNull(); // approved can still be cancelled before payment
  });

  it('is for the distributor only, by role, and never for a future date', () => {
    t.fuel(100);
    t.closeShift();
    expect(code(() => stl.preview(ctx, t.coApprover, t.station.id, today()))).toBe('forbidden');
    expect(code(() => stl.prepare(ctx, t.approver, { stationId: t.station.id, periodEnd: today() }))).toBe('forbidden');
    expect(code(() => stl.preview(ctx, t.treasury, t.station.id, '2999-01-01'))).toBe('future_period');
    expect(code(() => stl.prepare(ctx, t.treasury, { stationId: t.station.id, periodEnd: '2000-01-01' }))).toBe('nothing_to_settle');
    const o = stl.overview(ctx, t.treasury).find((r: any) => r.station_id === t.station.id);
    expect(o).toMatchObject({ unsettled_minor: HTG(100), unsettled_count: 1, held_count: 0, prepared_id: null });
  });
});
