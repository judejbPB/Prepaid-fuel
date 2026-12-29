import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import { encodeChallenge } from '../src/offline.js';
import { SimulatedPhone } from '../src/phone-sim.js';
import * as admin from '../src/services/admin.js';
import * as alloc from '../src/services/allocation.js';
import * as funding from '../src/services/funding.js';
import * as lim from '../src/services/offline-limits.js';
import * as red from '../src/services/redemption.js';
import { offlinePack, syncOfflineSales, type OfflineSale } from '../src/services/station-offline.js';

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
  const distAdmin = as(mk('Admin', 'dist_admin'));
  const approver2 = as(mk('Approver Two', 'dist_approver'));
  const approver = as(mk('Approver', 'dist_approver'));
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const station = admin.createStation(ctx, null, { name: 'Station 1' });
  const terminal = admin.createTerminal(ctx, null, { stationId: station.id, label: 'T-1' });
  const attendant = as(mk('Att', 'st_attendant', { stationId: station.id }), { terminalId: terminal.id });
  const shift = red.openShift(ctx, attendant);
  const station2 = admin.createStation(ctx, null, { name: 'Station 2' });
  const terminal2 = admin.createTerminal(ctx, null, { stationId: station2.id, label: 'T-2' });
  const attendant2 = as(mk('Att Two', 'st_attendant', { stationId: station2.id }), { terminalId: terminal2.id });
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
  return { ctx, company, station, station2, attendant2, terminal, attendant, emp, treasury, distAdmin, approver, approver2, preparer, offlineSale };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const code = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };
const change = (actor: Actor, values: any, stationId: number | null = null) =>
  lim.proposeChange(ctx, actor, { stationId, values, reason: 'Risk review' });

