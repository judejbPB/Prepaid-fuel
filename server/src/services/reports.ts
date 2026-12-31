import { earmarksOf, spendableByGrade } from '../earmarks.js';
import { COMPANY, DISTRIBUTOR, requireCompany, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { forbidden, notFound } from '../errors.js';
import { acct } from '../ledger.js';
import { gallonsFor } from '../units.js';
import { listBatches, listRecurring } from './allocation.js';
import { listExceptions } from './exceptions.js';
import { listFunding } from './funding.js';
import { listRedemptions } from './redemption.js';
import { describe as describeRules, localDay } from '../restrictions.js';

const sqlDate = (s: string) => new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));

/** Sum of credits minus debits (minor units) of accounts matching a LIKE pattern, optionally for one company's lots. */
export function sumAccounts(ctx: Ctx, pattern: string, companyId?: number) {
  const row = ctx.db.get(
    `SELECT COALESCE(SUM(jl.credit - jl.debit), 0) AS b FROM journal_lines jl
       ${companyId ? 'JOIN lots l ON l.id = jl.lot_id AND l.company_id = ?' : ''}
      WHERE jl.account LIKE ?`,
    ...(companyId ? [companyId, pattern] : [pattern]),
  );
  return Number(row?.b ?? 0);
}

const contractsOf = (ctx: Ctx, companyId: number) =>
  ctx.db.all('SELECT grade, price_minor, currency FROM contracts WHERE company_id = ? AND active = 1 ORDER BY grade', companyId);

/** Reference only: how many gallons of each grade an amount buys at the company's contract prices. */
const gallonsReference = (contracts: { grade: string; price_minor: number }[], minor: number) =>
  Object.fromEntries(contracts.map((c) => [c.grade, gallonsFor(minor, c.price_minor)]));

/** What is waiting on Bandari, by page: drives the dashboard's "Needs attention" list and the menu badges. */
export function attention(ctx: Ctx) {
  const n = (sql: string) => Number(ctx.db.get(sql).n);
  return {
    funding: n("SELECT COUNT(*) AS n FROM funding_requests WHERE status = 'matched'"),
    bank: n("SELECT COUNT(*) AS n FROM bank_transactions WHERE status = 'unmatched'"),
    refunds: n("SELECT COUNT(*) AS n FROM refunds WHERE status IN ('requested','approved')"),
    exceptions: n("SELECT COUNT(*) AS n FROM exceptions WHERE status IN ('open','proposed')"),
    alerts: n("SELECT COUNT(*) AS n FROM fuel_alerts WHERE status = 'open'"),
    shifts: n("SELECT COUNT(*) AS n FROM shifts WHERE status IN ('closed','held')"),
    terminals: n('SELECT COUNT(*) AS n FROM terminal_alerts WHERE resolved_at IS NULL'),
    corrections: n("SELECT COUNT(*) AS n FROM fuel_corrections WHERE status = 'pending'"),
  };
}

