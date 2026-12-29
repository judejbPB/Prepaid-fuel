import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { DEMO_PASSWORD, seedDemo } from '../src/demo.js';
import { attachDemoPersistence, DEMO_VERSION_HEADER, PersistentDemo, type SnapshotStore } from '../src/demo-persist.js';

/** In-memory stand-in for Vercel Blob with conditional writes. */
function memoryStore(): SnapshotStore & { saves: number; remove(): void } {
  let data: { bytes: Uint8Array; version: string } | null = null;
  let n = 0;
  return {
    saves: 0,
    /** Like deleting the blob from the Vercel dashboard. */
    remove() { data = null; },
    async version() { return data?.version ?? null; },
    async load() { return data ? { bytes: data.bytes.slice(), version: data.version } : null; },
    async save(bytes, expected) {
      if ((data?.version ?? null) !== expected) return null;
      data = { bytes: bytes.slice(), version: `v${++n}` };
      this.saves++;
      return data.version;
    },
  };
}

/** One serverless instance: its own local file, the shared store, and the same request wrapping as the handler. */
async function instance(store: SnapshotStore, opts: { recheckMs?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bousol-demo-'));
  const demo = new PersistentDemo(store, join(dir, 'demo.db'), seedDemo, () => {}, opts.recheckMs);
  const app = buildApp(demo.ctx, { demoReset: () => demo.requestReset() });
  attachDemoPersistence(app, demo);
  await demo.init();
  await app.ready();
  const call = async (method: 'GET' | 'POST', url: string, o: { body?: any; headers?: Record<string, string> } = {}) => {
    const res = await app.inject({ method, url, payload: o.body, headers: o.headers });
    return { status: res.statusCode, json: res.json(), version: res.headers[DEMO_VERSION_HEADER] as string | undefined };
  };
  return Object.assign(call, { demo, app });
}

describe('persistent hosted demo', () => {
  it('seeds once, and every instance shares sign-ins and data', async () => {
    const store = memoryStore();
    // Like the browser: every request echoes the last snapshot version the client saw.
    let seen: string | undefined;
    const client = (inst: Awaited<ReturnType<typeof instance>>) =>
      async (method: 'GET' | 'POST', url: string, o: { body?: any; headers?: Record<string, string> } = {}) => {
        const r = await inst(method, url, { ...o, headers: { ...o.headers, ...(seen ? { [DEMO_VERSION_HEADER]: seen } : {}) } });
        seen = r.version ?? seen;
        return r;
      };
    const a = client(await instance(store));
    const b = client(await instance(store)); // started later: loads A's snapshot instead of seeding its own
    expect(store.saves).toBe(1);

    const act = await a('POST', '/api/terminals/activate', { body: { code: 'STATION2' } });
    const headers = { 'x-terminal-key': act.json.terminalKey };
    const login = await a('POST', '/api/auth/login', { body: { login: 'attendant2@bousol', password: DEMO_PASSWORD }, headers });
    expect(login.status).toBe(200);
    const auth = { ...headers, authorization: `Bearer ${login.json.token}` };

    // The next request lands on the other instance: the session is there.
    expect((await b('GET', '/api/me', { headers: auth })).status).toBe(200);
    const shift = await b('POST', '/api/shifts/open', { headers: auth });
    expect(shift.status).toBe(200);

    // A cold start after that still knows the session and the open shift.
    const c = client(await instance(store));
    const req = await c('POST', '/api/redemptions', { body: { grade: 'diesel', pump: 1, amount: 1500 }, headers: auth });
    expect(req.status).toBe(200);
    expect((await a('GET', `/api/redemptions/${req.json.id}`, { headers: auth })).json.status).toBe('pending');
  });

  it('does not upload when a request changed nothing', async () => {
    const store = memoryStore();
    const a = await instance(store);
    const before = store.saves;
    await a('GET', '/api/health');
    await a('GET', '/api/me'); // refused without a session; nothing stored
    expect(store.saves).toBe(before);
    // A failed sign-in is stored on purpose (it counts towards the lock), so it is saved.
    await a('POST', '/api/auth/login', { body: { login: 'nobody', password: 'x' } });
    expect(store.saves).toBe(before + 1);
  });
});

describe('persistent hosted demo: consistency', () => {
  it('serves a fresh sign-in on another instance right away, even inside its recheck window', async () => {
    const store = memoryStore();
    const a = await instance(store, { recheckMs: 60_000 });
    const b = await instance(store, { recheckMs: 60_000 });
    await b('GET', '/api/health'); // b is warm and would otherwise trust its copy for a minute
    const login = await a('POST', '/api/auth/login', { body: { login: 'admin@bousol', password: DEMO_PASSWORD } });
    const auth = { authorization: `Bearer ${login.json.token}` };
    // Without the version the client saw, b still serves its own (older) copy...
    expect((await b('GET', '/api/me', { headers: auth })).status).toBe(401);
    // ...with it, b catches up before answering.
    const me = await b('GET', '/api/me', { headers: { ...auth, [DEMO_VERSION_HEADER]: login.version! } });
    expect(me.status).toBe(200);
  });

  it('reports a write lost to a concurrent save as an error, never as success', async () => {
    const store = memoryStore();
    const a = await instance(store, { recheckMs: 60_000 });
    const b = await instance(store, { recheckMs: 60_000 });
    // Make b's next write race a save by a: b checks the store, then a saves before b does.
    const realVersion = store.version.bind(store);
    let raced = false;
    store.version = async () => {
      const v = await realVersion();
      if (!raced) { raced = true; await a('POST', '/api/auth/login', { body: { login: 'admin@bousol', password: DEMO_PASSWORD } }); }
      return v;
    };
    const res = await b('POST', '/api/auth/login', { body: { login: 'treasury@bousol', password: DEMO_PASSWORD } });
    expect(res).toMatchObject({ status: 503, json: { error: 'busy' } });
    // b dropped its unsaved copy and now serves the winning snapshot.
    expect(b.demo.currentVersion).toBe(await realVersion());
  });
});

describe('persistent hosted demo: starting over', () => {
  const signIn = async (inst: Awaited<ReturnType<typeof instance>>, login = 'admin@bousol') => {
    const r = await inst('POST', '/api/auth/login', { body: { login, password: DEMO_PASSWORD } });
    expect(r.status).toBe(200);
    return { authorization: `Bearer ${r.json.token}` };
  };
  const loginRows = (inst: Awaited<ReturnType<typeof instance>>) =>
    Number(inst.demo.ctx.db.get("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'login%'").n);

  it('re-seeds a warm instance when the snapshot is deleted from the store, and never uploads the old data again', async () => {
    const store = memoryStore();
    const a = await instance(store, { recheckMs: 60_000 });
    const b = await instance(store, { recheckMs: 60_000 });
    const auth = await signIn(a);
    expect(loginRows(a)).toBeGreaterThan(0);
    const old = a.demo.currentVersion;

    store.remove();
    // The next write on a warm instance starts the demo over instead of failing or restoring the old copy.
    const res = await a('POST', '/api/auth/login', { body: { login: 'treasury@bousol', password: DEMO_PASSWORD } });
    expect(res.status).toBe(200);
    expect(a.demo.currentVersion).not.toBe(old);
    expect(await store.version()).toBe(a.demo.currentVersion);
    // The old session belonged to the deleted database.
    expect((await a('GET', '/api/me', { headers: auth })).status).toBe(401);

    // The other warm instance follows on its next check, rather than seeding a second copy.
    const savesBefore = store.saves;
    expect((await b('GET', '/api/me', { headers: { ...auth, [DEMO_VERSION_HEADER]: res.version! } })).status).toBe(401);
    expect(b.demo.currentVersion).toBe(a.demo.currentVersion);
    expect(store.saves).toBe(savesBefore);
  });

  it('re-seeds on a plain read once the recheck window has passed', async () => {
    const store = memoryStore();
    const a = await instance(store, { recheckMs: 0 });
    const auth = await signIn(a);
    store.remove();
    expect((await a('GET', '/api/me', { headers: auth })).status).toBe(401);
    expect(await store.version()).toBe(a.demo.currentVersion);
    expect(loginRows(a)).toBe(0);
  });

  it('lets the distributor admin start the demo over for every instance', async () => {
    const store = memoryStore();
    const a = await instance(store, { recheckMs: 60_000 });
    const b = await instance(store, { recheckMs: 60_000 });
    const admin = await signIn(a);
    const treasury = await signIn(a, 'treasury@bousol');

    expect((await a('POST', '/api/demo/reset', { headers: treasury })).status).toBe(403);
    const res = await a('POST', '/api/demo/reset', { headers: admin });
    expect(res.status).toBe(200);
    expect(res.version).toBe(await store.version());
    expect(loginRows(a)).toBe(0);
    // Every session is gone, on this instance and on the other once it sees the new version.
    expect((await a('GET', '/api/me', { headers: admin })).status).toBe(401);
    expect((await b('GET', '/api/me', { headers: { ...treasury, [DEMO_VERSION_HEADER]: res.version! } })).status).toBe(401);
    expect(b.demo.currentVersion).toBe(res.version);
    // The fresh demo works as before.
    await signIn(b);
  });

  it('refuses every route, the reset included, to a caller who is not signed in', async () => {
    const a = await instance(memoryStore());
    await a.app.ready();
    const PUBLIC = new Set(['/api/health', '/api/app', '/api/auth/login', '/api/auth/two-step/verify', '/api/terminals/activate']);
    const routes = a.app.routeList.filter((r) => r.url.startsWith('/api/') && !PUBLIC.has(r.url) && r.method !== 'HEAD' && r.method !== 'OPTIONS');
    expect(routes.some((r) => r.url === '/api/demo/reset')).toBe(true);
    const open: string[] = [];
    for (const r of routes) {
      const res = await a.app.inject({ method: r.method as any, url: r.url.replace(/:[a-zA-Z]+/g, '1'), payload: r.method === 'GET' ? undefined : {} });
      if (res.statusCode !== 401) open.push(`${r.method} ${r.url} → ${res.statusCode}`);
    }
    expect(open).toEqual([]);
  });
});
