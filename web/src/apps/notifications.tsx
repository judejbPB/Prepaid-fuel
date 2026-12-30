// Notifications. Inbox: what Bandari (or the driver's company) sent, shown at the top of every app.
// NotificationsPage: compose and sent list, for the distributor (announcements, promotions, station closed or
// back open) and for a client company (messages to its own drivers).
import { useEffect, useState } from 'react';
import { api, type Surface, when } from '../api';
import { t } from '../i18n';
import { Empty, Modal, PageHead, Status, useAction, useLoad, useMe } from '../ui';

type Kind = 'announcement' | 'promotion' | 'station_closed' | 'station_open' | 'company';
const KIND_LABEL = (k: Kind) => ({
  announcement: t('Announcement'), promotion: t('Promotion'), station_closed: t('Station closed'), station_open: t('Station open again'), company: t('Message from your company'),
}[k]);
const tone = (k: Kind) => (k === 'station_closed' ? 'bad' : k === 'station_open' ? 'ok' : k === 'promotion' ? 'info' : '');

/** Unread notices as banners (with "Got it"), and the recent ones on demand. Shows nothing when there are none. */
export function Inbox({ surface }: { surface: Surface }) {
  const box = useLoad<{ items: any[]; unread: number }>(() => api(surface).get('/api/notifications/inbox'), [], 2 * 60_000);
  const [open, setOpen] = useState(false);
  const items = box.data?.items ?? [];
  if (!items.length) return null;
  const unread = items.filter((n) => !n.read_at);
  const read = async (id: number | 'all') => {
    try { await api(surface).post(id === 'all' ? '/api/notifications/read-all' : `/api/notifications/${id}/read`); } finally { box.reload(); }
  };
  const card = (n: any, showButton: boolean) => (
    <div key={n.id} className={`banner small ${tone(n.kind)}`} style={{ display: 'block' }} data-testid="notice">
      <div className="row between" style={{ gap: 8, alignItems: 'flex-start' }}>
        <div className="grow">
          <b>{n.title}</b>
          <span className="muted"> · {KIND_LABEL(n.kind)} · {n.sender === 'company' ? (n.company_name ?? '') : t('Fuel distributor')} · {when(n.created_at)}</span>
          {n.body && <div style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}>{n.body}</div>}
          {n.kind === 'promotion' && n.ends_at && <div className="muted">{t('Until {when}', { when: when(n.ends_at) })}</div>}
        </div>
        {showButton && <button className="sm ghost" onClick={() => read(n.id)}>{t('Got it')}</button>}
      </div>
    </div>
  );
  return (
    <div className="stack" style={{ gap: 6, marginBottom: 12 }} data-testid="inbox">
      {unread.map((n) => card(n, true))}
      <div className="row small" style={{ gap: 12 }}>
        {unread.length > 1 && <button className="sm ghost" onClick={() => read('all')}>{t('Mark all as read')}</button>}
        {items.length > unread.length && (
          <button className="sm ghost" onClick={() => setOpen(!open)} data-testid="inbox-toggle">
            {open ? t('Hide earlier messages') : t('Earlier messages ({n})', { n: items.length - unread.length })}
          </button>
        )}
      </div>
      {open && items.filter((n) => n.read_at).map((n) => card(n, false))}
    </div>
  );
}

const audience = (n: any) => {
  if (n.kind === 'company') return n.employee_ids ? t('{n} chosen drivers', { n: n.employee_ids.length }) : t('All our drivers');
  const who = [n.to_drivers && t('drivers'), n.to_company_staff && t('company staff'), n.to_stations && t('station staff')].filter(Boolean).join(', ');
  const where = n.company_ids ? t('{n} companies', { n: n.company_ids.length }) : t('all companies');
  return n.to_stations && !n.to_drivers && !n.to_company_staff
    ? `${who} · ${n.station_ids ? t('{n} stations', { n: n.station_ids.length }) : t('all stations')}`
    : `${who} · ${where}`;
};

const current = (n: any) => n.status === 'active' && (!n.ends_at || new Date(n.ends_at.replace(' ', 'T') + 'Z').getTime() > Date.now());

