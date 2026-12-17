import { describe, expect, it } from 'vitest';
import { actorFor, type Actor } from '../src/auth.js';
import { createCtx } from '../src/context.js';
import * as admin from '../src/services/admin.js';
import { parseCsv } from '../src/services/bank.js';
import { readiness } from '../src/services/pilot.js';
import { normalizePhone, previewImport, runImport, temporaryPassword } from '../src/services/roster-import.js';
import { login } from '../src/auth.js';

function setup() {
  const ctx = createCtx(':memory:');
  const as = (u: { id: number }): Actor => actorFor(ctx.db, u.id, null, null);
  const mk = (name: string, role: any, extra = {}) =>
    admin.createUser(ctx, null, { name, login: name.toLowerCase().replace(/\W/g, '') + '@t', password: 'password1', role, ...extra });
  const company = admin.createCompany(ctx, null, { name: 'Acme' });
  const other = admin.createCompany(ctx, null, { name: 'Other' });
  const preparer = as(mk('Prep', 'co_preparer', { companyId: company.id }));
  const approver = as(mk('Appr', 'co_approver', { companyId: company.id }));
  const otherPrep = as(mk('Other Prep', 'co_preparer', { companyId: other.id }));
  const distAdmin = as(mk('Admin', 'dist_admin'));
  const treasury = as(mk('Treasury', 'dist_treasury'));
  return { ctx, company, other, preparer, approver, otherPrep, distAdmin, treasury };
}

// French Excel export: semicolons, a title line, accented headers, first and last name in separate columns.
const FRENCH = [
  'Liste des chauffeurs;;;;',
  'Prénom;Nom;Téléphone;Service;Plaque',
  'Jean;Pierre;3712-3456;Logistique;aa 12345',
  'Marie;Joseph;+509 3800 0002;Ventes;',
  ';;3800 0003;Ventes;',
  'Paul;Louis;12;Ventes;',
  'Rose;Michel;38000002;Ventes;',
  'Luc;Etienne;3800 0005;Ventes;##',
].join('\n');

describe('roster import', () => {
  it('normalizes Haiti phone numbers', () => {
    expect(normalizePhone('3712-3456')).toBe('50937123456');
    expect(normalizePhone('+509 3712 3456')).toBe('50937123456');
    expect(normalizePhone('00509 37123456')).toBe('50937123456');
    expect(normalizePhone('12')).toBeNull();
    expect(temporaryPassword()).toMatch(/^[a-km-np-z2-9]{10}$/);
  });

  it('previews every row without saving anything', () => {
    const { ctx, company, approver } = setup();
    const p = previewImport(ctx, approver, company.id, parseCsv(FRENCH));
    expect(p.counts).toEqual({ new: 2, skip: 0, error: 4 });
    const by = (line: number) => p.rows.find((r) => r.line === line)!;
    expect(by(3)).toMatchObject({ name: 'Jean Pierre', phone: '50937123456', dept: 'Logistique', plate: 'AA 12345', outcome: 'new' });
    expect(by(5).problems).toEqual(['no_name']);
    expect(by(6).problems).toEqual(['bad_phone']);
    expect(by(7).problems).toEqual(['duplicate_in_file']);
    expect(by(8).problems).toEqual(['bad_plate']);
    expect(ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM employees')!.n).toBe(0);
  });

  it('creates the valid rows with temporary passwords that sign in, and skips drivers already on the roster', async () => {
    const { ctx, company, approver } = setup();
    const r = runImport(ctx, approver, company.id, parseCsv(FRENCH));
    expect(r.created.map((c) => c.name)).toEqual(['Jean Pierre', 'Marie Joseph']);
    expect(ctx.db.get('SELECT vehicle_plate FROM employees WHERE phone = ?', '50937123456')).toEqual({ vehicle_plate: 'AA 12345' });
    const res = login(ctx.db, { login: r.created[0].phone, password: r.created[0].password, deviceId: 'phone-1' });
    expect('token' in res && res.token).toBeTruthy();
    expect(ctx.db.get('SELECT action FROM audit_log WHERE action = ?', 'roster.import')).toBeTruthy();
    // The same file again: both are already on the roster, nothing new.
    const again = previewImport(ctx, approver, company.id, parseCsv(FRENCH));
    expect(again.counts.new).toBe(0);
    expect(again.rows.filter((x) => x.outcome === 'skip').map((x) => x.problems)).toEqual([['already_on_roster'], ['already_on_roster']]);
  });

  it('flags a phone that already has a wallet with another company', () => {
    const { ctx, company, other, approver } = setup();
    admin.createEmployee(ctx, null, { companyId: other.id, name: 'Taken', phone: '50937123456', password: 'password1' });
    const p = previewImport(ctx, approver, company.id, parseCsv('Name,Phone\nJean,37123456\n'));
    expect(p.rows[0]).toMatchObject({ outcome: 'error', problems: ['phone_other_wallet'] });
  });

  it('leaves plates to approvers, and keeps companies to their own roster', () => {
    const { ctx, company, preparer, otherPrep, treasury } = setup();
    const r = runImport(ctx, preparer, company.id, parseCsv('Name,Phone,Plate\nJean,37123456,AA 1\n'));
    expect(r.rows[0].problems).toEqual(['plate_needs_approver']);
    expect(r.created[0].plate).toBeNull();
    expect(() => previewImport(ctx, otherPrep, company.id, parseCsv('Name,Phone\nA B,37000000\n'))).toThrow(/Other company/);
    expect(() => previewImport(ctx, treasury, company.id, parseCsv('Name,Phone\nA B,37000000\n'))).toThrow(/Requires role/);
    expect(() => previewImport(ctx, preparer, company.id, parseCsv('Who,What\nA,B\n'))).toThrow(/header row/);
  });
});

describe('pilot readiness', () => {
  it('works out each step from the data, least ready first, for distributor staff only', () => {
    const { ctx, company, approver, treasury, preparer } = setup();
    admin.setContractPrice(ctx, null, { companyId: company.id, grade: 'diesel', priceMinor: 50000 });
    runImport(ctx, approver, company.id, parseCsv('Name,Phone\nJean P,37123456\n'));
    const station = admin.createStation(ctx, null, { name: 'Station 1' });
    admin.createUser(ctx, null, { name: 'Mgr', login: 'mgr@t', password: 'password1', role: 'st_manager', stationId: station.id });
    const r = readiness(ctx, treasury);
    const acme = r.companies.find((c) => c.name === 'Acme')!;
    const state = Object.fromEntries(acme.steps.map((s) => [s.key, s.state]));
    expect(state).toMatchObject({ prices: 'partial', approver: 'done', drivers: 'done', wallets: 'todo', funded: 'todo', first_fueling: 'todo' });
    expect(r.companies[0].name).toBe('Other'); // nothing set up: listed first
    const st = Object.fromEntries(r.stations[0].steps.map((s) => [s.key, s.state]));
    expect(st).toMatchObject({ location: 'todo', manager: 'done', attendant: 'todo', terminal: 'todo', first_sale: 'todo' });
    expect(r.totals).toMatchObject({ companies: 2, companiesReady: 0, stations: 1, stationsReady: 0 });
    expect(() => readiness(ctx, preparer)).toThrow(/Requires role/);
  });
});
