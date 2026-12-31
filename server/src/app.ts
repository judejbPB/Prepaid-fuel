import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { z, ZodError } from 'zod';
import './validation.js';
import { DISTRIBUTOR, authenticate, changePassword, login, logout, openSession, requireRole, type Actor } from './auth.js';
import * as twoStep from './two-step.js';
import * as staff from './services/staff.js';
import * as restrictions from './restrictions.js';
import * as settlement from './services/settlement.js';
import * as monitor from './services/monitoring.js';
import * as offlineLimits from './services/offline-limits.js';
import * as prices from './services/price-changes.js';
import * as corrections from './services/fuel-corrections.js';
import * as notify from './services/notifications.js';
import * as smsOutbox from './services/sms-outbox.js';
import * as termAlerts from './services/terminal-alerts.js';
import * as roster from './services/roster-import.js';
import * as pilot from './services/pilot.js';
import * as review from './services/pilot-review.js';
import { parseCsv } from './services/bank.js';
import type { Ctx } from './context.js';
import { AppError } from './errors.js';
import { localize, localizePayload, localizeValidation, requestLang } from './i18n.js';
import { localizeLedgerPayload } from './i18n-ledger.js';
import * as admin from './services/admin.js';
import * as alloc from './services/allocation.js';
import * as bank from './services/bank.js';
import * as alerts from './services/fuel-alerts.js';
import * as bankAi from './services/bank-ai.js';
import * as dashboardSvc from './services/dashboard.js';
import * as usage from './services/company-usage.js';
import * as perf from './services/station-performance.js';
import * as stationMap from './services/station-map.js';
import * as reportsAi from './services/reports-ai.js';
import * as disputeAi from './services/dispute-ai.js';
import * as statementAi from './services/statement-ai.js';
import * as sage from './services/sage.js';
import { readXlsx } from './services/spreadsheet.js';
import * as refunds from './services/refunds.js';
import * as stationOffline from './services/station-offline.js';
import * as exc from './services/exceptions.js';
import * as funding from './services/funding.js';
import * as red from './services/redemption.js';
import * as reports from './services/reports.js';
import { passwordProblem, securityHeaders } from './security.js';

declare module 'fastify' {
  interface FastifyInstance { routeList: { method: string; url: string }[] }
  interface FastifyRequest {
    actor: Actor;
  }
}

const grade = z.enum(['diesel', 'premium_diesel', 'gasoline']);
const money = z.number().positive().max(1e10);
const vtext = z.string().max(120).nullable().optional();
const id = z.coerce.number().int().positive();
// Size limits on every list and map in a request (with the 1 MB body limit) keep validation cheap.
const fewKeys = (max: number) => (o: Record<string, unknown>) => Object.keys(o).length <= max;
const gradeMap = z.record(z.string(), z.number().nonnegative()).refine(fewKeys(10), 'Too many entries').default({});

/** The Android app making the request, from the marker it adds to its user agent (null in a browser). */
export function nativeApp(ua: string | undefined): { kind: 'wallet' | 'station'; build: number } | null {
  const m = /\bALFA-(Wallet|Station)\/(\d{1,9})\b/.exec(ua ?? '');
  return m ? { kind: m[1].toLowerCase() as 'wallet' | 'station', build: Number(m[2]) } : null;
}

export interface AppOptions {
  staticDir?: string;
  logger?: boolean;
  /** Behind a reverse proxy (Caddy): take the client address from X-Forwarded-For. */
  trustProxy?: boolean;
  /** Extra health facts (e.g. backup age); `ok: false` makes /api/health answer 503 so monitoring alerts. */
  health?: () => { ok: boolean } & Record<string, unknown>;
}