export function NotificationsPage({ surface }: { surface: 'distributor' | 'corporate' }) {
  const sent = useLoad<any[]>(() => api(surface).get('/api/notifications/sent'), [], 30_000);
  const [composing, setComposing] = useState<Kind | null>(null);
  const { busy, run } = useAction();
  const withdraw = async (n: any) => {
    if (!confirm(t('Withdraw “{title}”? It disappears from everyone’s app.', { title: n.title }))) return;
    if (await run(() => api(surface).post(`/api/notifications/${n.id}/withdraw`), t('Notification withdrawn'))) sent.reload();
  };
  const isDist = surface === 'distributor';
  return (
    <>
      <PageHead eyebrow={isDist ? t('Network') : t('Drivers')} title={isDist ? t('Notifications') : t('Messages to drivers')}>
        {isDist
          ? <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <button className="secondary" onClick={() => setComposing('station_closed')}>{t('Station closed / open')}</button>
              <button className="secondary" onClick={() => setComposing('promotion')}>{t('Promotion')}</button>
              <button onClick={() => setComposing('announcement')}>{t('Announcement')}</button>
            </div>
          : <button onClick={() => setComposing('company')}>{t('Write to drivers')}</button>}
      </PageHead>
      <p className="small muted">{isDist
        ? t('Notices appear at the top of the drivers’ wallet, the company portal and the station apps, for the people and companies you choose. Closing a station also marks it closed on every map until you reopen it.')
        : t('Your message appears at the top of your drivers’ wallet app.')}</p>
      <div className="card white mt">
        <h2>{t('Sent')}</h2>
        {!sent.data?.length && <Empty>{t('Nothing sent yet.')}</Empty>}
        {sent.data?.map((n) => (
          <div key={n.id} className="row between" style={{ padding: '10px 0', borderTop: '1px solid var(--line)', gap: 8, alignItems: 'flex-start' }} data-testid="sent">
            <div className="grow small">
              <b>{n.title}</b> <span className={`badge ${tone(n.kind)}`} style={{ marginLeft: 4 }}>{KIND_LABEL(n.kind)}</span>
              <div className="muted">{audience(n)}{n.station_name ? ` · ${n.station_name}` : ''} · {when(n.created_at)} · {n.created_by_name}
                {n.ends_at ? ` · ${t('until {when}', { when: when(n.ends_at) })}` : ''} · {t('read by {n}', { n: n.read_count })}</div>
              {n.sms && <SmsStatus c={n.sms} />}
              {n.body && <div style={{ whiteSpace: 'pre-wrap' }}>{n.body}</div>}
            </div>
            {current(n) ? <button className="sm secondary" disabled={busy} onClick={() => withdraw(n)}>{t('Withdraw')}</button>
              : <Status s={n.status === 'withdrawn' ? 'withdrawn' : 'ended'} />}
          </div>
        ))}
      </div>
      {composing && (isDist
        ? <DistributorCompose kind={composing} onClose={() => setComposing(null)} onDone={() => { setComposing(null); sent.reload(); }} />
        : <CompanyCompose onClose={() => setComposing(null)} onDone={() => { setComposing(null); sent.reload(); }} />)}
    </>
  );
}

const iso = (local: string) => (local ? new Date(local).toISOString() : null);

