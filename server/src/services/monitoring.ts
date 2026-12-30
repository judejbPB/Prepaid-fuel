// Console monitoring (distributor): every fueling with integrity checks, the health of each station terminal
// (last contact, sales still queued offline, its offline pack), the drivers' phones, and a receipt check that
// compares what a driver or station shows against the record. Read-only.
//
// Issues are returned as codes with numbers, not sentences: the screens word them in the viewer's language.
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest } from '../errors.js';
import { localDay } from '../restrictions.js';
import { valueOf } from '../units.js';

const sqlDate = (s: string) => new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));
const minutesSince = (s: string | null, now = Date.now()) => (s ? Math.floor((now - sqlDate(s).getTime()) / 60_000) : null);

/** Minutes without contact before a terminal counts as silent. It reports every minute while online. */
export const SILENT_MINUTES = 15;
/** An approved fueling not completed after this long is stuck (the request itself expires in minutes). */
export const STUCK_MINUTES = 30;
/** An offline sale synced this long after it happened is late. */
export const LATE_SYNC_HOURS = 24;

export type Check =
  | { code: 'no_ledger' }
  | { code: 'ledger_differs'; ledger_minor: number; charged_minor: number }
  | { code: 'price_math'; expected_minor: number; charged_minor: number }
  | { code: 'over_approved'; approved_minor: number; charged_minor: number }
  | { code: 'no_phone_approval' }
  | { code: 'stuck'; minutes: number }
  | { code: 'late_sync'; hours: number };

/** Mismatches are wrong records; the rest need attention but are not wrong. */
export const MISMATCH = new Set(['no_ledger', 'ledger_differs', 'price_math', 'over_approved', 'no_phone_approval']);

const ROW_SQL = `
  SELECT r.id, r.code, r.status, r.grade, r.pump, r.offline, r.station_id, r.company_id, r.employee_id, r.vehicle_plate, r.vehicle_desc,
         r.requested_minor, r.requested_mgal, r.approved_minor, r.approved_mgal, r.dispensed_mgal, r.charged_minor, r.price_minor, r.currency,
         r.device_key_id, r.confirm_entry_id, r.created_at, r.approved_at, r.completed_at,
         s.name AS station_name, c.name AS company_name, e.name AS employee_name, u.name AS attendant_name, t.label AS terminal_label,
         (SELECT SUM(jl.credit) FROM journal_lines jl WHERE jl.entry_id = r.confirm_entry_id AND jl.account = 'stn:' || r.station_id || ':clearing') AS ledger_minor,
         (SELECT SUM(json_extract(x.detail, '$.shortfallMinor')) FROM exceptions x
           WHERE x.kind = 'offline_shortfall' AND json_extract(x.detail, '$.redemptionId') = r.id) AS shortfall_minor,
         (SELECT osl.synced_at FROM offline_sync_log osl WHERE osl.client_id = r.client_id) AS synced_at,
         (SELECT COUNT(*) FROM exceptions x WHERE x.kind = 'dispute' AND x.ref_type = 'redemption' AND x.ref_id = r.id AND x.status IN ('open','proposed')) AS open_disputes,
         (SELECT ss.status FROM settlement_items si JOIN station_settlements ss ON ss.id = si.settlement_id
           WHERE si.redemption_id = r.id AND si.kind = 'sale' AND si.status = 'included' AND si.active = 1) AS settlement_status
    FROM redemptions r JOIN stations s ON s.id = r.station_id JOIN users u ON u.id = r.attendant_id JOIN terminals t ON t.id = r.terminal_id
    LEFT JOIN companies c ON c.id = r.company_id LEFT JOIN employees e ON e.id = r.employee_id`;

