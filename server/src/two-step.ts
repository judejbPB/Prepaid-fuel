// Two-step sign-in: after the password, a 6-digit code from an authenticator app on the person's phone
// (Google Authenticator, Microsoft Authenticator, Authy… — standard TOTP, RFC 6238: SHA-1, 30 s, 6 digits).
//
//   - Required for distributor staff (admin, treasury, approver) when config.requireTwoStep is on (production
//     default). They can activate fuel lots and approve refunds, so a stolen password matters most there.
//     Until they set it up, their session can only reach the set-up screens.
//   - Optional for the other back-office accounts (company staff, station managers).
//   - Ten single-use recovery codes, shown once, for a lost phone. A distributor admin can also reset another
//     person's two-step sign-in; that person sets it up again at their next sign-in.
//   - Wrong codes count towards the same account lock as wrong passwords; each code works once.
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Ctx } from './context.js';
import type { Db } from './db.js';
import { AppError, badRequest, forbidden, notFound } from './errors.js';
import { assertNotLocked, clearFailures, recordFailure, RULES } from './security.js';
import { DISTRIBUTOR, randomToken, sha256, verifySecret, type Actor, type Role } from './auth.js';

const STEP_SECONDS = 30;
const DIGITS = 6;
/** Codes from one step before or after are accepted too (phone clocks drift). */
const DRIFT_STEPS = 1;
const TICKET_MINUTES = 5;
const TICKET_TRIES = 5;
const RECOVERY_CODES = 10;
const ISSUER = 'ALFA';

/** Accounts that may turn two-step sign-in on. Attendants and wallets are bound to their device instead. */
export const TWO_STEP_ROLES: Role[] = [...DISTRIBUTOR, 'co_preparer', 'co_approver', 'st_manager'];
export const requiredFor = (ctx: Ctx, role: Role) => ctx.config.requireTwoStep && DISTRIBUTOR.includes(role);

// ---------------------------------------------------------------- TOTP

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.replace(/[\s=-]/g, '').toUpperCase();
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('bad base32');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** The code for one 30-second step (RFC 4226 HOTP over the step counter). */
export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const off = mac[mac.length - 1] & 0xf;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** DIGITS).padStart(DIGITS, '0');
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

/** The step the code belongs to, if it is valid now and newer than `lastStep` (each code works once). */
export function matchStep(secret: string, code: string, lastStep: number | null, now = Date.now()): number | null {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const s0 = currentStep(now);
  for (let d = -DRIFT_STEPS; d <= DRIFT_STEPS; d++) {
    const step = s0 + d;
    if (lastStep != null && step <= lastStep) continue;
    const a = Buffer.from(totpAt(secret, step)), b = Buffer.from(c);
    if (timingSafeEqual(a, b)) return step;
  }
  return null;
}