export function distributorDashboard(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const unallocated = sumAccounts(ctx, 'co:%:unallocated');
  const available = sumAccounts(ctx, 'emp:%:available');
  const reserved = sumAccounts(ctx, 'emp:%:reserved');
  const salesToday = ctx.db.all(
    `SELECT s.id, s.name, COALESCE(SUM(r.charged_minor), 0) AS minor, COALESCE(SUM(r.dispensed_mgal), 0) AS mgal, COUNT(r.id) AS count
       FROM stations s LEFT JOIN redemptions r ON r.station_id = s.id AND r.status = 'completed'
        AND date(r.completed_at) = date('now')
      GROUP BY s.id ORDER BY minor DESC, s.name`,
  );
  const companies = ctx.db.all('SELECT * FROM companies ORDER BY name').map((c) => ({
    ...c,
    unallocated_minor: sumAccounts(ctx, acct.unallocated(c.id), c.id),
    allocated_minor: sumAccounts(ctx, 'emp:%:available', c.id) + sumAccounts(ctx, 'emp:%:reserved', c.id),
    redeemed_minor: sumAccounts(ctx, 'stn:%:clearing', c.id),
    contracts: contractsOf(ctx, c.id),
  }));
  const funding = listFunding(ctx, actor);
  return {
    kpis: {
      deposits_verified: funding.filter((f) => f.status === 'matched' || f.status === 'approved').length,
      bank_verified_minor: -ctx.ledger.balance(acct.bankVerified),
      prepaid_owed_minor: unallocated + available + reserved,
      allocated_minor: available + reserved,
      redeemed_minor: sumAccounts(ctx, 'stn:%:clearing'),
      expired_minor: sumAccounts(ctx, 'co:%:expired'),
      open_exceptions: ctx.db.get("SELECT COUNT(*) AS n FROM exceptions WHERE status IN ('open','proposed')").n,
      refunds_payable_minor: ctx.ledger.balance(acct.refundsPayable),
      unmatched_bank_lines: ctx.db.get("SELECT COUNT(*) AS n FROM bank_transactions WHERE status = 'unmatched'").n,
      refunds_pending: ctx.db.get("SELECT COUNT(*) AS n FROM refunds WHERE status IN ('requested','approved')").n,
    },
    attention: attention(ctx),
    funding_queue: funding.slice(0, 12),
    sales_today: salesToday,
    companies,
    alerts: listExceptions(ctx, actor, 'open').slice(0, 5),
    balance_rule: ctx.ledger.checkBalanceRule(),
  };
}

export function companyDashboard(ctx: Ctx, actor: Actor, companyId: number) {
  requireCompany(actor, companyId);
  if (!DISTRIBUTOR.includes(actor.role)) requireRole(actor, COMPANY);
  const company = ctx.db.get('SELECT * FROM companies WHERE id = ?', companyId);
  const batches = listBatches(ctx, actor, companyId);
  const recurring = listRecurring(ctx, actor, companyId);
  const lots = ctx.db.all('SELECT * FROM lots WHERE company_id = ? ORDER BY expires_on, id', companyId).map((l) => ({
    ...l,
    unallocated_minor: ctx.ledger.balance(acct.unallocated(companyId), l.id),
    redeemed_minor: Number(ctx.db.get(
      `SELECT COALESCE(SUM(credit - debit), 0) AS b FROM journal_lines WHERE lot_id = ? AND account LIKE 'stn:%:clearing'`, l.id,
    ).b),
  }));
  const unallocated = sumAccounts(ctx, acct.unallocated(companyId), companyId);
  const contracts = contractsOf(ctx, companyId);
  return {
    company,
    contracts,
    kpis: {
      unallocated_minor: unallocated,
      spendable_unallocated_minor: ctx.ledger.spendable(acct.unallocated(companyId)),
      unallocated_gallons_ref: gallonsReference(contracts, unallocated),
      allocated_minor: sumAccounts(ctx, 'emp:%:available', companyId) + sumAccounts(ctx, 'emp:%:reserved', companyId),
      redeemed_minor: sumAccounts(ctx, 'stn:%:clearing', companyId),
      redeemed_mgal: Number(ctx.db.get("SELECT COALESCE(SUM(dispensed_mgal), 0) AS m FROM redemptions WHERE company_id = ? AND status = 'completed'", companyId).m),
      batch_ready_minor: batches.filter((b) => b.status === 'draft' || b.status === 'pending_approval').reduce((s, b) => s + b.ready_minor, 0),
      recurring: recurring.find((r) => r.status !== 'cancelled') ?? null,
    },
    batches,
    recurring,
    lots,
    funding: listFunding(ctx, actor, companyId),
  };
}

/** Whether this phone holds the employee's enrolled signing key (needed to approve fuelings offline). */
function walletDevice(ctx: Ctx, employeeId: number, deviceId: string | null) {
  const d = ctx.db.get("SELECT id, device_id FROM employee_devices WHERE employee_id = ? AND status = 'active'", employeeId);
  return { enrolled: !!d, key_id: d && d.device_id === deviceId ? d.id : null, on_this_phone: !!d && d.device_id === deviceId };
}