/** What is wrong with one fueling record, if anything. */
export function checksOf(r: any, now = Date.now()): Check[] {
  const out: Check[] = [];
  if (r.status === 'completed') {
    if (!r.confirm_entry_id) out.push({ code: 'no_ledger' });
    else {
      // An offline sale the driver's balance could not fully cover posts less, with an exception for the gap.
      const ledger = (r.ledger_minor ?? 0) + (r.shortfall_minor ?? 0);
      if (ledger !== r.charged_minor) out.push({ code: 'ledger_differs', ledger_minor: r.ledger_minor ?? 0, charged_minor: r.charged_minor });
    }
    if (r.dispensed_mgal != null && r.price_minor) {
      // An amount sale rounds gallons down to the thousandth, so up to one thousandth of a gallon's price apart.
      const expected = valueOf(r.dispensed_mgal, r.price_minor);
      if (Math.abs(expected - r.charged_minor) > Math.ceil(r.price_minor / 1000) + 1) {
        out.push({ code: 'price_math', expected_minor: expected, charged_minor: r.charged_minor });
      }
    }
    if (r.approved_minor != null && r.charged_minor > r.approved_minor) {
      out.push({ code: 'over_approved', approved_minor: r.approved_minor, charged_minor: r.charged_minor });
    }
    if (r.offline && r.synced_at && r.completed_at) {
      const hours = Math.floor((sqlDate(r.synced_at).getTime() - sqlDate(r.completed_at).getTime()) / 3_600_000);
      if (hours >= LATE_SYNC_HOURS) out.push({ code: 'late_sync', hours });
    }
  }
  if ((r.status === 'approved' || r.status === 'completed') && !r.offline && !r.device_key_id) out.push({ code: 'no_phone_approval' });
  if (r.status === 'approved' && r.approved_at) {
    const minutes = minutesSince(r.approved_at, now)!;
    if (minutes >= STUCK_MINUTES) out.push({ code: 'stuck', minutes });
  }
  return out;
}

const shape = (r: any, now: number) => {
  const checks = checksOf(r, now);
  const { device_key_id, confirm_entry_id, ledger_minor, shortfall_minor, ...rest } = r;
  return { ...rest, phone_approved: !!device_key_id || !!r.offline, checks, mismatch: checks.some((c) => MISMATCH.has(c.code)) };
};

export interface TxFilter {
  from?: string; to?: string; stationId?: number; companyId?: number;
  status?: string; offline?: boolean; flagged?: 'mismatch' | 'attention'; q?: string;
}

