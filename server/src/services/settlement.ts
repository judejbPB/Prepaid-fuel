// Station settlement: what Bandari owes each station for the fuel drivers redeemed there, settled once per
// fueling. Treasury prepares a settlement for a station up to a date; anything under review is held back
// (an open dispute or offline review, or a shift not yet reconciled) and waits for a later settlement. The
// preparer may include a held item on purpose (an override, with a note); a second person approves the
// settlement, overrides included, and treasury records the payment. Refunds approved after a sale was
// settled are deducted from the next settlement.
//
// Settlement does not post to the ledger: the ledger's "fuel sales" per station (stn:N:clearing) is what the
// reports read as fuel used, and the payment itself happens in the bank. This is the station-side record
// that ties each payment to the fuelings it covers.
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { localDay } from '../restrictions.js';
import { nowIso } from '../units.js';

const sqlDate = (s: string) => new Date(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));

export type HoldReason = 'dispute_open' | 'review_open' | 'shift_open' | 'shift_variance';
export const HOLD_LABEL: Record<HoldReason, string> = {
  dispute_open: 'Dispute under review',
  review_open: 'Offline sale under review',
  shift_open: 'Shift not closed yet',
  shift_variance: 'Shift variance not explained yet',
};

interface Item {
  kind: 'sale' | 'reversal';
  redemption_id: number;
  entry_id: number | null;
  amount_minor: number;
  status: 'included' | 'held';
  hold_reason: HoldReason | null;
  override: boolean;
  code: string;
  completed_at: string;
  employee_name: string | null;
  company_name: string | null;
  grade: string;
  offline: number;
}

/**
 * What a settlement for this station up to `periodEnd` (Haiti calendar day, inclusive) would hold now:
 * every confirmed fueling not yet settled, with any refunds already made on it (as deductions beside it),
 * and every refund approved since on a fueling that was settled earlier. Held fuelings carry their refunds
 * with them. A fueling refunded in full has nothing to settle and is left out.
 */
export function computeItems(ctx: Ctx, stationId: number, periodEnd: string, overrides: number[] = []): Item[] {
  const clearing = `stn:${stationId}:clearing`;
  const refunds = ctx.db.all(
    `SELECT je.id AS entry_id, je.ref_id AS redemption_id, je.created_at, SUM(jl.debit) AS amount
       FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id AND jl.account = ?
      WHERE je.kind = 'reversal_approved' AND je.ref_type = 'redemption'
        AND NOT EXISTS (SELECT 1 FROM settlement_items si WHERE si.entry_id = je.id AND si.kind = 'reversal' AND si.status = 'included' AND si.active = 1)
      GROUP BY je.id ORDER BY je.id`,
    clearing,
  ).filter((v) => localDay(sqlDate(v.created_at)) <= periodEnd);
  const refundsOf = new Map<number, typeof refunds>();
  for (const v of refunds) refundsOf.set(v.redemption_id, [...(refundsOf.get(v.redemption_id) ?? []), v]);

  const settledSale = (id: number) => !!ctx.db.get(
    "SELECT 1 FROM settlement_items WHERE redemption_id = ? AND kind = 'sale' AND status = 'included' AND active = 1", id,
  );
  const describe = (id: number) => ctx.db.get(
    `SELECT r.code, r.completed_at, r.grade, r.offline, e.name AS employee_name, c.name AS company_name
       FROM redemptions r LEFT JOIN employees e ON e.id = r.employee_id LEFT JOIN companies c ON c.id = r.company_id WHERE r.id = ?`, id,
  );

  const sales = ctx.db.all(
    `SELECT r.id, r.code, r.charged_minor, r.completed_at, r.grade, r.offline, sh.status AS shift_status,
            e.name AS employee_name, c.name AS company_name
       FROM redemptions r JOIN shifts sh ON sh.id = r.shift_id
       LEFT JOIN employees e ON e.id = r.employee_id LEFT JOIN companies c ON c.id = r.company_id
      WHERE r.station_id = ? AND r.status = 'completed'
        AND NOT EXISTS (SELECT 1 FROM settlement_items si WHERE si.redemption_id = r.id AND si.kind = 'sale' AND si.status = 'included' AND si.active = 1)
      ORDER BY r.completed_at, r.id`,
    stationId,
  ).filter((r) => localDay(sqlDate(r.completed_at)) <= periodEnd);

  // Open reviews: disputes point at the fueling; offline reviews name it in their detail.
  const disputed = new Set(ctx.db.all<{ ref_id: number }>(
    "SELECT ref_id FROM exceptions WHERE kind = 'dispute' AND ref_type = 'redemption' AND status IN ('open','proposed')",
  ).map((x) => x.ref_id));
  const reviewed = new Set(ctx.db.all<{ detail: string | null }>(
    "SELECT detail FROM exceptions WHERE kind IN ('offline_shortfall','offline_restriction') AND status IN ('open','proposed') AND station_id = ?", stationId,
  ).map((x) => { try { return Number(JSON.parse(x.detail ?? '{}').redemptionId) || 0; } catch { return 0; } }));

  const items: Item[] = [];
  for (const r of sales) {
    const prior = refundsOf.get(r.id) ?? [];
    refundsOf.delete(r.id);
    const refunded = prior.reduce((s, v) => s + v.amount, 0);
    if (r.charged_minor - refunded <= 0) continue; // refunded in full: nothing to settle
    const hold: HoldReason | null = disputed.has(r.id) ? 'dispute_open'
      : reviewed.has(r.id) ? 'review_open'
      : r.shift_status === 'open' ? 'shift_open'
      : r.shift_status === 'held' ? 'shift_variance'
      : null;
    const override = !!hold && overrides.includes(r.id);
    const status = hold && !override ? 'held' : 'included';
    const info = { code: r.code, grade: r.grade, offline: r.offline, employee_name: r.employee_name, company_name: r.company_name };
    items.push({ kind: 'sale', redemption_id: r.id, entry_id: null, amount_minor: r.charged_minor, status, hold_reason: hold, override, completed_at: r.completed_at, ...info });
    for (const v of prior) {
      items.push({ kind: 'reversal', redemption_id: r.id, entry_id: v.entry_id, amount_minor: -v.amount, status, hold_reason: hold, override, completed_at: v.created_at, ...info });
    }
  }

  // Refunds on fuelings settled earlier: deducted once, here.
  for (const [redemptionId, list] of refundsOf) {
    if (!settledSale(redemptionId)) continue; // its fueling is still unsettled (later than this period, or not at this station)
    const info = describe(redemptionId);
    for (const v of list) {
      items.push({
        kind: 'reversal', redemption_id: redemptionId, entry_id: v.entry_id, amount_minor: -v.amount, status: 'included', hold_reason: null,
        override: false, code: info.code, grade: info.grade, offline: info.offline, employee_name: info.employee_name, company_name: info.company_name,
        completed_at: v.created_at,
      });
    }
  }
  return items;
}