function Picker({ items, picked, setPicked }: { items: { id: number; name: string }[]; picked: number[]; setPicked: (v: number[]) => void }) {
  return (
    <div className="stack" style={{ gap: 4, maxHeight: 150, overflowY: 'auto', paddingLeft: 4 }}>
      {items.map((c) => (
        <label key={c.id} className="row" style={{ flexDirection: 'row', gap: 6 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={picked.includes(c.id)}
            onChange={() => setPicked(picked.includes(c.id) ? picked.filter((x) => x !== c.id) : [...picked, c.id])} /> {c.name}
        </label>
      ))}
    </div>
  );
}

const Check = ({ label, value, set, testid }: { label: string; value: boolean; set: (v: boolean) => void; testid?: string }) => (
  <label className="row" style={{ flexDirection: 'row', gap: 6 }}>
    <input type="checkbox" style={{ width: 'auto' }} checked={value} onChange={(e) => set(e.target.checked)} data-testid={testid} /> {label}
  </label>
);

export function DistributorCompose({ kind: initial, stationId: initialStation, onClose, onDone }: { kind: Kind; stationId?: number; onClose: () => void; onDone: () => void }) {
  const d = api('distributor');
  const companies = useLoad<any[]>(() => d.get('/api/companies'), []);
  const stations = useLoad<any[]>(() => d.get('/api/stations'), []);
  const [kind, setKind] = useState<Kind>(initial);
  const [stationId, setStationId] = useState<number | ''>('');
  // Opened from a terminal alert: the station is chosen once the list has loaded.
  const [preset, setPreset] = useState(initialStation);
  if (preset && stations.data) { setPreset(undefined); setTimeout(() => pickStation(preset), 0); }
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [drivers, setDrivers] = useState(true);
  const [staff, setStaff] = useState(initial !== 'promotion');
  const [toStations, setToStations] = useState(false);
  const [allCompanies, setAllCompanies] = useState(true);
  const [companyIds, setCompanyIds] = useState<number[]>([]);
  const [allStations, setAllStations] = useState(true);
  const [stationIds, setStationIds] = useState<number[]>([]);
  const [from, setFrom] = useState('');
  const [until, setUntil] = useState('');
  const [sms, setSms] = useState(false);
  const { busy, run } = useAction();
  const stationKinds = kind === 'station_closed' || kind === 'station_open';
  const station = stations.data?.find((s) => s.id === stationId);
  // Offer the right action for the station: close an open one, reopen a closed one.
  const pickStation = (id: number | '') => {
    setStationId(id);
    const s = stations.data?.find((x) => x.id === id);
    if (!s) return;
    const closing = s.service_status !== 'closed';
    setKind(closing ? 'station_closed' : 'station_open');
    setTitle(closing ? t('{station} is closed', { station: s.name }) : t('{station} is open again', { station: s.name }));
  };
  const ready = title.trim().length >= 3 && (drivers || staff || toStations) && (allCompanies || companyIds.length > 0)
    && (!toStations || allStations || stationIds.length > 0) && (!stationKinds || stationId !== '');
  const send = async () => {
    const out = await run(() => d.post('/api/notifications', {
      kind, title, body: body || undefined, stationId: stationKinds ? stationId : null,
      toDrivers: drivers, toCompanyStaff: staff, toStations,
      companyIds: allCompanies ? null : companyIds, stationIds: toStations && !allStations ? stationIds : null,
      startsAt: kind === 'promotion' ? iso(from) : null, endsAt: kind === 'promotion' ? iso(until) : null, sms: drivers && sms,
    }), t('Notification sent'));
    if (out) onDone();
  };
  return (
    <Modal title={stationKinds ? t('Station closed / open') : KIND_LABEL(kind)} onClose={onClose}>
      <div className="stack">
        {stationKinds && (
          <label>{t('Station')}
            <select value={stationId} onChange={(e) => pickStation(e.target.value ? Number(e.target.value) : '')} data-testid="nf-station">
              <option value="">{t('Choose…')}</option>
              {stations.data?.map((s) => <option key={s.id} value={s.id}>{s.name}{s.service_status === 'closed' ? ` (${t('closed')})` : ''}</option>)}
            </select>
          </label>
        )}
        {stationKinds && station && (
          <div className={`banner small ${kind === 'station_closed' ? 'bad' : 'ok'}`}>{kind === 'station_closed'
            ? t('Drivers will see this station as closed on their map until you reopen it.')
            : t('This reopens the station on every map and ends the “closed” notice.')}</div>
        )}
        <label>{t('Title')}<input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} data-testid="nf-title"
          placeholder={kind === 'promotion' ? t('e.g. Free car wash with every fill-up this weekend') : stationKinds ? '' : t('e.g. New opening hours from Monday')} /></label>
        <label>{t('Message (optional)')}<textarea rows={3} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} data-testid="nf-body"
          placeholder={kind === 'station_closed' ? t('e.g. No diesel until Thursday. Nearest open station: Station 2.') : ''} /></label>
        {kind === 'promotion' && (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label style={{ flex: '1 1 180px' }}>{t('From (optional)')}<input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label style={{ flex: '1 1 180px' }}>{t('Until (optional)')}<input type="datetime-local" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
          </div>
        )}
        <b className="small">{t('Who receives it')}</b>
        <Check label={t('Drivers (wallet app)')} value={drivers} set={setDrivers} />
        <Check label={t('Company staff (company portal)')} value={staff} set={setStaff} />
        <Check label={t('Station staff (station app)')} value={toStations} set={setToStations} testid="nf-stations" />
        {(drivers || staff) && <>
          <Check label={t('All companies')} value={allCompanies} set={setAllCompanies} />
          {!allCompanies && <Picker items={companies.data ?? []} picked={companyIds} setPicked={setCompanyIds} />}
        </>}
        {toStations && <>
          <Check label={t('All stations')} value={allStations} set={setAllStations} />
          {!allStations && <Picker items={stations.data ?? []} picked={stationIds} setPicked={setStationIds} />}
        </>}
        {stationKinds && <p className="small muted">{t('Drivers whose company limits them to other stations are not told.')}</p>}
        {drivers && <SmsOption surface="distributor" on={sms} setOn={setSms}
          input={{ kind, title, body, stationId: stationKinds && stationId !== '' ? stationId : null, companyIds: allCompanies ? null : companyIds }} />}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || !ready} onClick={send} data-testid="nf-send">{t('Send')}</button>
        </div>
      </div>
    </Modal>
  );
}

