// Fuel price changes, set by Bandari for its client companies. Fuel prices in Haiti move with the market, so
// Bandari changes the price per gallon of one fuel for every company at once (or for chosen companies), either
// to a new price or by a fixed amount (which keeps each company's negotiated difference). A second distributor
// person approves; the change applies at once or at a chosen time (e.g. the official change at 06:00).
//
// Rolled out to everyone: contract prices change (the next fueling, allocation in gallons and offline pack use
// them); drivers' phones and station terminals pick them up at their next sync, and a phone approval signed at
// the old price is refused with "connect once and try again"; every app shows a notice of upcoming and recent
// changes. Fuelings already approved keep the price they were approved at.
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { GRADES, nowIso } from '../units.js';
import { setContractPrice } from './admin.js';

export type PriceMode = 'set' | 'shift';
export interface PriceChangeInput {
  grade: string;
  mode: PriceMode;
  /** 'set': the new price per gallon; 'shift': the change per gallon (negative to lower). Minor units. */
  valueMinor: number;
  /** Companies to change; null for every company with a price for this fuel. */
  companyIds: number[] | null;
  /** When it applies (UTC "YYYY-MM-DD HH:MM:SS"); null for as soon as it is approved. */
  effectiveAt: string | null;
  note: string;
}

const parse = (row: any) => row && { ...row, company_ids: row.company_ids ? JSON.parse(row.company_ids) : null, preview: row.preview_json ? JSON.parse(row.preview_json) : [] };

function getChange(ctx: Ctx, id: number) {
  const row = ctx.db.get(
    `SELECT pc.*, u.name AS created_by_name, a.name AS approved_by_name FROM price_changes pc
       LEFT JOIN users u ON u.id = pc.created_by LEFT JOIN users a ON a.id = pc.approved_by WHERE pc.id = ?`, id,
  );
  if (!row) throw notFound('Price change');
  return parse(row);
}

/** The companies a change touches, with their price now and after it. */
function preview(ctx: Ctx, input: Pick<PriceChangeInput, 'grade' | 'mode' | 'valueMinor' | 'companyIds'>) {
  const rows = ctx.db.all<{ company_id: number; name: string; price_minor: number; currency: string }>(
    `SELECT k.company_id, c.name, k.price_minor, k.currency FROM contracts k JOIN companies c ON c.id = k.company_id
      WHERE k.grade = ? AND k.active = 1 ORDER BY c.name`, input.grade,
  ).filter((r) => !input.companyIds || input.companyIds.includes(r.company_id));
  return rows.map((r) => ({
    company_id: r.company_id, name: r.name, currency: r.currency, before_minor: r.price_minor,
    after_minor: input.mode === 'set' ? input.valueMinor : r.price_minor + input.valueMinor,
  }));
}