function totals(items: Item[]) {
  const included = items.filter((i) => i.status === 'included');
  const held = items.filter((i) => i.status === 'held');
  const gross = included.filter((i) => i.kind === 'sale').reduce((s, i) => s + i.amount_minor, 0);
  const reversals = -included.filter((i) => i.kind === 'reversal').reduce((s, i) => s + i.amount_minor, 0);
  return {
    gross_minor: gross, reversals_minor: reversals, net_minor: gross - reversals,
    sales_count: included.filter((i) => i.kind === 'sale').length,
    held_count: held.length, held_minor: held.reduce((s, i) => s + i.amount_minor, 0),
    overrides: included.filter((i) => i.override).length,
  };
}

function checkPeriod(periodEnd: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd) || Number.isNaN(Date.parse(periodEnd))) throw badRequest('bad_date', 'Invalid date');
  if (periodEnd > localDay(new Date())) throw badRequest('future_period', 'A settlement cannot end in the future');
}

function station(ctx: Ctx, id: number) {
  const s = ctx.db.get('SELECT id, name FROM stations WHERE id = ?', id);
  if (!s) throw notFound('Station');
  return s;
}

/** A dry run: what preparing now would include and hold. */
export function preview(ctx: Ctx, actor: Actor, stationId: number, periodEnd: string) {
  requireRole(actor, DISTRIBUTOR);
  checkPeriod(periodEnd);
  const s = station(ctx, stationId);
  const items = computeItems(ctx, stationId, periodEnd);
  return { station_id: s.id, station_name: s.name, period_end: periodEnd, ...totals(items), items: label(items) };
}

const label = (items: Item[]) => items.map((i) => ({ ...i, hold_label: i.hold_reason ? HOLD_LABEL[i.hold_reason] : null }));

