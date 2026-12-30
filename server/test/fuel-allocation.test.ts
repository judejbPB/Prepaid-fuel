// Gallon caps per driver, premium diesel, allocations for one fuel (in HTG or gallons) and the vehicle record.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { Db } from '../src/db.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import { setRules, type RulesInput } from '../src/restrictions.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as exc from '../src/services/exceptions.js';
import * as funding from '../src/services/funding.js';
import * as red from '../src/services/redemption.js';
import { wallet } from '../src/services/reports.js';
import { offlinePack } from '../src/services/station-offline.js';

const PIN = '2468';
const HTG = (n: number) => Math.round(n * 100);
const PRICE: Record<string, number> = { diesel: HTG(500), premium_diesel: HTG(600), gasoline: HTG(450) };
const NONE: RulesInput = { grades: null, stationIds: null, perFill: null, daily: null, monthly: null, plate: null };

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const company = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 10_000_000 });
  for (const [grade, priceMinor] of Object.entries(PRICE)) admin.setContractPrice(ctx, null, { companyId: company.id, grade, priceMinor });
  const treasury = as(mk('Treasury', 'dist_treasury'));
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

  const allocate = (lines: alloc.BatchLineInput[]) => {
    const b = alloc.createBatch(ctx, preparer, { companyId: company.id, title: 'benefit', lines });
    return alloc.submitBatch(ctx, preparer, b.id);
  };
  const request = (grade: string, q: { amount?: number; gallons?: number }) => {
    const r = red.createRequest(ctx, attendant, { grade, pump: 1, ...q });
    const token = phone.approve(r.challenge, PIN, () => PRICE[grade]);
    return red.authorizeRequest(ctx, attendant, r.id, token);
  };
  const fuel = (grade: string, q: { amount?: number; gallons?: number }) => {
    const a = request(grade, q);
    return red.completeRequest(ctx, attendant, a.id, q);
  };
  return { ctx, company, emp, employee, coApprover, preparer, attendant, approver, approver2, allocate, request, fuel };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const refused = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const rules = (r: Partial<RulesInput>) => setRules(ctx, t.coApprover, t.emp.id, { ...NONE, ...r });

describe('gallon caps', () => {
  it('limits fill-ups, days and months in gallons, alongside HTG caps', () => {
    t.allocate([{ employeeId: t.emp.id, amount: 50_000 }]);
    rules({ perFillGal: 15, dailyGal: 25, monthlyGal: 40 });
    expect(refused(() => t.request('diesel', { gallons: 16 }))).toBe('over_fill_cap');
    t.fuel('diesel', { gallons: 15 });
    expect(refused(() => t.request('diesel', { gallons: 11 }))).toBe('over_daily_cap');
    t.fuel('gasoline', { gallons: 10 });
    const r = wallet(ctx, t.employee).restrictions;
    expect(r.per_fill_cap_mgal).toBe(15_000);
    expect(r.left_today_mgal).toBe(0);
    expect(r.left_month_mgal).toBe(15_000);
    // Whichever limit is reached first applies: an HTG cap still holds under the gallon caps.
    rules({ perFill: 1000, perFillGal: 15 });
    expect(refused(() => t.request('diesel', { gallons: 3 }))).toBe('over_fill_cap');
  });

  it('rejects inconsistent gallon caps', () => {
    expect(refused(() => rules({ perFillGal: 30, dailyGal: 20 }))).toBe('bad_cap');
    expect(refused(() => rules({ dailyGal: 0 }))).toBe('bad_cap');
  });
});

describe('premium diesel', () => {
  it('is sold at its own contract price and can be the only fuel allowed', () => {
    t.allocate([{ employeeId: t.emp.id, amount: 20_000 }]);
    const done = t.fuel('premium_diesel', { gallons: 10 });
    expect(done.charged_minor).toBe(HTG(6000));
    rules({ grades: ['premium_diesel'] });
    expect(refused(() => t.request('diesel', { gallons: 1 }))).toBe('grade_not_allowed');
    expect(wallet(ctx, t.employee).prices.map((p: any) => p.grade)).toContain('premium_diesel');
  });

  it('upgrades a database whose contracts and fuelings allowed only two fuels', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'alfa-')), 'old.db');
    const c = createCtx(file);
    const co = admin.createCompany(c, null, { name: 'Old' });
    admin.setContractPrice(c, null, { companyId: co.id, grade: 'diesel', priceMinor: 100 });
    c.db.close();
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA foreign_keys = OFF');
    for (const table of ['contracts', 'redemptions']) {
      const sql = (raw.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(table) as { sql: string }).sql;
      raw.exec(sql.replace("'diesel','premium_diesel','gasoline'", "'diesel','gasoline'").replace(new RegExp(`^CREATE TABLE "?${table}"?`), `CREATE TABLE ${table}_old`));
      raw.exec(`INSERT INTO ${table}_old SELECT * FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_old RENAME TO ${table};`);
    }
    raw.close();
    const db = new Db(file);
    expect(db.get("SELECT sql FROM sqlite_master WHERE name = 'redemptions'").sql).toContain('premium_diesel');
    db.run("INSERT INTO contracts (company_id, grade, price_minor) VALUES (?, 'premium_diesel', 120)", co.id);
    expect(db.get('SELECT COUNT(*) AS n FROM contracts').n).toBe(2);
    expect(db.get("SELECT name FROM sqlite_master WHERE name = 'contracts_active'")).toBeTruthy();
    expect(db.get('PRAGMA foreign_key_check')).toBeUndefined();
    db.close();
  });
});

