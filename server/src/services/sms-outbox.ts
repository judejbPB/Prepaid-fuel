// SMS to drivers for a notification ("also send by SMS"). Recipients are fixed when it is sent: active drivers
// it is addressed to, with a usable phone number, who have not turned SMS off in their wallet. A background
// worker sends the queue (every minute, and right after sending); with no provider configured each message is
// only recorded as "logged" (see sms.ts).
import type { Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { forbidden } from '../errors.js';
import { e164, segments } from '../sms.js';

const MAX_CHARS = 320;
const MAX_ATTEMPTS = 3;

export interface Audience {
  sender: 'distributor' | 'company';
  companyName?: string | null;
  companyIds: number[] | null;
  employeeIds: number[] | null;
  stationId: number | null;
}

/** The SMS text: who it is from, the title and the message, cut to two parts at most. */
export function smsText(a: Pick<Audience, 'sender' | 'companyName'>, title: string, body?: string | null) {
  const text = `${a.sender === 'company' ? (a.companyName ?? 'Entreprise') : 'ALFA'}: ${title}${body ? ` - ${body}` : ''}`.replace(/\s+/g, ' ').trim();
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text;
}

/** Active drivers a notice reaches by SMS (the same rules as the in-app inbox), and why others are left out. */
export function recipients(ctx: Ctx, a: Audience) {
  const rows = ctx.db.all(
    `SELECT id, name, phone, station_ids, sms_opt_out FROM employees WHERE status = 'active'
       ${a.companyIds ? `AND company_id IN (${a.companyIds.map(() => '?').join(',')})` : ''}`,
    ...(a.companyIds ?? []),
  ).filter((e) => (!a.employeeIds || a.employeeIds.includes(e.id))
    && (a.stationId == null || !e.station_ids || (JSON.parse(e.station_ids) as number[]).includes(a.stationId)));
  const out: { id: number; phone: string }[] = [];
  let optedOut = 0, noPhone = 0;
  for (const e of rows) {
    const phone = e164(e.phone);
    if (e.sms_opt_out) optedOut++;
    else if (!phone) noPhone++;
    else out.push({ id: e.id, phone });
  }
  return { list: out, optedOut, noPhone };
}

/** How many SMS a notice would send, and whether a provider is really set up. */
export function preview(ctx: Ctx, a: Audience, title: string, body?: string | null) {
  const r = recipients(ctx, a);
  const text = smsText(a, title, body);
  const parts = segments(text);
  return { recipients: r.list.length, opted_out: r.optedOut, no_phone: r.noPhone, parts, messages: r.list.length * parts, text, live: ctx.config.sms.live, provider: ctx.config.sms.name };
}

export function queue(ctx: Ctx, notificationId: number, a: Audience, title: string, body?: string | null) {
  const text = smsText(a, title, body);
  const parts = segments(text);
  const r = recipients(ctx, a);
  for (const e of r.list) {
    ctx.db.run('INSERT INTO sms_outbox (notification_id, employee_id, phone, body, segments) VALUES (?,?,?,?,?)', notificationId, e.id, e.phone, text, parts);
  }
  return r.list.length;
}

/** Stops SMS not sent yet (the notice was withdrawn). */
export const cancelQueued = (ctx: Ctx, notificationId: number) =>
  ctx.db.run("UPDATE sms_outbox SET status = 'cancelled' WHERE notification_id = ? AND status = 'queued'", notificationId);

const flushing = new WeakSet<Ctx>();

/** Sends what is queued (a batch). A failed message is retried on the next runs, up to three attempts. */
export async function flush(ctx: Ctx, limit = 100) {
  if (flushing.has(ctx)) return { sent: 0, failed: 0, logged: 0 };
  flushing.add(ctx);
  const counts = { sent: 0, failed: 0, logged: 0 };
  try {
    const provider = ctx.config.sms;
    // A promotion set to start later goes out by SMS when it starts.
    const rows = ctx.db.all(
      `SELECT o.id, o.phone, o.body, o.attempts FROM sms_outbox o LEFT JOIN notifications n ON n.id = o.notification_id
        WHERE o.status = 'queued' AND (n.id IS NULL OR n.starts_at <= datetime('now')) ORDER BY o.id LIMIT ?`, limit);
    for (const m of rows) {
      if (!provider.live) {
        ctx.db.run("UPDATE sms_outbox SET status = 'logged', provider = ?, sent_at = datetime('now') WHERE id = ?", provider.name, m.id);
        counts.logged++;
        continue;
      }
      ctx.db.run('UPDATE sms_outbox SET attempts = attempts + 1 WHERE id = ?', m.id);
      try {
        const out = await provider.send(m.phone, m.body);
        ctx.db.run("UPDATE sms_outbox SET status = 'sent', provider = ?, provider_id = ?, error = NULL, sent_at = datetime('now') WHERE id = ?", provider.name, out.id, m.id);
        counts.sent++;
      } catch (err) {
        const last = m.attempts + 1 >= MAX_ATTEMPTS;
        ctx.db.run('UPDATE sms_outbox SET status = ?, provider = ?, error = ? WHERE id = ?', last ? 'failed' : 'queued', provider.name, String((err as Error).message ?? err).slice(0, 300), m.id);
        if (last) counts.failed++;
      }
    }
  } finally {
    flushing.delete(ctx);
  }
  return counts;
}

/** Per notification: SMS by status. */
export function countsFor(ctx: Ctx, notificationId: number) {
  const out: Record<string, number> = {};
  for (const r of ctx.db.all('SELECT status, COUNT(*) AS n, SUM(segments) AS parts FROM sms_outbox WHERE notification_id = ? GROUP BY status', notificationId)) out[r.status] = Number(r.n);
  return Object.keys(out).length ? out : null;
}

/** A driver turns SMS alerts on or off for themselves. */
export function setSmsAlerts(ctx: Ctx, actor: Actor, enabled: boolean) {
  if (actor.role !== 'employee') throw forbidden();
  ctx.db.run('UPDATE employees SET sms_opt_out = ? WHERE id = ?', enabled ? 0 : 1, actor.employeeId);
  ctx.db.audit(actor.userId, enabled ? 'sms.opt_in' : 'sms.opt_out', 'employee', actor.employeeId, {});
  return { sms_alerts: enabled };
}