/** Fuelings, newest first, with their checks. Dates are Haiti calendar days on when the request was made. */
export function transactions(ctx: Ctx, actor: Actor, f: TxFilter = {}) {
  requireRole(actor, DISTRIBUTOR);
  for (const d of [f.from, f.to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw badRequest('bad_date', 'Invalid date');
  const where: string[] = [];
  const params: (string | number)[] = [];
  // Haiti is 4 to 5 hours behind UTC: widen by a day in SQL, then filter exactly by the Haiti day.
  if (f.from) { where.push("r.created_at >= date(?, '-1 day')"); params.push(f.from); }
  if (f.to) { where.push("r.created_at < date(?, '+2 day')"); params.push(f.to); }
  if (f.stationId) { where.push('r.station_id = ?'); params.push(f.stationId); }
  if (f.companyId) { where.push('r.company_id = ?'); params.push(f.companyId); }
  if (f.status) { where.push('r.status = ?'); params.push(f.status); }
  if (f.offline !== undefined) { where.push('r.offline = ?'); params.push(f.offline ? 1 : 0); }
  const q = f.q?.trim();
  if (q) {
    where.push('(r.code LIKE ? OR e.name LIKE ? OR r.vehicle_plate LIKE ? OR c.name LIKE ?)');
    const like = `%${q.replace(/[%_]/g, '')}%`;
    params.push(like, like, like.toUpperCase().replace(/[\s-]/g, ''), like);
  }
  const now = Date.now();
  const rows = ctx.db.all(`${ROW_SQL} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 5000`, ...params)
    .filter((r) => {
      const day = localDay(sqlDate(r.created_at));
      return (!f.from || day >= f.from) && (!f.to || day <= f.to);
    })
    .map((r) => shape(r, now))
    .filter((r) => !f.flagged || (f.flagged === 'mismatch' ? r.mismatch : r.checks.length > 0));
  const completed = rows.filter((r) => r.status === 'completed');
  return {
    total: rows.length,
    completed: completed.length,
    charged_minor: completed.reduce((s, r) => s + (r.charged_minor ?? 0), 0),
    offline: rows.filter((r) => r.offline).length,
    mismatches: rows.filter((r) => r.mismatch).length,
    attention: rows.filter((r) => !r.mismatch && r.checks.length).length,
    rows: rows.slice(0, 500),
    truncated: rows.length > 500,
  };
}

export type TerminalIssue =
  | { code: 'frozen' }
  | { code: 'never_seen' }
  | { code: 'silent'; minutes: number; shift_open: boolean }
  | { code: 'queued'; count: number; minor: number; oldest_hours: number | null }
  | { code: 'pack_expired'; hours: number }
  | { code: 'rejected_sales'; count: number };

/** Each terminal: last contact, what it still holds offline, its pack, its shift, and what needs a look. */
export function terminals(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const now = Date.now();
  return ctx.db.all(
    `SELECT t.id, t.label, t.status, t.station_id, s.name AS station_name, s.status AS station_status,
            t.heartbeat_at, t.queued_count, t.queued_minor, t.queued_oldest_at, t.pack_at, t.pack_valid_until, t.last_sync_at,
            (t.device_key_hash IS NOT NULL) AS activated,
            sh.id AS shift_id, sh.opened_at AS shift_opened_at, u.name AS attendant_name,
            (SELECT MAX(r.created_at) FROM redemptions r WHERE r.terminal_id = t.id) AS last_sale_at,
            (SELECT COUNT(*) FROM redemptions r WHERE r.terminal_id = t.id AND r.offline = 1 AND r.created_at >= datetime('now', '-7 days')) AS offline_7d,
            (SELECT COUNT(*) FROM offline_sync_log l WHERE l.terminal_id = t.id AND l.result = 'rejected' AND l.synced_at >= datetime('now', '-7 days')) AS rejected_7d
       FROM terminals t JOIN stations s ON s.id = t.station_id
       LEFT JOIN shifts sh ON sh.terminal_id = t.id AND sh.status = 'open'
       LEFT JOIN users u ON u.id = sh.attendant_id
      WHERE t.status != 'retired' ORDER BY s.name`,
  ).map((t) => {
    const issues: TerminalIssue[] = [];
    const silent = minutesSince(t.heartbeat_at, now);
    if (t.status === 'frozen' || t.station_status === 'frozen') issues.push({ code: 'frozen' });
    if (silent === null) issues.push({ code: 'never_seen' });
    else if (silent >= SILENT_MINUTES) issues.push({ code: 'silent', minutes: silent, shift_open: !!t.shift_id });
    if (t.queued_count > 0) {
      const oldest = minutesSince(t.queued_oldest_at, now);
      issues.push({ code: 'queued', count: t.queued_count, minor: t.queued_minor, oldest_hours: oldest === null ? null : Math.floor(oldest / 60) });
    }
    if (t.pack_valid_until && sqlDate(t.pack_valid_until).getTime() < now && t.shift_id) {
      issues.push({ code: 'pack_expired', hours: Math.floor((now - sqlDate(t.pack_valid_until).getTime()) / 3_600_000) });
    }
    if (t.rejected_7d > 0) issues.push({ code: 'rejected_sales', count: t.rejected_7d });
    // Bad: sales stuck on a device that went quiet, or a quiet terminal mid-shift. Warn: anything else.
    const bad = issues.some((i) => (i.code === 'silent' && i.shift_open) || (i.code === 'queued' && silent !== null && silent >= SILENT_MINUTES) || i.code === 'pack_expired');
    const health = bad ? 'bad' : issues.length ? 'warn' : 'ok';
    return { ...t, activated: !!t.activated, minutes_since_contact: silent, issues, health };
  });
}

export type PhoneIssue =
  | { code: 'no_phone' }
  | { code: 'changed_often'; count: number }
  | { code: 'pin_locked' }
  | { code: 'not_used'; days: number | null };

/** Each active driver's phone: when it was set up, when it last approved a fueling, and what needs a look. */
export function phones(ctx: Ctx, actor: Actor, filter: { companyId?: number } = {}) {
  requireRole(actor, DISTRIBUTOR);
  const now = Date.now();
  return ctx.db.all(
    `SELECT e.id AS employee_id, e.name, e.phone, e.company_id, c.name AS company_name, e.pin_locked_until,
            d.id AS device_key_id, d.created_at AS enrolled_at,
            (SELECT MAX(uc.used_at) FROM used_counters uc WHERE uc.device_key_id = d.id) AS last_approval_at,
            (SELECT COUNT(*) FROM used_counters uc WHERE uc.device_key_id = d.id AND uc.used_at >= datetime('now', '-30 days')) AS approvals_30d,
            (SELECT COUNT(*) FROM employee_devices x WHERE x.employee_id = e.id AND x.created_at >= datetime('now', '-30 days')) AS enrolments_30d,
            (SELECT COUNT(*) FROM employee_devices x WHERE x.employee_id = e.id AND x.status = 'revoked') AS revoked_total,
            (SELECT MAX(se.last_seen) FROM sessions se WHERE se.user_id = e.user_id) AS last_open_at
       FROM employees e JOIN companies c ON c.id = e.company_id
       LEFT JOIN employee_devices d ON d.employee_id = e.id AND d.status = 'active'
      WHERE e.status = 'active' ${filter.companyId ? 'AND e.company_id = ?' : ''}
      ORDER BY c.name, e.name`,
    ...(filter.companyId ? [filter.companyId] : []),
  ).map((p) => {
    const issues: PhoneIssue[] = [];
    if (!p.device_key_id) issues.push({ code: 'no_phone' });
    // Each new phone is a new signing key: several in a month is how a shared or stolen wallet shows up.
    if (p.enrolments_30d >= 3) issues.push({ code: 'changed_often', count: p.enrolments_30d });
    if (p.pin_locked_until && sqlDate(p.pin_locked_until).getTime() > now) issues.push({ code: 'pin_locked' });
    if (p.device_key_id) {
      const last = p.last_approval_at ?? p.enrolled_at;
      const days = Math.floor((now - sqlDate(last).getTime()) / 86_400_000);
      if (days >= 30) issues.push({ code: 'not_used', days: p.last_approval_at ? days : null });
    }
    const { device_key_id, pin_locked_until, ...rest } = p;
    return { ...rest, has_phone: !!device_key_id, pin_locked: issues.some((i) => i.code === 'pin_locked'), issues };
  });
}

/**
 * Checks a receipt someone shows (a driver's phone, a station slip, a photo) against the record: the code,
 * and optionally the amount and gallons printed on it. A code that is not on record is reported, not an error.
 */
export function checkReceipt(ctx: Ctx, actor: Actor, input: { code: string; amount?: number; gallons?: number }) {
  requireRole(actor, DISTRIBUTOR);
  const code = input.code.trim().toUpperCase().replace(/\s+/g, '');
  if (code.length < 4) throw badRequest('bad_code', 'Enter the code printed on the receipt');
  const r = ctx.db.get(`${ROW_SQL} WHERE UPPER(r.code) = ?`, code);
  ctx.db.audit(actor.userId, 'monitor.receipt_check', 'redemption', r?.id ?? null, { code, amount: input.amount, gallons: input.gallons, found: !!r });
  if (!r) return { found: false as const, code };
  const row = shape(r, Date.now());
  const compare: { field: 'amount' | 'gallons'; shown: number; recorded: number | null; match: boolean }[] = [];
  if (input.amount !== undefined) {
    const shown = Math.round(input.amount * 100);
    const recorded = r.status === 'completed' ? r.charged_minor : r.approved_minor;
    compare.push({ field: 'amount', shown, recorded, match: recorded !== null && Math.abs(shown - recorded) <= 1 });
  }
  if (input.gallons !== undefined) {
    const shown = Math.round(input.gallons * 1000);
    const recorded = r.status === 'completed' ? r.dispensed_mgal : r.approved_mgal;
    compare.push({ field: 'gallons', shown, recorded, match: recorded !== null && Math.abs(shown - recorded) <= 10 });
  }
  const verdict = r.status !== 'completed' ? 'not_completed'
    : compare.some((c) => !c.match) || row.mismatch ? 'mismatch'
    : 'match';
  return { found: true as const, code: r.code, verdict, compare, redemption: row };
}

/** The numbers across the top of the monitoring page. */
export function summary(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const day = localDay(new Date());
  const today = transactions(ctx, actor, { from: day, to: day });
  const recent = transactions(ctx, actor, { from: localDay(new Date(Date.now() - 30 * 86_400_000)), flagged: 'attention' });
  const terms = terminals(ctx, actor);
  const ph = phones(ctx, actor);
  return {
    today: { count: today.completed, charged_minor: today.charged_minor, offline: today.offline },
    mismatches_30d: recent.mismatches,
    attention_30d: recent.attention,
    terminals: { total: terms.length, bad: terms.filter((t) => t.health === 'bad').length, warn: terms.filter((t) => t.health === 'warn').length,
      queued: terms.reduce((s, t) => s + t.queued_count, 0) },
    phones: { drivers: ph.length, without: ph.filter((p) => !p.has_phone).length, flagged: ph.filter((p) => p.issues.some((i: PhoneIssue) => i.code === 'changed_often' || i.code === 'pin_locked')).length },
  };
}