export function wallet(ctx: Ctx, actor: Actor) {
  requireRole(actor, ['employee']);
  const emp = ctx.db.get(
    'SELECT e.*, c.name AS company_name, c.status AS company_status, c.require_plate FROM employees e JOIN companies c ON c.id = e.company_id WHERE e.id = ?',
    actor.employeeId,
  );
  const lots = ctx.ledger.lotBalances(acct.available(emp.id));
  const available = lots.filter((l) => l.status === 'active').reduce((s, l) => s + l.balance, 0);
  const contracts = contractsOf(ctx, emp.company_id);
  return {
    employee: { id: emp.id, name: emp.name, status: emp.status, company_name: emp.company_name, company_status: emp.company_status, phone: emp.phone, sms_alerts: !emp.sms_opt_out },
    device: walletDevice(ctx, emp.id, actor.deviceId),
    synced_at: new Date().toISOString(),
    currency: lots[0]?.currency ?? contracts[0]?.currency ?? 'HTG',
    available_minor: available,
    reserved_minor: ctx.ledger.balance(acct.reserved(emp.id)),
    prices: contracts,
    gallons_ref: gallonsReference(contracts, available),
    // Money the company set aside for one fuel, and per fuel what can be spent on it.
    earmarks: earmarksOf(ctx, emp.id),
    spendable_by_grade: spendableByGrade(ctx, emp.id, available),
    next_expiry: lots.find((l) => l.status === 'active')?.expires_on ?? null,
    lots: lots.map((l) => ({ code: l.code, balance: l.balance, currency: l.currency, expires_on: l.expires_on, status: l.status })),
    // The company's rules for this driver, shown on the phone and checked before it signs an approval.
    restrictions: describeRules(ctx, emp, { require_plate: emp.require_plate }),
    history: listRedemptions(ctx, { employeeId: emp.id, limit: 30 }),
    disputes: listExceptions(ctx, actor),
  };
}

export function journal(ctx: Ctx, actor: Actor, companyId?: number) {
  if (!DISTRIBUTOR.includes(actor.role)) {
    if (!COMPANY.includes(actor.role)) throw forbidden();
    companyId = actor.companyId!;
  }
  const entries = ctx.db.all(
    `SELECT je.*, u.name AS created_by_name, c.name AS company_name FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by LEFT JOIN companies c ON c.id = je.company_id
      ${companyId ? 'WHERE je.company_id = ?' : ''} ORDER BY je.id DESC LIMIT 150`,
    ...(companyId ? [companyId] : []),
  );
  const label = accountLabeler(ctx);
  return entries.map((e) => ({
    ...e,
    lines: ctx.db
      .all('SELECT jl.*, l.code AS lot_code FROM journal_lines jl LEFT JOIN lots l ON l.id = jl.lot_id WHERE entry_id = ? ORDER BY jl.id', e.id)
      .map((l) => ({ ...l, account_label: label(l.account) })),
  }));
}

const ACCOUNT_NAMES: Record<string, string> = {
  unallocated: 'unallocated', available: 'available', reserved: 'reserved', clearing: 'fuel sales',
  expired: 'expired', bank_verified: 'verified bank funds', refunds_payable: 'refunds payable',
};

/** Turns account keys like `emp:3:available` into "Paul D. · available". */
export function accountLabeler(ctx: Ctx) {
  const names = {
    co: new Map(ctx.db.all('SELECT id, name FROM companies').map((r) => [String(r.id), r.name])),
    emp: new Map(ctx.db.all('SELECT id, name FROM employees').map((r) => [String(r.id), r.name])),
    stn: new Map(ctx.db.all('SELECT id, name FROM stations').map((r) => [String(r.id), r.name])),
  };
  return (account: string) => {
    const [kind, idOrName, sub] = account.split(':');
    if (kind === 'dist') return `Distributor · ${ACCOUNT_NAMES[idOrName] ?? idOrName}`;
    const owner = names[kind as 'co' | 'emp' | 'stn']?.get(idOrName) ?? `${kind} ${idOrName}`;
    return `${owner} · ${ACCOUNT_NAMES[sub] ?? sub}`;
  };
}

