// Notifications shown in the apps (in-app inbox; no SMS or push, which would cost money per message).
//   Bandari (distributor) -> drivers, company staff and/or station staff, for all or chosen companies/stations:
//     announcements, promotions (with an end date), and a station closed / back open. Closing a station marks
//     it out of service on the map; reopening clears that and ends the earlier "closed" notice.
//   A client company -> its own drivers (all, or chosen ones).
// Who receives a notice is worked out when the inbox is read, so a driver added later sees what is still current.
import { COMPANY, DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { nowIso } from '../units.js';
import * as sms from './sms-outbox.js';

export const KINDS = ['announcement', 'promotion', 'station_closed', 'station_open', 'company'] as const;
export type Kind = (typeof KINDS)[number];

export interface SendInput {
  kind: Kind;
  title: string;
  body?: string;
  stationId?: number | null;
  toDrivers?: boolean;
  toCompanyStaff?: boolean;
  toStations?: boolean;
  companyIds?: number[] | null;
  stationIds?: number[] | null;
  employeeIds?: number[] | null;
  startsAt?: string | null;
  endsAt?: string | null;
  /** Also send it to the drivers by SMS. */
  sms?: boolean;
}

const list = (v: string | null): number[] | null => (v ? JSON.parse(v) : null);
const inList = (ids: number[] | null, id: number | null | undefined) => !ids || (id != null && ids.includes(id));
const plus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);

function row(ctx: Ctx, id: number) {
  const n = ctx.db.get(
    `SELECT n.*, s.name AS station_name, c.name AS company_name, u.name AS created_by_name,
            (SELECT COUNT(*) FROM notification_reads nr WHERE nr.notification_id = n.id) AS read_count
       FROM notifications n LEFT JOIN stations s ON s.id = n.station_id LEFT JOIN companies c ON c.id = n.company_id
       LEFT JOIN users u ON u.id = n.created_by WHERE n.id = ?`, id,
  );
  if (!n) throw notFound('Notification');
  return { ...shape(n), sms: sms.countsFor(ctx, id) };
}

const shape = (n: any) => ({
  ...n, to_drivers: !!n.to_drivers, to_company_staff: !!n.to_company_staff, to_stations: !!n.to_stations,
  company_ids: list(n.company_ids), station_ids: list(n.station_ids), employee_ids: list(n.employee_ids),
});

const companyName = (ctx: Ctx, id: number | null) => (id ? ctx.db.get('SELECT name FROM companies WHERE id = ?', id)?.name ?? null : null);

/** Before sending: how many drivers the SMS would reach and how many messages that is. */
export function previewSms(ctx: Ctx, actor: Actor, input: Pick<SendInput, 'kind' | 'title' | 'body' | 'stationId' | 'companyIds' | 'employeeIds'>) {
  const fromDistributor = DISTRIBUTOR.includes(actor.role);
  if (!fromDistributor && !COMPANY.includes(actor.role)) throw forbidden();
  const station = input.kind === 'station_closed' || input.kind === 'station_open';
  return sms.preview(ctx, fromDistributor
    ? { sender: 'distributor', companyIds: input.companyIds?.length ? input.companyIds : null, employeeIds: null, stationId: station ? input.stationId ?? null : null }
    : { sender: 'company', companyName: companyName(ctx, actor.companyId), companyIds: [actor.companyId!], employeeIds: input.employeeIds?.length ? input.employeeIds : null, stationId: null },
  input.title.trim() || '…', input.body?.trim() || null);
}

