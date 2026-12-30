// Fuel corrections: the vehicle could not take all the fuel (tank full, the pump cut off) and the fueling was
// confirmed for more than went in. The attendant enters the gallons that actually went in; the station manager
// authorizes it, either on the terminal with their own login and password (supervisor override) or later from
// the manager view. Approved, the difference goes back to the driver's wallet (and to the fuel's set-aside),
// the shift's recorded totals drop by it, and settlement deducts it from what the station is owed.
import { verifySupervisor, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { toMgal, valueOf } from '../units.js';
import { refundFueling } from './exceptions.js';

/** How long after a fueling a correction can still be asked for. */
export const CORRECTION_HOURS = 24;

function getCorrection(ctx: Ctx, id: number) {
  const row = ctx.db.get(
    `SELECT fc.*, r.code, r.grade, r.pump, r.price_minor, r.currency, r.charged_minor, e.name AS employee_name, c.name AS company_name,
            u.name AS requested_by_name, d.name AS decided_by_name
       FROM fuel_corrections fc JOIN redemptions r ON r.id = fc.redemption_id
       LEFT JOIN employees e ON e.id = r.employee_id LEFT JOIN companies c ON c.id = r.company_id
       LEFT JOIN users u ON u.id = fc.requested_by LEFT JOIN users d ON d.id = fc.decided_by
      WHERE fc.id = ?`, id,
  );
  if (!row) throw notFound('Correction');
  return row;
}

function stationOf(actor: Actor, ctx: Ctx) {
  if (actor.role === 'st_attendant') return ctx.db.get('SELECT station_id FROM terminals WHERE id = ?', actor.terminalId)?.station_id;
  if (actor.role === 'st_manager') return actor.stationId;
  throw forbidden();
}

export function listCorrections(ctx: Ctx, actor: Actor, status?: string) {
  const stationId = stationOf(actor, ctx);
  return ctx.db.all(
    `SELECT id FROM fuel_corrections WHERE station_id = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT 100`,
    stationId, status ?? null, status ?? null,
  ).map((r) => getCorrection(ctx, r.id));
}

/**
 * The attendant asks for a correction: `gallons` is what actually went into the vehicle (0 if nothing did).
 * With `supervisor` (the manager's login and password typed on the terminal) it is approved at once.
 */
export function requestCorrection(
  ctx: Ctx, actor: Actor, redemptionId: number,
  input: { gallons: number; reason: string; supervisor?: { login: string; password: string } | null }, ip?: string,
) {
  if (actor.role !== 'st_attendant') throw forbidden();
  const stationId = stationOf(actor, ctx);
  return ctx.db.tx(() => {
    const red = ctx.db.get('SELECT * FROM redemptions WHERE id = ?', redemptionId);
    if (!red || red.station_id !== stationId) throw notFound('Redemption');
    if (red.status !== 'completed') throw conflict('bad_state', 'Only a completed fueling can be corrected');
    const ageHours = (Date.now() - Date.parse(red.completed_at.replace(' ', 'T') + 'Z')) / 3_600_000;
    if (ageHours > CORRECTION_HOURS) throw conflict('too_late', 'A correction must be asked for within 24 hours of the fueling');
    if (input.reason.trim().length < 3) throw badRequest('reason_required', 'Say what happened (e.g. tank full at 18 gallons)');
    const after = toMgal(input.gallons);
    if (!(after >= 0) || after >= red.dispensed_mgal) throw badRequest('bad_gallons', 'Enter the gallons that actually went in: less than what was recorded');
    if (ctx.db.get("SELECT 1 FROM fuel_corrections WHERE redemption_id = ? AND status IN ('pending','applied')", red.id)) {
      throw conflict('already_corrected', 'This fueling already has a correction');
    }
    // What the gallons that went in cost; the rest is refunded, less anything already refunded on a dispute.
    const keep = after === 0 ? 0 : Math.min(red.charged_minor, valueOf(after, red.price_minor));
    const refunded = ctx.db.get(
      `SELECT COALESCE(SUM(jl.debit), 0) AS m FROM journal_entries je JOIN journal_lines jl ON jl.entry_id = je.id
        WHERE je.kind = 'reversal_approved' AND je.ref_type = 'redemption' AND je.ref_id = ? AND jl.account LIKE 'stn:%:clearing'`, red.id,
    ).m;
    const refund = red.charged_minor - keep - refunded;
    if (refund <= 0) throw conflict('nothing_to_refund', 'Nothing left to give back on this fueling');
    const id = ctx.db.run(
      `INSERT INTO fuel_corrections (redemption_id, station_id, shift_id, mgal_before, mgal_after, refund_minor, reason, requested_by)
       VALUES (?,?,?,?,?,?,?,?)`,
      red.id, stationId, red.shift_id, red.dispensed_mgal, after, refund, input.reason.trim(), actor.userId,
    ).id;
    ctx.db.audit(actor.userId, 'correction.request', 'redemption', red.id, { correction: id, mgalBefore: red.dispensed_mgal, mgalAfter: after, refund });
    if (input.supervisor) {
      const manager = verifySupervisor(ctx.db, input.supervisor, stationId, ip);
      decide(ctx, manager.id, id, true); // authorized on the terminal (audit: correction.approve by the manager)
    }
    return getCorrection(ctx, id);
  });
}

function decide(ctx: Ctx, deciderId: number, id: number, approve: boolean, note?: string) {
  const c = getCorrection(ctx, id);
  if (c.status !== 'pending') throw conflict('bad_state', 'This correction is no longer waiting');
  if (c.requested_by === deciderId) throw forbidden('Maker-checker: the person who asked for a correction cannot approve it');
  let entryId: number | null = null;
  if (approve) {
    entryId = refundFueling(ctx, deciderId, c.redemption_id, c.refund_minor,
      `Correction ${c.code}: ${(c.mgal_after / 1000).toFixed(2)} of ${(c.mgal_before / 1000).toFixed(2)} gal went in`);
  }
  ctx.db.run(
    "UPDATE fuel_corrections SET status = ?, decided_by = ?, decided_at = datetime('now'), decision_note = ?, entry_id = ? WHERE id = ?",
    approve ? 'applied' : 'rejected', deciderId, note?.trim() || null, entryId, id,
  );
  ctx.db.audit(deciderId, approve ? 'correction.approve' : 'correction.reject', 'redemption', c.redemption_id, { correction: id, refund: c.refund_minor, note });
}

/** The station manager approves or rejects from the manager view. */
export function decideCorrection(ctx: Ctx, actor: Actor, id: number, approve: boolean, note?: string) {
  if (actor.role !== 'st_manager') throw forbidden('Only the station manager can authorize a correction');
  return ctx.db.tx(() => {
    const c = getCorrection(ctx, id);
    if (c.station_id !== actor.stationId) throw notFound('Correction');
    if (!approve && !(note ?? '').trim()) throw badRequest('reason_required', 'Say why it is rejected');
    decide(ctx, actor.userId, id, approve, note);
    return getCorrection(ctx, id);
  });
}

/** The attendant withdraws a correction still waiting (e.g. entered on the wrong fueling). */
export function cancelCorrection(ctx: Ctx, actor: Actor, id: number) {
  const c = getCorrection(ctx, id);
  if (c.station_id !== stationOf(actor, ctx)) throw notFound('Correction');
  if (c.status !== 'pending') throw conflict('bad_state', 'This correction is no longer waiting');
  ctx.db.run("UPDATE fuel_corrections SET status = 'cancelled' WHERE id = ?", id);
  ctx.db.audit(actor.userId, 'correction.cancel', 'redemption', c.redemption_id, { correction: id });
  return getCorrection(ctx, id);
}

/** Per fuel, what applied corrections took off a shift's recorded gallons and amounts. */
export function shiftCorrections(ctx: Ctx, shiftId: number) {
  const out: Record<string, { mgal: number; minor: number }> = {};
  for (const r of ctx.db.all(
    `SELECT r.grade, SUM(fc.mgal_before - fc.mgal_after) AS m, SUM(fc.refund_minor) AS a FROM fuel_corrections fc
       JOIN redemptions r ON r.id = fc.redemption_id WHERE fc.shift_id = ? AND fc.status = 'applied' GROUP BY r.grade`, shiftId,
  )) out[r.grade] = { mgal: Number(r.m), minor: Number(r.a) };
  return out;
}