describe('offline limits set by Bandari', () => {
  it('starts from the pilot defaults, one offline sale per driver, and puts them in the pack', () => {
    expect(lim.networkLimits(ctx)).toEqual({
      enabled: true, per_sale_minor: ctx.config.offlinePerEmployeeMinor, per_driver_minor: ctx.config.offlinePerEmployeeMinor,
      per_driver_sales: 1, terminal_minor: ctx.config.offlineTerminalMinor, pack_hours: ctx.config.offlinePackHours,
    });
    const pack = offlinePack(ctx, t.attendant);
    expect(pack.limits).toMatchObject({ per_sale_minor: HTG(5000), per_employee_minor: HTG(5000), per_employee_sales: 1, terminal_minor: HTG(100_000) });
    expect(Date.parse(pack.valid_until) - Date.parse(pack.generated_at)).toBeCloseTo(24 * 3_600_000, -4);
  });

  it('applies a lower limit at once, and holds a higher one for a second person', () => {
    const lower = change(t.distAdmin, { per_sale_minor: HTG(2000), pack_hours: 8 });
    expect(lower).toMatchObject({ status: 'applied', raises_risk: false, decided_by: t.distAdmin.userId });
    expect(offlinePack(ctx, t.attendant).limits.per_sale_minor).toBe(HTG(2000));

    const higher = change(t.distAdmin, { per_driver_sales: 2 });
    expect(higher).toMatchObject({ status: 'pending', raises_risk: true });
    expect(lim.networkLimits(ctx).per_driver_sales).toBe(1);
    expect(code(() => change(t.approver, { per_sale_minor: HTG(1000) }))).toBe('change_pending');
    expect(code(() => lim.decideChange(ctx, t.distAdmin, higher.id, true))).toBe('forbidden');
    expect(lim.decideChange(ctx, t.approver, higher.id, true)).toMatchObject({ status: 'applied', decided_by: t.approver.userId });
    expect(offlinePack(ctx, t.attendant).limits.per_employee_sales).toBe(2);

    const actions = ctx.db.all("SELECT action FROM audit_log WHERE entity = 'offline_limits' ORDER BY id").map((r: any) => r.action);
    expect(actions).toEqual(['offline_limits.lower', 'offline_limits.propose', 'offline_limits.approve']);
  });

  it('overrides limits per station, inherits the rest, and can turn offline off for one station', () => {
    change(t.distAdmin, { per_sale_minor: HTG(1000) }, t.station.id);
    expect(lim.effectiveLimits(ctx, t.station.id)).toMatchObject({ per_sale_minor: HTG(1000), per_driver_sales: 1 });
    // Back to the network value is a raise for this station: needs approval.
    expect(change(t.distAdmin, { per_sale_minor: null }, t.station.id)).toMatchObject({ status: 'pending' });

    const off = change(t.approver, { enabled: false }, t.station2.id);
    expect(off.status).toBe('applied');
    expect(code(() => offlinePack(ctx, t.attendant2))).toBe('forbidden');
    expect(offlinePack(ctx, t.attendant).limits.per_sale_minor).toBe(HTG(1000));
    expect(change(t.approver, { enabled: null }, t.station2.id).status).toBe('pending'); // turning it back on waits
  });

  it('refuses limits that do not fit together, empty network limits, and stale approvals', () => {
    expect(code(() => change(t.distAdmin, { per_sale_minor: HTG(9000) }))).toBe('bad_limit'); // above the per-driver limit
    expect(code(() => change(t.distAdmin, { per_driver_sales: 0 }))).toBe('bad_limit');
    expect(code(() => change(t.distAdmin, { pack_hours: null }))).toBe('bad_limit');
    expect(code(() => change(t.distAdmin, { per_driver_sales: 1 }))).toBe('no_change');
    expect(code(() => lim.proposeChange(ctx, t.distAdmin, { stationId: null, values: { pack_hours: 2 }, reason: '' }))).toBe('reason_required');

    const raise = change(t.distAdmin, { pack_hours: 48 }, t.station.id);
    change(t.approver, { per_sale_minor: HTG(500) }); // the network moves meanwhile; the station's own row did not
    expect(lim.decideChange(ctx, t.approver, raise.id, true).status).toBe('applied');
    const raise2 = change(t.distAdmin, { per_driver_sales: 3 });
    lim.cancelChange(ctx, t.distAdmin, raise2.id);
    expect(code(() => lim.decideChange(ctx, t.approver, raise2.id, true))).toBe('bad_state');
  });

  it('checks synced sales against the limits the terminal sold with: posted, and sent for review', () => {
    offlinePack(ctx, t.attendant); // one sale per driver, 5,000 HTG per sale
    const [a, b] = syncOfflineSales(ctx, t.attendant, [t.offlineSale(1000), t.offlineSale(500)]).results;
    expect([a.status, b.status]).toEqual(['posted', 'posted']);
    const reviews = () => ctx.db.all("SELECT json_extract(detail, '$.rule') AS rule, summary FROM exceptions WHERE kind = 'offline_restriction' ORDER BY id");
    expect(reviews()).toEqual([{ rule: 'offline_driver_sales', summary: 'Station 1: offline sale to Jean over the offline limits (offline_driver_sales)' }]);

    // A later batch starts a new count; a sale after the pack expired is flagged.
    ctx.db.run("UPDATE terminals SET pack_valid_until = datetime('now', '-1 hour')");
    syncOfflineSales(ctx, t.attendant, [t.offlineSale(300)]);
    expect(reviews().map((r: any) => r.rule)).toEqual(['offline_driver_sales', 'offline_pack_expired']);
  });

  it('is set by a distributor admin or approver, and seen by the distributor only', () => {
    expect(code(() => change(t.treasury, { pack_hours: 2 }))).toBe('forbidden');
    expect(code(() => lim.overview(ctx, t.preparer))).toBe('forbidden');
    const o = lim.overview(ctx, t.treasury);
    expect(o.stations.map((s: any) => s.station_name)).toEqual(['Station 1', 'Station 2']);
    expect(o.network.per_driver_sales).toBe(1);
  });
});