export function buildApp(ctx: Ctx, opts: AppOptions = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false });
  securityHeaders(app);
  // Every route, for the test that checks each protected one refuses an anonymous caller.
  const routes: { method: string; url: string }[] = [];
  app.addHook('onRoute', (r) => { for (const m of [r.method].flat()) routes.push({ method: m, url: r.url }); });
  app.decorate('routeList', routes);

  // Messages are written in English; they are translated per request (x-lang header, French by default).
  app.setErrorHandler((err: any, req, reply) => {
    const lang = requestLang(req.headers);
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: localize(err.message, lang) });
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join('.')}: ${localizeValidation(i.message, lang)}`).join('; ');
      return reply.status(400).send({ error: 'invalid', message });
    }
    if (typeof err?.message === 'string' && err.message.includes('UNIQUE constraint failed')) {
      return reply.status(409).send({ error: 'duplicate', message: localize('A record with these details already exists', lang) });
    }
    app.log.error(err);
    return reply.status(500).send({ error: 'internal', message: localize('Unexpected error', lang) });
  });

  // Server-generated text returned as data (offline-sync rejection reasons, exception summaries).
  app.addHook('preSerialization', async (req, _reply, payload) => {
    const lang = requestLang(req.headers);
    return localizeLedgerPayload(localizePayload(payload, lang), lang);
  });

  // The Android apps add "ALFA-Wallet/<build>" or "ALFA-Station/<build>" to their user agent. A build older than the
  // configured minimum is turned away from every API call except the ones the update screen itself needs.
  const UPDATE_OPEN = new Set(['/api/health', '/api/app']);
  app.addHook('onRequest', async (req) => {
    if (!req.url.startsWith('/api/') || UPDATE_OPEN.has(req.url.split('?')[0])) return;
    const app = nativeApp(req.headers['user-agent']);
    if (app && app.build < ctx.config.apps[app.kind].minBuild) {
      throw new AppError(426, 'update_required', 'This version of the app is too old. Install the update to continue');
    }
  });

  const twoStepRequired = (role: Actor['role']) => twoStep.requiredFor(ctx, role);
  const twoStepHooks = { ticket: (userId: number, deviceId: string | null) => twoStep.issueTicket(ctx.db, userId, deviceId), required: twoStepRequired };
  const PASSWORD_ROUTES = new Set(['/api/me', '/api/auth/logout', '/api/auth/password']);
  const SETUP_ROUTES = new Set(['/api/me', '/api/auth/logout', '/api/auth/two-step', '/api/auth/two-step/setup', '/api/auth/two-step/enable']);
  const bearer = (req: FastifyRequest) => req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const auth = async (req: FastifyRequest) => {
    req.actor = authenticate(ctx.db, bearer(req), req.headers['x-background'] === '1', twoStepRequired);
    // A temporary password from an admin: only the profile, sign-out and the password change are open.
    if (req.actor.mustChangePassword && !PASSWORD_ROUTES.has(req.routeOptions.url ?? '')) {
      throw new AppError(403, 'password_change_required', 'Choose your own password to continue');
    }
    // Required but not set up yet: only the profile, sign-out and the two-step set-up are open.
    if (req.actor.twoStepSetup && !SETUP_ROUTES.has(req.routeOptions.url ?? '')) {
      throw new AppError(403, 'two_step_setup_required', 'Set up two-step sign-in to continue');
    }
  };
  const params = (req: FastifyRequest) => z.object({ id }).parse(req.params).id;
  const body = <T extends z.ZodTypeAny>(schema: T, req: FastifyRequest): z.infer<T> => schema.parse(req.body ?? {});

  // -------------------------------------------------------------------- public
  // Uptime monitors poll this: 200 when the database answers (and backups are fresh), 503 otherwise. No secrets.
  app.get('/api/health', async (_req, reply) => {
    let db = 'ok';
    try { ctx.db.get('SELECT 1'); } catch { db = 'error'; }
    const extra = opts.health?.() ?? { ok: true };
    const ok = db === 'ok' && extra.ok;
    reply.status(ok ? 200 : 503);
    return { ...extra, ok, db };
  });

  // What the update and download screens need: the oldest allowed build and the download link of each app.
  app.get('/api/app', async (req) => ({ current: nativeApp(req.headers['user-agent']), apps: ctx.config.apps }));

  app.post('/api/auth/login', async (req) => {
    const input = body(z.object({ login: z.string().min(1), password: z.string().min(1) }), req);
    return login(ctx.db, {
      ...input,
      ip: req.ip,
      deviceId: req.headers['x-device-id'] as string | undefined,
      terminalKey: req.headers['x-terminal-key'] as string | undefined,
    }, twoStepHooks);
  });

  // Second step of sign-in: the code from the authenticator app (or a recovery code) for the ticket from the
  // password step.
  app.post('/api/auth/two-step/verify', async (req) => {
    const b = body(z.object({ ticket: z.string().min(10).max(100), code: z.string().min(6).max(20) }), req);
    const r = twoStep.redeemTicket(ctx.db, b.ticket, b.code, req.ip);
    const res = openSession(ctx.db, r.userId, null, r.deviceId, req.ip, { two_step: r.usedRecovery ? 'recovery_code' : 'code' });
    return { ...res, usedRecoveryCode: r.usedRecovery };
  });

  app.post('/api/terminals/activate', async (req) => admin.activateTerminal(ctx, body(z.object({ code: z.string().min(4).max(32) }), req).code, req.ip));

  // ----------------------------------------------------------------- protected
  app.register(async (api) => {
    api.addHook('preHandler', auth);
    // A price change scheduled for a time that has come applies before the request reads any price.
    api.addHook('preHandler', async (req) => { try { prices.applyDue(ctx); } catch (err) { req.log.error(err, 'price change apply failed'); } });
    // Terminal alerts are checked at most once a minute (also on serverless hosts, where no timer runs).
    api.addHook('preHandler', async (req) => { try { termAlerts.checkTerminals(ctx); } catch (err) { req.log.error(err, 'terminal alert check failed'); } });
    // Queued SMS (e.g. a promotion that has just started) also leave on requests, for serverless hosts.
    let smsKick = 0;
    api.addHook('preHandler', async (req) => {
      if (Date.now() - smsKick < 60_000) return;
      smsKick = Date.now();
      void smsOutbox.flush(ctx).catch((err) => req.log.error(err, 'sms flush failed'));
    });

    api.get('/api/me', async (req) => {
      const a = req.actor;
      const extra = {
        company: a.companyId ? ctx.db.get('SELECT id, name, status, require_plate FROM companies WHERE id = ?', a.companyId) : null,
        station: a.stationId ? ctx.db.get('SELECT id, name, status FROM stations WHERE id = ?', a.stationId) : null,
      };
      return { ...a, ...extra };
    });
    api.post('/api/auth/logout', async (req) => {
      logout(ctx.db, bearer(req)!);
      return { ok: true };
    });
    api.get('/api/auth/two-step', async (req) => twoStep.status(ctx, req.actor));
    api.post('/api/auth/two-step/setup', async (req) => twoStep.beginSetup(ctx, req.actor));
    api.post('/api/auth/two-step/enable', async (req) =>
      twoStep.enable(ctx, req.actor, bearer(req)!, body(z.object({ code: z.string().min(6).max(10) }), req).code));
    api.post('/api/auth/two-step/recovery-codes', async (req) =>
      twoStep.regenerateRecovery(ctx, req.actor, body(z.object({ code: z.string().min(6).max(10) }), req).code));
    api.post('/api/auth/two-step/disable', async (req) =>
      twoStep.disable(ctx, req.actor, body(z.object({ password: z.string().min(1).max(200) }), req).password));
    api.post('/api/users/:id/two-step/reset', async (req) => twoStep.adminReset(ctx, req.actor, params(req)));
    api.post('/api/auth/password', async (req) => {
      const b = body(z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }), req);
      return changePassword(ctx.db, req.actor, bearer(req)!, b.current, b.next);
    });

    // ---- reference data
    api.get('/api/companies', async (req) => {
      requireRole(req.actor, DISTRIBUTOR);
      return ctx.db.all('SELECT * FROM companies ORDER BY name');
    });
    api.post('/api/companies', async (req) =>
      admin.createCompany(ctx, req.actor, body(z.object({ name: z.string().min(2), approvalThreshold: money.optional() }), req)));
    api.post('/api/contracts', async (req) =>
      admin.setContractPrice(ctx, req.actor, body(z.object({ companyId: id, grade, priceMinor: z.number().int().positive(), currency: z.string().length(3).optional() }), req)));
    api.get('/api/stations', async (req) => {
      const rows = ctx.db.all(`SELECT s.*, t.id AS terminal_id, t.label AS terminal_label, t.status AS terminal_status,
                                      t.activation_code, t.device_key_hash IS NOT NULL AS terminal_activated
                                 FROM stations s LEFT JOIN terminals t ON t.station_id = s.id AND t.status != 'retired'
                                ORDER BY s.name`);
      // Activation codes are only shown to the distributor admin who hands them to the station.
      return req.actor.role === 'dist_admin' ? rows : rows.map(({ activation_code, ...s }) => s);
    });
    api.post('/api/stations', async (req) => admin.createStation(ctx, req.actor, body(z.object({ name: z.string().min(2), address: z.string().optional() }), req)));
    api.post('/api/terminals', async (req) => admin.createTerminal(ctx, req.actor, body(z.object({ stationId: id, label: z.string().min(2) }), req)));
    api.get('/api/users', async (req) => staff.listStaff(ctx, req.actor));
    api.post('/api/users/:id/status', async (req) => {
      const b = body(z.object({ active: z.boolean(), reason: z.string().max(500).optional() }), req);
      return staff.setActive(ctx, req.actor, params(req), b.active, b.reason);
    });
    api.post('/api/users/:id/password', async (req) =>
      staff.resetPassword(ctx, req.actor, params(req), body(z.object({ temporary: z.string().min(1).max(200) }), req).temporary));
    api.post('/api/users/:id/unlock', async (req) => staff.unlock(ctx, req.actor, params(req)));
    api.post('/api/users', async (req) =>
      admin.createUser(ctx, req.actor, body(z.object({
        name: z.string().min(2), login: z.string().min(3).max(120), password: z.string().max(200).superRefine((p, c) => {
          const problem = passwordProblem(p);
          if (problem) c.addIssue({ code: 'custom', message: problem });
        }),
        role: z.enum(['dist_admin', 'dist_treasury', 'dist_approver', 'co_preparer', 'co_approver', 'st_manager', 'st_attendant']),
        companyId: id.optional(), stationId: id.optional(),
      }), req)));
    api.post('/api/freeze', async (req) => {
      const input = body(z.object({
        entity: z.enum(['company', 'employee', 'station', 'terminal', 'lot']), id, frozen: z.boolean(), reason: z.string().optional(),
      }), req);
      return admin.setFrozen(ctx, req.actor, input.entity, input.id, input.frozen, input.reason);
    });

    // ---- distributor
    api.get('/api/distributor/attention', async (req) => { requireRole(req.actor, DISTRIBUTOR); return reports.attention(ctx); });
    api.get('/api/distributor/dashboard', async (req) => ({ ...reports.distributorDashboard(ctx, req.actor), open_fuel_alerts: alerts.openAlertCount(ctx) }));

    // ---- reporting dashboard (distributor): key figures for a period vs the previous one
    api.get('/api/reports/dashboard', async (req) => {
      const q = z.object({ from: z.string(), to: z.string(), companyId: id.optional(), stationId: id.optional() }).parse(req.query);
      return dashboardSvc.dashboard(ctx, req.actor, q);
    });

    // ---- reports assistant: questions in plain language, answered from read-only report tools within the user's scope
    api.post('/api/reports/ask', async (req) =>
      reportsAi.askReports(ctx, req.actor, body(z.object({ question: z.string(), history: z.array(z.object({ q: z.string().max(2000), a: z.string().max(8000) })).max(10).optional() }), req), requestLang(req.headers)));

    // ---- suspicious fueling alerts (review only: nothing is blocked or frozen automatically)
    api.get('/api/alerts', async (req) => alerts.listFuelAlerts(ctx, req.actor, z.object({ status: z.enum(['open', 'all']).optional() }).parse(req.query)));
    api.post('/api/alerts/:id/review', async (req) => {
      const b = body(z.object({ outcome: z.enum(['cleared', 'confirmed']), note: z.string().min(2) }), req);
      return alerts.reviewFuelAlert(ctx, req.actor, params(req), b.outcome, b.note);
    });
    api.get('/api/ledger/journal', async (req) => {
      const q = z.object({ companyId: id.optional() }).parse(req.query);
      return reports.journal(ctx, req.actor, q.companyId);
    });
    api.get('/api/ledger/check', async (req) => {
      requireRole(req.actor, DISTRIBUTOR);
      return ctx.ledger.checkBalanceRule();
    });
    api.post('/api/lots/expire', async (req) => admin.runExpirations(ctx, req.actor));
    api.get('/api/lots', async (req) => {
      requireRole(req.actor, DISTRIBUTOR);
      return ctx.db.all('SELECT l.*, c.name AS company_name FROM lots l JOIN companies c ON c.id = l.company_id ORDER BY l.id DESC');
    });
    api.get('/api/audit', async (req) => {
      requireRole(req.actor, DISTRIBUTOR);
      return ctx.db.all('SELECT a.*, u.name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 200');
    });
    api.get('/api/shifts', async (req) => {
      const q = z.object({ stationId: id.optional() }).parse(req.query);
      if (!DISTRIBUTOR.includes(req.actor.role)) return red.listShifts(ctx, req.actor.stationId ?? -1);
      return red.listShifts(ctx, q.stationId);
    });

    // ---- funding
    api.get('/api/funding', async (req) => funding.listFunding(ctx, req.actor, z.object({ companyId: id.optional() }).parse(req.query).companyId));
    api.post('/api/funding', async (req) =>
      funding.createFunding(ctx, req.actor, body(z.object({ companyId: id, amountMinor: z.number().int().positive() }), req)));
    api.post('/api/funding/:id/match', async (req) =>
      funding.matchFunding(ctx, req.actor, params(req), body(z.object({ bankReference: z.string().min(3), bankAmountMinor: z.number().int().positive() }), req)));
    api.post('/api/funding/:id/approve', async (req) => funding.approveFunding(ctx, req.actor, params(req)));
    api.post('/api/funding/:id/reject', async (req) =>
      funding.rejectFunding(ctx, req.actor, params(req), body(z.object({ reason: z.string().min(2) }), req).reason));

    // ---- bank statements
    api.get('/api/bank/transactions', async (req) => bank.listBankTransactions(ctx, req.actor));
    // A CSV as text, or an Excel workbook (.xlsx) as base64.
    api.post('/api/bank/import', { bodyLimit: 4_000_000 }, async (req) => {
      const b = body(z.object({ csv: z.string().min(10).max(2_000_000).optional(), xlsx: z.string().min(10).max(3_900_000).optional() })
        .refine((v) => !!v.csv !== !!v.xlsx, 'Send either csv or xlsx'), req);
      return bank.importStatement(ctx, req.actor, b.xlsx ? readXlsx(Buffer.from(b.xlsx, 'base64')) : b.csv!);
    });
    // AI reading of a PDF statement or an unfamiliar Excel/CSV layout: returns a preview, imports nothing.
    api.post('/api/bank/ai-read', { bodyLimit: 4_000_000 }, async (req) => {
      const b = body(z.object({ pdf: z.string().min(10).max(3_900_000).optional(), xlsx: z.string().min(10).max(3_900_000).optional(), csv: z.string().min(10).max(2_000_000).optional() })
        .refine((v) => [v.pdf, v.xlsx, v.csv].filter(Boolean).length === 1, 'Send one of pdf, xlsx or csv'), req);
      return statementAi.readStatement(ctx, req.actor, b);
    });
    api.post('/api/bank/transactions/:id/match', async (req) =>
      bank.matchTransaction(ctx, req.actor, params(req), body(z.object({ fundingId: id }), req).fundingId));
    api.post('/api/bank/transactions/:id/suggest', async (req) =>
      bankAi.suggestMatches(ctx, req.actor, params(req), requestLang(req.headers)));
    api.post('/api/bank/transactions/:id/ignore', async (req) =>
      bank.ignoreTransaction(ctx, req.actor, params(req), body(z.object({ note: z.string().min(2) }), req).note));

    // ---- accounting export (Sage)
    const period = z.object({
      from: z.string(), to: z.string(), mode: z.enum(['summary', 'detail']).default('summary'), onlyNew: z.boolean().default(true),
    });
    api.get('/api/accounting/sage/settings', async (req) => sage.getSettings(ctx, req.actor));
    api.post('/api/accounting/sage/settings', async (req) => sage.saveSettings(ctx, req.actor, body(z.object({
      journal: z.string().optional(),
      accounts: z.record(z.string(), z.string()).refine(fewKeys(100), 'Too many entries').optional(),
      companies: z.array(z.object({ id, tiers: z.string() })).max(2000).optional(),
      stations: z.array(z.object({ id, section: z.string() })).max(2000).optional(),
    }), req)));
    api.post('/api/accounting/sage/preview', async (req) => sage.preview(ctx, req.actor, body(period, req)));
    api.post('/api/accounting/sage/export', async (req) =>
      sage.exportFile(ctx, req.actor, body(period.extend({ format: z.enum(['sage100', 'csv']).default('sage100') }), req)));
    api.get('/api/accounting/sage/exports', async (req) => sage.listExports(ctx, req.actor));
    api.post('/api/accounting/sage/exports/:id/download', async (req) => sage.downloadExport(ctx, req.actor, params(req)));

    // ---- refunds
    api.get('/api/refunds', async (req) => refunds.listRefunds(ctx, req.actor));
    api.post('/api/refunds', async (req) =>
      refunds.requestRefund(ctx, req.actor, body(z.object({ lotId: id, amount: money, reason: z.string().min(2) }), req)));
    api.post('/api/refunds/:id/approve', async (req) => refunds.approveRefund(ctx, req.actor, params(req)));
    api.post('/api/refunds/:id/reject', async (req) =>
      refunds.rejectRefund(ctx, req.actor, params(req), body(z.object({ reason: z.string().min(2) }), req).reason));
    api.post('/api/refunds/:id/pay', async (req) =>
      refunds.payRefund(ctx, req.actor, params(req), body(z.object({ payoutReference: z.string().min(3) }), req).payoutReference));

    // ---- corporate portal
    api.get('/api/companies/:id/dashboard', async (req) => reports.companyDashboard(ctx, req.actor, params(req)));
    // station map: what each user needs to see (employee: where to fuel; company: where its employees fuel;
    // station manager: their location; distributor: network health); location set by the manager or admin
    api.get('/api/map', async (req) => stationMap.stationMap(ctx, req.actor));
    api.post('/api/stations/:id/location', async (req) => {
      const b = body(z.object({ lat: z.number(), lng: z.number(), address: z.string().max(200).nullable().optional(), hours: z.string().max(100).nullable().optional() }), req);
      return stationMap.setStationLocation(ctx, req.actor, params(req), b);
    });
    // station performance: each station's own monthly sales (entered or imported, with history), month to month and year to year
    api.get('/api/stations/performance', async (req) => {
      const q = z.object({ stationId: id.optional(), months: z.coerce.number().int().optional(), grade: z.enum(['diesel', 'gasoline']).optional() }).parse(req.query);
      return perf.stationPerformance(ctx, req.actor, q);
    });
    api.post('/api/stations/:id/actuals', async (req) => {
      const b = body(z.object({ month: z.string(), lines: z.array(z.object({ grade: z.enum(['diesel', 'gasoline']), gallons: z.number(), amount: z.number().nullable().optional() })).max(2) }), req);
      return perf.recordActuals(ctx, req.actor, params(req), b.month, b.lines);
    });
    api.post('/api/stations/:id/actuals/delete', async (req) =>
      perf.deleteActuals(ctx, req.actor, params(req), body(z.object({ month: z.string() }), req).month));
    api.post('/api/stations/actuals/import', { bodyLimit: 4_000_000 }, async (req) => {
      const b = body(z.object({ csv: z.string().min(10).max(2_000_000).optional(), xlsx: z.string().min(10).max(3_900_000).optional() })
        .refine((v) => !!v.csv !== !!v.xlsx, 'Send either csv or xlsx'), req);
      return perf.importActuals(ctx, req.actor, b.xlsx ? readXlsx(Buffer.from(b.xlsx, 'base64')) : b.csv!);
    });
    // fuel usage dashboard: given vs used, stations, fuel, month by month, with flags (company, or distributor for any company)
    api.get('/api/companies/:id/usage', async (req) => {
      const q = z.object({ months: z.coerce.number().int().optional(), dept: z.string().optional() }).parse(req.query);
      return usage.companyUsage(ctx, req.actor, params(req), q);
    });
    api.get('/api/companies/:id/employees', async (req) => admin.listEmployees(ctx, req.actor, params(req)));
    api.post('/api/companies/:id/employees', async (req) =>
      admin.createEmployee(ctx, req.actor, {
        companyId: params(req),
        ...body(z.object({ name: z.string().min(2), dept: z.string().optional(), phone: z.string().min(8), password: z.string().min(8) }), req),
      }));
    // Bulk roster import from a CSV (text) or Excel workbook (base64): commit false previews, true creates.
    api.post('/api/companies/:id/employees/import', { bodyLimit: 4_000_000 }, async (req) => {
      const b = body(z.object({
        csv: z.string().min(5).max(2_000_000).optional(), xlsx: z.string().min(10).max(3_900_000).optional(), commit: z.boolean().default(false),
      }).refine((v) => !!v.csv !== !!v.xlsx, 'Send either csv or xlsx'), req);
      const sheet = b.xlsx ? readXlsx(Buffer.from(b.xlsx, 'base64')) : parseCsv(b.csv!);
      return b.commit ? roster.runImport(ctx, req.actor, params(req), sheet) : roster.previewImport(ctx, req.actor, params(req), sheet);
    });
    // Pilot review: ratings from everyone, read by the distributor; the pilot's settings and results page.
    api.post('/api/feedback', async (req) => review.submitFeedback(ctx, req.actor, body(z.object({
      context: z.enum(['fueling', 'shift', 'general']), refId: id.optional(),
      rating: z.number().int().min(1).max(5), comment: z.string().max(1000).optional(),
    }), req)));
    api.get('/api/feedback/rated', async (req) => {
      const q = z.object({ redemptionId: id.optional(), shiftId: id.optional() }).parse(req.query);
      return review.hasRated(ctx, req.actor, q);
    });
    api.get('/api/feedback', async (req) => review.listFeedback(ctx, req.actor, z.object({ status: z.enum(['new', 'read']).optional() }).parse(req.query)));
    api.post('/api/feedback/:id/read', async (req) => review.markRead(ctx, req.actor, params(req)));
    api.get('/api/pilot/settings', async (req) => review.getSettings(ctx, req.actor));
    api.post('/api/pilot/settings', async (req) => {
      const n = z.number().nonnegative().max(1e7).nullable().optional();
      const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
      return review.saveSettings(ctx, req.actor, body(z.object({
        name: z.string().max(120).nullable(), startDate: day, endDate: day, companyId: id.nullable(),
        baseline: z.object({ vouchersPerMonth: n, problemsPerMonth: n, reconciliationHoursPerMonth: n, minutesPerFueling: n, note: z.string().max(500).nullable().optional() }),
      }), req));
    });
    api.get('/api/pilot/results', async (req) => {
      const q = z.object({ from: z.string().optional(), to: z.string().optional(), companyId: z.union([id, z.literal('all')]).optional() }).parse(req.query);
      return review.results(ctx, req.actor, { from: q.from, to: q.to, companyId: q.companyId === 'all' ? null : q.companyId });
    });
    // Pilot readiness: set-up steps per company and station, from the live data (distributor staff).
    api.get('/api/pilot/readiness', async (req) => pilot.readiness(ctx, req.actor));
    // Driver restrictions (company approver or distributor admin). null clears a rule.
    api.post('/api/employees/:id/restrictions', async (req) => {
      const cap = z.number().positive().max(1e9).nullable();
      const b = body(z.object({
        grades: z.array(grade).max(3).nullable(), stationIds: z.array(id).max(500).nullable(),
        perFill: cap, daily: cap, monthly: cap, plate: z.string().max(20).nullable(),
        perFillGal: cap.optional(), dailyGal: cap.optional(), monthlyGal: cap.optional(),
        vehicle: z.object({ type: vtext, model: vtext, color: vtext, description: vtext }).partial().nullable().optional(),
      }), req);
      return restrictions.setRules(ctx, req.actor, params(req), b);
    });
    api.post('/api/companies/:id/require-plate', async (req) =>
      restrictions.setRequirePlate(ctx, req.actor, params(req), body(z.object({ required: z.boolean() }), req).required));
    // Station settlement: treasury prepares, a second person approves, treasury records the payment.
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    api.get('/api/settlements/overview', async (req) => settlement.overview(ctx, req.actor));
    api.get('/api/settlements/preview', async (req) => {
      const q = z.object({ stationId: id, periodEnd: day }).parse(req.query);
      return settlement.preview(ctx, req.actor, q.stationId, q.periodEnd);
    });
    api.get('/api/settlements', async (req) =>
      settlement.listSettlements(ctx, req.actor, z.object({ stationId: id.optional() }).parse(req.query)));
    api.get('/api/settlements/:id', async (req) => settlement.getSettlement(ctx, req.actor, params(req)));
    api.post('/api/settlements', async (req) =>
      settlement.prepare(ctx, req.actor, body(z.object({
        stationId: id, periodEnd: day, overrides: z.array(id).max(5000).optional(), overrideNote: z.string().max(500).optional(),
      }), req)));
    api.post('/api/settlements/:id/approve', async (req) => settlement.approve(ctx, req.actor, params(req)));
    api.post('/api/settlements/:id/pay', async (req) =>
      settlement.markPaid(ctx, req.actor, params(req), body(z.object({ reference: z.string().max(100) }), req).reference));
    api.post('/api/settlements/:id/cancel', async (req) =>
      settlement.cancel(ctx, req.actor, params(req), body(z.object({ reason: z.string().max(500) }), req).reason));
    // Offline limits, set by Bandari. Raising risk needs a second person; lowering applies at once.
    api.get('/api/offline-limits', async (req) => offlineLimits.overview(ctx, req.actor));
    api.post('/api/offline-limits/changes', async (req) => {
      const money = z.number().positive().max(1e9).nullable().optional();
      const b = body(z.object({
        stationId: id.nullable(),
        values: z.object({
          enabled: z.boolean().nullable().optional(), perSale: money, perDriver: money, terminal: money,
          perDriverSales: z.number().int().positive().max(1000).nullable().optional(), packHours: z.number().int().positive().max(1000).nullable().optional(),
        }),
        reason: z.string().max(500),
      }), req);
      const v = b.values;
      const minor = (x: number | null | undefined) => (x == null ? x : Math.round(x * 100));
      const values: Record<string, unknown> = {};
      if (v.enabled !== undefined) values.enabled = v.enabled;
      if (v.perSale !== undefined) values.per_sale_minor = minor(v.perSale);
      if (v.perDriver !== undefined) values.per_driver_minor = minor(v.perDriver);
      if (v.terminal !== undefined) values.terminal_minor = minor(v.terminal);
      if (v.perDriverSales !== undefined) values.per_driver_sales = v.perDriverSales;
      if (v.packHours !== undefined) values.pack_hours = v.packHours;
      return offlineLimits.proposeChange(ctx, req.actor, { stationId: b.stationId, values: values as any, reason: b.reason });
    });
    api.post('/api/offline-limits/changes/:id/decide', async (req) => {
      const b = body(z.object({ approve: z.boolean(), note: z.string().max(500).optional() }), req);
      return offlineLimits.decideChange(ctx, req.actor, params(req), b.approve, b.note);
    });
    api.post('/api/offline-limits/changes/:id/cancel', async (req) => offlineLimits.cancelChange(ctx, req.actor, params(req)));
    // In-app notifications: Bandari to drivers, companies and stations; a company to its own drivers.
    const sqlTime = (v: string | null | undefined) => (v ? new Date(v).toISOString().replace('T', ' ').slice(0, 19) : null);
    const ids = z.array(z.number().int().positive()).max(5000).nullable().optional();
    api.get('/api/terminal-alerts', async (req) => termAlerts.listAlerts(ctx, req.actor));
    api.get('/api/notifications/inbox', async (req) => notify.inbox(ctx, req.actor));
    api.post('/api/notifications/read-all', async (req) => notify.markRead(ctx, req.actor, 'all'));
    api.post('/api/notifications/:id/read', async (req) => notify.markRead(ctx, req.actor, params(req)));
    api.get('/api/notifications/sent', async (req) => notify.sent(ctx, req.actor));
    api.post('/api/notifications', async (req) => {
      const b = body(z.object({
        kind: z.enum(notify.KINDS), title: z.string().max(120), body: z.string().max(1000).optional(),
        stationId: z.number().int().positive().nullable().optional(),
        toDrivers: z.boolean().optional(), toCompanyStaff: z.boolean().optional(), toStations: z.boolean().optional(),
        companyIds: ids, stationIds: ids, employeeIds: ids,
        startsAt: z.string().datetime({ offset: true }).nullable().optional(), endsAt: z.string().datetime({ offset: true }).nullable().optional(),
        sms: z.boolean().optional(),
      }), req);
      const out = notify.send(ctx, req.actor, { ...b, startsAt: sqlTime(b.startsAt), endsAt: sqlTime(b.endsAt) });
      // SMS leave in the background (the worker also runs every minute).
      if (b.sms) void smsOutbox.flush(ctx).catch((err) => req.log.error(err, 'sms flush failed'));
      return out;
    });
    api.post('/api/notifications/sms-preview', async (req) => notify.previewSms(ctx, req.actor, body(z.object({
      kind: z.enum(notify.KINDS), title: z.string().max(120), body: z.string().max(1000).optional(),
      stationId: z.number().int().positive().nullable().optional(), companyIds: ids, employeeIds: ids,
    }), req)));
    api.post('/api/me/sms-alerts', async (req) => smsOutbox.setSmsAlerts(ctx, req.actor, body(z.object({ enabled: z.boolean() }), req).enabled));
    api.post('/api/notifications/:id/withdraw', async (req) => notify.withdraw(ctx, req.actor, params(req)));
    // Station fuel corrections: the vehicle could not take all the fuel. Asked by the attendant, authorized by the
    // station manager (on the terminal with their login and password, or from the manager view).
    api.get('/api/corrections', async (req) =>
      corrections.listCorrections(ctx, req.actor, z.object({ status: z.enum(['pending', 'applied', 'rejected', 'cancelled']).optional() }).parse(req.query).status));
    api.post('/api/redemptions/:id/correction', async (req) => {
      const b = body(z.object({
        gallons: z.number().min(0).max(100_000), reason: z.string().max(500),
        supervisor: z.object({ login: z.string().min(1).max(100), password: z.string().min(1).max(200) }).nullable().optional(),
      }), req);
      return corrections.requestCorrection(ctx, req.actor, params(req), b, req.ip);
    });
    api.post('/api/corrections/:id/decide', async (req) => {
      const b = body(z.object({ approve: z.boolean(), note: z.string().max(500).optional() }), req);
      return corrections.decideCorrection(ctx, req.actor, params(req), b.approve, b.note);
    });
    api.post('/api/corrections/:id/cancel', async (req) => corrections.cancelCorrection(ctx, req.actor, params(req)));
    // Fuel price changes (Bandari): many companies at once, approved by a second person, applied now or at a set time.
    api.get('/api/prices', async (req) => prices.overview(ctx, req.actor));
    const priceInput = z.object({
      grade, mode: z.enum(['set', 'shift']), value: z.number().refine((v) => v !== 0 && Math.abs(v) <= 1e6, 'Bad price'),
      companyIds: z.array(id).max(1000).nullable(),
    });
    api.post('/api/prices/preview', async (req) => {
      const b = body(priceInput, req);
      return prices.previewChange(ctx, req.actor, { grade: b.grade, mode: b.mode, valueMinor: Math.round(b.value * 100), companyIds: b.companyIds });
    });
    api.post('/api/prices/changes', async (req) => {
      const b = body(priceInput.extend({ effectiveAt: z.string().datetime({ offset: true }).nullable(), note: z.string().max(500) }), req);
      const at = b.effectiveAt ? new Date(b.effectiveAt).toISOString().replace('T', ' ').slice(0, 19) : null;
      return prices.proposeChange(ctx, req.actor, { grade: b.grade, mode: b.mode, valueMinor: Math.round(b.value * 100), companyIds: b.companyIds, effectiveAt: at, note: b.note });
    });
    api.post('/api/prices/changes/:id/decide', async (req) => {
      const b = body(z.object({ approve: z.boolean(), note: z.string().max(500).optional() }), req);
      return prices.decideChange(ctx, req.actor, params(req), b.approve, b.note);
    });
    api.post('/api/prices/changes/:id/cancel', async (req) => prices.cancelChange(ctx, req.actor, params(req)));
    // Every signed-in person: upcoming and recent price changes that concern them.
    api.get('/api/price-notices', async (req) => prices.notices(ctx, req.actor));
    // Console monitoring (distributor, read-only).
    api.get('/api/monitor/summary', async (req) => monitor.summary(ctx, req.actor));
    api.get('/api/monitor/transactions', async (req) => {
      const q = z.object({
        from: day.optional(), to: day.optional(), stationId: id.optional(), companyId: id.optional(),
        status: z.enum(['pending', 'approved', 'completed', 'cancelled', 'expired']).optional(),
        offline: z.enum(['true', 'false']).optional(), flagged: z.enum(['mismatch', 'attention']).optional(), q: z.string().max(60).optional(),
      }).parse(req.query);
      return monitor.transactions(ctx, req.actor, { ...q, offline: q.offline === undefined ? undefined : q.offline === 'true' });
    });
    api.get('/api/monitor/terminals', async (req) => monitor.terminals(ctx, req.actor));
    api.get('/api/monitor/phones', async (req) => monitor.phones(ctx, req.actor, z.object({ companyId: id.optional() }).parse(req.query)));
    api.post('/api/monitor/receipt-check', async (req) =>
      monitor.checkReceipt(ctx, req.actor, body(z.object({
        code: z.string().max(40), amount: z.number().nonnegative().max(1e9).optional(), gallons: z.number().nonnegative().max(1e6).optional(),
      }), req)));
    api.post('/api/employees/:id/recover', async (req) =>
      admin.recoverEmployee(ctx, req.actor, params(req), body(z.object({
        resetPin: z.boolean().default(false), resetDevice: z.boolean().default(false), tempPassword: z.string().min(8).optional(),
      }), req)));
    api.post('/api/employees/:id/return', async (req) =>
      exc.requestReturnToCompany(ctx, req.actor, {
        employeeId: params(req), ...body(z.object({ amount: money, note: z.string().min(2) }), req),
      }));
    api.post('/api/batches', async (req) =>
      alloc.createBatch(ctx, req.actor, body(z.object({
        companyId: id, title: z.string().min(2),
        lines: z.array(z.object({
          employeeId: id, amount: money.nullable().optional(), grade: grade.nullable().optional(), gallons: z.number().positive().max(100_000).nullable().optional(),
        }).refine((l) => (l.amount != null) !== (l.gallons != null), 'Give either an amount or gallons')).min(1).max(5000),
      }), req)));
    api.post('/api/batches/:id/submit', async (req) => alloc.submitBatch(ctx, req.actor, params(req)));
    api.post('/api/batches/:id/approve', async (req) => alloc.approveBatch(ctx, req.actor, params(req)));
    api.post('/api/batches/:id/reject', async (req) => alloc.rejectBatch(ctx, req.actor, params(req)));
    api.post('/api/batch-lines/:id/release', async (req) => alloc.releaseHeldLine(ctx, req.actor, params(req)));
    api.post('/api/batches/:id/recurring', async (req) =>
      alloc.makeRecurring(ctx, req.actor, params(req), body(z.object({ dayOfMonth: z.number().int().min(1).max(28) }), req).dayOfMonth));
    api.post('/api/recurring/:id/status', async (req) =>
      alloc.setRecurringStatus(ctx, req.actor, params(req), body(z.object({ status: z.enum(['active', 'paused', 'cancelled']) }), req).status));
    api.post('/api/recurring/run', async (req) => alloc.runRecurring(ctx, req.actor));

    // ---- station app
    api.get('/api/station/state', async (req) => {
      const shift = red.currentShift(ctx, req.actor);
      return {
        shift,
        redemptions: shift ? red.listRedemptions(ctx, { shiftId: shift.id }) : [],
        terminal: req.actor.terminalId ? ctx.db.get('SELECT * FROM terminals WHERE id = ?', req.actor.terminalId) : null,
      };
    });
    api.get('/api/sales/summary', async (req) => {
      const q = z.object({ days: z.coerce.number().int().min(1).max(366).default(30), stationId: id.optional(), grade: grade.optional(), companyId: id.optional() }).parse(req.query);
      return reports.salesSummary(ctx, req.actor, q);
    });
    api.post('/api/stations/targets', async (req) => reports.setStationTargets(ctx, req.actor,
      body(z.object({ targets: z.array(z.object({ stationId: id, gallons: z.number().nonnegative().max(10_000_000).nullable() })).max(500) }), req).targets));
    api.get('/api/shifts/:id', async (req) => red.shiftDetail(ctx, req.actor, params(req)));
    api.get('/api/stations/:id/fuelings', async (req) => {
      const q = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), grade: grade.optional(), companyId: id.optional() }).parse(req.query);
      return reports.stationFuelings(ctx, req.actor, params(req), q);
    });
    api.get('/api/stations/:id/overview', async (req) => reports.stationOverview(ctx, req.actor, params(req)));
    api.post('/api/shifts/open', async (req) => red.openShift(ctx, req.actor));
    api.post('/api/shifts/close', async (req) =>
      red.closeShift(ctx, req.actor, body(z.object({ pumpTotals: gradeMap, posTotals: gradeMap }), req)));
    api.post('/api/redemptions', async (req) =>
      red.createRequest(ctx, req.actor, body(z.object({ grade, pump: z.number().int().positive(), gallons: z.number().positive().optional(), amount: money.optional() }), req)));
    api.get('/api/redemptions/:id', async (req) => {
      const r = red.getRedemption(ctx, params(req));
      const a = req.actor;
      const ok = DISTRIBUTOR.includes(a.role) || r.terminal_id === a.terminalId || r.station_id === a.stationId || r.employee_id === a.employeeId;
      if (!ok) throw new AppError(404, 'not_found', 'Redemption not found');
      return r;
    });
    api.get('/api/station/offline-pack', async (req) => stationOffline.offlinePack(ctx, req.actor));
    api.post('/api/station/heartbeat', async (req) =>
      stationOffline.heartbeat(ctx, req.actor, body(z.object({
        queued: z.number().int().min(0).max(100_000), queuedMinor: z.number().int().min(0).max(1e12), oldestQueuedAt: z.string().max(40).nullable(),
      }), req)));
    api.post('/api/station/offline-sync', async (req) => {
      const sale = z.object({
        clientId: z.string().min(8).max(64), code: z.string().min(4).max(40), nonce: z.string().min(4).max(64),
        shiftId: id, grade: z.string(), pump: z.number().int().positive(),
        requestedMinor: z.number().int().positive().nullable(), requestedMgal: z.number().int().positive().nullable(),
        priceMinor: z.number().int().positive(), currency: z.string().length(3),
        approvedMinor: z.number().int().positive(), approvedMgal: z.number().int().nonnegative(),
        dispensedMgal: z.number().int().nonnegative(), chargedMinor: z.number().int().positive(),
        token: z.string().min(10).max(2000), approvedAt: z.string(), completedAt: z.string(),
      });
      return stationOffline.syncOfflineSales(ctx, req.actor, body(z.object({ sales: z.array(sale).max(500) }), req).sales);
    });
    api.post('/api/redemptions/:id/challenge', async (req) => red.refreshChallenge(ctx, req.actor, params(req)));
    api.post('/api/redemptions/:id/authorize', async (req) =>
      red.authorizeRequest(ctx, req.actor, params(req), body(z.object({ token: z.string().min(10).max(2000) }), req).token));
    api.post('/api/redemptions/:id/complete', async (req) =>
      red.completeRequest(ctx, req.actor, params(req), body(z.object({ gallons: z.number().positive().optional(), amount: money.optional() }), req)));
    api.post('/api/redemptions/:id/cancel', async (req) => red.cancelRequest(ctx, req.actor, params(req)));

    // ---- employee app
    api.get('/api/wallet', async (req) => reports.wallet(ctx, req.actor));
    api.post('/api/wallet/enroll', async (req) =>
      admin.enrollDevice(ctx, req.actor, body(z.object({
        password: z.string(), publicKeyJwk: z.record(z.string(), z.unknown()).refine(fewKeys(20), 'Too many entries'), pinKey: z.string().max(100),
      }), req)));
    api.post('/api/redemptions/:id/dispute', async (req) =>
      exc.raiseDispute(ctx, req.actor, params(req), body(z.object({ reason: z.string().min(3) }), req).reason));

    // ---- exceptions
    api.get('/api/exceptions', async (req) => exc.listExceptions(ctx, req.actor, z.object({ status: z.string().optional() }).parse(req.query).status));
    api.post('/api/exceptions/:id/propose', async (req) => {
      const proposal = body(z.discriminatedUnion('action', [
        z.object({ action: z.literal('accept_variance'), note: z.string().min(3) }),
        z.object({ action: z.literal('acknowledge'), note: z.string().min(3) }),
        z.object({ action: z.literal('reverse'), amount: money, note: z.string().min(3) }),
        z.object({ action: z.literal('reject_dispute'), note: z.string().min(3) }),
      ]), req);
      return exc.propose(ctx, req.actor, params(req), proposal);
    });
    // AI summary and reply drafts for a dispute (changes nothing), and replies sent to the employee.
    api.post('/api/exceptions/:id/ai-summary', async (req) => disputeAi.adviseOnDispute(ctx, req.actor, params(req), requestLang(req.headers)));
    api.post('/api/exceptions/:id/reply', async (req) =>
      disputeAi.replyToDispute(ctx, req.actor, params(req), body(z.object({ text: z.string().trim().min(3).max(2000) }), req).text));
    api.post('/api/exceptions/:id/decide', async (req) => {
      const input = body(z.object({ approve: z.boolean(), note: z.string().optional() }), req);
      return exc.decide(ctx, req.actor, params(req), input.approve, input.note);
    });
  });

  // ------------------------------------------------------------------- web app
  if (opts.staticDir && existsSync(opts.staticDir)) {
    app.register(fastifyStatic, { root: opts.staticDir, wildcard: false });
    app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
      if (req.url.startsWith('/api/')) return reply.status(404).send({ error: 'not_found', message: localize('No such endpoint', requestLang(req.headers)) });
      return reply.sendFile('index.html');
    });
  }

  return app;
}