describe('allocation for one fuel', () => {
  it('values gallons at the contract price and keeps them for that fuel', () => {
    const b = t.allocate([{ employeeId: t.emp.id, grade: 'diesel', gallons: 20 }]);
    expect(b.lines[0]).toMatchObject({ grade: 'diesel', mgal: 20_000, amount_minor: HTG(10_000) });
    const w = wallet(ctx, t.employee);
    expect(w.available_minor).toBe(HTG(10_000));
    expect(w.earmarks).toEqual({ diesel: HTG(10_000) });
    expect(w.spendable_by_grade).toEqual({ diesel: HTG(10_000), premium_diesel: 0, gasoline: 0 });
    expect(refused(() => t.request('gasoline', { amount: 100 }))).toBe('earmarked');
    t.fuel('diesel', { gallons: 8 });
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(6000) });
  });

  it('lets any-fuel money pay for any fuel, but not another fuel’s set-aside', () => {
    t.allocate([{ employeeId: t.emp.id, grade: 'gasoline', amount: 4500 }]);
    t.allocate([{ employeeId: t.emp.id, amount: 1000 }]);
    expect(refused(() => t.request('diesel', { amount: 1500 }))).toBe('earmarked');
    t.fuel('diesel', { amount: 1000 });
    t.fuel('gasoline', { gallons: 10 });
    expect(wallet(ctx, t.employee).available_minor).toBe(0);
  });

  it('gives the set-aside back when less is dispensed, on cancel and on a refund', () => {
    t.allocate([{ employeeId: t.emp.id, grade: 'diesel', gallons: 20 }]);
    const a = t.request('diesel', { gallons: 10 });
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(5000) });
    red.completeRequest(ctx, t.attendant, a.id, { gallons: 4 });
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(8000) });
    const b = t.request('diesel', { gallons: 2 });
    red.cancelRequest(ctx, t.attendant, b.id);
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(8000) });
    // A dispute refunded: the money goes back to the diesel set-aside.
    const x = exc.raiseDispute(ctx, t.employee, a.id, 'Pump stopped early');
    exc.propose(ctx, t.approver, x.id, { action: 'reverse', amount: 1000, note: 'Refund' } as any);
    exc.decide(ctx, t.approver2, x.id, true);
    expect(wallet(ctx, t.employee).earmarks).toEqual({ diesel: HTG(9000) });
  });

  it('shrinks set-asides when the company takes money back', () => {
    t.allocate([{ employeeId: t.emp.id, grade: 'diesel', amount: 5000 }]);
    const x = exc.requestReturnToCompany(ctx, t.coApprover, { employeeId: t.emp.id, amount: 3000, note: 'Left the company' });
    exc.decide(ctx, t.approver, x.id, true);
    const w = wallet(ctx, t.employee);
    expect(w.available_minor).toBe(HTG(2000));
    expect(w.earmarks).toEqual({ diesel: HTG(2000) });
  });

  it('puts what each fuel can spend in the station’s offline pack', () => {
    t.allocate([{ employeeId: t.emp.id, grade: 'premium_diesel', gallons: 5 }]);
    const pack = offlinePack(ctx, t.attendant);
    expect(pack.employees[0].spendable_by_grade).toEqual({ diesel: 0, premium_diesel: HTG(3000), gasoline: 0 });
  });

  it('refuses gallons without a fuel, and a fuel without a contract price', () => {
    expect(refused(() => t.allocate([{ employeeId: t.emp.id, gallons: 10 }]))).toBe('gallons_need_fuel');
    ctx.db.run("UPDATE contracts SET active = 0 WHERE grade = 'premium_diesel'");
    expect(refused(() => t.allocate([{ employeeId: t.emp.id, grade: 'premium_diesel', gallons: 10 }]))).toBe('no_contract');
  });

  it('repeats a recurring allocation in gallons at each run’s price', () => {
    const b = t.allocate([{ employeeId: t.emp.id, grade: 'diesel', gallons: 10 }]);
    alloc.makeRecurring(ctx, t.coApprover, b.id, 1);
    ctx.db.run("UPDATE recurring_allocations SET last_period = '2000-01'");
    admin.setContractPrice(ctx, null, { companyId: t.company.id, grade: 'diesel', priceMinor: HTG(550) });
    const [run] = alloc.runRecurring(ctx, null, new Date());
    expect(run.outcome).toBe('posted');
    expect(alloc.getBatch(ctx, run.batchId!).lines[0]).toMatchObject({ mgal: 10_000, amount_minor: HTG(5500) });
  });
});

describe('vehicle record', () => {
  it('is saved with the restrictions, shown with the fueling and kept when left out', () => {
    t.allocate([{ employeeId: t.emp.id, amount: 5000 }]);
    rules({ plate: 'AA 12345', vehicle: { type: 'Pickup', model: 'Toyota Hilux', color: 'White', description: '  ALFA logo   on the door ' } });
    expect(wallet(ctx, t.employee).restrictions.vehicle).toEqual({ type: 'Pickup', model: 'Toyota Hilux', color: 'White', description: 'ALFA logo on the door' });
    const a = t.request('diesel', { amount: 100 });
    expect(a.vehicle_desc).toBe('Pickup · Toyota Hilux · White · ALFA logo on the door');
    rules({ plate: 'AA 12345' });
    expect(wallet(ctx, t.employee).restrictions.vehicle.model).toBe('Toyota Hilux');
    const pack = offlinePack(ctx, t.attendant);
    expect(pack.employees[0].rules.vehicle).toBe('Pickup · Toyota Hilux · White · ALFA logo on the door');
  });
});
