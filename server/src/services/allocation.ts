import { COMPANY, DISTRIBUTOR, requireCompany, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { acct, type Line } from '../ledger.js';
import { addEarmark } from '../earmarks.js';
import { GRADES, nowIso, toMgal, toMinor, valueOf } from '../units.js';

/**
 * One employee's allocation: an amount in currency (e.g. 5000.00 HTG) for any fuel, or for one fuel (`grade`)
 * either as an amount or as gallons. Gallons are valued at the company's contract price for that fuel when the
 * batch is prepared; that money is set aside for that fuel in the driver's wallet.
 */
export interface BatchLineInput {
  employeeId: number;
  amount?: number | null;
  grade?: string | null;
  gallons?: number | null;
}

/** HTG value and gallons of one line (gallons need a fuel and its contract price). */
function lineValue(ctx: Ctx, companyId: number, line: BatchLineInput) {
  const grade = line.grade ?? null;
  if (grade && !GRADES.includes(grade as any)) throw badRequest('bad_grade', 'Only diesel, premium diesel and gasoline are sold');
  if (line.gallons != null) {
    if (!grade) throw badRequest('gallons_need_fuel', 'Choose the fuel for an allocation in gallons');
    const contract = ctx.db.get('SELECT price_minor FROM contracts WHERE company_id = ? AND grade = ? AND active = 1', companyId, grade);
    if (!contract) throw conflict('no_contract', `No ${grade} price for this company yet`);
    const mgal = toMgal(line.gallons);
    if (mgal <= 0) throw badRequest('bad_amount', 'Amounts must be positive');
    return { amount: valueOf(mgal, contract.price_minor), grade, mgal };
  }
  return { amount: toMinor(line.amount ?? 0), grade, mgal: null };
}

export function getBatch(ctx: Ctx, id: number) {
  const b = ctx.db.get(
    `SELECT b.*, up.name AS prepared_by_name, ua.name AS approved_by_name
       FROM allocation_batches b
       LEFT JOIN users up ON up.id = b.prepared_by
       LEFT JOIN users ua ON ua.id = b.approved_by
      WHERE b.id = ?`,
    id,
  );
  if (!b) throw notFound('Allocation batch');
  const lines = ctx.db.all(
    `SELECT al.*, e.name AS employee_name, e.dept, e.phone
       FROM allocation_lines al JOIN employees e ON e.id = al.employee_id
      WHERE al.batch_id = ? ORDER BY al.id`,
    id,
  );
  const readyMinor = lines.filter((l) => l.status !== 'held').reduce((s, l) => s + l.amount_minor, 0);
  return { ...b, lines, ready_minor: readyMinor, held_count: lines.filter((l) => l.status === 'held').length };
}

export function listBatches(ctx: Ctx, actor: Actor, companyId: number) {
  requireCompany(actor, companyId);
  return ctx.db
    .all('SELECT id FROM allocation_batches WHERE company_id = ? ORDER BY id DESC', companyId)
    .map((r) => getBatch(ctx, r.id));
}

/** Phones shared by more than one active employee are held for review (possible ghost or duplicate record). */
function duplicatePhones(ctx: Ctx, companyId: number): Set<string> {
  const rows = ctx.db.all(
    `SELECT phone FROM employees WHERE company_id = ? AND status != 'inactive' GROUP BY phone HAVING COUNT(*) > 1`,
    companyId,
  );
  return new Set(rows.map((r) => r.phone));
}

export function createBatch(
  ctx: Ctx,
  actor: Actor | null,
  input: { companyId: number; title: string; lines: BatchLineInput[]; recurringId?: number },
) {
  if (actor) {
    requireRole(actor, COMPANY);
    requireCompany(actor, input.companyId);
  }
  if (input.lines.length === 0) throw badRequest('empty_batch', 'Add at least one employee');
  const dupes = duplicatePhones(ctx, input.companyId);
  return ctx.db.tx(() => {
    const id = ctx.db.run(
      'INSERT INTO allocation_batches (company_id, title, prepared_by, recurring_id) VALUES (?,?,?,?)',
      input.companyId, input.title, actor?.userId ?? null, input.recurringId ?? null,
    ).id;
    const seen = new Set<number>();
    for (const line of input.lines) {
      const { amount, grade, mgal } = lineValue(ctx, input.companyId, line);
      if (amount <= 0) throw badRequest('bad_amount', 'Amounts must be positive');
      const emp = ctx.db.get('SELECT * FROM employees WHERE id = ?', line.employeeId);
      if (!emp || emp.company_id !== input.companyId) throw badRequest('bad_employee', `Employee ${line.employeeId} not in company`);
      if (emp.status !== 'active') throw conflict('employee_inactive', `${emp.name} is ${emp.status}`);
      if (seen.has(line.employeeId)) throw badRequest('duplicate_line', `${emp.name} appears twice in the batch`);
      seen.add(line.employeeId);
      const held = dupes.has(emp.phone);
      ctx.db.run(
        'INSERT INTO allocation_lines (batch_id, employee_id, amount_minor, grade, mgal, status, hold_reason) VALUES (?,?,?,?,?,?,?)',
        id, line.employeeId, amount, grade, mgal, held ? 'held' : 'ready', held ? 'Duplicate phone number' : null,
      );
    }
    ctx.db.audit(actor?.userId ?? null, 'batch.create', 'batch', id, { title: input.title, lines: input.lines.length });
    return getBatch(ctx, id);
  });
}

function postBatch(ctx: Ctx, batchId: number, actorId: number | null) {
  // Lines in gallons are valued at the price on the day they post, so a price change between preparing and
  // posting still gives the driver the gallons the company chose.
  for (const l of ctx.db.all("SELECT id, grade, mgal FROM allocation_lines WHERE batch_id = ? AND status = 'ready' AND mgal IS NOT NULL", batchId)) {
    const k = ctx.db.get('SELECT price_minor FROM contracts WHERE company_id = (SELECT company_id FROM allocation_batches WHERE id = ?) AND grade = ? AND active = 1', batchId, l.grade);
    if (k) ctx.db.run('UPDATE allocation_lines SET amount_minor = ? WHERE id = ?', valueOf(l.mgal, k.price_minor), l.id);
  }
  const batch = getBatch(ctx, batchId);
  const company = ctx.db.get('SELECT * FROM companies WHERE id = ?', batch.company_id);
  if (company.status !== 'active') throw conflict('frozen', 'Company is frozen');
  const ready = batch.lines.filter((l: any) => l.status === 'ready');
  if (ready.length === 0) throw conflict('nothing_ready', 'No lines are ready to post');

  // Pick lots FIFO for the whole batch, then split them across employees in order.
  const lines: Line[] = [];
  const total = ready.reduce((s: number, l: any) => s + l.amount_minor, 0);
  const picks = ctx.ledger.pickFifo(acct.unallocated(batch.company_id), total);
  let pi = 0;
  let left = picks[0].amount;
  for (const l of ready) {
    let need = l.amount_minor;
    while (need > 0) {
      const take = Math.min(need, left);
      const { lotId, currency } = picks[pi];
      lines.push({ account: acct.unallocated(batch.company_id), unit: currency, lotId, debit: take });
      lines.push({ account: acct.available(l.employee_id), unit: currency, lotId, credit: take });
      need -= take;
      left -= take;
      if (left === 0 && pi < picks.length - 1) left = picks[++pi].amount;
    }
  }
  const entryId = ctx.ledger.post({
    kind: 'employee_allocation',
    refType: 'batch',
    refId: batchId,
    companyId: batch.company_id,
    memo: batch.title,
    createdBy: actorId,
    lines,
  });
  for (const l of ready) if (l.grade) addEarmark(ctx, l.employee_id, l.grade, l.amount_minor);
  ctx.db.run("UPDATE allocation_lines SET status = 'posted' WHERE batch_id = ? AND status = 'ready'", batchId);
  ctx.db.run(
    "UPDATE allocation_batches SET status = 'posted', entry_id = ?, posted_at = ? WHERE id = ?",
    entryId, nowIso(), batchId,
  );
}

/** Preparer submits. Small batches post immediately; large ones wait for a different approver. */
export function submitBatch(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, COMPANY);
  return ctx.db.tx(() => {
    const b = getBatch(ctx, id);
    requireCompany(actor, b.company_id);
    if (b.status !== 'draft') throw conflict('bad_state', `Batch is ${b.status}`);
    const company = ctx.db.get('SELECT * FROM companies WHERE id = ?', b.company_id);
    if (b.ready_minor > company.approval_threshold_minor) {
      ctx.db.run("UPDATE allocation_batches SET status = 'pending_approval' WHERE id = ?", id);
      ctx.db.audit(actor.userId, 'batch.submit', 'batch', id, { needsApproval: true });
    } else {
      postBatch(ctx, id, actor.userId);
      ctx.db.audit(actor.userId, 'batch.post', 'batch', id, { needsApproval: false });
    }
    return getBatch(ctx, id);
  });
}