/** Treasury prepares a settlement. Overrides include held fuelings on purpose and need a note. */
export function prepare(ctx: Ctx, actor: Actor, input: { stationId: number; periodEnd: string; overrides?: number[]; overrideNote?: string }) {
  requireRole(actor, ['dist_treasury', 'dist_admin']);
  checkPeriod(input.periodEnd);
  station(ctx, input.stationId);
  const overrides = input.overrides ?? [];
  const note = input.overrideNote?.trim() || null;
  if (overrides.length && (!note || note.length < 5)) throw badRequest('override_note', 'Explain why held fuelings are included');
  return ctx.db.tx(() => {
    const open = ctx.db.get("SELECT id FROM station_settlements WHERE station_id = ? AND status = 'prepared'", input.stationId);
    if (open) throw conflict('settlement_open', 'This station already has a settlement waiting for approval');
    const items = computeItems(ctx, input.stationId, input.periodEnd, overrides);
    const unknown = overrides.filter((id) => !items.some((i) => i.redemption_id === id && i.override));
    if (unknown.length) throw badRequest('bad_override', 'Only held fuelings can be included as an override');
    const sum = totals(items);
    if (!sum.sales_count && !sum.reversals_minor) throw conflict('nothing_to_settle', 'Nothing to settle for this station and date');
    const id = ctx.db.run(
      `INSERT INTO station_settlements (station_id, period_end, gross_minor, reversals_minor, net_minor, sales_count, held_count, held_minor, override_note, prepared_by)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      input.stationId, input.periodEnd, sum.gross_minor, sum.reversals_minor, sum.net_minor, sum.sales_count, sum.held_count, sum.held_minor,
      overrides.length ? note : null, actor.userId,
    ).id;
    for (const i of items) {
      ctx.db.run(
        'INSERT INTO settlement_items (settlement_id, kind, redemption_id, entry_id, amount_minor, status, hold_reason, override) VALUES (?,?,?,?,?,?,?,?)',
        id, i.kind, i.redemption_id, i.entry_id, i.amount_minor, i.status, i.hold_reason, i.override ? 1 : 0,
      );
    }
    ctx.db.audit(actor.userId, 'settlement.prepare', 'settlement', id, {
      stationId: input.stationId, periodEnd: input.periodEnd, net: sum.net_minor, sales: sum.sales_count, held: sum.held_count, overrides: overrides.length,
    });
    return getSettlement(ctx, actor, id);
  });
}

/**
 * A second person approves. The holds are checked again: if a dispute or review opened (or closed) on these
 * fuelings since it was prepared, the settlement must be cancelled and prepared again.
 */
export function approve(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, ['dist_approver', 'dist_admin']);
  return ctx.db.tx(() => {
    const s = row(ctx, id);
    if (s.status !== 'prepared') throw conflict('bad_state', `This settlement is ${s.status}`);
    if (s.prepared_by === actor.userId) throw forbidden('Maker-checker: the person who prepared a settlement cannot approve it');
    const stored = ctx.db.all('SELECT kind, redemption_id, entry_id, amount_minor, status, override FROM settlement_items WHERE settlement_id = ? ORDER BY id', id);
    const overrides = stored.filter((i) => i.override).map((i) => i.redemption_id);
    const now = computeItemsIgnoring(ctx, s.station_id, s.period_end, overrides, id);
    const key = (i: any) => `${i.kind}:${i.redemption_id}:${i.entry_id ?? ''}:${i.amount_minor}:${i.status}`;
    if (stored.map(key).join('|') !== now.map(key).join('|')) {
      throw conflict('settlement_changed', 'Something changed since this settlement was prepared (a dispute, a review or a refund). Cancel it and prepare it again.');
    }
    ctx.db.run("UPDATE station_settlements SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?", actor.userId, nowIso(), id);
    ctx.db.audit(actor.userId, 'settlement.approve', 'settlement', id, { net: s.net_minor, overrides: overrides.length });
    return getSettlement(ctx, actor, id);
  });
}

/** computeItems as if this settlement's own items were not yet settled (they are, while it is active). */
function computeItemsIgnoring(ctx: Ctx, stationId: number, periodEnd: string, overrides: number[], settlementId: number) {
  ctx.db.run('UPDATE settlement_items SET active = 0 WHERE settlement_id = ?', settlementId);
  try {
    return computeItems(ctx, stationId, periodEnd, overrides);
  } finally {
    ctx.db.run('UPDATE settlement_items SET active = 1 WHERE settlement_id = ?', settlementId);
  }
}

/** Treasury records the payment to the station (bank transfer or cheque reference). Not the approver. */
export function markPaid(ctx: Ctx, actor: Actor, id: number, reference: string) {
  requireRole(actor, ['dist_treasury', 'dist_admin']);
  const ref = reference.trim();
  if (ref.length < 3) throw badRequest('reference_required', 'Enter the payment reference');
  return ctx.db.tx(() => {
    const s = row(ctx, id);
    if (s.status !== 'approved') throw conflict('bad_state', 'Only an approved settlement can be marked paid');
    if (s.approved_by === actor.userId) throw forbidden('Maker-checker: the approver cannot also record the payment');
    ctx.db.run("UPDATE station_settlements SET status = 'paid', paid_by = ?, paid_at = ?, payment_reference = ? WHERE id = ?", actor.userId, nowIso(), ref, id);
    ctx.db.audit(actor.userId, 'settlement.pay', 'settlement', id, { reference: ref, net: s.net_minor });
    return getSettlement(ctx, actor, id);
  });
}

/** Cancels a settlement not yet paid; its fuelings and refunds can then be settled again. */
export function cancel(ctx: Ctx, actor: Actor, id: number, reason: string) {
  requireRole(actor, DISTRIBUTOR);
  if (reason.trim().length < 3) throw badRequest('reason_required', 'Give a reason');
  return ctx.db.tx(() => {
    const s = row(ctx, id);
    if (s.status === 'paid' || s.status === 'cancelled') throw conflict('bad_state', `This settlement is ${s.status}`);
    ctx.db.run('UPDATE settlement_items SET active = 0 WHERE settlement_id = ?', id);
    ctx.db.run("UPDATE station_settlements SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?, cancel_reason = ? WHERE id = ?", actor.userId, nowIso(), reason.trim(), id);
    ctx.db.audit(actor.userId, 'settlement.cancel', 'settlement', id, { reason: reason.trim() });
    return getSettlement(ctx, actor, id);
  });
}

function row(ctx: Ctx, id: number) {
  const s = ctx.db.get('SELECT * FROM station_settlements WHERE id = ?', id);
  if (!s) throw notFound('Settlement');
  return s;
}

export function getSettlement(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, DISTRIBUTOR);
  const s = ctx.db.get(
    `SELECT ss.*, st.name AS station_name, up.name AS prepared_by_name, ua.name AS approved_by_name, upd.name AS paid_by_name, uc.name AS cancelled_by_name
       FROM station_settlements ss JOIN stations st ON st.id = ss.station_id
       JOIN users up ON up.id = ss.prepared_by LEFT JOIN users ua ON ua.id = ss.approved_by
       LEFT JOIN users upd ON upd.id = ss.paid_by LEFT JOIN users uc ON uc.id = ss.cancelled_by
      WHERE ss.id = ?`, id,
  );
  if (!s) throw notFound('Settlement');
  const items = ctx.db.all(
    `SELECT si.*, r.code, r.completed_at, r.grade, r.offline, e.name AS employee_name, c.name AS company_name
       FROM settlement_items si JOIN redemptions r ON r.id = si.redemption_id
       LEFT JOIN employees e ON e.id = r.employee_id LEFT JOIN companies c ON c.id = r.company_id
      WHERE si.settlement_id = ? ORDER BY si.status DESC, r.completed_at, si.id`, id,
  ).map((i) => ({ ...i, hold_label: i.hold_reason ? HOLD_LABEL[i.hold_reason as HoldReason] : null }));
  return { ...s, items };
}

export function listSettlements(ctx: Ctx, actor: Actor, filter: { stationId?: number } = {}) {
  requireRole(actor, DISTRIBUTOR);
  return ctx.db.all(
    `SELECT ss.*, st.name AS station_name, up.name AS prepared_by_name, ua.name AS approved_by_name, upd.name AS paid_by_name,
            (SELECT COUNT(*) FROM settlement_items si WHERE si.settlement_id = ss.id AND si.override = 1) AS overrides
       FROM station_settlements ss JOIN stations st ON st.id = ss.station_id
       JOIN users up ON up.id = ss.prepared_by LEFT JOIN users ua ON ua.id = ss.approved_by LEFT JOIN users upd ON upd.id = ss.paid_by
      ${filter.stationId ? 'WHERE ss.station_id = ?' : ''} ORDER BY ss.id DESC LIMIT 200`,
    ...(filter.stationId ? [filter.stationId] : []),
  );
}

/** Per station: what is waiting to be settled up to today, what is held, and the last settlement. */
export function overview(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const day = localDay(new Date());
  return ctx.db.all<{ id: number; name: string; status: string }>('SELECT id, name, status FROM stations ORDER BY name').map((st) => {
    const items = computeItems(ctx, st.id, day);
    const sum = totals(items);
    const last = ctx.db.get(
      "SELECT id, period_end, status, net_minor FROM station_settlements WHERE station_id = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1", st.id,
    );
    const waiting = ctx.db.get("SELECT id FROM station_settlements WHERE station_id = ? AND status = 'prepared'", st.id);
    return {
      station_id: st.id, station_name: st.name, station_status: st.status,
      unsettled_minor: sum.net_minor, unsettled_count: sum.sales_count, held_minor: sum.held_minor, held_count: sum.held_count,
      last_settlement: last ?? null, prepared_id: waiting?.id ?? null,
    };
  });
}
