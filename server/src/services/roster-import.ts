// Bulk roster import: a company uploads its drivers from Excel or CSV instead of adding them one by one.
// First a preview (nothing saved) that checks every row; then the import creates the valid new rows in one
// transaction and returns each driver's temporary password once, for the company to hand over.
import { randomInt } from 'node:crypto';
import { COMPANY, requireCompany, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, notFound } from '../errors.js';
import { normalizePlate } from '../restrictions.js';
import { createEmployee } from './admin.js';

export const MAX_ROWS = 2000;

/** Why a row cannot be imported (`error`) or is left out (`skip`); the screens translate the codes. */
export type Problem =
  | 'no_name' | 'bad_phone' | 'duplicate_in_file' | 'phone_other_wallet' | 'bad_plate' // errors
  | 'already_on_roster' // skip
  | 'plate_needs_approver'; // warning: the row is imported without its plate

export interface RosterRow {
  line: number;
  name: string;
  phone: string;
  dept: string | null;
  plate: string | null;
  outcome: 'new' | 'skip' | 'error';
  problems: Problem[];
}

// Header names as companies write them, in English and French (compared without accents or case).
const COLUMNS: Record<string, string[]> = {
  name: ['name', 'full name', 'employee', 'driver', 'nom', 'nom complet', 'employe', 'chauffeur', 'nom et prenom', 'nom prenom'],
  first: ['first name', 'firstname', 'given name', 'prenom', 'prenoms'],
  last: ['last name', 'lastname', 'surname', 'family name', 'nom de famille'],
  phone: ['phone', 'phone number', 'mobile', 'cell', 'telephone', 'tel', 'numero', 'numero de telephone', 'portable', 'cellulaire', 'whatsapp'],
  dept: ['dept', 'department', 'team', 'service', 'departement', 'equipe', 'direction'],
  plate: ['plate', 'vehicle plate', 'licence plate', 'license plate', 'plaque', 'plaque vehicule', 'immatriculation', 'no plaque', 'numero de plaque'],
};
const norm = (h: string) => h.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[’`]/g, "'").replace(/[°º.:#()_-]/g, ' ').replace(/\s+/g, ' ').trim();

/** Finds the header row (within the first 10) and which column holds what. */
function columns(rows: string[][]) {
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = rows[i].map(norm);
    const find = (key: string) => cells.findIndex((c) => COLUMNS[key].includes(c));
    const cols = { name: find('name'), first: find('first'), last: find('last'), phone: find('phone'), dept: find('dept'), plate: find('plate') };
    // "Prénom" next to "Nom": Nom is the surname.
    if (cols.first >= 0 && cols.last < 0 && cols.name >= 0) { cols.last = cols.name; cols.name = -1; }
    if (cols.phone >= 0 && (cols.name >= 0 || cols.first >= 0 || cols.last >= 0)) return { header: i, cols };
  }
  throw badRequest('no_columns', 'The file needs a header row with at least a name column and a phone column');
}

/** Haiti numbers: 8 digits get the 509 country code; +509 and spaces are dropped. null when not a phone number. */
export function normalizePhone(raw: string): string | null {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 8) d = '509' + d;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

function check(ctx: Ctx, actor: Actor, companyId: number, sheet: string[][]): RosterRow[] {
  requireRole(actor, [...COMPANY, 'dist_admin']);
  requireCompany(actor, companyId);
  if (!ctx.db.get('SELECT 1 FROM companies WHERE id = ?', companyId)) throw notFound('Company');
  const { header, cols } = columns(sheet);
  const body = sheet.slice(header + 1);
  if (body.length === 0) throw badRequest('empty_file', 'The file has no rows under the header');
  if (body.length > MAX_ROWS) throw badRequest('too_many_rows', 'Import at most 2,000 drivers at a time');
  const canSetPlate = actor.role === 'co_approver' || actor.role === 'dist_admin';
  const cell = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');
  const seen = new Set<string>();
  return body.map((r, i) => {
    const name = (cell(r, cols.name) || [cell(r, cols.first), cell(r, cols.last)].filter(Boolean).join(' ')).replace(/\s+/g, ' ');
    const rawPhone = cell(r, cols.phone);
    const phone = normalizePhone(rawPhone);
    const plate = normalizePlate(cell(r, cols.plate) || null);
    const problems: Problem[] = [];
    let outcome: RosterRow['outcome'] = 'new';
    if (name.length < 2) problems.push('no_name');
    if (!phone) problems.push('bad_phone');
    if (plate && !/^[A-Z0-9][A-Z0-9 -]{1,14}$/.test(plate)) problems.push('bad_plate');
    if (phone) {
      if (seen.has(phone)) problems.push('duplicate_in_file');
      seen.add(phone);
      const mine = ctx.db.get("SELECT 1 FROM employees WHERE company_id = ? AND phone = ? AND status != 'inactive'", companyId, phone);
      if (mine) { outcome = 'skip'; problems.push('already_on_roster'); }
      else if (ctx.db.get('SELECT 1 FROM users WHERE login = ?', phone)) problems.push('phone_other_wallet');
    }
    if (problems.some((p) => p !== 'already_on_roster')) outcome = 'error';
    if (plate && outcome === 'new' && !canSetPlate) problems.push('plate_needs_approver');
    return { line: header + i + 2, name, phone: phone ?? rawPhone, dept: cell(r, cols.dept) || null, plate, outcome, problems };
  });
}

/** What the import would do, row by row. Saves nothing. */
export function previewImport(ctx: Ctx, actor: Actor, companyId: number, sheet: string[][]) {
  const rows = check(ctx, actor, companyId, sheet);
  return { rows, counts: count(rows) };
}

const count = (rows: RosterRow[]) => ({
  new: rows.filter((r) => r.outcome === 'new').length,
  skip: rows.filter((r) => r.outcome === 'skip').length,
  error: rows.filter((r) => r.outcome === 'error').length,
});

// No 0/O or 1/l/I, so a password read aloud over the phone is typed right the first time.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const temporaryPassword = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/**
 * Creates every valid new row, all or nothing. Rows with errors and drivers already on the roster are left out
 * (the preview shows which). Each new driver gets a temporary password, returned here only.
 */
export function runImport(ctx: Ctx, actor: Actor, companyId: number, sheet: string[][]) {
  const rows = check(ctx, actor, companyId, sheet);
  const canSetPlate = actor.role === 'co_approver' || actor.role === 'dist_admin';
  const created = ctx.db.tx(() => {
    const out: { id: number; line: number; name: string; phone: string; dept: string | null; plate: string | null; password: string }[] = [];
    for (const r of rows.filter((x) => x.outcome === 'new')) {
      const password = temporaryPassword();
      const e = createEmployee(ctx, actor, { companyId, name: r.name, dept: r.dept ?? undefined, phone: r.phone, password });
      const plate = canSetPlate ? r.plate : null;
      if (plate) ctx.db.run('UPDATE employees SET vehicle_plate = ? WHERE id = ?', plate, e.id);
      out.push({ id: e.id, line: r.line, name: r.name, phone: r.phone, dept: r.dept, plate, password });
    }
    ctx.db.audit(actor.userId, 'roster.import', 'company', companyId, { ...count(rows), created: out.length });
    return out;
  });
  return { created, counts: count(rows), rows };
}