export function approveBatch(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, ['co_approver']);
  return ctx.db.tx(() => {
    const b = getBatch(ctx, id);
    requireCompany(actor, b.company_id);
    if (b.status !== 'pending_approval') throw conflict('bad_state', `Batch is ${b.status}`);
    if (b.prepared_by === actor.userId) throw forbidden('Maker-checker: the preparer cannot approve their own batch');
    ctx.db.run('UPDATE allocation_batches SET approved_by = ? WHERE id = ?', actor.userId, id);
    postBatch(ctx, id, actor.userId);
    ctx.db.audit(actor.userId, 'batch.approve', 'batch', id);
    return getBatch(ctx, id);
  });
}

export function rejectBatch(ctx: Ctx, actor: Actor, id: number) {
  requireRole(actor, COMPANY);
  return ctx.db.tx(() => {
    const b = getBatch(ctx, id);
    requireCompany(actor, b.company_id);
    if (b.status === 'posted' || b.status === 'rejected') throw conflict('bad_state', `Batch is ${b.status}`);
    ctx.db.run("UPDATE allocation_batches SET status = 'rejected', approved_by = ? WHERE id = ?", actor.userId, id);
    ctx.db.audit(actor.userId, 'batch.reject', 'batch', id);
    return getBatch(ctx, id);
  });
}

