// Terminal alerts: a station terminal that stops checking in during an open shift. Bandari (console) and that
// station's manager are alerted; when the terminal checks in again the alert closes by itself ("back online").
// Drivers are not told automatically: a quiet terminal usually means the internet is down while the station
// keeps selling offline. Bandari decides, and can send the "station closed" notice in one click.
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';

/** Minutes without contact, during an open shift, before an alert opens. */
export const ALERT_MINUTES = 30;
/** How long a "back online" alert stays visible. */
const RESOLVED_SHOWN_HOURS = 6;

const sqlNow = (now: number) => new Date(now).toISOString().replace('T', ' ').slice(0, 19);
const lastRun = new WeakMap<Ctx, number>();

/** Opens alerts for terminals gone quiet mid-shift and closes those that checked in again. At most once a minute unless forced. */
export function checkTerminals(ctx: Ctx, now = Date.now(), force = false) {
  if (!force && now - (lastRun.get(ctx) ?? 0) < 60_000) return;
  lastRun.set(ctx, now);
  const cutoff = sqlNow(now - ALERT_MINUTES * 60_000);
  ctx.db.tx(() => {
    // Back online: contact after the alert opened (or the shift ended, so nobody is waiting on it).
    ctx.db.run(
      `UPDATE terminal_alerts SET resolved_at = ?, resolution = CASE
          WHEN (SELECT heartbeat_at FROM terminals t WHERE t.id = terminal_alerts.terminal_id) > last_contact_at THEN 'back_online' ELSE 'shift_closed' END
        WHERE resolved_at IS NULL AND (
          (SELECT heartbeat_at FROM terminals t WHERE t.id = terminal_alerts.terminal_id) > last_contact_at
          OR NOT EXISTS (SELECT 1 FROM shifts sh WHERE sh.terminal_id = terminal_alerts.terminal_id AND sh.status = 'open'))`,
      sqlNow(now),
    );
    // Gone quiet during an open shift, on an active terminal of an active station, with no alert open yet.
    for (const t of ctx.db.all(
      `SELECT t.id, t.station_id, t.heartbeat_at, sh.id AS shift_id FROM terminals t
         JOIN stations s ON s.id = t.station_id
         JOIN shifts sh ON sh.terminal_id = t.id AND sh.status = 'open'
        WHERE t.status = 'active' AND s.status = 'active' AND t.heartbeat_at IS NOT NULL AND t.heartbeat_at <= ?
          AND NOT EXISTS (SELECT 1 FROM terminal_alerts a WHERE a.terminal_id = t.id AND a.resolved_at IS NULL)`, cutoff,
    )) {
      const id = ctx.db.run(
        'INSERT INTO terminal_alerts (terminal_id, station_id, shift_id, last_contact_at, opened_at) VALUES (?,?,?,?,?)',
        t.id, t.station_id, t.shift_id, t.heartbeat_at, sqlNow(now),
      ).id;
      ctx.db.audit(null, 'terminal.silent', 'terminal', t.id, { alert: id, lastContact: t.heartbeat_at });
    }
  });
}

/** Open alerts and those closed in the last hours: all stations for the distributor, their own for a station manager. */
export function listAlerts(ctx: Ctx, actor: Actor, now = Date.now()) {
  let stationId: number | null = null;
  if (actor.role === 'st_manager') stationId = actor.stationId;
  else requireRole(actor, DISTRIBUTOR);
  checkTerminals(ctx, now);
  return ctx.db.all(
    `SELECT a.*, t.label AS terminal_label, s.name AS station_name, s.service_status, u.name AS attendant_name
       FROM terminal_alerts a JOIN terminals t ON t.id = a.terminal_id JOIN stations s ON s.id = a.station_id
       LEFT JOIN shifts sh ON sh.id = a.shift_id LEFT JOIN users u ON u.id = sh.attendant_id
      WHERE (? IS NULL OR a.station_id = ?) AND (a.resolved_at IS NULL OR (a.resolved_at >= ? AND a.resolution = 'back_online'))
      ORDER BY a.resolved_at IS NOT NULL, a.id DESC LIMIT 50`,
    stationId, stationId, sqlNow(now - RESOLVED_SHOWN_HOURS * 3_600_000),
  ).map((a) => ({
    ...a,
    minutes_silent: Math.floor((now - Date.parse(a.last_contact_at.replace(' ', 'T') + 'Z')) / 60_000),
  }));
}

