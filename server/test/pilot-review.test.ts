import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import { localDay } from '../src/restrictions.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import { raiseDispute } from '../src/services/exceptions.js';
import * as funding from '../src/services/funding.js';
import * as review from '../src/services/pilot-review.js';
import * as red from '../src/services/redemption.js';

const PIN = '2468';
const HTG = (n: number) => Math.round(n * 100);
const DIESEL = HTG(500);

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const company = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 1_000_000 });
  const other = admin.createCompany(ctx, null, { name: 'Other' });
  admin.setContractPrice(ctx, null, { companyId: company.id, grade: 'diesel', priceMinor: DIESEL });
  const treasury = as(mk('Treasury', 'dist_treasury'));
  const distApprover = as(mk('Approver', 'dist_approver'));
  const distAdmin = as(mk('Admin', 'dist_admin'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const station2 = admin.createStation(ctx, null, { name: 'Station 2' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  const manager = as(mk('Mgr', 'st_manager', { stationId: station.id }));
  const otherManager = as(mk('Mgr2', 'st_manager', { stationId: station2.id }));
  const shift = red.openShift(ctx, attendant);
  const emp = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const emp2 = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Marie', phone: '50930000002', password: 'password1' });
  admin.createEmployee(ctx, null, { companyId: other.id, name: 'Paul', phone: '50930000003', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const employee2 = as({ id: emp2.user_id }, { deviceId: 'phone-2' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);
  const f = funding.createFunding(ctx, preparer, { companyId: company.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, distApprover, f.id);
  const b = alloc.createBatch(ctx, preparer, { companyId: company.id, title: 'benefit', lines: [{ employeeId: emp.id, amount: 20_000 }] });
  alloc.submitBatch(ctx, preparer, b.id);

  const fuel = (htg: number, complete = true) => {
    const r = red.createRequest(ctx, attendant, { grade: 'diesel', pump: 1, amount: htg });
    red.authorizeRequest(ctx, attendant, r.id, phone.approve(r.challenge, PIN, () => DIESEL));
    return complete ? red.completeRequest(ctx, attendant, r.id, { amount: htg }) : red.getRedemption(ctx, r.id);
  };
  return { ctx, company, other, station, attendant, manager, otherManager, shift, emp, employee, employee2, treasury, distApprover, distAdmin, preparer, fuel };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const code = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const closeShift = () => red.closeShift(ctx, t.attendant, { pumpTotals: {}, posTotals: {} });

describe('feedback', () => {
  it('lets the driver rate their own completed fueling once', () => {
    const done = t.fuel(1000);
    const pending = t.fuel(500, false);
    expect(review.hasRated(ctx, t.employee, { redemptionId: done.id })).toEqual({ rated: false });
    expect(code(() => review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: done.id, rating: 0 }))).toBe('bad_rating');
    expect(code(() => review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: done.id, rating: 4.5 }))).toBe('bad_rating');
    expect(code(() => review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: pending.id, rating: 4 }))).toBe('not_completed');
    expect(code(() => review.submitFeedback(ctx, t.employee2, { context: 'fueling', refId: done.id, rating: 4 }))).toBe('not_found');
    expect(code(() => review.submitFeedback(ctx, t.attendant, { context: 'fueling', refId: done.id, rating: 4 }))).toBe('forbidden');

    review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: done.id, rating: 5, comment: '  Fast at the pump  ' });
    expect(review.hasRated(ctx, t.employee, { redemptionId: done.id })).toEqual({ rated: true });
    expect(code(() => review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: done.id, rating: 3 }))).toBe('already_rated');
    const row = ctx.db.get<any>('SELECT * FROM feedback');
    expect(row).toMatchObject({ role: 'employee', context: 'fueling', company_id: t.company.id, station_id: t.station.id, rating: 5, comment: 'Fast at the pump', status: 'new' });
  });

  it('lets station staff rate a closed shift at their own station', () => {
    expect(code(() => review.submitFeedback(ctx, t.attendant, { context: 'shift', refId: t.shift.id, rating: 4 }))).toBe('shift_open');
    closeShift();
    expect(code(() => review.submitFeedback(ctx, t.otherManager, { context: 'shift', refId: t.shift.id, rating: 4 }))).toBe('not_found');
    expect(code(() => review.submitFeedback(ctx, t.employee, { context: 'shift', refId: t.shift.id, rating: 4 }))).toBe('forbidden');
    review.submitFeedback(ctx, t.attendant, { context: 'shift', refId: t.shift.id, rating: 4 });
    review.submitFeedback(ctx, t.manager, { context: 'shift', refId: t.shift.id, rating: 3 });
    expect(code(() => review.submitFeedback(ctx, t.manager, { context: 'shift', refId: t.shift.id, rating: 3 }))).toBe('already_rated');
    expect(review.hasRated(ctx, t.attendant, { shiftId: t.shift.id })).toEqual({ rated: true });
  });

  it('takes general feedback from anyone, and only the distributor reads and marks it', () => {
    review.submitFeedback(ctx, t.preparer, { context: 'general', rating: 2, comment: 'Need a monthly report' });
    review.submitFeedback(ctx, t.preparer, { context: 'general', rating: 4 });
    expect(code(() => review.submitFeedback(ctx, t.preparer, { context: 'other' as any, rating: 4 }))).toBe('bad_context');
    expect(code(() => review.listFeedback(ctx, t.preparer))).toBe('forbidden');
    const list = review.listFeedback(ctx, t.distApprover);
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({ group: 'company', company_name: 'Acme', comment: 'Need a monthly report', status: 'new' });
    expect(code(() => review.markRead(ctx, t.preparer, list[1].id))).toBe('forbidden');
    review.markRead(ctx, t.distApprover, list[1].id);
    expect(review.listFeedback(ctx, t.distApprover, { status: 'new' })).toHaveLength(1);
    expect(code(() => review.markRead(ctx, t.distApprover, 999))).toBe('not_found');
  });

  it('groups roles the way the results page reads them', () => {
    expect(['employee', 'st_attendant', 'st_manager', 'co_approver', 'dist_treasury'].map(review.roleGroup))
      .toEqual(['driver', 'attendant', 'manager', 'company', 'distributor']);
  });
});