const otpauthUri = (login: string, secret: string) =>
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${login}`)}?secret=${secret}&issuer=${ISSUER}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;

// ---------------------------------------------------------------- recovery codes

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
const normRecovery = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

function newRecoveryCodes(db: Db, userId: number): string[] {
  db.run('DELETE FROM recovery_codes WHERE user_id = ?', userId);
  const codes: string[] = [];
  for (let i = 0; i < RECOVERY_CODES; i++) {
    let raw = '';
    for (let j = 0; j < 10; j++) raw += RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)];
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
    db.run('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)', userId, sha256(raw));
  }
  return codes;
}

function useRecoveryCode(db: Db, userId: number, code: string): boolean {
  const raw = normRecovery(code);
  if (raw.length !== 10) return false;
  return db.run("UPDATE recovery_codes SET used_at = datetime('now') WHERE user_id = ? AND code_hash = ? AND used_at IS NULL", userId, sha256(raw)).changes === 1;
}

// ---------------------------------------------------------------- checking a code

/** Checks an authenticator code (or, with `allowRecovery`, a recovery code) for a user; records the step used. */
function checkCode(db: Db, user: { id: number; totp_secret: string; totp_last_step: number | null }, code: string, allowRecovery: boolean): 'code' | 'recovery' | null {
  const step = matchStep(user.totp_secret, code, user.totp_last_step);
  if (step != null) {
    db.run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, user.id);
    return 'code';
  }
  if (allowRecovery && useRecoveryCode(db, user.id, code)) return 'recovery';
  return null;
}

/** A wrong code: counts towards the account lock (shared with wrong passwords) and the address lock. */
function wrongCode(db: Db, userId: number, login: string, ip: string | undefined, action: string): never {
  const locked = recordFailure(db, `login:${login}`, RULES.login);
  if (ip) recordFailure(db, `ip:${ip}`, RULES.loginIp);
  db.audit(userId, locked ? 'login.locked' : action, 'user', userId, { ip: ip ?? null });
  throw new AppError(401, 'bad_code', 'That code is not right. Check the time on your phone and try the newest code.');
}

// ---------------------------------------------------------------- sign-in

/** After a correct password, for an account with two-step sign-in on: a short-lived ticket for the code step. */
export function issueTicket(db: Db, userId: number, deviceId: string | null) {
  const ticket = randomToken();
  db.run("DELETE FROM two_step_tickets WHERE user_id = ? OR expires_at <= datetime('now')", userId);
  db.run("INSERT INTO two_step_tickets (ticket_hash, user_id, device_id, expires_at) VALUES (?, ?, ?, datetime('now', ?))",
    sha256(ticket), userId, deviceId, `+${TICKET_MINUTES} minutes`);
  return { twoStep: 'code' as const, ticket };
}

/** The code step of sign-in. Returns the user id; the caller opens the session. */
export function redeemTicket(db: Db, ticket: string, code: string, ip?: string): { userId: number; deviceId: string | null; usedRecovery: boolean } {
  const hash = sha256(ticket);
  const t = db.get<{ user_id: number; device_id: string | null; tries: number }>(
    "SELECT user_id, device_id, tries FROM two_step_tickets WHERE ticket_hash = ? AND expires_at > datetime('now')", hash);
  if (!t) throw new AppError(401, 'ticket_expired', 'This sign-in took too long. Enter your password again.');
  const user = db.get("SELECT id, login, status, totp_secret, totp_last_step FROM users WHERE id = ?", t.user_id);
  if (!user || user.status !== 'active' || !user.totp_secret) {
    db.run('DELETE FROM two_step_tickets WHERE ticket_hash = ?', hash);
    throw new AppError(401, 'ticket_expired', 'This sign-in took too long. Enter your password again.');
  }
  assertNotLocked(db, [`login:${user.login}`, ...(ip ? [`ip:${ip}`] : [])]);
  const kind = checkCode(db, user, code, true);
  if (!kind) {
    if (t.tries + 1 >= TICKET_TRIES) db.run('DELETE FROM two_step_tickets WHERE ticket_hash = ?', hash);
    else db.run('UPDATE two_step_tickets SET tries = tries + 1 WHERE ticket_hash = ?', hash);
    wrongCode(db, user.id, user.login, ip, 'login.code_failed');
  }
  db.run('DELETE FROM two_step_tickets WHERE ticket_hash = ?', hash);
  clearFailures(db, `login:${user.login}`);
  if (kind === 'recovery') db.audit(user.id, 'login.recovery_code', 'user', user.id, { ip: ip ?? null, left: recoveryLeft(db, user.id) });
  return { userId: user.id, deviceId: t.device_id, usedRecovery: kind === 'recovery' };
}

const recoveryLeft = (db: Db, userId: number) =>
  db.get<{ n: number }>('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL', userId)!.n;

// ---------------------------------------------------------------- the signed-in person's own settings

export function status(ctx: Ctx, actor: Actor) {
  const u = ctx.db.get('SELECT totp_enabled_at FROM users WHERE id = ?', actor.userId);
  return {
    available: TWO_STEP_ROLES.includes(actor.role),
    enabled: !!u.totp_enabled_at,
    enabledAt: u.totp_enabled_at ?? null,
    required: requiredFor(ctx, actor.role),
    recoveryCodesLeft: u.totp_enabled_at ? recoveryLeft(ctx.db, actor.userId) : 0,
  };
}

/** Starts set-up: a new secret, kept aside until the first code from the app confirms it. */
export function beginSetup(ctx: Ctx, actor: Actor) {
  if (!TWO_STEP_ROLES.includes(actor.role)) throw forbidden('Two-step sign-in is not available for this account');
  const u = ctx.db.get('SELECT login, totp_enabled_at FROM users WHERE id = ?', actor.userId);
  if (u.totp_enabled_at) throw badRequest('already_enabled', 'Two-step sign-in is already on');
  const secret = base32Encode(randomBytes(20));
  ctx.db.run('UPDATE users SET totp_pending = ? WHERE id = ?', secret, actor.userId);
  return { secret, uri: otpauthUri(u.login, secret) };
}

/** Confirms set-up with a code from the app; returns the recovery codes (shown once). */
export function enable(ctx: Ctx, actor: Actor, token: string, code: string) {
  const u = ctx.db.get('SELECT id, login, totp_pending, totp_enabled_at FROM users WHERE id = ?', actor.userId);
  if (u.totp_enabled_at) throw badRequest('already_enabled', 'Two-step sign-in is already on');
  if (!u.totp_pending) throw badRequest('setup_not_started', 'Start the set-up again');
  assertNotLocked(ctx.db, [`login:${u.login}`]);
  const step = matchStep(u.totp_pending, code, null);
  if (step == null) wrongCode(ctx.db, u.id, u.login, undefined, 'two_step.setup_failed');
  return ctx.db.tx(() => {
    ctx.db.run("UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled_at = datetime('now'), totp_last_step = ? WHERE id = ?", step, u.id);
    const codes = newRecoveryCodes(ctx.db, u.id);
    // Other sessions of the account were opened with the password only.
    const others = ctx.db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', u.id, sha256(token)).changes;
    ctx.db.audit(u.id, 'two_step.enable', 'user', u.id, { other_sessions_ended: others });
    return { recoveryCodes: codes };
  });
}

/** New recovery codes (the old ones stop working); needs a current code from the app. */
export function regenerateRecovery(ctx: Ctx, actor: Actor, code: string) {
  const u = ctx.db.get('SELECT id, login, totp_secret, totp_last_step FROM users WHERE id = ?', actor.userId);
  if (!u.totp_secret) throw badRequest('not_enabled', 'Two-step sign-in is off');
  assertNotLocked(ctx.db, [`login:${u.login}`]);
  if (checkCode(ctx.db, u, code, false) !== 'code') wrongCode(ctx.db, u.id, u.login, undefined, 'two_step.check_failed');
  const codes = newRecoveryCodes(ctx.db, u.id);
  ctx.db.audit(u.id, 'two_step.recovery_codes', 'user', u.id);
  return { recoveryCodes: codes };
}

/** Turns it off (only where it is optional); needs the password. */
export function disable(ctx: Ctx, actor: Actor, password: string) {
  if (requiredFor(ctx, actor.role)) throw forbidden('Two-step sign-in is required for your account');
  const u = ctx.db.get('SELECT id, login, password_hash, totp_enabled_at FROM users WHERE id = ?', actor.userId);
  if (!u.totp_enabled_at) throw badRequest('not_enabled', 'Two-step sign-in is off');
  assertNotLocked(ctx.db, [`login:${u.login}`]);
  if (!verifySecret(password, u.password_hash)) {
    recordFailure(ctx.db, `login:${u.login}`, RULES.login);
    throw forbidden('Your current password is incorrect');
  }
  clear(ctx.db, u.id);
  ctx.db.audit(u.id, 'two_step.disable', 'user', u.id);
  return { ok: true };
}

function clear(db: Db, userId: number) {
  db.run('UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = ?', userId);
  db.run('DELETE FROM recovery_codes WHERE user_id = ?', userId);
  db.run('DELETE FROM two_step_tickets WHERE user_id = ?', userId);
}

/**
 * A distributor admin resets someone else's two-step sign-in (lost phone and no recovery codes left). The
 * person is signed out everywhere and sets it up again at the next sign-in. Check who is asking before using it.
 */
export function adminReset(ctx: Ctx, actor: Actor, userId: number) {
  if (actor.role !== 'dist_admin') throw forbidden('Requires role: dist_admin');
  if (userId === actor.userId) throw badRequest('own_account', 'Ask another administrator to reset your own two-step sign-in');
  const u = ctx.db.get("SELECT id, role FROM users WHERE id = ? AND role != 'employee'", userId);
  if (!u) throw notFound('user');
  ctx.db.tx(() => {
    clear(ctx.db, u.id);
    const ended = ctx.db.run('DELETE FROM sessions WHERE user_id = ?', u.id).changes;
    ctx.db.audit(actor.userId, 'two_step.reset', 'user', u.id, { sessions_ended: ended });
  });
  return { ok: true };
}
