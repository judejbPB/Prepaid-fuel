// Pilot readiness: for each client company and station, the set-up steps that must be done before it can
// fuel for real, worked out from the live data (nothing to tick by hand, so the list cannot drift).
import { DISTRIBUTOR, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';

export type StepState = 'done' | 'partial' | 'todo';
export interface Step { key: string; state: StepState; n?: number; total?: number }

const yes = (v: unknown): StepState => (v ? 'done' : 'todo');
const ratio = (n: number, total: number): StepState => (total > 0 && n >= total ? 'done' : n > 0 ? 'partial' : 'todo');
const summarize = (steps: Step[]) => ({ steps, done: steps.filter((s) => s.state === 'done').length, total: steps.length });

function companySteps(ctx: Ctx, id: number): Step[] {
  const n = (sql: string, ...p: (number | string)[]) => ctx.db.get<{ n: number }>(sql, ...p)!.n;
  const grades = n('SELECT COUNT(DISTINCT grade) AS n FROM contracts WHERE company_id = ? AND active = 1', id);
  const drivers = n("SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND status = 'active'", id);
  const wallets = n(
    `SELECT COUNT(*) AS n FROM employees e WHERE e.company_id = ? AND e.status = 'active'
       AND EXISTS (SELECT 1 FROM employee_devices d WHERE d.employee_id = e.id AND d.status = 'active')`, id);
  return [
    { key: 'prices', state: ratio(grades, 2), n: grades, total: 2 },
    { key: 'approver', state: yes(n("SELECT COUNT(*) AS n FROM users WHERE company_id = ? AND role = 'co_approver' AND status = 'active'", id)) },
    { key: 'drivers', state: yes(drivers), n: drivers },
    { key: 'wallets', state: ratio(wallets, drivers), n: wallets, total: drivers },
    { key: 'funded', state: yes(n("SELECT COUNT(*) AS n FROM funding_requests WHERE company_id = ? AND status = 'approved'", id)) },
    { key: 'allocated', state: yes(n("SELECT COUNT(*) AS n FROM allocation_batches WHERE company_id = ? AND status = 'posted'", id)) },
    { key: 'first_fueling', state: yes(n(
      "SELECT COUNT(*) AS n FROM redemptions r JOIN employees e ON e.id = r.employee_id WHERE e.company_id = ? AND r.status = 'completed'", id)) },
  ];
}

function stationSteps(ctx: Ctx, s: { id: number; lat: number | null; lng: number | null; hours: string | null }): Step[] {
  const n = (sql: string, ...p: (number | string)[]) => ctx.db.get<{ n: number }>(sql, ...p)!.n;
  const staff = (role: string) => n("SELECT COUNT(*) AS n FROM users WHERE station_id = ? AND role = ? AND status = 'active'", s.id, role);
  const terminal = ctx.db.get<{ device_key_hash: string | null; heartbeat_at: string | null }>(
    "SELECT device_key_hash, heartbeat_at FROM terminals WHERE station_id = ? AND status = 'active'", s.id);
  const recent = terminal?.heartbeat_at
    ? n("SELECT (julianday('now') - julianday(?)) * 24 <= 24 AS n", terminal.heartbeat_at) : 0;
  return [
    { key: 'location', state: yes(s.lat != null && s.lng != null) },
    { key: 'hours', state: yes(s.hours) },
    { key: 'manager', state: yes(staff('st_manager')) },
    { key: 'attendant', state: yes(staff('st_attendant')), n: staff('st_attendant') },
    { key: 'terminal', state: yes(terminal?.device_key_hash) },
    { key: 'terminal_online', state: yes(recent) },
    { key: 'first_shift', state: yes(n('SELECT COUNT(*) AS n FROM shifts WHERE station_id = ?', s.id)) },
    { key: 'first_sale', state: yes(n("SELECT COUNT(*) AS n FROM redemptions WHERE station_id = ? AND status = 'completed'", s.id)) },
  ];
}

/** Every company and station with its set-up steps, least ready first. Distributor staff only. */
export function readiness(ctx: Ctx, actor: Actor) {
  requireRole(actor, DISTRIBUTOR);
  const byProgress = (a: { done: number; total: number; name: string }, b: { done: number; total: number; name: string }) =>
    a.done / a.total - b.done / b.total || a.name.localeCompare(b.name);
  const companies = ctx.db.all<{ id: number; name: string; status: string }>('SELECT id, name, status FROM companies')
    .map((c) => ({ ...c, ...summarize(companySteps(ctx, c.id)) })).sort(byProgress);
  const stations = ctx.db.all<{ id: number; name: string; status: string; lat: number | null; lng: number | null; hours: string | null }>(
    'SELECT id, name, status, lat, lng, hours FROM stations')
    .map((s) => ({ id: s.id, name: s.name, status: s.status, ...summarize(stationSteps(ctx, s)) })).sort(byProgress);
  const ready = (xs: { done: number; total: number }[]) => xs.filter((x) => x.done === x.total).length;
  return {
    companies, stations,
    totals: { companies: companies.length, companiesReady: ready(companies), stations: stations.length, stationsReady: ready(stations) },
  };
}