describe('pilot settings', () => {
  it('only the distributor admin saves them, and they are checked and audited', () => {
    const s = { name: 'Bandari staff pilot', startDate: '2026-12-01', endDate: '2027-01-31', companyId: t.company.id,
      baseline: { vouchersPerMonth: 400, problemsPerMonth: 12, reconciliationHoursPerMonth: 30, minutesPerFueling: 6, note: ' From the 2026 voucher log ' } };
    expect(code(() => review.saveSettings(ctx, t.distApprover, s))).toBe('forbidden');
    expect(code(() => review.saveSettings(ctx, t.distAdmin, { ...s, endDate: '2026-11-01' }))).toBe('bad_period');
    expect(code(() => review.saveSettings(ctx, t.distAdmin, { ...s, startDate: '1/12/2026' }))).toBe('bad_date');
    expect(code(() => review.saveSettings(ctx, t.distAdmin, { ...s, companyId: 999 }))).toBe('not_found');
    expect(code(() => review.saveSettings(ctx, t.distAdmin, { ...s, baseline: { vouchersPerMonth: -1 } }))).toBe('bad_baseline');
    const saved = review.saveSettings(ctx, t.distAdmin, s);
    expect(saved).toMatchObject({ name: 'Bandari staff pilot', companyId: t.company.id, baseline: { vouchersPerMonth: 400, note: 'From the 2026 voucher log' } });
    expect(review.getSettings(ctx, t.distApprover).startDate).toBe('2026-12-01');
    expect(code(() => review.getSettings(ctx, t.preparer))).toBe('forbidden');
    expect(ctx.db.get<any>("SELECT * FROM audit_log WHERE action = 'pilot.settings'")).toBeTruthy();
    // Saving again replaces the single row.
    review.saveSettings(ctx, t.distAdmin, { ...s, name: 'Renamed' });
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM pilot_settings')!.n).toBe(1);
  });
});

