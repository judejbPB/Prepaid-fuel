// Pilot rollout kit: bulk roster import (corporate), the readiness checklist (distributor) and the printable
// quick-start guides for each role (/guides).
import { Fragment, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api';
import { t } from '../i18n';
import { LangToggle } from '../i18n/LangToggle';
import { BrandLogo, Empty, Kpi, Modal, PageHead, useLoad } from '../ui';
import { toBase64 } from './finance';

// ------------------------------------------------------------------ roster import (corporate)

type Problem = 'no_name' | 'bad_phone' | 'duplicate_in_file' | 'phone_other_wallet' | 'bad_plate' | 'already_on_roster' | 'plate_needs_approver';
type Row = { line: number; name: string; phone: string; dept: string | null; plate: string | null; outcome: 'new' | 'skip' | 'error'; problems: Problem[] };
type Counts = { new: number; skip: number; error: number };
type Created = { id: number; line: number; name: string; phone: string; dept: string | null; plate: string | null; password: string };

const PROBLEM: Record<Problem, () => string> = {
  no_name: () => t('No name'),
  bad_phone: () => t('Phone number not valid'),
  duplicate_in_file: () => t('Same phone as an earlier row'),
  phone_other_wallet: () => t('This phone already has a wallet with another company'),
  bad_plate: () => t('Plate not valid (letters and digits only)'),
  already_on_roster: () => t('Already on your roster'),
  plate_needs_approver: () => t('Plate not saved: an approver adds plates under Restrictions'),
};
const OUTCOME = { new: () => t('To add'), skip: () => t('Left out'), error: () => t('To fix') };
const BADGE = { new: 'ok', skip: '', error: 'bad' };

const csvCell = (v: string | null) => (/[;"\n]/.test(v ?? '') ? `"${(v ?? '').replace(/"/g, '""')}"` : v ?? '');
function download(name: string, rows: (string | null)[][]) {
  // Semicolons and a BOM so French Excel opens it with the accents and columns right.
  const blob = new Blob(['\uFEFF' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const downloadTemplate = () =>
  download(t('drivers-template.csv'), [[t('First name'), t('Last name'), t('Phone'), t('Department'), t('Plate')], ['Jean', 'Pierre', '3712 3456', t('Logistics'), 'AA 12345']]);

export function ImportRosterModal({ companyId, company, onClose, onDone }: { companyId: number; company: string; onClose: () => void; onDone: () => void }) {
  const c = api('corporate');
  const [payload, setPayload] = useState<{ csv?: string; xlsx?: string } | null>(null);
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<{ rows: Row[]; counts: Counts } | null>(null);
  const [created, setCreated] = useState<Created[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async (body: object, commit: boolean) => c.post(`/api/companies/${companyId}/employees/import`, { ...body, commit });

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(''); setPreview(null); setBusy(true);
    try {
      const body = /\.xlsx$/i.test(file.name) ? { xlsx: toBase64(await file.arrayBuffer()) } : { csv: await file.text() };
      setPayload(body); setFileName(file.name);
      setPreview(await send(body, false));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t('The file could not be read. Save it as .xlsx or .csv and try again.'));
    } finally { setBusy(false); }
  };
  const commit = async () => {
    if (!payload) return;
    setBusy(true); setError('');
    try {
      const r = await send(payload, true);
      setCreated(r.created);
      onDone();
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(false); }
  };
  const passwords = (list: Created[]) => download(t('driver-passwords.csv'), [
    [t('Name'), t('Phone'), t('Department'), t('Temporary password')], ...list.map((x) => [x.name, x.phone, x.dept, x.password]),
  ]);

  if (created) {
    return (
      <Modal title={t('{n} drivers added', { n: created.length })} onClose={onClose} wide>
        <div className="banner warn">{t('Download or print these passwords now: they are shown only once. Give each driver theirs in person or by phone, never in a group message.')}</div>
        <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}>
          <table>
            <thead><tr><th>{t('Name')}</th><th>{t('Phone')}</th><th>{t('Temporary password')}</th></tr></thead>
            <tbody>{created.map((x) => <tr key={x.id}><td>{x.name}</td><td className="mono">{x.phone}</td><td className="mono"><b>{x.password}</b></td></tr>)}</tbody>
          </table>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
          <button onClick={() => passwords(created)}>{t('Download passwords (CSV)')}</button>
          <button className="secondary" onClick={() => window.print()}>{t('Print')}</button>
          <Link className="btn secondary" to="/guides/driver" target="_blank">{t('Driver guide to hand out')}</Link>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={t('Import drivers from Excel')} onClose={onClose} wide>
      <p className="small muted">
        {t('One row per driver, with a name and a phone number. Department and vehicle plate are optional. French or English column names work, as do first and last name in separate columns.')}{' '}
        <button className="ghost sm" onClick={downloadTemplate}>{t('Download the template')}</button>
      </p>
      <label>{t('Excel (.xlsx) or CSV file')}<input type="file" accept=".xlsx,.csv,text/csv" disabled={busy} onChange={(e) => pick(e.target.files?.[0])} /></label>
      {error && <div className="banner bad">{error}</div>}
      {busy && !preview && <Empty>{t('Checking the file…')}</Empty>}
      {preview && (
        <>
          <p className="small"><b>{fileName}</b> · {t('{n} to add', { n: preview.counts.new })} · {t('{n} left out', { n: preview.counts.skip })} · {t('{n} to fix', { n: preview.counts.error })}</p>
          <div className="table-wrap" style={{ maxHeight: 340, overflow: 'auto' }}>
            <table className="import-table">
              <thead><tr><th>{t('Row')}</th><th>{t('Name')}</th><th>{t('Phone')}</th><th>{t('Dept')}</th><th>{t('Plate')}</th><th>{t('Result')}</th></tr></thead>
              <tbody>
                {preview.rows.map((r) => (
                  <tr key={r.line}>
                    <td className="muted">{r.line}</td><td>{r.name || '—'}</td><td className="mono">{r.phone || '—'}</td><td>{r.dept ?? ''}</td><td className="mono">{r.plate ?? ''}</td>
                    <td>
                      <span className={`badge ${BADGE[r.outcome]}`}>{OUTCOME[r.outcome]()}</span>
                      {r.problems.map((p) => <div key={p} className="small muted">{PROBLEM[p]()}</div>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.counts.error > 0 && <p className="small muted">{t('Rows to fix are not imported. Correct them in the file and import it again: drivers already added are left out automatically.')}</p>}
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <button disabled={busy || preview.counts.new === 0} onClick={commit}>{t('Add {n} drivers to {company}', { n: preview.counts.new, company })}</button>
            <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ readiness (distributor)

type StepState = 'done' | 'partial' | 'todo';
type Step = { key: string; state: StepState; n?: number; total?: number };
type Entry = { id: number; name: string; status: string; steps: Step[]; done: number; total: number };
type Readiness = { companies: Entry[]; stations: Entry[]; totals: { companies: number; companiesReady: number; stations: number; stationsReady: number } };

const STEP: Record<string, () => string> = {
  prices: () => t('Contract prices'), approver: () => t('Approver account'), drivers: () => t('Drivers on the roster'),
  wallets: () => t('Wallets set up'), funded: () => t('First deposit activated'), allocated: () => t('First allocation'),
  first_fueling: () => t('First fueling'),
  location: () => t('Location on the map'), hours: () => t('Opening hours'), manager: () => t('Manager account'),
  attendant: () => t('Attendant accounts'), terminal: () => t('Terminal activated'), terminal_online: () => t('Terminal online in the last 24 h'),
  first_shift: () => t('First shift'), first_sale: () => t('First sale'),
};
const STEP_HELP: Record<string, () => string> = {
  prices: () => t('Clients & stations: set the diesel and gasoline contract prices.'),
  approver: () => t('Create a company approver (a different person from the preparer).'),
  drivers: () => t('The company imports its drivers from Excel under Employees.'),
  wallets: () => t('Each driver signs in on their phone and chooses a PIN.'),
  funded: () => t('The company funds the account; treasury matches and a second person activates.'),
  allocated: () => t('The company allocates fuel money to its drivers.'),
  first_fueling: () => t('A driver completes a fueling at a station.'),
  location: () => t('The manager sets the station on the map from the pump.'),
  hours: () => t('The manager enters the opening hours.'),
  manager: () => t('Create the station manager account.'),
  attendant: () => t('Create an account for each attendant.'),
  terminal: () => t('Activate the station tablet with its code.'),
  terminal_online: () => t('The tablet has reported in during the last 24 hours.'),
  first_shift: () => t('An attendant opens a shift.'),
  first_sale: () => t('The station completes a sale.'),
};
const MARK: Record<StepState, string> = { done: '✓', partial: '◐', todo: '○' };

function StepChips({ steps }: { steps: Step[] }) {
  return (
    <div className="ready-steps">
      {steps.map((s) => (
        <span key={s.key} className={`ready-step ${s.state}`} title={STEP_HELP[s.key]?.()}>
          {MARK[s.state]} {STEP[s.key]?.() ?? s.key}{s.total !== undefined && s.total > 0 && s.state !== 'done' ? ` ${s.n}/${s.total}` : ''}
        </span>
      ))}
    </div>
  );
}

function ReadyTable({ title, rows }: { title: string; rows: Entry[] }) {
  return (
    <div className="card white table-wrap" style={{ marginTop: 16 }}>
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      {rows.length === 0 ? <Empty>{t('None yet.')}</Empty> : (
        <table className="ready-table">
          <thead><tr><th>{t('Name')}</th><th className="r">{t('Ready')}</th><th>{t('Steps')}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="ready-name"><b>{r.name}</b>{r.status !== 'active' && <div><span className="badge bad">{t('Frozen')}</span></div>}</td>
                <td className="r num">{r.done === r.total ? <span className="badge ok">{t('Ready')}</span> : `${r.done}/${r.total}`}</td>
                <td><StepChips steps={r.steps} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ReadinessPage() {
  const d = api('distributor');
  const { data } = useLoad<Readiness>(() => d.get('/api/pilot/readiness'), []);
  return (
    <>
      <PageHead eyebrow={t('Pilot')} title={t('Pilot readiness')}>
        <Link className="btn secondary" to="/guides" target="_blank">{t('Quick-start guides')}</Link>
      </PageHead>
      <p className="muted small" style={{ marginTop: -8 }}>{t('Each step is worked out from the live data: it ticks itself once it is done. Hover a step to see what to do.')}</p>
      {data && (
        <>
          <div className="grid g4">
            <Kpi label={t('Companies ready')} value={`${data.totals.companiesReady}/${data.totals.companies}`} />
            <Kpi label={t('Stations ready')} value={`${data.totals.stationsReady}/${data.totals.stations}`} />
          </div>
          <ReadyTable title={t('Client companies')} rows={data.companies} />
          <ReadyTable title={t('Stations')} rows={data.stations} />
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ quick-start guides (/guides)

type Guide = { role: string; title: () => string; who: () => string; sections: [() => string, (() => string)[]][] };

export const GUIDES: Guide[] = [
  {
    role: 'driver', title: () => t('Driver'), who: () => t('Drivers paying for fuel with ALFA Wallet'),
    sections: [
      [() => t('Before your first fill-up'), [
        () => t('Install ALFA Wallet from the link your company sent (or open the wallet in the browser).'),
        () => t('Sign in with your phone number and the temporary password your company gave you.'),
        () => t('Choose a 4-digit PIN. Never tell anyone your PIN, not even the attendant.'),
        () => t('Your wallet now works only on this phone.'),
      ]],
      [() => t('At the pump'), [
        () => t('Tell the attendant the amount (or gallons) and the fuel.'),
        () => t('The attendant shows a QR code. In the wallet, tap Pay at pump and point the camera at it.'),
        () => t('Check the station, the amount and the fuel, then enter your PIN and tap Confirm.'),
        () => t('If the attendant asks, show the approval code on your screen.'),
        () => t('You pay only what was actually pumped. Your receipt stays in the wallet.'),
      ]],
      [() => t('No internet?'), [
        () => t('Paying still works. The sale shows “not yet synced” until your phone is back online.'),
      ]],
      [() => t('If something goes wrong'), [
        () => t('Wrong amount on a receipt: open the receipt and tap Raise a dispute.'),
        () => t('Refused at the pump: the screen says why (limit, fuel type, station, plate). Call your company.'),
        () => t('Forgotten PIN, 5 wrong PINs or a new phone: your company administrator resets it.'),
      ]],
    ],
  },
  {
    role: 'attendant', title: () => t('Attendant'), who: () => t('Pump attendants using the station tablet'),
    sections: [
      [() => t('Start of shift'), [
        () => t('Open ALFA Station on the station tablet and sign in with your own account.'),
        () => t('Tap Open shift.'),
      ]],
      [() => t('Each sale'), [
        () => t('Tap New request. Enter the amount in HTG or the gallons, the fuel and the pump.'),
        () => t('Turn the tablet so the driver can scan the QR code.'),
        () => t('Wait until the screen shows the sale approved. Never pump before that.'),
        () => t('If the tablet is offline, scan the approval code on the driver’s phone.'),
        () => t('Pump, then enter what was actually dispensed and tap Confirm sale.'),
      ]],
      [() => t('Refused sale'), [
        () => t('The screen gives the reason (limit, fuel not allowed, station not allowed, no plate). Do not fuel; the driver calls their company.'),
      ]],
      [() => t('No internet'), [
        () => t('Keep serving: the banner shows the most you can approve per sale. Sales send themselves when the connection is back.'),
      ]],
      [() => t('End of shift'), [
        () => t('Tap Close shift. Enter the pump meter totals and the cash register totals.'),
        () => t('The shift closes once every offline sale has synced. Differences go to your manager.'),
      ]],
    ],
  },
  {
    role: 'manager', title: () => t('Station manager'), who: () => t('Station managers (gérants)'),
    sections: [
      [() => t('Once, at set-up'), [
        () => t('Activate the station tablet with the code ALFA gives you.'),
        () => t('Standing at the pump, set the station’s location on the map and enter the opening hours.'),
        () => t('Check that every attendant has their own account. Accounts are never shared.'),
      ]],
      [() => t('Every day'), [
        () => t('Check that the terminal is online and look at closed shifts.'),
        () => t('Explain each pump or cash difference with a short note.'),
        () => t('Answer drivers’ disputes about fuelings at your station.'),
      ]],
      [() => t('Every month'), [
        () => t('Enter the station’s total sales for the month (all customers).'),
        () => t('ALFA pays fuel sales after reconciliation. Disputed or unreconciled fuelings are held back until they are cleared.'),
      ]],
    ],
  },
  {
    role: 'company', title: () => t('Company administrator'), who: () => t('Preparers and approvers at client companies'),
    sections: [
      [() => t('Set-up'), [
        () => t('Two people: a preparer and an approver. The same person cannot prepare and approve.'),
        () => t('Employees → Import from Excel: add all your drivers at once, then hand each one their temporary password.'),
        () => t('Employees → Driver app: send drivers the install link by WhatsApp or let them scan the QR code.'),
        () => t('The approver sets each driver’s restrictions: fuel types, stations, limits and vehicle plate.'),
      ]],
      [() => t('Fund the account'), [
        () => t('Fund account gives you a reference (TR-…). Put it on your bank transfer.'),
        () => t('ALFA activates the funds once the bank confirms the transfer.'),
      ]],
      [() => t('Give drivers fuel money'), [
        () => t('Allocations → New allocation batch. Above your approval threshold, the approver must approve.'),
        () => t('Monthly amounts can repeat automatically.'),
      ]],
      [() => t('Follow and support'), [
        () => t('Fuel usage shows who fuels where, with flags for unusual use.'),
        () => t('Lost phone or forgotten PIN: Employees → Recovery, then the driver sets up again.'),
      ]],
    ],
  },
];

export function GuidesPage() {
  const { role } = useParams();
  const shown = role ? GUIDES.filter((g) => g.role === role) : GUIDES;
  return (
    <div className="guide-page">
      <div className="guide-inner">
        <div className="row between no-print"><BrandLogo /><div className="row" style={{ gap: 8 }}><LangToggle /><button className="secondary" onClick={() => window.print()}>{t('Print')}</button></div></div>
        {!role && (
          <>
            <h1>{t('Quick-start guides')}</h1>
            <p className="muted">{t('One page per role, to print and hand out at training. Each fits on one sheet.')}</p>
            <div className="row no-print" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
              {GUIDES.map((g) => <Link key={g.role} className="btn secondary" to={`/guides/${g.role}`}>{g.title()}</Link>)}
            </div>
          </>
        )}
        {shown.length === 0 && <Empty>{t('No guide for this role.')}</Empty>}
        {shown.map((g) => (
          <section className="guide-sheet" key={g.role}>
            <div className="eyebrow">{t('ALFA · Quick-start guide')}</div>
            <h2>{g.title()}</h2>
            <p className="muted small">{g.who()}</p>
            {g.sections.map(([title, steps]) => (
              <Fragment key={title()}>
                <h3>{title()}</h3>
                <ol>{steps.map((s) => <li key={s()}>{s()}</li>)}</ol>
              </Fragment>
            ))}
            <p className="small muted guide-foot">{t('Help: your company administrator, or ALFA support.')} · {location.host}/guides/{g.role}</p>
          </section>
        ))}
      </div>
    </div>
  );
}