export function stationOverview(ctx: Ctx, actor: Actor, stationId: number) {
  if (!DISTRIBUTOR.includes(actor.role) && actor.stationId !== stationId) throw forbidden();
  return {
    station: ctx.db.get('SELECT * FROM stations WHERE id = ?', stationId),
    terminal: ctx.db.get("SELECT id, label, status, activation_code IS NULL AND device_key_hash IS NOT NULL AS activated FROM terminals WHERE station_id = ? AND status != 'retired'", stationId),
    redemptions: listRedemptions(ctx, { stationId, limit: 50 }),
    exceptions: listExceptions(ctx, actor).filter((e) => e.station_id === stationId),
    today: stationToday(ctx, stationId),
    month: stationMonth(ctx, stationId),
    attention: {
      shifts: n("SELECT COUNT(*) AS n FROM shifts WHERE station_id = ? AND status IN ('closed','held')"),
      open_shifts: n("SELECT COUNT(*) AS n FROM shifts WHERE station_id = ? AND status = 'open'"),
      corrections: n("SELECT COUNT(*) AS n FROM fuel_corrections fc JOIN redemptions r ON r.id = fc.redemption_id WHERE r.station_id = ? AND fc.status = 'pending'"),
      exceptions: n("SELECT COUNT(*) AS n FROM exceptions WHERE station_id = ? AND status IN ('open','proposed')"),
      terminals: n('SELECT COUNT(*) AS n FROM terminal_alerts a JOIN terminals t ON t.id = a.terminal_id WHERE t.station_id = ? AND a.resolved_at IS NULL'),
    },
  };
  function n(sql: string) { return Number(ctx.db.get(sql, stationId).n); }
}

/** What a completed fueling finally counts for: fuel that did not go in (applied correction) is taken off. */
export const netFueling = (r: any) => {
  const applied = r.correction?.status === 'applied';
  return { minor: (r.charged_minor ?? 0) - (applied ? r.correction.refund_minor ?? 0 : 0), mgal: applied ? r.correction.mgal_after : r.dispensed_mgal ?? 0 };
};

/** Completed fuelings at a station, optionally for one local (Haiti) day, fuel or company. */
export function stationFuelings(ctx: Ctx, actor: Actor, stationId: number, f: { day?: string; grade?: string; companyId?: number } = {}) {
  if (!DISTRIBUTOR.includes(actor.role) && actor.stationId !== stationId) throw forbidden();
  return listRedemptions(ctx, { stationId, limit: 2000 }).filter((r: any) => r.status === 'completed'
    && (!f.day || localDay(sqlDate(r.completed_at ?? r.created_at)) === f.day)
    && (!f.grade || r.grade === f.grade) && (!f.companyId || r.company_id === f.companyId));
}

const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Port-au-Prince', hour: '2-digit', hourCycle: 'h23' });
export const SALES_PERIODS = [1, 7, 30, 90] as const;

/**
 * Completed sales over the last `days` local days (1 = today), net of applied corrections: by fuel, by station,
 * by company and a trend (by hour for today, otherwise by day, with empty days kept so the line is honest).
 * Every figure comes with the same figure for the period just before, cut at the same point in time (today
 * until now vs yesterday until the same hour), so a partial day is never compared with a full one. Stations
 * carry their monthly target prorated to the period. Filters (fuel, company, station) narrow everything, which
 * is how the charts drill down. A station manager only ever gets their own station.
 */