export function proposeChange(ctx: Ctx, actor: Actor, input: PriceChangeInput) {
  requireRole(actor, ['dist_admin']);
  if (!GRADES.includes(input.grade as any)) throw badRequest('bad_grade', 'Only diesel, premium diesel and gasoline are sold');
  if (!Number.isInteger(input.valueMinor) || input.valueMinor === 0 || (input.mode === 'set' && input.valueMinor <= 0)) {
    throw badRequest('bad_price', 'Price must be positive');
  }
  if (input.note.trim().length < 3) throw badRequest('note_required', 'Say why the price changes (e.g. the official price from 6:00)');
  if (input.effectiveAt && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(input.effectiveAt)) throw badRequest('bad_time', 'Unreadable date and time');
  const companies = input.companyIds?.length ? [...new Set(input.companyIds)] : null;
  const rows = preview(ctx, { ...input, companyIds: companies });
  if (!rows.length) throw badRequest('no_companies', 'No company has a price for this fuel yet');
  if (rows.some((r) => r.after_minor <= 0)) throw badRequest('bad_price', 'Price must be positive');
  const id = ctx.db.run(
    `INSERT INTO price_changes (grade, mode, value_minor, company_ids, effective_at, note, preview_json, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    input.grade, input.mode, input.valueMinor, companies ? JSON.stringify(companies) : null, input.effectiveAt,
    input.note.trim(), JSON.stringify(rows), actor.userId,
  ).id;
  ctx.db.audit(actor.userId, 'price.propose', 'price_change', id, { ...input, companies: rows.length });
  return getChange(ctx, id);
}

/** Puts a change into the contract prices (as a distributor action, audited per company). */
function apply(ctx: Ctx, change: any, actorId: number | null) {
  const rows = preview(ctx, { grade: change.grade, mode: change.mode, valueMinor: change.value_minor, companyIds: change.company_ids });
  for (const r of rows) {
    if (r.after_minor <= 0) continue;
    setContractPrice(ctx, null, { companyId: r.company_id, grade: change.grade, priceMinor: r.after_minor, currency: r.currency });
  }
  ctx.db.run("UPDATE price_changes SET status = 'applied', applied_at = ?, preview_json = ? WHERE id = ?", nowIso(), JSON.stringify(rows), change.id);
  ctx.db.audit(actorId, 'price.apply', 'price_change', change.id, { grade: change.grade, companies: rows.length });
}

export function decideChange(ctx: Ctx, actor: Actor, id: number, approve: boolean, note?: string) {
  requireRole(actor, ['dist_admin', 'dist_approver']);
  return ctx.db.tx(() => {
    const c = getChange(ctx, id);
    if (c.status !== 'pending') throw conflict('bad_state', 'This change is no longer waiting for approval');
    if (c.created_by === actor.userId) throw forbidden('Maker-checker: the person who proposed a change cannot approve it');
    ctx.db.run(
      "UPDATE price_changes SET status = ?, approved_by = ?, decided_at = datetime('now'), decision_note = ? WHERE id = ?",
      approve ? 'scheduled' : 'rejected', actor.userId, note?.trim() || null, id,
    );
    ctx.db.audit(actor.userId, approve ? 'price.approve' : 'price.reject', 'price_change', id, { note });
    if (approve && (!c.effective_at || c.effective_at <= nowIso())) apply(ctx, getChange(ctx, id), actor.userId);
    return getChange(ctx, id);
  });
}

/** The proposer withdraws a change, or any distributor admin cancels a scheduled one before it applies. */
export function cancelChange(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, ['dist_admin']);
  const c = getChange(ctx, id);
  if (c.status !== 'pending' && c.status !== 'scheduled') throw conflict('bad_state', 'Only a change not yet applied can be cancelled');
  ctx.db.run("UPDATE price_changes SET status = 'cancelled' WHERE id = ?", id);
  ctx.db.audit(actor.userId, 'price.cancel', 'price_change', id);
  return getChange(ctx, id);
}

/** Applies approved changes whose time has come. Cheap when none are due; run before requests and hourly. */
export function applyDue(ctx: Ctx, now = nowIso()) {
  const due = ctx.db.all("SELECT id FROM price_changes WHERE status = 'scheduled' AND effective_at <= ? ORDER BY effective_at, id", now);
  for (const d of due) ctx.db.tx(() => apply(ctx, getChange(ctx, d.id), null));
  return due.length;
}

/** Distributor page: every company's current prices and the changes, newest first. */
export function overview(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const companies = ctx.db.all('SELECT id, name, status FROM companies ORDER BY name').map((c) => ({
    ...c,
    prices: Object.fromEntries(ctx.db.all('SELECT grade, price_minor, currency, created_at FROM contracts WHERE company_id = ? AND active = 1', c.id).map((k) => [k.grade, k])),
  }));
  const changes = ctx.db.all('SELECT id FROM price_changes ORDER BY id DESC LIMIT 100').map((r) => getChange(ctx, r.id));
  return { companies, changes, previewOf: null };
}

export function previewChange(ctx: Ctx, actor: Actor, input: Pick<PriceChangeInput, 'grade' | 'mode' | 'valueMinor' | 'companyIds'>) {
  requireRole(actor, ['dist_admin']);
  return preview(ctx, input);
}

/**
 * What each person should know: approved changes coming up and those applied in the last 7 days. Drivers and
 * company staff see their own company's prices before and after; stations and the distributor see each change.
 */
export function notices(ctx: Ctx, actor: Actor) {
  const rows = ctx.db.all(
    `SELECT id FROM price_changes WHERE (status = 'scheduled') OR (status = 'applied' AND applied_at >= datetime('now', '-7 days'))
      ORDER BY COALESCE(applied_at, effective_at) DESC LIMIT 10`,
  ).map((r) => getChange(ctx, r.id));
  const companyId = actor.role === 'employee'
    ? ctx.db.get('SELECT company_id FROM employees WHERE id = ?', actor.employeeId)?.company_id
    : actor.companyId ?? null;
  return rows.flatMap((c) => {
    const base = { id: c.id, grade: c.grade, status: c.status, effective_at: c.applied_at ?? c.effective_at, mode: c.mode, value_minor: c.value_minor, note: c.note };
    if (companyId) {
      const mine = c.preview.find((p: any) => p.company_id === companyId);
      return mine ? [{ ...base, before_minor: mine.before_minor, after_minor: mine.after_minor, currency: mine.currency }] : [];
    }
    return [base];
  });
}

/** Latest time a price changed (station terminals refresh their offline pack when it is newer than theirs). */
export const lastAppliedAt = (ctx: Ctx) =>
  ctx.db.get<{ at: string | null }>("SELECT MAX(applied_at) AS at FROM price_changes WHERE status = 'applied'")!.at;
