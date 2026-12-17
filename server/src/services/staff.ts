// Staff accounts, managed by a distributor admin: who has access, disabling an account (someone leaves, a
// password is suspected stolen), resetting a forgotten password and unlocking a locked account. Two-step
// sign-in resets live in two-step.ts. Every change is in the audit log, and none applies to the admin's own
// account (that needs another admin), so one person cannot quietly change their own access.
import { hashSecret, requireRole, type Actor } from '../auth.js';
import type { Ctx } from '../context.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { clearFailures, passwordProblem } from '../security.js';

/** Every staff account (not employee wallets), with what an admin needs to see at a glance. */
export function listStaff(ctx: Ctx, actor: Actor) {
  requireRole(actor, ['dist_admin']);
  return ctx.db.all(
    `SELECT u.id, u.name, u.login, u.role, u.status, u.company_id, u.station_id,
            c.name AS company_name, s.name AS station_name,
            u.totp_enabled_at IS NOT NULL AS two_step,
            u.must_change_password AS must_change_password,
            (SELECT MAX(at) FROM audit_log a WHERE a.actor_id = u.id AND a.action = 'login') AS last_sign_in,
            (SELECT locked_until FROM auth_throttle t WHERE t.key = 'login:' || u.login AND t.locked_until > datetime('now')) AS locked_until
       FROM users u
       LEFT JOIN companies c ON c.id = u.company_id
       LEFT JOIN stations s ON s.id = u.station_id
      WHERE u.role != 'employee'
      ORDER BY u.status, CASE WHEN u.role LIKE 'dist_%' THEN 0 WHEN u.role LIKE 'co_%' THEN 1 ELSE 2 END, c.name, s.name, u.name`,
  );
}

function target(ctx: Ctx, actor: Actor, userId: number) {
  requireRole(actor, ['dist_admin']);
  const u = ctx.db.get("SELECT id, login, role, status FROM users WHERE id = ? AND role != 'employee'", userId);
  if (!u) throw notFound('user');
  if (u.id === actor.userId) throw badRequest('own_account', 'Ask another administrator to change your own account');
  return u;
}

const endSessions = (ctx: Ctx, userId: number) => {
  ctx.db.run('DELETE FROM two_step_tickets WHERE user_id = ?', userId);
  return ctx.db.run('DELETE FROM sessions WHERE user_id = ?', userId).changes;
};

/** Disables or re-enables an account. Disabling signs it out everywhere at once. */
export function setActive(ctx: Ctx, actor: Actor, userId: number, active: boolean, reason?: string) {
  const u = target(ctx, actor, userId);
  if (!active && u.role === 'dist_admin') {
    const others = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'dist_admin' AND status = 'active' AND id != ?", u.id)!.n;
    if (others === 0) throw conflict('last_admin', 'Keep at least one active administrator');
  }
  if ((u.status === 'active') === active) return { ok: true, sessionsEnded: 0 };
  return ctx.db.tx(() => {
    ctx.db.run('UPDATE users SET status = ? WHERE id = ?', active ? 'active' : 'disabled', u.id);
    const ended = active ? 0 : endSessions(ctx, u.id);
    ctx.db.audit(actor.userId, active ? 'user.enable' : 'user.disable', 'user', u.id, { reason: reason ?? null, sessions_ended: ended });
    return { ok: true, sessionsEnded: ended };
  });
}

/**
 * Forgotten password: the admin sets a temporary one and hands it over (in person or by phone). The person must
 * choose their own at the next sign-in; their sessions end and any sign-in lock is lifted. Two-step sign-in is
 * kept: a lost password is not a lost phone.
 */
export function resetPassword(ctx: Ctx, actor: Actor, userId: number, temporary: string) {
  const u = target(ctx, actor, userId);
  const problem = passwordProblem(temporary, u.login);
  if (problem) throw badRequest('weak_password', problem);
  return ctx.db.tx(() => {
    ctx.db.run('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?', hashSecret(temporary), u.id);
    const ended = endSessions(ctx, u.id);
    clearFailures(ctx.db, `login:${u.login}`);
    ctx.db.audit(actor.userId, 'user.password_reset', 'user', u.id, { sessions_ended: ended });
    return { ok: true };
  });
}

/** Lifts a sign-in lock (5 wrong passwords or codes) before its 15 minutes are up. */
export function unlock(ctx: Ctx, actor: Actor, userId: number) {
  const u = target(ctx, actor, userId);
  clearFailures(ctx.db, `login:${u.login}`);
  ctx.db.audit(actor.userId, 'user.unlock', 'user', u.id);
  return { ok: true };
}
