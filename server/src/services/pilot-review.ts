// Pilot review: ratings from the people using ALFA, and the results page the distributor brings to the contract
// meeting (what happened during the pilot, next to the voucher programme's figures before ALFA).
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { localDay } from '../restrictions.js';

export type FeedbackContext = 'fueling' | 'shift' | 'general';
export interface FeedbackInput { context: FeedbackContext; refId?: number; rating: number; comment?: string }

/** Anyone signed in rates a fueling (driver), a shift (attendant or manager) or ALFA in general. */
export function submitFeedback(ctx: Ctx, actor: Actor, input: FeedbackInput) {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw badRequest('bad_rating', 'Choose a rating from 1 to 5');
  const comment = input.comment?.trim().slice(0, 1000) || null;
  let redemptionId: number | null = null;
  let shiftId: number | null = null;
  let companyId = actor.companyId;
  let stationId = actor.stationId;
  if (input.context === 'fueling') {
    if (actor.role !== 'employee') throw forbidden('Only the driver rates a fueling');
    const r = ctx.db.get<any>('SELECT * FROM redemptions WHERE id = ?', input.refId ?? 0);
    if (!r || r.employee_id !== actor.employeeId) throw notFound('Fueling');
    if (r.status !== 'completed') throw badRequest('not_completed', 'Rate a fueling once it is completed');
    redemptionId = r.id; companyId = r.company_id; stationId = r.station_id;
  } else if (input.context === 'shift') {
    if (actor.role !== 'st_attendant' && actor.role !== 'st_manager') throw forbidden('Only station staff rate a shift');
    const s = ctx.db.get<any>('SELECT * FROM shifts WHERE id = ?', input.refId ?? 0);
    const mine = s && (actor.role === 'st_attendant' ? s.attendant_id === actor.userId : s.station_id === actor.stationId);
    if (!mine) throw notFound('Shift');
    if (s.status === 'open') throw badRequest('shift_open', 'Rate a shift once it is closed');
    shiftId = s.id; stationId = s.station_id;
  } else if (input.context !== 'general') {
    throw badRequest('bad_context', 'Unknown feedback type');
  }
  if (redemptionId && ctx.db.get('SELECT 1 FROM feedback WHERE user_id = ? AND redemption_id = ?', actor.userId, redemptionId)) {
    throw conflict('already_rated', 'You already rated this');
  }
  if (shiftId && ctx.db.get('SELECT 1 FROM feedback WHERE user_id = ? AND shift_id = ?', actor.userId, shiftId)) {
    throw conflict('already_rated', 'You already rated this');
  }
  const id = ctx.db.run(
    `INSERT INTO feedback (user_id, role, context, redemption_id, shift_id, company_id, station_id, rating, comment)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    actor.userId, actor.role, input.context, redemptionId, shiftId, companyId, stationId, input.rating, comment,
  ).id;
  return { id, ok: true };
}

/** Whether this person already rated a fueling or a shift (the screens ask only once). */
export function hasRated(ctx: Ctx, actor: Actor, ref: { redemptionId?: number; shiftId?: number }) {
  const row = ref.redemptionId
    ? ctx.db.get('SELECT 1 FROM feedback WHERE user_id = ? AND redemption_id = ?', actor.userId, ref.redemptionId)
    : ref.shiftId ? ctx.db.get('SELECT 1 FROM feedback WHERE user_id = ? AND shift_id = ?', actor.userId, ref.shiftId) : null;
  return { rated: !!row };
}

/** Who gave the rating, grouped the way the results page reads. */
export const roleGroup = (role: string) =>
  role === 'employee' ? 'driver' : role === 'st_attendant' ? 'attendant' : role === 'st_manager' ? 'manager'
    : role.startsWith('co_') ? 'company' : 'distributor';

export function listFeedback(ctx: Ctx, actor: Actor, q: { status?: 'new' | 'read' } = {}) {
  requireRole(actor, DISTRIBUTOR);
  return ctx.db.all<any>(
    `SELECT f.id, f.role, f.context, f.rating, f.comment, f.status, f.created_at, f.redemption_id, f.shift_id,
            u.name AS user_name, c.name AS company_name, s.name AS station_name
       FROM feedback f JOIN users u ON u.id = f.user_id
       LEFT JOIN companies c ON c.id = f.company_id LEFT JOIN stations s ON s.id = f.station_id
      ${q.status ? 'WHERE f.status = ?' : ''} ORDER BY f.id DESC LIMIT 300`,
    ...(q.status ? [q.status] : []),
  ).map((f) => ({ ...f, group: roleGroup(f.role) }));
}

export function markRead(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, DISTRIBUTOR);
  if (!ctx.db.run("UPDATE feedback SET status = 'read', read_by = ? WHERE id = ?", actor.userId, id).changes) throw notFound('Feedback');
  return { ok: true };
}

// ---------------------------------------------------------------- pilot settings

export interface Baseline {
  /** Vouchers (fuelings) per month under the old programme. */
  vouchersPerMonth?: number | null;
  /** Vouchers lost, stolen or disputed per month. */
  problemsPerMonth?: number | null;
  /** Staff hours a month spent reconciling vouchers. */
  reconciliationHoursPerMonth?: number | null;
  /** Minutes a voucher fueling takes at the pump. */
  minutesPerFueling?: number | null;
  note?: string | null;
}
export interface PilotSettings { name: string | null; startDate: string | null; endDate: string | null; companyId: number | null; baseline: Baseline }

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function getSettings(ctx: Ctx, actor: Actor): PilotSettings {
  requireRole(actor, DISTRIBUTOR);
  const r = ctx.db.get<any>('SELECT * FROM pilot_settings WHERE id = 1');
  return { name: r?.name ?? null, startDate: r?.start_date ?? null, endDate: r?.end_date ?? null, companyId: r?.company_id ?? null, baseline: r?.baseline_json ? JSON.parse(r.baseline_json) : {} };
}

/** The distributor admin sets the pilot's dates, company and the before-ALFA figures. Audited. */
export function saveSettings(ctx: Ctx, actor: Actor, s: PilotSettings) {
  requireRole(actor, ['dist_admin']);
  for (const d of [s.startDate, s.endDate]) if (d && !DAY.test(d)) throw badRequest('bad_date', 'Invalid date');
  if (s.startDate && s.endDate && s.endDate < s.startDate) throw badRequest('bad_period', 'The end date is before the start date');
  if (s.companyId && !ctx.db.get('SELECT 1 FROM companies WHERE id = ?', s.companyId)) throw notFound('Company');
  for (const v of [s.baseline.vouchersPerMonth, s.baseline.problemsPerMonth, s.baseline.reconciliationHoursPerMonth, s.baseline.minutesPerFueling]) {
    if (v != null && (!Number.isFinite(v) || v < 0 || v > 1e7)) throw badRequest('bad_baseline', 'Enter the figures as positive numbers');
  }
  const baseline = { ...s.baseline, note: s.baseline.note?.trim().slice(0, 500) || null };
  ctx.db.run(
    `INSERT INTO pilot_settings (id, name, start_date, end_date, company_id, baseline_json, updated_by, updated_at)
     VALUES (1,?,?,?,?,?,?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, start_date = excluded.start_date, end_date = excluded.end_date,
       company_id = excluded.company_id, baseline_json = excluded.baseline_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    s.name?.trim() || null, s.startDate, s.endDate, s.companyId, JSON.stringify(baseline), actor.userId,
  );
  ctx.db.audit(actor.userId, 'pilot.settings', 'pilot', 1, { ...s, baseline });
  return getSettings(ctx, actor);
}

// ---------------------------------------------------------------- results

/** UTC instant ('YYYY-MM-DD HH:MM:SS', as stored) when a Haiti calendar day starts (Haiti is UTC-5, UTC-4 in summer). */
export function haitiDayStartUtc(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  for (const offset of [4, 5]) {
    const t = Date.UTC(y, m - 1, d, offset);
    if (localDay(new Date(t)) === day && localDay(new Date(t - 1000)) !== day) return new Date(t).toISOString().slice(0, 19).replace('T', ' ');
  }
  return `${day} 05:00:00`;
}
const nextDay = (day: string) => new Date(Date.parse(day + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const seconds = (a: string, b: string) => (Date.parse(b.replace(' ', 'T') + 'Z') - Date.parse(a.replace(' ', 'T') + 'Z')) / 1000;

/**
 * What happened during the pilot (or any period): fuelings, time at the pump, offline share, disputes, shift
 * differences, wallets set up, and the ratings. companyId narrows fuelings, drivers and disputes to one client.
 */
export function results(ctx: Ctx, actor: Actor, q: { from?: string; to?: string; companyId?: number | null } = {}) {
  requireRole(actor, DISTRIBUTOR);
  const settings = getSettings(ctx, actor);
  const today = localDay(new Date());
  const to = q.to ?? settings.endDate ?? today;
  const from = q.from ?? settings.startDate ?? nextDay(new Date(Date.parse(to + 'T12:00:00Z') - 30 * 86400000).toISOString().slice(0, 10));
  for (const d of [from, to]) if (!DAY.test(d)) throw badRequest('bad_date', 'Invalid date');
  if (to < from) throw badRequest('bad_period', 'The end date is before the start date');
  const companyId = q.companyId === undefined ? settings.companyId : q.companyId;
  const start = haitiDayStartUtc(from);
  const end = haitiDayStartUtc(nextDay(to));
  const days = Math.round((Date.parse(nextDay(to)) - Date.parse(from)) / 86400000);
  const perMonth = (n: number) => (days > 0 ? Math.round((n * 30 / days) * 10) / 10 : 0);
  const co = companyId ? ' AND company_id = ?' : '';
  const coArg = companyId ? [companyId] : [];

  // Fuelings: requests made in the period.
  const reqs = ctx.db.all<any>(
    `SELECT status, offline, created_at, approved_at, completed_at, charged_minor, dispensed_mgal, employee_id, station_id
       FROM redemptions WHERE created_at >= ? AND created_at < ?${co}`, start, end, ...coArg);
  const done = reqs.filter((r) => r.status === 'completed');
  const online = done.filter((r) => !r.offline && r.approved_at);
  const approvalSecs = online.map((r) => seconds(r.created_at, r.approved_at)).filter((s) => s >= 0 && s < 3600);
  const fuelings = {
    requests: reqs.length,
    completed: done.length,
    notCompleted: reqs.filter((r) => r.status === 'cancelled' || r.status === 'expired').length,
    amountMinor: done.reduce((a, r) => a + (r.charged_minor ?? 0), 0),
    mgal: done.reduce((a, r) => a + (r.dispensed_mgal ?? 0), 0),
    drivers: new Set(done.map((r) => r.employee_id)).size,
    stations: new Set(done.map((r) => r.station_id)).size,
    offline: done.filter((r) => r.offline).length,
    offlineShare: done.length ? done.filter((r) => r.offline).length / done.length : null,
    medianApprovalSeconds: median(approvalSecs),
    perMonth: perMonth(done.length),
  };

  // Weekly series (weeks starting Monday, Haiti days) of completed fuelings.
  const weeks = new Map<string, number>();
  for (const r of done) {
    const day = localDay(new Date(r.created_at.replace(' ', 'T') + 'Z'));
    const dt = new Date(day + 'T12:00:00Z');
    const monday = new Date(dt.getTime() - ((dt.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10);
    weeks.set(monday, (weeks.get(monday) ?? 0) + 1);
  }
  const weekly = [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([week, n]) => ({ week, fuelings: n }));

  // Disputes raised in the period, and how fast they were settled.
  const disputes = ctx.db.all<any>(
    `SELECT status, created_at, resolved_at FROM exceptions WHERE kind = 'dispute' AND created_at >= ? AND created_at < ?${co}`, start, end, ...coArg);
  const settled = disputes.filter((d) => d.resolved_at && (d.status === 'resolved' || d.status === 'rejected'));
  const disputeStats = {
    raised: disputes.length,
    settled: settled.length,
    open: disputes.length - settled.length,
    medianHoursToSettle: (() => { const m = median(settled.map((d) => seconds(d.created_at, d.resolved_at) / 3600)); return m === null ? null : Math.round(m * 10) / 10; })(),
    perMonth: perMonth(disputes.length),
    perHundredFuelings: done.length ? Math.round((disputes.length / done.length) * 1000) / 10 : null,
  };

  // Shifts closed in the period at the stations the pilot used (all stations when no company is chosen).
  const stationIds = [...new Set(done.map((r) => r.station_id))];
  const stationFilter = companyId ? (stationIds.length ? ` AND station_id IN (${stationIds.map(() => '?').join(',')})` : ' AND 0') : '';
  const shifts = ctx.db.all<any>(
    `SELECT status FROM shifts WHERE closed_at >= ? AND closed_at < ?${stationFilter}`, start, end, ...(companyId ? stationIds : []));
  const variances = ctx.db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM exceptions WHERE kind = 'shift_variance' AND created_at >= ? AND created_at < ?${stationFilter}`,
    start, end, ...(companyId ? stationIds : []))!.n;
  const shiftStats = { closed: shifts.length, held: variances, checkedAutomatically: shifts.length };

  // Drivers enrolled now, and how many have set up their wallet.
  const drivers = ctx.db.get<{ n: number; wallets: number }>(
    `SELECT COUNT(*) AS n, SUM(EXISTS (SELECT 1 FROM employee_devices d WHERE d.employee_id = e.id AND d.status = 'active')) AS wallets
       FROM employees e WHERE e.status = 'active'${companyId ? ' AND e.company_id = ?' : ''}`, ...coArg)!;
  const adoption = { enrolled: drivers.n, walletsSetUp: drivers.wallets ?? 0, fueledAtLeastOnce: fuelings.drivers };

  // Ratings given in the period.
  const fb = ctx.db.all<any>(
    `SELECT f.role, f.rating, f.comment, f.context, f.created_at, u.name AS user_name
       FROM feedback f JOIN users u ON u.id = f.user_id
      WHERE f.created_at >= ? AND f.created_at < ?${companyId ? ' AND (f.company_id = ? OR f.company_id IS NULL)' : ''}
      ORDER BY f.id DESC`, start, end, ...coArg);
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const g of ['driver', 'attendant', 'manager', 'company', 'distributor']) {
    const rs = fb.filter((f) => roleGroup(f.role) === g).map((f) => f.rating);
    groups[g] = { count: rs.length, average: rs.length ? Math.round((rs.reduce((a, b) => a + b, 0) / rs.length) * 10) / 10 : null };
  }
  const feedback = {
    count: fb.length,
    average: fb.length ? Math.round((fb.reduce((a, f) => a + f.rating, 0) / fb.length) * 10) / 10 : null,
    distribution: [1, 2, 3, 4, 5].map((n) => fb.filter((f) => f.rating === n).length),
    byGroup: groups,
    comments: fb.filter((f) => f.comment).slice(0, 12).map((f) => ({ group: roleGroup(f.role), rating: f.rating, comment: f.comment, created_at: f.created_at })),
  };

  const company = companyId ? ctx.db.get<{ id: number; name: string }>('SELECT id, name FROM companies WHERE id = ?', companyId) ?? null : null;
  return { period: { from, to, days }, company, settings, fuelings, weekly, disputes: disputeStats, shifts: shiftStats, adoption, feedback };
}
