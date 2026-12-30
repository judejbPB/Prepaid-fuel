// In-app notifications: Bandari to drivers, companies and stations; a company to its own drivers.
import { beforeEach, describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx, type Ctx } from '../src/context.js';
import * as admin from '../src/services/admin.js';
import * as notify from '../src/services/notifications.js';
import { setRules } from '../src/restrictions.js';
import { stationMap } from '../src/services/station-map.js';

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }, extra: Partial<Actor> = {}): Actor => ({ ...actorFor(ctx.db, u.id, null, null), ...extra });
  const mk = (name: string, role: any, extra = {}) =>
    as(admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra }));
  const a = admin.createCompany(ctx, null, { name: 'Acme', approvalThreshold: 1 });
  const b = admin.createCompany(ctx, null, { name: 'Beta', approvalThreshold: 1 });
  const s1 = admin.createStation(ctx, null, { name: 'Station 1' });
  const s2 = admin.createStation(ctx, null, { name: 'Station 2' });
  const emp = (company: number, name: string, phone: string) => {
    const e = admin.createEmployee(ctx, null, { companyId: company, name, phone, password: 'password1' });
    return { e, actor: as({ id: e.user_id }) };
  };
  return {
    ctx, a, b, s1, s2,
    dist: mk('Bandari Admin', 'dist_admin'),
    coA: mk('Acme Prep', 'co_preparer', { companyId: a.id }),
    coB: mk('Beta Prep', 'co_approver', { companyId: b.id }),
    mgr1: mk('Manager 1', 'st_manager', { stationId: s1.id }),
    mgr2: mk('Manager 2', 'st_manager', { stationId: s2.id }),
    jean: emp(a.id, 'Jean', '50930000001'),
    marie: emp(a.id, 'Marie', '50930000002'),
    paul: emp(b.id, 'Paul', '50930000003'),
  };
}

let t: ReturnType<typeof setup>;
let ctx: Ctx;
beforeEach(() => { t = setup(); ctx = t.ctx; });
const titles = (actor: Actor) => notify.inbox(ctx, actor).items.map((n: any) => n.title);
const refused = (fn: () => unknown) => { try { fn(); } catch (e: any) { return e.code; } return null; };

