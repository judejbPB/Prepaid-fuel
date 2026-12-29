import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { Db } from '../src/db.js';
import { encodeChallenge } from '../src/offline.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import { localDay, setRequirePlate, setRules, type RulesInput } from '../src/restrictions.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as exc from '../src/services/exceptions.js';
import * as funding from '../src/services/funding.js';
import * as red from '../src/services/redemption.js';
import { wallet } from '../src/services/reports.js';
import { offlinePack, syncOfflineSales, type OfflineSale } from '../src/services/station-offline.js';

const PIN = '2468';
const HTG = (n: number) => Math.round(n * 100);
const DIESEL = HTG(500);
const GASOLINE = HTG(450);
const NONE: RulesInput = { grades: null, stationIds: null, perFill: null, daily: null, monthly: null, plate: null };

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const company = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 1_000_000 });
  admin.setContractPrice(ctx, null, { companyId: company.id, grade: 'diesel', priceMinor: DIESEL });
  admin.setContractPrice(ctx, null, { companyId: company.id, grade: 'gasoline', priceMinor: GASOLINE });
  const treasury = as(mk('Treasury', 'dist_treasury'));
  const approver = as(mk('Approver', 'dist_approver'));
  const approver2 = as(mk('Approver Two', 'dist_approver'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const coApprover = as(mk('CoApp', 'co_approver', { companyId: company.id }));
  const other = admin.createCompany(ctx, null, { name: 'Other' });
  const otherApprover = as(mk('Other App', 'co_approver', { companyId: other.id }));

  const stations = [1, 2].map((n) => {
    const station = admin.createStation(ctx, null, { name: `Station ${n}` });
    const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: `T-${n}` });
    const attendant = as(mk(`Att ${n}`, 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
    const shift = red.openShift(ctx, attendant);
    return { station, terminal, attendant, shift };
  });
  const emp = admin.createEmployee(ctx, null, { companyId: company.id, name: 'Jean', phone: '50930000001', password: 'password1' });
  const employee = as({ id: emp.user_id }, { deviceId: 'phone-1' });
  const phone = new SimulatedPhone();
  phone.enroll(ctx, employee, 'password1', PIN);

  const f = funding.createFunding(ctx, preparer, { companyId: company.id, amountMinor: HTG(100_000) });
  funding.matchFunding(ctx, treasury, f.id, { bankReference: `BANK-${f.id}`, bankAmountMinor: f.amount_minor });
  funding.approveFunding(ctx, approver, f.id);
  const b = alloc.createBatch(ctx, preparer, { companyId: company.id, title: 'benefit', lines: [{ employeeId: emp.id, amount: 20_000 }] });
  alloc.submitBatch(ctx, preparer, b.id);

  const price = (g: string) => (g === 'gasoline' ? GASOLINE : DIESEL);
  /** A full online fueling at a station: request, the phone's approval, the terminal's authorization. */
  const fuel = (at: (typeof stations)[number], htg: number, grade = 'diesel', complete = true) => {
    const r = red.createRequest(ctx, at.attendant, { grade, pump: 1, amount: htg });
    const token = phone.approve(r.challenge, PIN, () => price(grade));
    const approved = red.authorizeRequest(ctx, at.attendant, r.id, token);
    return complete ? red.completeRequest(ctx, at.attendant, r.id, { amount: htg }) : approved;
  };
  const offlineSale = (at: (typeof stations)[number], htg: number, grade = 'diesel'): OfflineSale => {
    const code = `OF${at.terminal.id}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const nonce = randomBytes(9).toString('base64url');
    const challenge = encodeChallenge({ c: code, n: nonce, s: at.station.name, p: 1, g: grade, a: HTG(htg), q: null });
    const token = phone.approve(challenge, PIN, () => price(grade));
    const now = new Date().toISOString();
    const mgal = Math.floor((HTG(htg) * 1000) / price(grade));
    return {
      clientId: randomUUID(), code, nonce, shiftId: at.shift.id, grade, pump: 1, requestedMinor: HTG(htg), requestedMgal: null,
      priceMinor: price(grade), currency: 'HTG', approvedMinor: HTG(htg), approvedMgal: mgal, dispensedMgal: mgal, chargedMinor: HTG(htg),
      token, approvedAt: now, completedAt: now,
    };
  };
  return { ctx, company, stations, emp, employee, coApprover, preparer, otherApprover, approver, approver2, fuel, offlineSale };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const rules = (r: Partial<RulesInput>) => setRules(ctx, t.coApprover, t.emp.id, { ...NONE, ...r });
const refused = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };

describe('driver restrictions', () => {
  it('only lets a company approver (or a distributor admin) set them, for their own company', () => {
    expect(refused(() => setRules(ctx, t.preparer, t.emp.id, NONE))).toBe('forbidden');
    expect(refused(() => setRules(ctx, t.otherApprover, t.emp.id, NONE))).toBe('forbidden');
    const out = rules({ grades: ['diesel'], perFill: 3000, daily: 5000, monthly: 20000, plate: ' aa 12345 ' });
    expect(out).toMatchObject({ grades: ['diesel'], per_fill_cap_minor: HTG(3000), daily_cap_minor: HTG(5000), vehicle_plate: 'AA 12345' });
    expect(ctx.db.get("SELECT data_json FROM audit_log WHERE action = 'employee.restrictions'").data_json).toContain('AA 12345');
  });

  it('refuses limits that contradict each other', () => {
    expect(refused(() => rules({ perFill: 6000, daily: 5000 }))).toBe('bad_cap');
    expect(refused(() => rules({ daily: 30000, monthly: 20000 }))).toBe('bad_cap');
    expect(refused(() => rules({ stationIds: [999] }))).toBe('bad_station');
    expect(refused(() => rules({ plate: '<script>' }))).toBe('bad_plate');
  });

  it('enforces the fuel type and the stations at the pump', () => {
    rules({ grades: ['diesel'], stationIds: [t.stations[0].station.id] });
    expect(refused(() => t.fuel(t.stations[0], 1000, 'gasoline'))).toBe('grade_not_allowed');
    expect(refused(() => t.fuel(t.stations[1], 1000))).toBe('station_not_allowed');
    expect(t.fuel(t.stations[0], 1000).status).toBe('completed');
  });

  it('enforces the caps per fill-up, per day and per month', () => {
    rules({ perFill: 3000, daily: 5000, monthly: 7000 });
    expect(refused(() => t.fuel(t.stations[0], 3500))).toBe('over_fill_cap');
    t.fuel(t.stations[0], 3000);
    // An approved fueling not yet confirmed counts at what was approved.
    t.fuel(t.stations[1], 1500, 'diesel', false);
    expect(refused(() => t.fuel(t.stations[0], 1000))).toBe('over_daily_cap');
    expect(t.fuel(t.stations[0], 500).status).toBe('completed');
    // The next day the daily cap starts again; the monthly one keeps counting.
    ctx.db.run("UPDATE redemptions SET approved_at = datetime(approved_at, '-1 day')");
    const sameMonth = localDay(new Date(Date.now() - 86_400_000)).slice(0, 7) === localDay(new Date()).slice(0, 7);
    if (sameMonth) {
      expect(refused(() => t.fuel(t.stations[0], 2500))).toBe('over_monthly_cap');
      expect(t.fuel(t.stations[0], 2000).status).toBe('completed');
    }
  });

  it('requires a plate when the company says so, and records it on each fueling', () => {
    const res = setRequirePlate(ctx, t.coApprover, t.company.id, true);
    expect(res.driversWithoutPlate).toBe(1);
    expect(refused(() => t.fuel(t.stations[0], 1000))).toBe('plate_required');
    rules({ plate: 'AB-1234' });
    const done = t.fuel(t.stations[0], 1000);
    expect(done.vehicle_plate).toBe('AB-1234');
  });

  it('shows the driver their rules and what is left', () => {
    rules({ grades: ['diesel'], stationIds: [t.stations[0].station.id], daily: 5000, plate: 'AB-1234' });
    t.fuel(t.stations[0], 2000);
    const w = wallet(ctx, t.employee);
    expect(w.restrictions).toMatchObject({
      grades: ['diesel'], stations: [{ name: 'Station 1' }], daily_cap_minor: HTG(5000), left_today_minor: HTG(3000), vehicle_plate: 'AB-1234',
    });
  });
});

describe('driver restrictions offline', () => {
  it('puts the rules in the offline pack, narrowed to the station, with what was used today', () => {
    rules({ grades: ['diesel'], stationIds: [t.stations[0].station.id], perFill: 3000, daily: 5000, plate: 'AB-1234' });
    t.fuel(t.stations[0], 2000);
    const here = offlinePack(ctx, t.stations[0].attendant).employees.find((e) => e.employee_id === t.emp.id)!;
    expect(here.rules).toMatchObject({ grades: ['diesel'], station_allowed: true, per_fill_minor: HTG(3000), daily_minor: HTG(5000), plate: 'AB-1234', spent_day_minor: HTG(2000) });
    const elsewhere = offlinePack(ctx, t.stations[1].attendant);
    expect(elsewhere.employees.find((e) => e.employee_id === t.emp.id)!.rules.station_allowed).toBe(false);
    expect(elsewhere.day).toBe(localDay(new Date()));
  });

  it('posts an offline sale that broke a rule changed after the download, and sends it to review', () => {
    const sale = t.offlineSale(t.stations[1], 1000);
    rules({ stationIds: [t.stations[0].station.id] });
    const [res] = syncOfflineSales(ctx, t.stations[1].attendant, [sale]).results;
    expect(res.status).toBe('posted');
    const x = ctx.db.get("SELECT * FROM exceptions WHERE kind = 'offline_restriction'");
    expect(x.summary).toContain('station_not_allowed');
    expect(JSON.parse(x.detail)).toMatchObject({ rule: 'station_not_allowed', employeeId: t.emp.id });
    // Reviewed like other offline sales: acknowledged with a note, approved by a second person.
    exc.propose(ctx, t.approver, x.id, { action: 'acknowledge', note: 'Driver was sent there by the company' });
    expect(exc.decide(ctx, t.approver2, x.id, true).status).toBe('resolved');
    // Within the rules: posted with no review.
    rules(NONE);
    syncOfflineSales(ctx, t.stations[0].attendant, [t.offlineSale(t.stations[0], 1000)]);
    expect(ctx.db.get("SELECT COUNT(*) AS n FROM exceptions WHERE kind = 'offline_restriction'").n).toBe(1);
  });
});

describe('database upgrade', () => {
  it('adds the new review kind to a database created before it existed, keeping its exceptions', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'alfa-')), 'old.db');
    new Db(file).close();
    // Recreate the old CHECK list, as a database from before this release has it.
    const raw = new DatabaseSync(file);
    const sql = (raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'exceptions'").get() as { sql: string }).sql;
    raw.exec('PRAGMA foreign_keys = OFF');
    raw.exec(sql.replace("'offline_rejected','offline_restriction')", "'offline_rejected')").replace(/^CREATE TABLE "?exceptions"?/, 'CREATE TABLE ex_old'));
    raw.exec("INSERT INTO ex_old (kind, ref_type, ref_id, summary) VALUES ('dispute', 'redemption', 1, 'old one')");
    raw.exec('DROP TABLE exceptions; ALTER TABLE ex_old RENAME TO exceptions;');
    raw.close();

    const db = new Db(file);
    expect(db.get("SELECT summary FROM exceptions WHERE id = 1").summary).toBe('old one');
    db.run("INSERT INTO exceptions (kind, ref_type, ref_id, summary) VALUES ('offline_restriction', 'offline_sale', 1, 'new kind')");
    expect(db.get('SELECT COUNT(*) AS n FROM exceptions').n).toBe(2);
    expect(db.get('PRAGMA foreign_key_check')).toBeUndefined();
    db.close();
  });
});
