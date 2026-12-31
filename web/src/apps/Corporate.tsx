import { ReportsAssistant } from './assistant';
import { NotificationsPage } from './notifications';
import { CompanyUsage } from './usage';
import { CompanyMap } from './station-map';
import { useMemo, useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { api, cap, date, gal, money, when, FUELS } from '../api';
import { Authed, Empty, Kpi, Modal, PageHead, Shell, Status, useAction, useLoad, useMe } from '../ui';
import { NewFundingModal } from './Distributor';
import { RefundsTable } from './finance';
import { t } from '../i18n';
import { RestrictionsModal, RulesChips } from './restrictions';
import { InviteDriversModal } from './driver-app';
import { ImportRosterModal } from './pilot';

const c = api('corporate');

/** "≈ 3,759 gal diesel · 4,385 gal gasoline" — reference only. */
const gallonsRef = (ref: Record<string, number>) =>
  Object.entries(ref ?? {}).map(([g, m]) => t('≈ {n} gal {grade}', { n: gal(m), grade: cap(g) })).join(' · ');

export default function Corporate() {
  return (
    <Authed surface="corporate">
      <Shell surface="corporate" nav={[
        ['/corporate', t('Dashboard')],
        { label: t('Drivers & allocations'), items: [['/corporate/allocations', t('Allocations')], ['/corporate/employees', t('Employees')], ['/corporate/messages', t('Messages to drivers')]] },
        { label: t('Reports'), items: [['/corporate/usage', t('Fuel usage')], ['/corporate/statement', t('Statement')], ['/corporate/map', t('Station map')], ['/corporate/assistant', t('Ask the figures')]] },
      ]}>
        <Routes>
          <Route index element={<Overview />} />
          <Route path="usage" element={<CompanyUsage />} />
          <Route path="map" element={<CompanyMap />} />
          <Route path="allocations" element={<Allocations />} />
          <Route path="employees" element={<Employees />} />
          <Route path="messages" element={<NotificationsPage surface="corporate" />} />
          <Route path="statement" element={<Statement />} />
          <Route path="assistant" element={<ReportsAssistant surface="corporate" />} />
        </Routes>
      </Shell>
    </Authed>
  );
}

const useDashboard = () => {
  const me = useMe();
  return useLoad(() => c.get(`/api/companies/${me.companyId}/dashboard`), [me.companyId], 20000);
};

function Overview() {
  const me = useMe();
  const { data, reload } = useDashboard();
  const [funding, setFunding] = useState(false);
  const [refunding, setRefunding] = useState<any>(null);
  const [refundKey, setRefundKey] = useState(0);
  if (!data) return null;
  const k = data.kpis;
  return (
    <>
      <PageHead eyebrow={t('Corporate client portal · {name}', { name: data.company.name })} title={t('Fuel benefit overview')}>
        <button onClick={() => setFunding(true)}>{t('Fund account')}</button>
      </PageHead>
      {data.company.status === 'frozen' && <div className="banner bad" style={{ marginBottom: 16 }}>{t('Your program is frozen by the distributor. Allocations and fueling are paused.')}</div>}
      <div className="grid g4">
        <Kpi to="/corporate/allocations" label={t('Unallocated')} value={money(k.unallocated_minor)} sub={gallonsRef(k.unallocated_gallons_ref) || t('Fund your account to start')} />
        <Kpi to="/corporate/allocations" label={t('Batch ready')} value={money(k.batch_ready_minor)} sub={t('Drafts and batches awaiting approval')} />
        <Kpi to="/corporate/allocations" label={t('Recurring')} value={k.recurring ? t('Monthly') : t('Off')} sub={k.recurring ? (k.recurring.status === 'paused' ? t('Paused — {reason}', { reason: k.recurring.pause_reason ?? '' }) : t('Day {day} each month', { day: k.recurring.day_of_month })) : t('Make a posted batch recurring')} />
        <Kpi to="/corporate/usage" label={t('In employee wallets')} value={money(k.allocated_minor)} sub={t('{spent} spent · {gal} gal to date', { spent: money(k.redeemed_minor), gal: gal(k.redeemed_mgal, 1) })} />
      </div>
      <div className="grid g2 mt">
        <div className="card white">
          <h2>{t('Funding')}</h2>
          <table><thead><tr><th>{t('Reference')}</th><th className="r">{t('Amount')}</th><th>{t('Status')}</th></tr></thead><tbody>
            {data.funding.map((f: any) => (
              <tr key={f.id}><td className="mono">{f.reference}</td><td className="r num">{money(f.amount_minor, f.currency)}</td><td><Status s={f.status} /></td></tr>
            ))}
          </tbody></table>
          {!data.funding.length && <Empty>{t('No funding yet.')}</Empty>}
        </div>
        <div className="card white">
          <h2>{t('Funded lots')}</h2>
          <table><thead><tr><th>{t('Lot')}</th><th className="r">{t('Cleared')}</th><th className="r">{t('Unallocated')}</th><th>{t('Expires')}</th><th></th></tr></thead><tbody>
            {data.lots.map((l: any) => (
              <tr key={l.id}><td className="mono">{l.code}</td><td className="r num">{money(l.amount_minor, l.currency)}</td>
                <td className="r num">{money(l.unallocated_minor, l.currency)}</td><td>{date(l.expires_on)} {l.status !== 'active' && <Status s={l.status} />}</td>
                <td className="r">{me.role === 'co_approver' && l.status === 'active' && l.unallocated_minor > 0 && <button className="sm ghost" onClick={() => setRefunding(l)}>{t('Request refund')}</button>}</td></tr>
            ))}
          </tbody></table>
          {!data.lots.length && <Empty>{t('Lots appear once your deposit is verified and activated.')}</Empty>}
          <p className="small muted" style={{ marginTop: 8 }}>{t('Contract prices, applied at the pump: {prices}', { prices: data.contracts.map((p: any) => `${cap(p.grade)} ${money(p.price_minor, p.currency)}/gal`).join(' · ') })}</p>
        </div>
      </div>
      <h2 className="mt2" style={{ marginBottom: 12 }}>{t('Refunds')}</h2>
      <RefundsTable key={refundKey} surface="corporate" />
      {refunding && <RequestRefund lot={refunding} onClose={() => setRefunding(null)} onDone={() => { setRefunding(null); setRefundKey((n) => n + 1); reload(); }} />}
      {funding && <NewFundingModal surface="corporate" companyId={me.companyId!} onClose={() => setFunding(false)} onDone={() => { setFunding(false); reload(); }} />}
    </>
  );
}

function Allocations() {
  const me = useMe();
  const { data, reload } = useDashboard();
  const [building, setBuilding] = useState(false);
  const { busy, run } = useAction();
  const act = async (path: string, msg: string, body: unknown = {}) => { if (await run(() => c.post(path, body), msg)) reload(); };
  if (!data) return null;
  const approver = me.role === 'co_approver';
  return (
    <>
      <PageHead eyebrow={t('Step 03 · Allocate')} title={t('Allocate fuel money without touching funding')}>
        <button onClick={() => setBuilding(true)}>{t('New allocation batch')}</button>
      </PageHead>
      <div className="banner" style={{ marginBottom: 16 }}>
        <span className="grow small">{t('Batches over {amount} need a second person to approve. Records sharing a phone number are held for review.', { amount: money(data.company.approval_threshold_minor) })} {t('Unallocated:')} <b>{money(data.kpis.spendable_unallocated_minor)}</b></span>
      </div>
      <div className="stack">
        {data.batches.map((b: any) => (
          <div className="card" key={b.id}>
            <div className="row between">
              <h2 style={{ margin: 0 }}>{t('Allocation batch #{id} · {title}', { id: b.id, title: b.title })}</h2>
              <Status s={b.status} />
            </div>
            <div className="table-wrap mt">
              <table>
                <thead><tr><th>{t('Employee')}</th><th>{t('Dept')}</th><th className="r">{t('Amount')}</th><th>{t('Status')}</th><th></th></tr></thead>
                <tbody>
                  {b.lines.map((l: any) => (
                    <tr key={l.id}><td><b>{l.employee_name}</b></td><td>{l.dept}</td><td className="r num"><b>{money(l.amount_minor)}</b>{(l.grade || l.mgal != null) && <div className="small muted">{l.mgal != null ? `${gal(l.mgal, 1)} gal ` : ''}{l.grade ? cap(l.grade) : ''}</div>}</td>
                      <td><Status s={l.status === 'posted' ? 'posted' : l.status} />{l.hold_reason && <span className="small muted"> {l.hold_reason}</span>}</td>
                      <td className="r">{l.status === 'held' && approver && b.status !== 'posted' && b.status !== 'rejected' && (
                        <button className="sm secondary" disabled={busy} onClick={() => act(`/api/batch-lines/${l.id}/release`, t('Record released into batch'))}>{t('Verified — release')}</button>
                      )}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="small muted" style={{ marginTop: 8 }}>
              {t('{amount} ready', { amount: money(b.ready_minor) })}{b.held_count ? t(' · {n} record(s) held for review', { n: b.held_count }) : ''}
              {b.recurring_id ? t(' · from recurring schedule') : ''}{t(' · prepared by {name}', { name: b.prepared_by_name ?? t('schedule') })}{b.approved_by_name ? t(' · approved by {name}', { name: b.approved_by_name }) : ''}
              {b.posted_at ? t(' · posted {when}', { when: when(b.posted_at) }) : ''}
            </p>
            {b.status === 'draft' && (
              <div className="callout mt"><span className="grow">{t('Prepared by {name}', { name: b.prepared_by_name })}{b.ready_minor > data.company.approval_threshold_minor ? t(' · needs a second approver') : ''}</span>
                <button className="sm secondary" style={{ color: '#fff', borderColor: '#fff' }} disabled={busy} onClick={() => act(`/api/batches/${b.id}/reject`, t('Batch discarded'))}>{t('Discard')}</button>
                <button disabled={busy} onClick={() => act(`/api/batches/${b.id}/submit`, b.ready_minor > data.company.approval_threshold_minor ? t('Sent for approval') : t('Batch posted'))}>
                  {b.ready_minor > data.company.approval_threshold_minor ? t('Send for approval') : t('Post allocation')}
                </button></div>
            )}
            {b.status === 'pending_approval' && (
              <div className="callout mt"><span className="grow">{t('Prepared by {name}', { name: b.prepared_by_name })}{t(' · needs a second approver')}</span>
                {approver && b.prepared_by !== me.userId ? <>
                  <button className="sm secondary" style={{ color: '#fff', borderColor: '#fff' }} disabled={busy} onClick={() => act(`/api/batches/${b.id}/reject`, t('Batch rejected'))}>{t('Reject')}</button>
                  <button disabled={busy} onClick={() => act(`/api/batches/${b.id}/approve`, t('Approved and posted'))}>{t('Approve & post')}</button>
                </> : <span className="small">{t('Waiting for another approver')}</span>}</div>
            )}
            {b.status === 'posted' && approver && !b.recurring_id && !data.recurring.some((r: any) => r.source_batch_id === b.id && r.status !== 'cancelled') && (
              <div className="row mt"><button className="sm secondary" disabled={busy} onClick={() => {
                const day = Number(prompt(t('Repeat on which day of each month (1–28)?'), '1'));
                if (day) act(`/api/batches/${b.id}/recurring`, t('Recurring monthly benefit created'), { dayOfMonth: day });
              }}>{t('Make recurring monthly')}</button></div>
            )}
          </div>
        ))}
        {!data.batches.length && <Empty>{t('No allocation batches yet.')}</Empty>}
      </div>
      <div className="card white mt">
        <div className="row between"><h2 style={{ margin: 0 }}>{t('Recurring benefits')}</h2>
          {approver && <button className="sm secondary" disabled={busy} onClick={() => act('/api/recurring/run', t('Due schedules processed'))}>{t('Run due now')}</button>}</div>
        <table className="mt"><thead><tr><th>{t('Benefit')}</th><th>{t('Day')}</th><th>{t('Last run')}</th><th>{t('Status')}</th><th></th></tr></thead><tbody>
          {data.recurring.map((r: any) => (
            <tr key={r.id}><td>{r.title}<div className="small muted">{t('{n} employees', { n: JSON.parse(r.template_json).length })}</div></td><td>{r.day_of_month}</td><td>{r.last_period ?? '—'}</td>
              <td><Status s={r.status} />{r.pause_reason && <div className="small muted">{r.pause_reason}</div>}</td>
              <td className="r">{approver && r.status !== 'cancelled' && <div className="row" style={{ justifyContent: 'flex-end' }}>
                {r.status === 'paused' ? <button className="sm" onClick={() => act(`/api/recurring/${r.id}/status`, t('Resumed'), { status: 'active' })}>{t('Resume')}</button>
                  : <button className="sm secondary" onClick={() => act(`/api/recurring/${r.id}/status`, t('Paused'), { status: 'paused' })}>{t('Pause')}</button>}
                <button className="sm ghost" onClick={() => act(`/api/recurring/${r.id}/status`, t('Cancelled'), { status: 'cancelled' })}>{t('Cancel')}</button></div>}</td></tr>
          ))}
        </tbody></table>
        {!data.recurring.length && <Empty>{t('Recurring monthly benefits pause automatically when the funded balance is too low.')}</Empty>}
      </div>
      {building && <BatchBuilder contracts={data.contracts} onClose={() => setBuilding(false)} onDone={() => { setBuilding(false); reload(); }} />}
    </>
  );
}

type Unit = 'htg' | 'gal';
interface BatchRow { on: boolean; amount: string; grade: string; unit: Unit }

/**
 * A batch of allocations. Each line is for any fuel (an amount in HTG) or for one fuel: diesel, premium diesel or
 * gasoline, in HTG or in gallons. Gallons are valued at the company's contract price for that fuel, and money for
 * one fuel can only be spent on that fuel.
 */
function BatchBuilder({ contracts, onClose, onDone }: { contracts: any[]; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const employees = useLoad(() => c.get(`/api/companies/${me.companyId}/employees`), []);
  const [title, setTitle] = useState(t('Monthly fuel benefit'));
  const [rows, setRows] = useState<Record<number, BatchRow>>({});
  const [bulk, setBulk] = useState<Omit<BatchRow, 'on'>>({ amount: '5000', grade: '', unit: 'htg' });
  const { busy, run } = useAction();
  const active = (employees.data ?? []).filter((e: any) => e.status === 'active');
  const priced = FUELS.filter((g) => contracts.some((k: any) => k.grade === g));
  const price = (g: string) => contracts.find((k: any) => k.grade === g)?.price_minor as number | undefined;
  const row = (id: number): BatchRow => rows[id] ?? { on: false, ...bulk };
  const setRow = (id: number, patch: Partial<BatchRow>) => {
    const next = { ...row(id), ...patch };
    if (!next.grade) next.unit = 'htg'; // gallons need a fuel
    setRows({ ...rows, [id]: next });
  };
  const lines = useMemo(() => active.filter((e: any) => row(e.id).on).map((e: any) => {
    const r = row(e.id);
    const n = Number(r.amount);
    return r.unit === 'gal'
      ? { employeeId: e.id, grade: r.grade, gallons: n, value: price(r.grade) ? Math.round(n * price(r.grade)!) : 0 }
      : { employeeId: e.id, grade: r.grade || null, amount: n, value: Math.round(n * 100) };
  }), [rows, active, bulk]);
  const total = lines.reduce((s: number, l: any) => s + (l.value || 0), 0);
  const gallonsByFuel = FUELS.map((g) => [g, lines.filter((l: any) => l.grade === g && l.gallons).reduce((s: number, l: any) => s + l.gallons, 0)] as const).filter(([, n]) => n > 0);
  const submit = async () => {
    const body = { companyId: me.companyId, title, lines: lines.map(({ value, ...l }: any) => l) };
    if (await run(() => c.post('/api/batches', body), t('Draft batch created'))) onDone();
  };
  const fuelSelect = (value: string, onChange: (g: string) => void, label?: string) => (
    <select value={value} aria-label={label ?? t('Fuel')} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t('Any fuel')}</option>
      {priced.map((g) => <option key={g} value={g}>{cap(g)}</option>)}
    </select>
  );
  const unitSelect = (value: Unit, grade: string, onChange: (u: Unit) => void) => (
    <select value={value} aria-label={t('Unit')} disabled={!grade} onChange={(e) => onChange(e.target.value as Unit)}>
      <option value="htg">HTG</option>
      <option value="gal">gal</option>
    </select>
  );
  return (
    <Modal title={t('New allocation batch')} onClose={onClose}>
      <div className="stack">
        <label>{t('Title')}<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
          <label style={{ flex: '1 1 140px' }}>{t('Fuel')}{fuelSelect(bulk.grade, (g) => setBulk({ ...bulk, grade: g, unit: g ? bulk.unit : 'htg' }), t('Default fuel'))}</label>
          <label style={{ flex: '1 1 110px' }}>{t('Default quantity')}<input type="number" min="0" step="0.01" value={bulk.amount} onChange={(e) => setBulk({ ...bulk, amount: e.target.value })} /></label>
          <label style={{ flex: '0 1 110px' }}>{t('Unit')}{unitSelect(bulk.unit, bulk.grade, (u) => setBulk({ ...bulk, unit: u }))}</label>
          <button className="sm secondary" onClick={() => setRows(Object.fromEntries(active.map((e: any) => [e.id, { on: true, ...bulk }])))}>{t('Select all')}</button>
        </div>
        <div style={{ maxHeight: 340, overflow: 'auto' }}>
          <table><tbody>
            {active.map((e: any) => {
              const r = row(e.id);
              return (
                <tr key={e.id}>
                  <td><input type="checkbox" style={{ width: 'auto' }} checked={r.on} onChange={(ev) => setRow(e.id, { on: ev.target.checked })} /></td>
                  <td>{e.name}<div className="small muted">{e.dept}{e.duplicate_phone ? t(' · shares phone (will be held)') : ''}</div></td>
                  <td style={{ width: 170 }}>{fuelSelect(r.grade, (g) => setRow(e.id, { grade: g }))}</td>
                  <td style={{ width: 96 }}><input type="number" min="0" step="0.01" aria-label={t('Quantity')} value={r.amount} onChange={(ev) => setRow(e.id, { amount: ev.target.value })} /></td>
                  <td style={{ width: 84 }}>{unitSelect(r.unit, r.grade, (u) => setRow(e.id, { unit: u }))}</td>
                </tr>
              );
            })}
          </tbody></table>
        </div>
        <p className="small muted">
          {t('{n} employees', { n: lines.length })} · {money(total)}
          {gallonsByFuel.map(([g, n]) => ` · ${n.toLocaleString()} gal ${cap(g)}`).join('')}.{' '}
          {t('Gallons are valued at your contract price for that fuel. Money given for one fuel can only be used for that fuel; "Any fuel" can be used for any. Each employee also stays within their restrictions. Nothing moves until the batch is posted.')}
        </p>
        <button disabled={busy || !lines.length || lines.some((l: any) => !(l.value > 0))} onClick={submit}>{t('Save draft')}</button>
      </div>
    </Modal>
  );
}

function Employees() {
  const me = useMe();
  const { data, reload } = useLoad(() => c.get(`/api/companies/${me.companyId}/employees`), []);
  const [adding, setAdding] = useState(false);
  const [recovering, setRecovering] = useState<any>(null);
  const [returning, setReturning] = useState<any>(null);
  const [restricting, setRestricting] = useState<any>(null);
  const [inviting, setInviting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [requirePlate, setRequirePlate] = useState(!!me.company?.require_plate);
  const { busy, run } = useAction();
  const approver = me.role === 'co_approver';
  const togglePlate = async () => {
    const next = !requirePlate;
    const res = await run(() => c.post(`/api/companies/${me.companyId}/require-plate`, { required: next }));
    if (!res) return;
    setRequirePlate(next);
    reload();
    if (next && res.driversWithoutPlate > 0) alert(t('{n} active drivers have no plate yet. They cannot fuel until you add one under Restrictions.', { n: res.driversWithoutPlate }));
  };
  const freeze = async (e: any) => {
    if (await run(() => c.post('/api/freeze', { entity: 'employee', id: e.id, frozen: e.status !== 'frozen', reason: 'Company request' }), e.status === 'frozen' ? t('Wallet reactivated') : t('Wallet frozen'))) reload();
  };
  return (
    <>
      <PageHead eyebrow={t('Roster')} title={t('Employees')}>
        {approver && <label className="row small" style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={requirePlate} disabled={busy} onChange={togglePlate} /> {t('Every driver needs a vehicle plate')}
        </label>}
        <button className="secondary" onClick={() => setInviting(true)}>{t('Driver app')}</button>
        <button className="secondary" onClick={() => setImporting(true)}>{t('Import from Excel')}</button>
        <button onClick={() => setAdding(true)}>{t('Add employee')}</button>
      </PageHead>
      {importing && <ImportRosterModal companyId={me.companyId!} company={me.company?.name ?? ''} onClose={() => setImporting(false)} onDone={reload} />}
      {inviting && <InviteDriversModal company={me.company?.name ?? ''} onClose={() => setInviting(false)} />}
      <div className="card white table-wrap">
        <table>
          <thead><tr><th>{t('Name')}</th><th>{t('Dept')}</th><th>{t('Phone')}</th><th className="r">{t('Available')}</th><th>{t('Restrictions')}</th><th>{t('Wallet')}</th><th>{t('Status')}</th><th></th></tr></thead>
          <tbody>
            {data?.map((e: any) => (
              <tr key={e.id}>
                <td><b>{e.name}</b></td><td>{e.dept}</td>
                <td className="mono">{e.phone} {!!e.duplicate_phone && <span className="badge warn">{t('Duplicate')}</span>}</td>
                <td className="r num">{money(e.available_minor)}{e.reserved_minor > 0 && <div className="small muted">{t('{amount} reserved', { amount: money(e.reserved_minor) })}</div>}
                  {Object.entries(e.earmarks ?? {}).map(([g, m]: any) => <div key={g} className="small muted">{t('{amount} for {fuel}', { amount: money(m), fuel: cap(g) })}</div>)}</td>
                <td style={{ maxWidth: 260 }}><RulesChips r={e.restrictions} /></td>
                <td className="small">{e.has_pin ? t('Phone secured') : t('Not set up')}{e.pin_locked ? t(' · locked') : ''}{e.device_bound ? t(' · phone bound') : ''}</td>
                <td><Status s={e.status} /></td>
                <td className="r">{approver && <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="sm secondary" onClick={() => setRestricting(e)}>{t('Restrictions')}</button>
                  <button className="sm secondary" onClick={() => setRecovering(e)}>{t('Recovery')}</button>
                  <button className="sm ghost" onClick={() => setReturning(e)}>{t('Return balance')}</button>
                  <button className={`sm ${e.status === 'frozen' ? 'secondary' : 'ghost'}`} disabled={busy} onClick={() => freeze(e)}>{e.status === 'frozen' ? t('Unfreeze') : t('Freeze')}</button>
                </div>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {adding && <AddEmployee onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
      {recovering && <Recovery emp={recovering} onClose={() => setRecovering(null)} onDone={() => { setRecovering(null); reload(); }} />}
      {restricting && <RestrictionsModal surface="corporate" emp={restricting} onClose={() => setRestricting(null)} onDone={() => { setRestricting(null); reload(); }} />}
      {returning && <ReturnBalance emp={returning} onClose={() => setReturning(null)} onDone={() => { setReturning(null); reload(); }} />}
    </>
  );
}

function AddEmployee({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const [f, setF] = useState({ name: '', dept: '', phone: '', password: '' });
  const { busy, run } = useAction();
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={t('Add employee')} onClose={onClose}>
      <div className="stack">
        <label>{t('Name')}<input onChange={set('name')} /></label>
        <label>{t('Department')}<input onChange={set('dept')} /></label>
        <label>{t('Mobile phone (sign-in)')}<input inputMode="tel" placeholder="509…" onChange={set('phone')} /></label>
        <label>{t('Temporary password')}<input type="password" onChange={set('password')} /></label>
        <p className="small muted">{t('The employee signs in on their own phone, sets a PIN and the wallet binds to that device.')}</p>
        <button disabled={busy} onClick={async () => { if (await run(() => c.post(`/api/companies/${me.companyId}/employees`, f), t('Employee added'))) onDone(); }}>{t('Add')}</button>
      </div>
    </Modal>
  );
}

function Recovery({ emp, onClose, onDone }: { emp: any; onClose: () => void; onDone: () => void }) {
  const [resetPin, setResetPin] = useState(true);
  const [resetDevice, setResetDevice] = useState(false);
  const [tempPassword, setTemp] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title={t('Assisted recovery · {name}', { name: emp.name })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('Verify the employee’s identity in person before resetting. All their sessions are signed out.')}</p>
        <label className="row" style={{ flexDirection: 'row' }}><input type="checkbox" style={{ width: 'auto' }} checked={resetPin} onChange={(e) => setResetPin(e.target.checked)} /> {t('Forgotten or locked PIN — reset PIN')}</label>
        <label className="row" style={{ flexDirection: 'row' }}><input type="checkbox" style={{ width: 'auto' }} checked={resetDevice} onChange={(e) => setResetDevice(e.target.checked)} /> {t('Lost or new phone — unbind device')}</label>
        <label>{t('New temporary password (optional)')}<input type="password" value={tempPassword} onChange={(e) => setTemp(e.target.value)} /></label>
        <button disabled={busy || (!resetPin && !resetDevice && !tempPassword)} onClick={async () => {
          if (await run(() => c.post(`/api/employees/${emp.id}/recover`, { resetPin, resetDevice, tempPassword: tempPassword || undefined }), t('Recovery applied'))) onDone();
        }}>{t('Apply recovery')}</button>
      </div>
    </Modal>
  );
}

function ReturnBalance({ emp, onClose, onDone }: { emp: any; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(String(emp.available_minor / 100));
  const [note, setNote] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title={t('Return balance · {name}', { name: emp.name })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('Moves unused money back to the company pool (e.g. when someone leaves). The distributor approves the adjustment before it posts.')}</p>
        <label>{t('Amount (HTG, max {max})', { max: money(emp.available_minor) })}<input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>{t('Reason')}<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button disabled={busy || !(Number(amount) > 0) || note.length < 2} onClick={async () => {
          if (await run(() => c.post(`/api/employees/${emp.id}/return`, { amount: Number(amount), note }), t('Sent to distributor for approval'))) onDone();
        }}>{t('Request adjustment')}</button>
      </div>
    </Modal>
  );
}

function Statement() {
  const { data } = useLoad(() => c.get('/api/ledger/journal'), []);
  const navigate = useNavigate();
  return (
    <>
      <PageHead eyebrow={t('Ledger')} title={t('Account statement')}><button className="secondary" onClick={() => navigate('/corporate')}>{t('Back')}</button></PageHead>
      <div className="card white table-wrap">
        <table>
          <thead><tr><th>{t('When')}</th><th>{t('Event')}</th><th>{t('Memo')}</th><th className="r">{t('Amount')}</th></tr></thead>
          <tbody>
            {data?.map((e: any) => (
              <tr key={e.id}><td className="small">{when(e.created_at)}</td><td><b>{cap(e.kind.replace(/_/g, ' '))}</b></td><td className="small">{e.memo}</td>
                <td className="r num">{money(e.lines.reduce((s: number, l: any) => s + l.debit, 0), e.lines[0]?.unit)}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function RequestRefund({ lot, onClose, onDone }: { lot: any; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(String(lot.unallocated_minor / 100));
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  return (
    <Modal title={t('Refund from {lot}', { lot: lot.code })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('Only money not yet allocated to employees can be refunded. The distributor approves, then pays out by bank transfer.')}</p>
        <label>{t('Amount (HTG, max {max})', { max: money(lot.unallocated_minor, lot.currency) })}<input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>{t('Reason')}<input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <button disabled={busy || !(Number(amount) > 0) || reason.length < 2} onClick={async () => {
          if (await run(() => c.post('/api/refunds', { lotId: lot.id, amount: Number(amount), reason }), t('Refund requested'))) onDone();
        }}>{t('Request refund')}</button>
      </div>
    </Modal>
  );
}
