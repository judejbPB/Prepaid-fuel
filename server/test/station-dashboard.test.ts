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
    expect(today.trend).toHaveLength(24);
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
});
