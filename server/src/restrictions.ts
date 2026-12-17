// Driver restrictions: what a company lets each driver buy. Fuel types, stations, spending caps per fill-up,
// per day and per month, and the vehicle plate (required for every driver when the company says so). Checked
// when a station approves a fueling online, by the station terminal from its offline pack, and again when an
// offline sale syncs (a sale that broke a rule changed after the pack was downloaded goes to review).
import { requireCompany, requireRole, type Actor } from './auth.js';
import type { Ctx } from './context.js';
import { badRequest, conflict, notFound } from './errors.js';
import { GRADES } from './units.js';

const TZ = 'America/Port-au-Prince';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** Haiti calendar day (YYYY-MM-DD) of a moment; caps reset at local midnight and on the 1st. */
export const localDay = (d: Date) => dayFmt.format(d);
const sqlDate = (s: string) => new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));

export interface Rules {
  grades: string[] | null;
  stationIds: number[] | null;
  perFillMinor: number | null;
  dailyMinor: number | null;
  monthlyMinor: number | null;
  plate: string | null;
  plateRequired: boolean;
}

export function rulesOf(emp: any, company?: any): Rules {
  return {
    grades: emp.allowed_grades ? String(emp.allowed_grades).split(',') : null,
    stationIds: emp.station_ids ? (JSON.parse(emp.station_ids) as number[]) : null,
    perFillMinor: emp.per_fill_cap_minor ?? null,
    dailyMinor: emp.daily_cap_minor ?? null,
    monthlyMinor: emp.monthly_cap_minor ?? null,
    plate: emp.vehicle_plate ?? null,
    plateRequired: Boolean(company?.require_plate),
  };
}

/**
 * What the driver has used today and this month (Haiti time): completed fuelings at what was charged,
 * approved ones not yet confirmed at what was approved. `except` leaves one fueling out (the one being checked).
 */
export function spentOf(ctx: Ctx, employeeId: number, now = new Date(), except?: number) {
  const rows = ctx.db.all<{ id: number; status: string; approved_minor: number; charged_minor: number | null; approved_at: string }>(
    `SELECT id, status, approved_minor, charged_minor, approved_at FROM redemptions
      WHERE employee_id = ? AND status IN ('approved','completed') AND approved_at >= datetime(?, '-32 days')`,
    employeeId, now.toISOString().replace('T', ' ').slice(0, 19),
  );
  const today = localDay(now);
  let day = 0;
  let month = 0;
  for (const r of rows) {
    if (r.id === except) continue;
    const when = localDay(sqlDate(r.approved_at));
    const amount = r.status === 'completed' ? (r.charged_minor ?? 0) : r.approved_minor;
    if (when.slice(0, 7) === today.slice(0, 7)) month += amount;
    if (when === today) day += amount;
  }
  return { day, month, today };
}

export type Violation =
  | 'plate_required' | 'grade_not_allowed' | 'station_not_allowed' | 'over_fill_cap' | 'over_daily_cap' | 'over_monthly_cap';

/** English messages for people at the pump (translated per request like every other message). */
export const VIOLATION_MESSAGE: Record<Violation, string> = {
  plate_required: 'This driver has no vehicle plate on file. The company must add one before fueling.',
  grade_not_allowed: 'This driver is not allowed this fuel type',
  station_not_allowed: 'This driver is not allowed to fuel at this station',
  over_fill_cap: 'Over this driver’s limit per fill-up',
  over_daily_cap: 'Over this driver’s daily limit',
  over_monthly_cap: 'Over this driver’s monthly limit',
};

/** The first rule a fueling breaks, or null. `spent` excludes the fueling itself. */
export function violation(rules: Rules, sale: { stationId: number; grade: string; amountMinor: number }, spent: { day: number; month: number }): Violation | null {
  if (rules.plateRequired && !rules.plate) return 'plate_required';
  if (rules.grades && !rules.grades.includes(sale.grade)) return 'grade_not_allowed';
  if (rules.stationIds && !rules.stationIds.includes(sale.stationId)) return 'station_not_allowed';
  if (rules.perFillMinor !== null && sale.amountMinor > rules.perFillMinor) return 'over_fill_cap';
  if (rules.dailyMinor !== null && spent.day + sale.amountMinor > rules.dailyMinor) return 'over_daily_cap';
  if (rules.monthlyMinor !== null && spent.month + sale.amountMinor > rules.monthlyMinor) return 'over_monthly_cap';
  return null;
}

/** Online check at approval: refuses the fueling with a message for the attendant. */
export function enforce(ctx: Ctx, emp: any, company: any, sale: { stationId: number; grade: string; amountMinor: number; redemptionId?: number }) {
  const v = violation(rulesOf(emp, company), sale, spentOf(ctx, emp.id, new Date(), sale.redemptionId));
  if (v) throw conflict(v, VIOLATION_MESSAGE[v]);
}