export function salesSummary(ctx: Ctx, actor: Actor, opts: { days: number; stationId?: number; grade?: string; companyId?: number }) {
  const distributor = DISTRIBUTOR.includes(actor.role);
  if (!distributor && !actor.stationId) throw forbidden();
  const stationId = distributor ? opts.stationId : actor.stationId!;
  const days = Math.max(1, Math.min(366, Math.round(opts.days)));
  const now = Date.now();
  const span = days * 86_400_000;
  const today = localDay(new Date(now));
  const keys: string[] = [];
  // Today stops at the current hour: hours still to come are not zero sales.
  if (days === 1) for (let h = 0; h <= Number(hourFmt.format(new Date(now))); h++) keys.push(String(h).padStart(2, '0'));
  else for (let i = days - 1; i >= 0; i--) keys.push(localDay(new Date(now - i * 86_400_000)));
  const first = days === 1 ? today : keys[0];
  const prevFirst = localDay(new Date(now - span - (days - 1) * 86_400_000));
  const since = new Date(now - 2 * span - 2 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
  const where = ["r.status = 'completed'", 'COALESCE(r.completed_at, r.created_at) >= ?'];
  const args: (string | number)[] = [since];
  if (stationId) { where.push('r.station_id = ?'); args.push(stationId); }
  if (opts.grade) { where.push('r.grade = ?'); args.push(opts.grade); }
  if (opts.companyId) { where.push('r.company_id = ?'); args.push(opts.companyId); }
  const rows = ctx.db.all(
    `SELECT r.id, r.grade, r.station_id, r.company_id, c.name AS company_name, r.charged_minor, r.dispensed_mgal,
            r.completed_at, r.created_at, ${CORRECTION_SQL}
       FROM redemptions r LEFT JOIN companies c ON c.id = r.company_id WHERE ${where.join(' AND ')}`, ...args);

  type Agg = { minor: number; mgal: number; count: number; prev_minor: number; prev_mgal: number; prev_count: number };
  const zero = (): Agg => ({ minor: 0, mgal: 0, count: 0, prev_minor: 0, prev_mgal: 0, prev_count: 0 });
  const total = zero();
  const byGrade = new Map<string, any>(); const byStation = new Map<number, any>(); const byCompany = new Map<number, any>();
  const trend = new Map(keys.map((k) => [k, zero()]));
  const get = <K,>(m: Map<K, any>, k: K, base: object) => { if (!m.has(k)) m.set(k, { ...base, ...zero() }); return m.get(k); };
  // Every active station is listed (a station with no sales is exactly the one to see), with its target.
  const stations = ctx.db.all<{ id: number; name: string; target_mgal: number | null }>(
    `SELECT id, name, target_mgal FROM stations ${stationId ? 'WHERE id = ?' : ''} ORDER BY name`, ...(stationId ? [stationId] : []));
  for (const st of stations) get(byStation, st.id, { id: st.id, name: st.name });
  for (const { correction_json, ...r } of rows) {
    const at = sqlDate(r.completed_at ?? r.created_at);
    const day = localDay(at);
    const cur = day >= first && day <= today;
    const prev = !cur && day >= prevFirst && at.getTime() <= now - span;
    if (!cur && !prev) continue;
    const n = netFueling({ ...r, correction: correction_json ? JSON.parse(correction_json) : null });
    const add = (v: Agg) => {
      if (cur) { v.minor += n.minor; v.mgal += n.mgal; v.count += 1; } else { v.prev_minor += n.minor; v.prev_mgal += n.mgal; v.prev_count += 1; }
    };
    add(total);
    add(get(byGrade, r.grade, { grade: r.grade }));
    if (byStation.has(r.station_id)) add(byStation.get(r.station_id));
    add(get(byCompany, r.company_id ?? 0, { id: r.company_id, name: r.company_name }));
    // The trend's comparison line puts the previous period's hour or day under the matching one.
    const key = days === 1 ? hourFmt.format(at) : cur ? day : localDay(new Date(at.getTime() + span));
    const t = trend.get(key);
    if (t) add(t);
  }
  // A month's target, prorated to the period (today: one day of this month).
  const [y, m] = today.split('-').map(Number);
  const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const prorate = (mgal: number | null) => (mgal == null ? null : Math.round((mgal * days) / (days === 1 ? monthDays : 30.4375)));
  const desc = (a: any, b: any) => b.minor - a.minor || b.prev_minor - a.prev_minor;
  const targets = new Map(stations.map((s) => [s.id, s.target_mgal]));
  return {
    days, from: first, to: today, ...total,
    filters: { stationId: opts.stationId ?? null, grade: opts.grade ?? null, companyId: opts.companyId ?? null },
    by_grade: [...byGrade.values()].sort(desc),
    by_station: stationId && !distributor ? [] : [...byStation.values()]
      .map((s) => ({ ...s, monthly_target_mgal: targets.get(s.id) ?? null, target_mgal: prorate(targets.get(s.id) ?? null) })).sort(desc),
    by_company: [...byCompany.values()].sort(desc),
    trend: [...trend].map(([key, v]) => ({ key, ...v })),
    by: days === 1 ? 'hour' : 'day',
  };
}

/** Bandari sets each station's monthly target for ALFA sales, in gallons (null clears it). */
export function setStationTargets(ctx: Ctx, actor: Actor, targets: { stationId: number; gallons: number | null }[]) {
  requireRole(actor, ['dist_admin']);
  ctx.db.tx(() => {
    for (const t of targets) {
      const mgal = t.gallons == null ? null : Math.round(t.gallons * 1000);
      if (!ctx.db.get('SELECT 1 FROM stations WHERE id = ?', t.stationId)) throw notFound('Station');
      ctx.db.run('UPDATE stations SET target_mgal = ? WHERE id = ?', mgal, t.stationId);
    }
    ctx.db.audit(actor.userId, 'station.targets', 'station', null, { targets });
  });
  return ctx.db.all('SELECT id, name, target_mgal FROM stations ORDER BY name');
}

/** Month to date at a station (local month), against its monthly target. */
function stationMonth(ctx: Ctx, stationId: number) {
  const month = localDay(new Date()).slice(0, 7);
  let mgal = 0; let minor = 0;
  for (const r of listRedemptions(ctx, { stationId, limit: 5000 }) as any[]) {
    if (r.status !== 'completed' || localDay(sqlDate(r.completed_at ?? r.created_at)).slice(0, 7) !== month) continue;
    const n = netFueling(r); mgal += n.mgal; minor += n.minor;
  }
  return { month, mgal, minor, target_mgal: ctx.db.get('SELECT target_mgal FROM stations WHERE id = ?', stationId)?.target_mgal ?? null };
}

const CORRECTION_SQL = `(SELECT json_object('status', fc.status, 'mgal_after', fc.mgal_after, 'refund_minor', fc.refund_minor)
  FROM fuel_corrections fc WHERE fc.redemption_id = r.id AND fc.status = 'applied') AS correction_json`;

/** Today's completed sales at a station, in total, by fuel and by company. */
function stationToday(ctx: Ctx, stationId: number) {
  const day = localDay(new Date());
  const rows = listRedemptions(ctx, { stationId, limit: 2000 }).filter((r: any) => r.status === 'completed' && localDay(sqlDate(r.completed_at ?? r.created_at)) === day);
  const add = (m: Map<any, any>, key: any, base: any, r: any) => {
    const v = m.get(key) ?? { ...base, minor: 0, mgal: 0, count: 0 };
    const net = netFueling(r); v.minor += net.minor; v.mgal += net.mgal; v.count += 1; m.set(key, v);
  };
  const byGrade = new Map(); const byCompany = new Map(); let minor = 0; let mgal = 0;
  for (const r of rows) {
    const net = netFueling(r); minor += net.minor; mgal += net.mgal;
    add(byGrade, r.grade, { grade: r.grade }, r);
    add(byCompany, r.company_id, { company_id: r.company_id, name: r.company_name }, r);
  }
  const desc = (a: any, b: any) => b.minor - a.minor;
  return { day, minor, mgal, count: rows.length, by_grade: [...byGrade.values()].sort(desc), by_company: [...byCompany.values()].sort(desc) };
}
