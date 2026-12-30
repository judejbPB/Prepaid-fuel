// Terminal alerts: a terminal silent during an open shift alerts Bandari and that station's manager, and the
// alert closes by itself when the terminal checks in again.
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import * as admin from '../src/services/admin.js';
import * as red from '../src/services/redemption.js';
import { checkTerminals, listAlerts } from '../src/services/terminal-alerts.js';

const MIN = 60_000;
const sql = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const s1 = admin.createStation(ctx, null, { name: 'Station 1' });
  const s2 = admin.createStation(ctx, null, { name: 'Station 2' });
  const t1 = admin.createTerminal(ctx, null, { stationId: s1.id, label: 'T-1' });
  const t2 = admin.createTerminal(ctx, null, { stationId: s2.id, label: 'T-2' });
  const att1 = as(mk('Att 1', 'st_attendant', { stationId: s1.id }), { terminalId: t1.id });
  const att2 = as(mk('Att 2', 'st_attendant', { stationId: s2.id }), { terminalId: t2.id });
  return {
    ctx, t1, t2, att1, att2,
    dist: as(mk('Dist', 'dist_approver')),
    mgr1: as(mk('Mgr 1', 'st_manager', { stationId: s1.id })),
    mgr2: as(mk('Mgr 2', 'st_manager', { stationId: s2.id })),
  };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
const now = Date.now();
const contact = (terminalId: number, msAgo: number) => ctx.db.run('UPDATE terminals SET heartbeat_at = ? WHERE id = ?', sql(now - msAgo), terminalId);
beforeEach(() => { t = setup(); ctx = t.ctx; });

describe('terminal alerts', () => {
  it('alerts after 30 minutes of silence during an open shift, to the distributor and that station only', () => {
    red.openShift(ctx, t.att1);
    contact(t.t1.id, 20 * MIN);
    checkTerminals(ctx, now, true);
    expect(listAlerts(ctx, t.dist, now)).toEqual([]);
    contact(t.t1.id, 35 * MIN);
    checkTerminals(ctx, now, true);
    const [a] = listAlerts(ctx, t.dist, now);
    expect(a).toMatchObject({ station_name: 'Station 1', terminal_label: 'T-1', attendant_name: 'Att 1', resolved_at: null, minutes_silent: 35 });
    expect(listAlerts(ctx, t.mgr1, now)).toHaveLength(1);
    expect(listAlerts(ctx, t.mgr2, now)).toEqual([]);
    expect(() => listAlerts(ctx, t.att1, now)).toThrow();
    // Still one alert however long it stays quiet.
    checkTerminals(ctx, now + 10 * MIN, true);
    expect(ctx.db.get('SELECT COUNT(*) AS n FROM terminal_alerts').n).toBe(1);
  });

  it('closes the alert as back online when the terminal checks in again', () => {
    red.openShift(ctx, t.att1);
    contact(t.t1.id, 40 * MIN);
    checkTerminals(ctx, now, true);
    contact(t.t1.id, 0);
    checkTerminals(ctx, now + MIN, true);
    const [a] = listAlerts(ctx, t.dist, now + MIN);
    expect(a).toMatchObject({ resolution: 'back_online' });
    expect(a.resolved_at).not.toBeNull();
    // Shown for a few hours, then gone.
    // (Hours later the shift is still open and the terminal quiet again, so a new alert opens.)
    expect(listAlerts(ctx, t.dist, now + 7 * 60 * MIN).filter((x: any) => x.resolution === 'back_online')).toEqual([]);
  });

  it('does not alert for a terminal off outside a shift, and drops the alert quietly when the shift closes', () => {
    contact(t.t2.id, 5 * 60 * MIN);
    checkTerminals(ctx, now, true);
    expect(listAlerts(ctx, t.dist, now)).toEqual([]);
    red.openShift(ctx, t.att2);
    checkTerminals(ctx, now, true);
    expect(listAlerts(ctx, t.dist, now)).toHaveLength(1);
    red.closeShift(ctx, t.att2, { pumpTotals: {}, posTotals: {} });
    checkTerminals(ctx, now + MIN, true);
    expect(listAlerts(ctx, t.dist, now + MIN)).toEqual([]);
  });
});