/** What the driver's phone and the company see: the rules, with names, and what is left today and this month. */
export function describe(ctx: Ctx, emp: any, company: any) {
  const rules = rulesOf(emp, company);
  const spent = spentOf(ctx, emp.id);
  const stations = rules.stationIds?.length
    ? ctx.db.all<{ id: number; name: string }>(`SELECT id, name FROM stations WHERE id IN (${rules.stationIds.map(() => '?').join(',')}) ORDER BY name`, ...rules.stationIds)
    : null;
  return {
    grades: rules.grades,
    stations,
    per_fill_cap_minor: rules.perFillMinor,
    daily_cap_minor: rules.dailyMinor,
    monthly_cap_minor: rules.monthlyMinor,
    vehicle_plate: rules.plate,
    plate_required: rules.plateRequired,
    spent_today_minor: spent.day,
    spent_month_minor: spent.month,
    left_today_minor: rules.dailyMinor === null ? null : Math.max(0, rules.dailyMinor - spent.day),
    left_month_minor: rules.monthlyMinor === null ? null : Math.max(0, rules.monthlyMinor - spent.month),
  };
}

export interface RulesInput {
  grades: string[] | null;
  stationIds: number[] | null;
  perFill: number | null;
  daily: number | null;
  monthly: number | null;
  plate: string | null;
}

const cents = (v: number | null) => (v === null ? null : Math.round(v * 100));
export const normalizePlate = (p: string | null) => {
  const plate = (p ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  return plate || null;
};

/** A company approver (or a distributor admin) sets one driver's restrictions. Audited with before and after. */
export function setRules(ctx: Ctx, actor: Actor, employeeId: number, input: RulesInput) {
  requireRole(actor, ['co_approver', 'dist_admin']);
  const emp = ctx.db.get('SELECT * FROM employees WHERE id = ?', employeeId);
  if (!emp) throw notFound('Employee');
  requireCompany(actor, emp.company_id);

  const grades = input.grades?.length ? [...new Set(input.grades)] : null;
  if (grades?.some((g) => !GRADES.includes(g as any))) throw badRequest('bad_grade', 'Only diesel and gasoline are sold');
  const stationIds = input.stationIds?.length ? [...new Set(input.stationIds)].sort((a, b) => a - b) : null;
  if (stationIds) {
    const found = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM stations WHERE id IN (${stationIds.map(() => '?').join(',')})`, ...stationIds)!.n;
    if (found !== stationIds.length) throw badRequest('bad_station', 'Unknown station');
  }
  const perFill = cents(input.perFill);
  const daily = cents(input.daily);
  const monthly = cents(input.monthly);
  for (const v of [perFill, daily, monthly]) if (v !== null && v <= 0) throw badRequest('bad_cap', 'Limits must be more than zero');
  if (perFill !== null && daily !== null && perFill > daily) throw badRequest('bad_cap', 'The limit per fill-up cannot be more than the daily limit');
  if (daily !== null && monthly !== null && daily > monthly) throw badRequest('bad_cap', 'The daily limit cannot be more than the monthly limit');
  const plate = normalizePlate(input.plate);
  if (plate && !/^[A-Z0-9][A-Z0-9 -]{1,14}$/.test(plate)) throw badRequest('bad_plate', 'Enter the plate as letters and digits');

  const before = describeStored(emp);
  ctx.db.run(
    `UPDATE employees SET allowed_grades = ?, station_ids = ?, per_fill_cap_minor = ?, daily_cap_minor = ?, monthly_cap_minor = ?, vehicle_plate = ?
      WHERE id = ?`,
    grades?.join(',') ?? null, stationIds ? JSON.stringify(stationIds) : null, perFill, daily, monthly, plate, emp.id,
  );
  const after = describeStored(ctx.db.get('SELECT * FROM employees WHERE id = ?', emp.id));
  ctx.db.audit(actor.userId, 'employee.restrictions', 'employee', emp.id, { before, after });
  return describe(ctx, ctx.db.get('SELECT * FROM employees WHERE id = ?', emp.id), ctx.db.get('SELECT * FROM companies WHERE id = ?', emp.company_id));
}

const describeStored = (e: any) => ({
  grades: e.allowed_grades ?? null, stations: e.station_ids ?? null, per_fill: e.per_fill_cap_minor ?? null,
  daily: e.daily_cap_minor ?? null, monthly: e.monthly_cap_minor ?? null, plate: e.vehicle_plate ?? null,
});

/** Company setting: every driver must have a vehicle plate on file to fuel. */
export function setRequirePlate(ctx: Ctx, actor: Actor, companyId: number, required: boolean) {
  requireRole(actor, ['co_approver', 'dist_admin']);
  requireCompany(actor, companyId);
  ctx.db.run('UPDATE companies SET require_plate = ? WHERE id = ?', required ? 1 : 0, companyId);
  ctx.db.audit(actor.userId, 'company.require_plate', 'company', companyId, { required });
  const missing = ctx.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND status = 'active' AND vehicle_plate IS NULL", companyId,
  )!.n;
  return { required, driversWithoutPlate: missing };
}