function CompanyCompose({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const c = api('corporate');
  const employees = useLoad<any[]>(() => c.get(`/api/companies/${me.companyId}/employees`), []);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<number[]>([]);
  const [sms, setSms] = useState(false);
  const { busy, run } = useAction();
  const ready = title.trim().length >= 3 && (all || picked.length > 0);
  const send = async () => {
    const out = await run(() => c.post('/api/notifications', { kind: 'company', title, body: body || undefined, employeeIds: all ? null : picked, sms }), t('Message sent to drivers'));
    if (out) onDone();
  };
  const active = (employees.data ?? []).filter((e) => e.status !== 'inactive' && e.status !== 'removed');
  return (
    <Modal title={t('Write to drivers')} onClose={onClose}>
      <div className="stack">
        <label>{t('Title')}<input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder={t('e.g. Fuel for this week is in your wallet')} data-testid="nf-title" /></label>
        <label>{t('Message (optional)')}<textarea rows={3} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} /></label>
        <Check label={t('All our drivers')} value={all} set={setAll} />
        {!all && <Picker items={active} picked={picked} setPicked={setPicked} />}
        <SmsOption surface="corporate" on={sms} setOn={setSms} input={{ kind: 'company', title, body, employeeIds: all ? null : picked }} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || !ready} onClick={send} data-testid="nf-send">{t('Send')}</button>
        </div>
      </div>
    </Modal>
  );
}

/** "Also send by SMS" with how many drivers and messages that is, and a clear note when no SMS provider is set up. */
function SmsOption({ surface, on, setOn, input }: { surface: 'distributor' | 'corporate'; on: boolean; setOn: (v: boolean) => void; input: any }) {
  const [p, setP] = useState<any>(null);
  const key = JSON.stringify(input);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => { api(surface).post('/api/notifications/sms-preview', input).then(setP).catch(() => setP(null)); }, 400);
    return () => clearTimeout(timer);
  }, [on, key]);
  return (
    <div className="card" style={{ padding: 12 }} data-testid="sms-option">
      <Check label={t('Also send by SMS to the drivers')} value={on} set={setOn} testid="nf-sms" />
      {on && p && (
        <div className="small" style={{ marginTop: 6 }} data-testid="sms-preview">
          <div><b>{t('{n} SMS to {d} drivers', { n: p.messages, d: p.recipients })}</b>{p.parts > 1 ? ` · ${t('{n} parts each (long message)', { n: p.parts })}` : ''}</div>
          {(p.opted_out > 0 || p.no_phone > 0) && <div className="muted">{[p.opted_out > 0 && t('{n} turned SMS off', { n: p.opted_out }), p.no_phone > 0 && t('{n} without a usable number', { n: p.no_phone })].filter(Boolean).join(' · ')}</div>}
          <div className="mono muted" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{p.text}</div>
          {!p.live && <div className="banner small" style={{ marginTop: 6 }}>{t('No SMS provider is set up yet: the messages are recorded but not sent, and cost nothing.')}</div>}
        </div>
      )}
    </div>
  );
}

function SmsStatus({ c }: { c: Record<string, number> }) {
  const parts = [
    c.sent && t('{n} sent', { n: c.sent }), c.queued && t('{n} waiting', { n: c.queued }), c.failed && t('{n} failed', { n: c.failed }),
    c.logged && t('{n} recorded, not sent (no SMS provider)', { n: c.logged }), c.cancelled && t('{n} cancelled', { n: c.cancelled }),
  ].filter(Boolean);
  return <div className="small" data-testid="sms-status"><b>SMS</b> · {parts.join(' · ')}</div>;
}

/** In the driver's wallet: turn SMS alerts to their own number on or off. */
export function SmsAlertsToggle({ initial, phone }: { initial: boolean; phone: string }) {
  const [on, setOn] = useState(initial);
  const { busy, run } = useAction();
  const change = async (v: boolean) => {
    if (await run(() => api('employee').post('/api/me/sms-alerts', { enabled: v }), v ? t('SMS alerts turned on') : t('SMS alerts turned off'))) setOn(v);
  };
  return (
    <label className="card" style={{ display: 'flex', flexDirection: 'row', gap: 10, padding: 12, alignItems: 'flex-start' }} data-testid="sms-toggle">
      <input type="checkbox" style={{ width: 'auto', marginTop: 2, flex: 'none' }} checked={on} disabled={busy} onChange={(e) => change(e.target.checked)} />
      <span className="small" style={{ flex: 1 }}>{t('SMS alerts to {phone}', { phone })}<span className="muted"> · {t('station closures and messages from your company or the distributor')}</span></span>
    </label>
  );
}