describe('notifications', () => {
  it('sends an announcement to the chosen audiences and companies', () => {
    notify.send(ctx, t.dist, { kind: 'announcement', title: 'New card readers', body: 'From Monday', toDrivers: true, toCompanyStaff: true, companyIds: [t.a.id] });
    expect(titles(t.jean.actor)).toEqual(['New card readers']);
    expect(titles(t.coA)).toEqual(['New card readers']);
    expect(titles(t.paul.actor)).toEqual([]);
    expect(titles(t.coB)).toEqual([]);
    expect(titles(t.mgr1)).toEqual([]);
    notify.send(ctx, t.dist, { kind: 'announcement', title: 'Shift change rules', toStations: true, stationIds: [t.s2.id] });
    expect(titles(t.mgr2)).toEqual(['Shift change rules']);
    expect(titles(t.mgr1)).toEqual([]);
    expect(titles(t.dist)).toEqual([]);
  });

  it('runs a promotion only between its dates', () => {
    const later = new Date(Date.now() + 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    notify.send(ctx, t.dist, { kind: 'promotion', title: 'Free car wash', toDrivers: true, startsAt: later });
    expect(titles(t.jean.actor)).toEqual([]);
    const past = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
    notify.send(ctx, t.dist, { kind: 'promotion', title: 'Over', toDrivers: true, startsAt: past(3), endsAt: past(1) });
    expect(titles(t.jean.actor)).toEqual([]);
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'promotion', title: 'Bad', toDrivers: true, startsAt: later, endsAt: past(1) }))).toBe('bad_dates');
  });

  it('closes and reopens a station: drivers told, map marked, the closed notice ends', () => {
    // Marie may only fuel at Station 2, so she does not hear about Station 1.
    setRules(ctx, t.dist, t.marie.e.id, { stationIds: [t.s2.id] } as any);
    notify.send(ctx, t.dist, { kind: 'station_closed', title: 'Station 1 closed: no diesel until Thursday', stationId: t.s1.id, toDrivers: true, toCompanyStaff: true });
    expect(titles(t.jean.actor)).toEqual(['Station 1 closed: no diesel until Thursday']);
    expect(titles(t.marie.actor)).toEqual([]);
    expect(titles(t.coB)).toEqual(['Station 1 closed: no diesel until Thursday']);
    const map = stationMap(ctx, t.dist).stations.find((s: any) => s.id === t.s1.id) as any;
    expect(map).toMatchObject({ closed: true, closed_note: 'Station 1 closed: no diesel until Thursday' });
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'station_closed', title: 'Again', stationId: t.s1.id, toDrivers: true }))).toBe('already_closed');

    notify.send(ctx, t.dist, { kind: 'station_open', title: 'Station 1 is open again', stationId: t.s1.id, toDrivers: true });
    expect(titles(t.jean.actor)).toEqual(['Station 1 is open again']);
    expect((stationMap(ctx, t.dist).stations.find((s: any) => s.id === t.s1.id) as any).closed).toBe(false);
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'station_open', title: 'Open', stationId: t.s1.id, toDrivers: true }))).toBe('not_closed');
  });

  it('lets a company write to its own drivers, all or chosen, and nobody else', () => {
    notify.send(ctx, t.coA, { kind: 'company', title: 'Fuel for the Jacmel trip is loaded' , employeeIds: [t.jean.e.id] });
    notify.send(ctx, t.coA, { kind: 'company', title: 'Keep your receipts' });
    expect(titles(t.jean.actor)).toEqual(['Keep your receipts', 'Fuel for the Jacmel trip is loaded']);
    expect(titles(t.marie.actor)).toEqual(['Keep your receipts']);
    expect(titles(t.paul.actor)).toEqual([]);
    expect(titles(t.coA)).toEqual([]);
    expect(refused(() => notify.send(ctx, t.coA, { kind: 'company', title: 'Hello', employeeIds: [t.paul.e.id] }))).toBe('bad_employees');
    expect(refused(() => notify.send(ctx, t.coA, { kind: 'announcement', title: 'Hello', toDrivers: true }))).toBe('forbidden');
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'company', title: 'Hello' }))).toBe('forbidden');
    expect(refused(() => notify.send(ctx, t.jean.actor, { kind: 'company', title: 'Hello' }))).toBe('forbidden');
    expect(notify.sent(ctx, t.coA)).toHaveLength(2);
    expect(notify.sent(ctx, t.coB)).toHaveLength(0);
  });

  it('counts unread, marks read, and withdraws', () => {
    const n = notify.send(ctx, t.dist, { kind: 'announcement', title: 'One', toDrivers: true });
    notify.send(ctx, t.dist, { kind: 'announcement', title: 'Two', toDrivers: true });
    expect(notify.inbox(ctx, t.jean.actor).unread).toBe(2);
    expect(notify.markRead(ctx, t.jean.actor, n.id).unread).toBe(1);
    expect(notify.markRead(ctx, t.jean.actor, 'all').unread).toBe(0);
    expect(notify.inbox(ctx, t.marie.actor).unread).toBe(2);
    expect(notify.sent(ctx, t.dist).find((x: any) => x.id === n.id).read_count).toBe(1);
    expect(refused(() => notify.withdraw(ctx, t.coA, n.id))).toBe('not_found');
    notify.withdraw(ctx, t.dist, n.id);
    expect(titles(t.marie.actor)).toEqual(['Two']);
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'announcement', title: 'x', toDrivers: true }))).toBe('title_required');
    expect(refused(() => notify.send(ctx, t.dist, { kind: 'announcement', title: 'Nobody' }))).toBe('no_audience');
  });
});
