// Dashboard charts and drill-downs: sales summary (by fuel, station, company, trend), the station manager's
// figures, shift detail and filtered fuelings, and who may see what.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createCtx } from '../src/context.js';
import { DEMO_PASSWORD, seedDemo } from '../src/demo.js';
import { localDay } from '../src/restrictions.js';

const ctx = createCtx(':memory:');
const app = buildApp(ctx);
const call = async (url: string, token: string) => {
  const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, json: res.json() };
};
const signIn = async (login: string) =>
  (await app.inject({ method: 'POST', url: '/api/auth/login', payload: { login, password: DEMO_PASSWORD } })).json().token as string;
let admin: string, manager1: string, manager2: string, company: string;
const station1 = () => ctx.db.get("SELECT id FROM stations WHERE name = 'Station 1'").id as number;

beforeAll(async () => {
  seedDemo(ctx);
  [admin, manager1, manager2, company] = await Promise.all(['admin@bousol', 'manager1@bousol', 'manager2@bousol', 'prep@companya'].map(signIn));
});

describe('dashboard charts and drill-downs', () => {
  it('sums sales by fuel, station and company, with a trend that keeps empty days', async () => {
    const { json } = await call('/api/sales/summary?days=7', admin);
    expect(json.trend).toHaveLength(7);
    expect(json.trend.at(-1).key).toBe(localDay(new Date()));
    const sum = (list: any[]) => list.reduce((s, x) => s + x.minor, 0);
    expect(json.minor).toBeGreaterThan(0);
    for (const k of ['by_grade', 'by_station', 'by_company', 'trend']) expect(sum(json[k])).toBe(json.minor);
    expect(json.by_station[0].name).toBe('Station 1');
    const today = (await call('/api/sales/summary?days=1', admin)).json;
    expect(today).toMatchObject({ by: 'hour', from: localDay(new Date()) });
    expect(today.trend.length).toBe(Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Port-au-Prince', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 1);
  });

  it('shows a station manager only their own station, and companies nothing', async () => {
    const mine = (await call('/api/sales/summary?days=30&stationId=999', manager1)).json;
    expect(mine.by_station).toEqual([]);
    expect(mine.minor).toBe((await call(`/api/sales/summary?days=30&stationId=${station1()}`, admin)).json.minor);
    expect((await call('/api/sales/summary?days=30', manager2)).json.minor).toBe(0);
    expect((await call('/api/sales/summary', company)).status).toBe(403);
  });

  it("gives the manager today's figures and what waits on them", async () => {
    const o = (await call(`/api/stations/${station1()}/overview`, manager1)).json;
    expect(o.today.count).toBeGreaterThan(0);
    expect(o.today.by_grade.reduce((s: number, g: any) => s + g.minor, 0)).toBe(o.today.minor);
    expect(o.attention).toEqual(expect.objectContaining({ shifts: expect.any(Number), corrections: 0, terminals: 0 }));
  });

  it('opens a shift with its totals and fuelings, filters fuelings, and hides other stations', async () => {
    const fuelings = (await call(`/api/stations/${station1()}/fuelings?day=${localDay(new Date())}`, manager1)).json;
    expect(fuelings.length).toBeGreaterThan(0);
    const grade = fuelings[0].grade;
    const byGrade = (await call(`/api/stations/${station1()}/fuelings?grade=${grade}`, manager1)).json;
    expect(byGrade.every((r: any) => r.grade === grade)).toBe(true);
    const shift = (await call(`/api/shifts/${fuelings[0].shift_id}`, manager1)).json;
    expect(shift.redemptions.map((r: any) => r.id)).toContain(fuelings[0].id);
    expect(shift.digital.gallons[grade]).toBeGreaterThan(0);
    expect((await call(`/api/shifts/${fuelings[0].shift_id}`, manager2)).status).toBe(404);
    expect((await call(`/api/stations/${station1()}/fuelings`, manager2)).status).toBe(403);
  });

  it('compares with the period just before, cut at the same time of day', async () => {
    // Move one of today's Station 1 fuelings to yesterday, an hour earlier than now: it counts for "yesterday until now".
    const r = ctx.db.get("SELECT r.id, r.charged_minor FROM redemptions r JOIN stations s ON s.id = r.station_id WHERE s.name = 'Station 1' AND r.status = 'completed' ORDER BY r.id LIMIT 1");
    const before = (await call('/api/sales/summary?days=1', admin)).json;
    const at = new Date(Date.now() - 25 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);
    ctx.db.run('UPDATE redemptions SET completed_at = ?, created_at = ? WHERE id = ?', at, at, r.id);
    const after = (await call('/api/sales/summary?days=1', admin)).json;
    expect(after.minor).toBe(before.minor - r.charged_minor);
    expect(after.prev_minor).toBe(before.prev_minor + r.charged_minor);
    expect(after.trend.reduce((s: number, p: any) => s + p.prev_minor, 0)).toBe(after.prev_minor);
    expect(after.by_station.find((x: any) => x.name === 'Station 1').prev_minor).toBe(r.charged_minor);
    // A week counts both days as current.
    expect((await call('/api/sales/summary?days=7', admin)).json.minor).toBe(before.minor);
  });

  it('lists every station with its prorated target, and only Bandari admins set targets', async () => {
    const id = station1();
    expect((await call('/api/sales/summary?days=7', manager1)).status).toBe(200);
    const denied = await app.inject({ method: 'POST', url: '/api/stations/targets', headers: { authorization: `Bearer ${manager1}` }, payload: { targets: [{ stationId: id, gallons: 3000 }] } });
    expect(denied.statusCode).toBe(403);
    const ok = await app.inject({ method: 'POST', url: '/api/stations/targets', headers: { authorization: `Bearer ${admin}` }, payload: { targets: [{ stationId: id, gallons: 3043.75 }] } });
    expect(ok.statusCode).toBe(200);
    const s = (await call('/api/sales/summary?days=30', admin)).json;
    expect(s.by_station.length).toBe(ctx.db.get('SELECT COUNT(*) AS n FROM stations').n);
    expect(s.by_station.find((x: any) => x.id === id)).toMatchObject({ monthly_target_mgal: 3_043_750, target_mgal: 3_000_000 });
    expect(s.by_station.find((x: any) => x.id !== id).target_mgal).toBeNull();
    expect((await call(`/api/stations/${id}/overview`, manager1)).json.month).toMatchObject({ target_mgal: 3_043_750 });
  });

  it('drills down: a fuel, a company or a station narrows every chart', async () => {
    const all = (await call('/api/sales/summary?days=7', admin)).json;
    const g = all.by_grade[0];
    const byFuel = (await call(`/api/sales/summary?days=7&grade=${g.grade}`, admin)).json;
    expect(byFuel.minor).toBe(g.minor);
    expect(byFuel.by_grade.map((x: any) => x.grade)).toEqual([g.grade]);
    expect(byFuel.filters.grade).toBe(g.grade);
    const c = all.by_company[0];
    const byCompany = (await call(`/api/sales/summary?days=7&companyId=${c.id}&grade=${g.grade}`, admin)).json;
    expect(byCompany.by_company.map((x: any) => x.id)).toEqual([c.id]);
    expect(byCompany.minor).toBeLessThanOrEqual(c.minor);
  });
});