/** An approver who verified a held record releases it into the batch. */
export function releaseHeldLine(ctx: Ctx, actor: Actor, lineId: number) {
  requireRole(actor, ['co_approver']);
  return ctx.db.tx(() => {
    const line = ctx.db.get('SELECT * FROM allocation_lines WHERE id = ?', lineId);
    if (!line) throw notFound('Allocation line');
    const b = getBatch(ctx, line.batch_id);
    requireCompany(actor, b.company_id);
    if (line.status !== 'held') throw conflict('bad_state', 'Line is not held');
    if (b.status === 'posted' || b.status === 'rejected') throw conflict('bad_state', `Batch is ${b.status}`);
    ctx.db.run("UPDATE allocation_lines SET status = 'ready', hold_reason = NULL WHERE id = ?", lineId);
    ctx.db.audit(actor.userId, 'batch.release_hold', 'allocation_line', lineId);
    return getBatch(ctx, line.batch_id);
  });
}

// ---------------------------------------------------------------------------
// Recurring monthly benefits

export function makeRecurring(ctx: Ctx, actor: Actor, batchId: number, dayOfMonth: number) {
  requireRole(actor, ['co_approver']);
  const b = getBatch(ctx, batchId);
  requireCompany(actor, b.company_id);
  if (b.status !== 'posted') throw conflict('bad_state', 'Only a posted (approved) batch can become recurring');
  if (dayOfMonth < 1 || dayOfMonth > 28) throw badRequest('bad_day', 'Day of month must be 1–28');
  const template = b.lines
    .filter((l: any) => l.status === 'posted')
    // A line in gallons repeats in gallons (valued at each run's price); others repeat the amount.
    .map((l: any) => (l.mgal != null
      ? { employeeId: l.employee_id, grade: l.grade, gallons: l.mgal / 1000 }
      : { employeeId: l.employee_id, amount: l.amount_minor / 100, grade: l.grade ?? null }));
  const period = new Date().toISOString().slice(0, 7);
  const id = ctx.db.run(
    `INSERT INTO recurring_allocations (company_id, title, template_json, day_of_month, last_period, source_batch_id)
     VALUES (?,?,?,?,?,?)`,
    b.company_id, b.title, JSON.stringify(template), dayOfMonth, period, batchId,
  ).id;
  ctx.db.audit(actor.userId, 'recurring.create', 'recurring', id, { batchId, dayOfMonth });
  return ctx.db.get('SELECT * FROM recurring_allocations WHERE id = ?', id);
}