export function send(ctx: Ctx, actor: Actor, input: SendInput) {
  const fromDistributor = DISTRIBUTOR.includes(actor.role);
  if (!fromDistributor && !COMPANY.includes(actor.role)) throw forbidden();
  if (!KINDS.includes(input.kind)) throw badRequest('bad_kind', 'Unknown kind of notification');
  if (fromDistributor === (input.kind === 'company')) throw forbidden('This kind of notification cannot be sent from this account');
  const title = input.title.trim();
  const body = (input.body ?? '').trim();
  if (title.length < 3) throw badRequest('title_required', 'Give the notification a title');
  const now = nowIso();
  const startsAt = input.startsAt ?? now;
  let endsAt = input.endsAt ?? null;
  if (endsAt && endsAt <= startsAt) throw badRequest('bad_dates', 'The end must be after the start');

  let toDrivers = !!input.toDrivers, toStaff = !!input.toCompanyStaff, toStations = !!input.toStations;
  let companyIds = input.companyIds?.length ? [...new Set(input.companyIds)] : null;
  let stationIds = input.stationIds?.length ? [...new Set(input.stationIds)] : null;
  let employeeIds: number[] | null = null;
  let stationId: number | null = null;
  let companyId: number | null = null;

  if (input.kind === 'company') {
    // A company writes to its own drivers only.
    companyId = actor.companyId;
    toDrivers = true; toStaff = false; toStations = false; companyIds = [companyId!]; stationIds = null;
    if (input.employeeIds?.length) {
      employeeIds = [...new Set(input.employeeIds)];
      const mine = ctx.db.all(`SELECT id FROM employees WHERE company_id = ? AND id IN (${employeeIds.map(() => '?').join(',')})`, companyId, ...employeeIds);
      if (mine.length !== employeeIds.length) throw badRequest('bad_employees', 'Choose drivers of your own company');
    }
  } else {
    if (!toDrivers && !toStaff && !toStations) throw badRequest('no_audience', 'Choose who receives it');
    if (companyIds) {
      const known = ctx.db.all(`SELECT id FROM companies WHERE id IN (${companyIds.map(() => '?').join(',')})`, ...companyIds);
      if (known.length !== companyIds.length) throw badRequest('bad_companies', 'Unknown company');
    }
    if (input.kind === 'station_closed' || input.kind === 'station_open') {
      stationId = input.stationId ?? null;
      const station = stationId ? ctx.db.get('SELECT * FROM stations WHERE id = ?', stationId) : null;
      if (!station) throw badRequest('station_required', 'Choose the station');
      if (input.kind === 'station_closed' && station.service_status === 'closed') throw conflict('already_closed', 'This station is already marked closed');
      if (input.kind === 'station_open' && station.service_status !== 'closed') throw conflict('not_closed', 'This station is not marked closed');
      // A reopening notice fades after two days unless an end is given.
      if (input.kind === 'station_open' && !endsAt) endsAt = plus(2);
    }
  }

  return ctx.db.tx(() => {
    const id = ctx.db.run(
      `INSERT INTO notifications (sender, company_id, kind, title, body, station_id, to_drivers, to_company_staff, to_stations,
                                  company_ids, station_ids, employee_ids, starts_at, ends_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      fromDistributor ? 'distributor' : 'company', companyId, input.kind, title, body || null, stationId,
      toDrivers ? 1 : 0, toStaff ? 1 : 0, toStations ? 1 : 0,
      companyIds ? JSON.stringify(companyIds) : null, stationIds ? JSON.stringify(stationIds) : null,
      employeeIds ? JSON.stringify(employeeIds) : null, startsAt, endsAt, actor.userId,
    ).id;
    if (input.kind === 'station_closed') {
      ctx.db.run("UPDATE stations SET service_status = 'closed', service_note = ?, service_since = datetime('now') WHERE id = ?", title, stationId);
    }
    if (input.kind === 'station_open') {
      ctx.db.run("UPDATE stations SET service_status = 'open', service_note = NULL, service_since = datetime('now') WHERE id = ?", stationId);
      // The earlier "closed" notice is no longer current.
      ctx.db.run(
        `UPDATE notifications SET ends_at = datetime('now') WHERE kind = 'station_closed' AND station_id = ? AND status = 'active'
            AND (ends_at IS NULL OR ends_at > datetime('now'))`, stationId,
      );
    }
    let smsCount: number | null = null;
    if (input.sms) {
      if (!toDrivers) throw badRequest('sms_drivers_only', 'SMS goes to drivers: choose drivers to send it by SMS');
      smsCount = sms.queue(ctx, id, { sender: fromDistributor ? 'distributor' : 'company', companyName: companyName(ctx, companyId), companyIds, employeeIds, stationId }, title, body);
    }
    ctx.db.audit(actor.userId, 'notification.send', 'notification', id, { kind: input.kind, stationId, companyIds, employeeIds: employeeIds?.length ?? null, sms: smsCount });
    return row(ctx, id);
  });
}

export function withdraw(ctx: Ctx, actor: Actor, id: number) {
  const n = row(ctx, id);
  if (DISTRIBUTOR.includes(actor.role) ? n.sender !== 'distributor' : !(COMPANY.includes(actor.role) && n.company_id === actor.companyId)) throw notFound('Notification');
  if (n.status !== 'active') throw conflict('bad_state', 'Already withdrawn');
  ctx.db.run("UPDATE notifications SET status = 'withdrawn', withdrawn_at = datetime('now') WHERE id = ?", id);
  sms.cancelQueued(ctx, id);
  ctx.db.audit(actor.userId, 'notification.withdraw', 'notification', id, {});
  return row(ctx, id);
}

/** What this account sent (the distributor's notices, or the company's own). */
export function sent(ctx: Ctx, actor: Actor) {
  if (DISTRIBUTOR.includes(actor.role)) {
    return ctx.db.all("SELECT id FROM notifications WHERE sender = 'distributor' ORDER BY id DESC LIMIT 100").map((r) => row(ctx, r.id));
  }
  requireRole(actor, COMPANY);
  return ctx.db.all("SELECT id FROM notifications WHERE sender = 'company' AND company_id = ? ORDER BY id DESC LIMIT 100", actor.companyId).map((r) => row(ctx, r.id));
}

/** The current notices for this person, newest first, with whether they have read each. */
export function inbox(ctx: Ctx, actor: Actor) {
  let who: (n: any) => boolean;
  if (actor.role === 'employee') {
    const emp = ctx.db.get('SELECT company_id, station_ids FROM employees WHERE id = ?', actor.employeeId);
    const allowed: number[] | null = emp?.station_ids ? JSON.parse(emp.station_ids) : null;
    who = (n) => n.to_drivers && inList(n.company_ids, emp?.company_id) && inList(n.employee_ids, actor.employeeId)
      // A driver limited to some stations hears only about those.
      && (n.station_id == null || inList(allowed, n.station_id));
  } else if (COMPANY.includes(actor.role)) {
    who = (n) => n.sender === 'distributor' && n.to_company_staff && inList(n.company_ids, actor.companyId);
  } else if (actor.role === 'st_manager' || actor.role === 'st_attendant') {
    const stationId = actor.stationId;
    who = (n) => n.sender === 'distributor' && n.to_stations && inList(n.station_ids, stationId);
  } else {
    return { items: [], unread: 0 };
  }
  const items = ctx.db.all(
    `SELECT n.*, s.name AS station_name, c.name AS company_name,
            (SELECT nr.read_at FROM notification_reads nr WHERE nr.notification_id = n.id AND nr.user_id = ?) AS read_at
       FROM notifications n LEFT JOIN stations s ON s.id = n.station_id LEFT JOIN companies c ON c.id = n.company_id
      WHERE n.status = 'active' AND n.starts_at <= datetime('now') AND (n.ends_at IS NULL OR n.ends_at > datetime('now'))
        AND n.created_at >= datetime('now', '-60 days')
      ORDER BY n.id DESC LIMIT 200`, actor.userId,
  ).map(shape).filter(who).slice(0, 30)
    .map(({ company_ids, station_ids, employee_ids, to_drivers, to_company_staff, to_stations, created_by, ...n }) => n);
  return { items, unread: items.filter((n) => !n.read_at).length };
}

export function markRead(ctx: Ctx, actor: Actor, id: number | 'all') {
  const ids = id === 'all' ? inbox(ctx, actor).items.filter((n) => !n.read_at).map((n) => n.id) : [id];
  if (id !== 'all' && !inbox(ctx, actor).items.some((n) => n.id === id)) throw notFound('Notification');
  for (const n of ids) ctx.db.run('INSERT OR IGNORE INTO notification_reads (notification_id, user_id) VALUES (?, ?)', n, actor.userId);
  return inbox(ctx, actor);
}
