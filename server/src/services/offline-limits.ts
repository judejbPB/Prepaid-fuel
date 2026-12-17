// Offline limits: how much a station terminal may approve while it has no connection, set by Bandari from its
// console to match its risk tolerance. One set of network limits, and per-station overrides (a remote station
// with a poor connection may need more; a station under review may get none).
//
// Lowering risk (smaller caps, fewer sales, a shorter pack life, turning offline off) applies at once, so
// Bandari can react to fraud straight away. Raising it waits for a second person, like every other control.
// Terminals pick up new limits with their next offline pack (every minute while online); the server checks
// synced sales against the limits that terminal last downloaded.
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { nowIso } from '../units.js';

export interface Limits {
  enabled: boolean;
  /** Most a single offline sale may be (minor units). */
  per_sale_minor: number;
  /** Most one driver may spend at one terminal between syncs. */
  per_driver_minor: number;
  /** How many offline sales one driver may make at one terminal between syncs. */
  per_driver_sales: number;
  /** Most one terminal may approve offline between syncs. */
  terminal_minor: number;
  /** Hours an offline pack stays usable after it was downloaded. */
  pack_hours: number;
}
export type Field = keyof Limits;
export const FIELDS: Field[] = ['enabled', 'per_sale_minor', 'per_driver_minor', 'per_driver_sales', 'terminal_minor', 'pack_hours'];

/** Upper bounds a change may not pass, whoever approves it. */
export const BOUNDS = { per_sale_minor: 10_000_000, per_driver_minor: 10_000_000, per_driver_sales: 20, terminal_minor: 100_000_000, pack_hours: 72 };

const scopeOf = (stationId: number | null) => (stationId ? `station:${stationId}` : 'network');

/** The network limits; created from the server defaults the first time. A pilot starts at one sale per driver. */
export function networkLimits(ctx: Ctx): Limits {
  let row = ctx.db.get("SELECT * FROM offline_limits WHERE scope = 'network'");
  if (!row) {
    ctx.db.run(
      `INSERT INTO offline_limits (scope, enabled, per_sale_minor, per_driver_minor, per_driver_sales, terminal_minor, pack_hours)
       VALUES ('network', 1, ?, ?, 1, ?, ?)`,
      ctx.config.offlinePerEmployeeMinor, ctx.config.offlinePerEmployeeMinor, ctx.config.offlineTerminalMinor, ctx.config.offlinePackHours,
    );
    row = ctx.db.get("SELECT * FROM offline_limits WHERE scope = 'network'");
  }
  return toLimits(row);
}

const toLimits = (r: any): Limits => ({
  enabled: !!r.enabled, per_sale_minor: r.per_sale_minor, per_driver_minor: r.per_driver_minor,
  per_driver_sales: r.per_driver_sales, terminal_minor: r.terminal_minor, pack_hours: r.pack_hours,
});

/** A station's own settings: null means "as the network". */
export function stationOverrides(ctx: Ctx, stationId: number): Partial<Record<Field, number | boolean | null>> {
  const r = ctx.db.get('SELECT * FROM offline_limits WHERE scope = ?', scopeOf(stationId));
  const out: Partial<Record<Field, number | boolean | null>> = {};
  for (const f of FIELDS) out[f] = r?.[f] == null ? null : f === 'enabled' ? !!r[f] : r[f];
  return out;
}

/** What a station's terminal works with: its overrides over the network limits. */
export function effectiveLimits(ctx: Ctx, stationId: number): Limits {
  const net = networkLimits(ctx);
  const own = stationOverrides(ctx, stationId);
  const out = { ...net };
  for (const f of FIELDS) if (own[f] != null) (out as any)[f] = own[f];
  return out;
}

/** Whether going from `a` to `b` lets a terminal approve more, longer, or at all. */
export function raisesRisk(a: Limits, b: Limits): boolean {
  if (!a.enabled && b.enabled) return true;
  return FIELDS.some((f) => f !== 'enabled' && (b[f] as number) > (a[f] as number));
}

function validate(l: Limits) {
  for (const f of FIELDS) {
    if (f === 'enabled') continue;
    const v = l[f] as number;
    if (!Number.isInteger(v) || v < 1 || v > BOUNDS[f]) throw badRequest('bad_limit', 'A limit is out of range');
  }
  if (l.per_sale_minor > l.per_driver_minor) throw badRequest('bad_limit', 'The limit per sale cannot be more than the limit per driver');
  if (l.per_driver_minor > l.terminal_minor) throw badRequest('bad_limit', 'The limit per driver cannot be more than the terminal limit');
}

const canSet = (actor: Actor) => requireRole(actor, ['dist_admin', 'dist_approver']);

type Values = Partial<Record<Field, number | boolean | null>>;

/**
 * Proposes new limits for the network (stationId null) or a station (null values inherit the network).
 * Applied at once when nothing gets riskier anywhere; otherwise it waits for a second person.
 */
