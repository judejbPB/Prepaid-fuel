// Fuel set-asides ("earmarks"): when a company allocates for one fuel (e.g. 20 gallons of diesel), the money goes
// into the driver's wallet like any allocation, and that amount is set aside for that fuel. A fueling of one fuel
// can use the driver's general balance and that fuel's set-aside, never what is set aside for another fuel.
// The money itself stays in the double-entry ledger (the wallet account); this table only limits how it is spent,
// like the driver restrictions. Set-asides never add up to more than the wallet balance (clamp below).
import type { Ctx } from './context.js';
import { conflict } from './errors.js';
import { acct } from './ledger.js';
import { GRADES } from './units.js';

export type Earmarks = Record<string, number>;

export function earmarksOf(ctx: Ctx, employeeId: number): Earmarks {
  const out: Earmarks = {};
  for (const r of ctx.db.all<{ grade: string; remaining_minor: number }>(
    'SELECT grade, remaining_minor FROM fuel_earmarks WHERE employee_id = ? AND remaining_minor > 0', employeeId,
  )) out[r.grade] = r.remaining_minor;
  return out;
}

/** What a fueling of `grade` may use: the balance less what is set aside for the other fuels. */
export function spendableFor(earmarks: Earmarks, available: number, grade: string) {
  const others = Object.entries(earmarks).reduce((s, [g, v]) => (g === grade ? s : s + v), 0);
  return Math.max(0, available - Math.min(available, others));
}

/** Per fuel, what the driver can spend on it now (for the wallet, the company roster and the offline pack). */
export function spendableByGrade(ctx: Ctx, employeeId: number, available: number) {
  const e = earmarksOf(ctx, employeeId);
  return Object.fromEntries(GRADES.map((g) => [g, spendableFor(e, available, g)])) as Record<string, number>;
}

export function addEarmark(ctx: Ctx, employeeId: number, grade: string, minor: number) {
  ctx.db.run(
    `INSERT INTO fuel_earmarks (employee_id, grade, remaining_minor) VALUES (?,?,?)
     ON CONFLICT (employee_id, grade) DO UPDATE SET remaining_minor = remaining_minor + excluded.remaining_minor`,
    employeeId, grade, minor,
  );
}

/** Uses up to `minor` of the fuel's set-aside; returns what was used. */
export function consumeEarmark(ctx: Ctx, employeeId: number, grade: string, minor: number) {
  const have = earmarksOf(ctx, employeeId)[grade] ?? 0;
  const used = Math.min(have, Math.max(0, minor));
  if (used > 0) ctx.db.run('UPDATE fuel_earmarks SET remaining_minor = remaining_minor - ? WHERE employee_id = ? AND grade = ?', used, employeeId, grade);
  return used;
}

/** Refuses a fueling that would spend money set aside for another fuel (checked before the ledger moves). */
export function checkEarmarks(ctx: Ctx, employeeId: number, grade: string, amountMinor: number) {
  const available = ctx.ledger.spendable(acct.available(employeeId));
  const e = earmarksOf(ctx, employeeId);
  if (amountMinor <= available && amountMinor > spendableFor(e, available, grade)) {
    throw conflict('earmarked', 'Part of this balance is set aside for another fuel by the company');
  }
}

/** After money leaves the wallet another way (returned to the company, expired), set-asides shrink to fit it. */
export function clampEarmarks(ctx: Ctx, employeeId: number) {
  const available = ctx.ledger.balance(acct.available(employeeId));
  let excess = Object.values(earmarksOf(ctx, employeeId)).reduce((s, v) => s + v, 0) - available;
  if (excess <= 0) return;
  for (const [g, v] of Object.entries(earmarksOf(ctx, employeeId)).sort((a, b) => a[1] - b[1])) {
    const cut = Math.min(v, excess);
    ctx.db.run('UPDATE fuel_earmarks SET remaining_minor = remaining_minor - ? WHERE employee_id = ? AND grade = ?', cut, employeeId, g);
    excess -= cut;
    if (excess <= 0) break;
  }
}