export function listRecurring(ctx: Ctx, actor: Actor, companyId: number) {
  requireCompany(actor, companyId);
  return ctx.db.all('SELECT * FROM recurring_allocations WHERE company_id = ? ORDER BY id DESC', companyId);
}

export function setRecurringStatus(ctx: Ctx, actor: Actor, id: number, status: 'active' | 'paused' | 'cancelled') {
  requireRole(actor, ['co_approver']);
  const r = ctx.db.get('SELECT * FROM recurring_allocations WHERE id = ?', id);
  if (!r) throw notFound('Recurring allocation');
  requireCompany(actor, r.company_id);
  ctx.db.run(
    'UPDATE recurring_allocations SET status = ?, pause_reason = ? WHERE id = ?',
    status, status === 'paused' ? `Paused by ${actor.name}` : null, id,
  );
  ctx.db.audit(actor.userId, `recurring.${status}`, 'recurring', id);
  return ctx.db.get('SELECT * FROM recurring_allocations WHERE id = ?', id);
}

/**
 * Runs due recurring benefits. A run that the funded balance can't cover pauses the schedule
 * instead of posting a partial batch.
 */
export function runRecurring(ctx: Ctx, actor: Actor | null, now = new Date()) {
  if (actor) requireRole(actor, [...DISTRIBUTOR, 'co_approver']);
  const period = now.toISOString().slice(0, 7);
  const day = now.getUTCDate();
  const results: { id: number; outcome: string; batchId?: number }[] = [];
  const due = ctx.db.all(
    "SELECT * FROM recurring_allocations WHERE status = 'active' AND (last_period IS NULL OR last_period < ?) AND day_of_month <= ?",
    period, day,
  );
  for (const r of due) {
    if (actor?.role === 'co_approver' && actor.companyId !== r.company_id) continue;
    const template: BatchLineInput[] = JSON.parse(r.template_json);
    const unallocated = ctx.ledger.spendable(acct.unallocated(r.company_id));
    let need = 0;
    try { need = template.reduce((sum, l) => sum + lineValue(ctx, r.company_id, l).amount, 0); } catch { need = Infinity; }
    if (unallocated < need) {
      ctx.db.run(
        "UPDATE recurring_allocations SET status = 'paused', pause_reason = ? WHERE id = ?",
        `Funded balance too low for ${period} run`, r.id,
      );
      ctx.db.audit(null, 'recurring.auto_pause', 'recurring', r.id, { period, need, unallocated });
      results.push({ id: r.id, outcome: 'paused_low_balance' });
      continue;
    }
    try {
      const batchId = ctx.db.tx(() => {
        const active = template.filter(
          (l) => ctx.db.get("SELECT 1 FROM employees WHERE id = ? AND status = 'active'", l.employeeId),
        );
        const batch = createBatch(ctx, null, {
          companyId: r.company_id, title: `${r.title} · ${period}`, lines: active, recurringId: r.id,
        });
        postBatch(ctx, batch.id, null);
        ctx.db.run('UPDATE recurring_allocations SET last_period = ? WHERE id = ?', period, r.id);
        return batch.id;
      });
      results.push({ id: r.id, outcome: 'posted', batchId });
    } catch (err: any) {
      ctx.db.run("UPDATE recurring_allocations SET status = 'paused', pause_reason = ? WHERE id = ?", err.message, r.id);
      results.push({ id: r.id, outcome: `paused: ${err.message}` });
    }
  }
  return results;
}