export function proposeChange(ctx: Ctx, actor: Actor, input: { stationId: number | null; values: Values; reason: string }) {
  canSet(actor);
  const reason = input.reason.trim();
  if (reason.length < 5) throw badRequest('reason_required', 'Say why the limits change');
  return ctx.db.tx(() => {
    const scope = scopeOf(input.stationId);
    if (input.stationId && !ctx.db.get('SELECT 1 FROM stations WHERE id = ?', input.stationId)) throw notFound('Station');
    if (ctx.db.get("SELECT 1 FROM offline_limit_changes WHERE scope = ? AND status = 'pending'", scope)) {
      throw conflict('change_pending', 'A change to these limits is already waiting for approval');
    }
    const before = rowValues(ctx, input.stationId);
    const after: Values = { ...before };
    for (const f of FIELDS) {
      if (!(f in input.values)) continue;
      const v = input.values[f];
      if (v === null && !input.stationId) throw badRequest('bad_limit', 'Network limits cannot be left empty');
      after[f] = v as any;
    }
    if (FIELDS.every((f) => after[f] === before[f])) throw badRequest('no_change', 'Nothing changed');
    const raises = riskOfChange(ctx, input.stationId, after);
    const id = ctx.db.run(
      `INSERT INTO offline_limit_changes (scope, station_id, before_json, after_json, raises_risk, status, reason, proposed_by, decided_by, decided_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      scope, input.stationId, JSON.stringify(before), JSON.stringify(after), raises ? 1 : 0, raises ? 'pending' : 'applied', reason,
      actor.userId, raises ? null : actor.userId, raises ? null : nowIso(),
    ).id;
    if (!raises) apply(ctx, actor, input.stationId, after);
    ctx.db.audit(actor.userId, raises ? 'offline_limits.propose' : 'offline_limits.lower', 'offline_limits', id, { scope, before, after, reason });
    return getChange(ctx, id);
  });
}

/** What a change would do to every terminal it touches, before vs after. */
function riskOfChange(ctx: Ctx, stationId: number | null, after: Values): boolean {
  if (stationId) {
    const net = networkLimits(ctx);
    const merged = { ...net };
    for (const f of FIELDS) if (after[f] != null) (merged as any)[f] = after[f];
    validate(merged);
    return raisesRisk(effectiveLimits(ctx, stationId), merged);
  }
  const next = after as unknown as Limits;
  validate(next);
  // Every station that inherits a field feels a network change; so do the checks on its merged limits.
  const stations = ctx.db.all<{ id: number }>('SELECT id FROM stations');
  for (const s of stations) {
    const own = stationOverrides(ctx, s.id);
    const merged = { ...next };
    for (const f of FIELDS) if (own[f] != null) (merged as any)[f] = own[f];
    validate(merged);
  }
  return raisesRisk(networkLimits(ctx), next);
}

function rowValues(ctx: Ctx, stationId: number | null): Values {
  if (!stationId) return { ...networkLimits(ctx) };
  return stationOverrides(ctx, stationId);
}

function apply(ctx: Ctx, actor: Actor, stationId: number | null, v: Values) {
  const val = (f: Field) => (v[f] == null ? null : f === 'enabled' ? (v[f] ? 1 : 0) : (v[f] as number));
  ctx.db.run(
    `INSERT INTO offline_limits (scope, station_id, enabled, per_sale_minor, per_driver_minor, per_driver_sales, terminal_minor, pack_hours, updated_by, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?, datetime('now'))
     ON CONFLICT(scope) DO UPDATE SET enabled = excluded.enabled, per_sale_minor = excluded.per_sale_minor, per_driver_minor = excluded.per_driver_minor,
       per_driver_sales = excluded.per_driver_sales, terminal_minor = excluded.terminal_minor, pack_hours = excluded.pack_hours,
       updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    scopeOf(stationId), stationId, val('enabled'), val('per_sale_minor'), val('per_driver_minor'), val('per_driver_sales'),
    val('terminal_minor'), val('pack_hours'), actor.userId,
  );
}

/** A second person approves or rejects a change that raises risk. The limits must not have moved since. */
export function decideChange(ctx: Ctx, actor: Actor, id: number, approve: boolean, note?: string) {
  canSet(actor);
  return ctx.db.tx(() => {
    const c = getChange(ctx, id);
    if (c.status !== 'pending') throw conflict('bad_state', 'This change is no longer waiting for approval');
    if (c.proposed_by === actor.userId) throw forbidden('Maker-checker: the person who proposed a change cannot approve it');
    if (approve) {
      if (JSON.stringify(rowValues(ctx, c.station_id)) !== JSON.stringify(c.before)) {
        throw conflict('limits_changed', 'The limits changed since this was proposed. Reject it and propose it again.');
      }
      riskOfChange(ctx, c.station_id, c.after); // still valid against the network as it is now
      apply(ctx, actor, c.station_id, c.after);
    }
    ctx.db.run(
      "UPDATE offline_limit_changes SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?",
      approve ? 'applied' : 'rejected', actor.userId, note?.trim() || null, id,
    );
    ctx.db.audit(actor.userId, approve ? 'offline_limits.approve' : 'offline_limits.reject', 'offline_limits', id, { scope: c.scope, note });
    return getChange(ctx, id);
  });
}

/** The proposer withdraws a change still waiting. */
export function cancelChange(ctx: Ctx, actor: Actor, id: number) {
  canSet(actor);
  return ctx.db.tx(() => {
    const c = getChange(ctx, id);
    if (c.status !== 'pending') throw conflict('bad_state', 'This change is no longer waiting for approval');
    if (c.proposed_by !== actor.userId) throw forbidden('Only the person who proposed a change can withdraw it');
    ctx.db.run("UPDATE offline_limit_changes SET status = 'cancelled', decided_by = ?, decided_at = datetime('now') WHERE id = ?", actor.userId, id);
    ctx.db.audit(actor.userId, 'offline_limits.cancel', 'offline_limits', id, { scope: c.scope });
    return getChange(ctx, id);
  });
}

export function getChange(ctx: Ctx, id: number) {
  const c = ctx.db.get(
    `SELECT c.*, s.name AS station_name, up.name AS proposed_by_name, ud.name AS decided_by_name
       FROM offline_limit_changes c LEFT JOIN stations s ON s.id = c.station_id
       JOIN users up ON up.id = c.proposed_by LEFT JOIN users ud ON ud.id = c.decided_by WHERE c.id = ?`, id,
  );
  if (!c) throw notFound('Change');
  const { before_json, after_json, ...rest } = c;
  return { ...rest, raises_risk: !!c.raises_risk, before: JSON.parse(before_json) as Values, after: JSON.parse(after_json) as Values };
}

/** Everything the console page shows: network limits, each station's overrides and result, changes. */
export function overview(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const network = networkLimits(ctx);
  const stations = ctx.db.all<{ id: number; name: string; status: string }>('SELECT id, name, status FROM stations ORDER BY name').map((s) => ({
    station_id: s.id, station_name: s.name, station_status: s.status,
    overrides: stationOverrides(ctx, s.id), effective: effectiveLimits(ctx, s.id),
  }));
  const ids = ctx.db.all<{ id: number }>(
    "SELECT id FROM offline_limit_changes WHERE status = 'pending' OR id IN (SELECT id FROM offline_limit_changes ORDER BY id DESC LIMIT 30) ORDER BY id DESC",
  );
  return { network, bounds: BOUNDS, stations, changes: ids.map((r) => getChange(ctx, r.id)) };
}

// -------------------------------------------------------------------------------------------------- at sync

export type LimitBreach = 'offline_per_sale' | 'offline_driver_sales' | 'offline_driver_total' | 'offline_terminal_total' | 'offline_pack_expired';
export const BREACH_MESSAGE: Record<LimitBreach, string> = {
  offline_per_sale: 'Over the offline limit per sale',
  offline_driver_sales: 'More offline sales for this driver than allowed between syncs',
  offline_driver_total: 'Over the offline limit per driver between syncs',
  offline_terminal_total: 'Over the terminal’s offline limit between syncs',
  offline_pack_expired: 'Sold after the offline pack expired',
};

/** Running totals for one sync batch: everything a terminal approved since its last sync. */
export interface Tally { perDriverCount: Map<number, number>; perDriverMinor: Map<number, number>; terminalMinor: number }
export const newTally = (): Tally => ({ perDriverCount: new Map(), perDriverMinor: new Map(), terminalMinor: 0 });

/**
 * Which limit a synced sale broke, against the limits in the pack the terminal last downloaded (the one it
 * sold with: a terminal only refreshes its pack once its queue is empty). Counts this sale into the tally.
 */
export function breachOf(packLimits: Partial<Limits> | null, packValidUntil: string | null, tally: Tally,
  sale: { employeeId: number; approvedMinor: number; approvedAt: string }): LimitBreach | null {
  const count = (tally.perDriverCount.get(sale.employeeId) ?? 0) + 1;
  const minor = (tally.perDriverMinor.get(sale.employeeId) ?? 0) + sale.approvedMinor;
  tally.perDriverCount.set(sale.employeeId, count);
  tally.perDriverMinor.set(sale.employeeId, minor);
  tally.terminalMinor += sale.approvedMinor;
  if (packValidUntil && sale.approvedAt > packValidUntil) return 'offline_pack_expired';
  if (!packLimits) return null;
  if (packLimits.per_sale_minor && sale.approvedMinor > packLimits.per_sale_minor) return 'offline_per_sale';
  if (packLimits.per_driver_sales && count > packLimits.per_driver_sales) return 'offline_driver_sales';
  if (packLimits.per_driver_minor && minor > packLimits.per_driver_minor) return 'offline_driver_total';
  if (packLimits.terminal_minor && tally.terminalMinor > packLimits.terminal_minor) return 'offline_terminal_total';
  return null;
}