describe('pilot results', () => {
  it('finds when a Haiti day starts in UTC, winter and summer', () => {
    expect(review.haitiDayStartUtc('2026-12-18')).toBe('2026-12-18 05:00:00');
    expect(review.haitiDayStartUtc('2026-07-01')).toBe('2026-07-01 04:00:00');
  });

  it('counts fuelings, approval time, offline share, disputes, shifts, adoption and ratings', () => {
    const a = t.fuel(1000);
    const b = t.fuel(2000);
    const c = t.fuel(300, false);
    // Fix the approval times so the median is known: 20 s and 40 s.
    ctx.db.run("UPDATE redemptions SET approved_at = datetime(created_at, '+20 seconds') WHERE id = ?", a.id);
    ctx.db.run("UPDATE redemptions SET approved_at = datetime(created_at, '+40 seconds') WHERE id = ?", b.id);
    const d = raiseDispute(ctx, t.employee, a.id, 'Pump stopped early');
    ctx.db.run("UPDATE exceptions SET status = 'resolved', resolved_at = datetime(created_at, '+3 hours') WHERE id = ?", d.id);
    raiseDispute(ctx, t.employee, b.id, 'Charged twice');
    red.cancelRequest(ctx, t.attendant, c.id);
    closeShift();
    review.submitFeedback(ctx, t.employee, { context: 'fueling', refId: a.id, rating: 5, comment: 'Quick' });
    review.submitFeedback(ctx, t.attendant, { context: 'shift', refId: t.shift.id, rating: 3 });
    review.submitFeedback(ctx, t.preparer, { context: 'general', rating: 4 });

    const today = localDay(new Date());
    const r = review.results(ctx, t.distApprover, { from: today, to: today });
    expect(r.period).toEqual({ from: today, to: today, days: 1 });
    expect(r.fuelings).toMatchObject({ requests: 3, completed: 2, notCompleted: 1, amountMinor: HTG(3000), drivers: 1, stations: 1, offline: 0, offlineShare: 0, medianApprovalSeconds: 30, perMonth: 60 });
    expect(r.weekly.reduce((n, w) => n + w.fuelings, 0)).toBe(2);
    expect(r.disputes).toMatchObject({ raised: 2, settled: 1, open: 1, medianHoursToSettle: 3, perHundredFuelings: 100 });
    expect(r.shifts).toMatchObject({ closed: 1, checkedAutomatically: 1 });
    expect(r.adoption).toEqual({ enrolled: 3, walletsSetUp: 1, fueledAtLeastOnce: 1 });
    expect(r.feedback).toMatchObject({ count: 3, average: 4, distribution: [0, 0, 1, 1, 1] });
    expect(r.feedback.byGroup.driver).toEqual({ count: 1, average: 5 });
    expect(r.feedback.comments).toEqual([expect.objectContaining({ group: 'driver', rating: 5, comment: 'Quick' })]);
    expect(JSON.stringify(r.feedback)).not.toContain('Jean');

    // One client: the other company has no fuelings, and only its own drivers count.
    const o = review.results(ctx, t.distApprover, { from: today, to: today, companyId: t.other.id });
    expect(o.company).toEqual({ id: t.other.id, name: 'Other' });
    expect(o.fuelings.completed).toBe(0);
    expect(o.fuelings.medianApprovalSeconds).toBeNull();
    expect(o.shifts.closed).toBe(0);
    expect(o.adoption).toEqual({ enrolled: 1, walletsSetUp: 0, fueledAtLeastOnce: 0 });
    // A day with nothing in it.
    expect(review.results(ctx, t.distApprover, { from: '2026-01-01', to: '2026-01-02' }).fuelings.completed).toBe(0);
  });

  it('uses the pilot dates and company by default, and checks the period', () => {
    expect(code(() => review.results(ctx, t.preparer))).toBe('forbidden');
    expect(code(() => review.results(ctx, t.distApprover, { from: '2026-12-10', to: '2026-12-01' }))).toBe('bad_period');
    expect(code(() => review.results(ctx, t.distApprover, { from: 'yesterday' }))).toBe('bad_date');
    const last30 = review.results(ctx, t.distApprover);
    expect(last30.period.days).toBe(30);
    expect(last30.company).toBeNull();
    review.saveSettings(ctx, t.distAdmin, { name: 'Pilot', startDate: '2026-12-01', endDate: '2026-12-31', companyId: t.company.id, baseline: {} });
    const r = review.results(ctx, t.distApprover);
    expect(r.period).toEqual({ from: '2026-12-01', to: '2026-12-31', days: 31 });
    expect(r.company?.name).toBe('Acme');
    // companyId null means every client, even with a pilot company set.
    expect(review.results(ctx, t.distApprover, { companyId: null }).company).toBeNull();
  });
});
