// Terminal alerts for Bandari (console) and the station manager: a terminal that stopped checking in during an
// open shift, and "back online" when it returns. Drivers are not told automatically; Bandari can send the
// "station closed" notice in one click.
import { useState } from 'react';
import { api, when } from '../api';
import { t } from '../i18n';
import { useLoad } from '../ui';
import { DistributorCompose } from './notifications';

const HIDDEN = 'bousol.hiddenTerminalAlerts';
const hidden = (): number[] => { try { return JSON.parse(localStorage.getItem(HIDDEN) ?? '[]'); } catch { return []; } };

export function TerminalAlerts({ surface }: { surface: 'distributor' | 'station' }) {
  const list = useLoad<any[]>(() => api(surface).get('/api/terminal-alerts'), [], 60_000);
  const [gone, setGone] = useState<number[]>(hidden);
  const [telling, setTelling] = useState<number | null>(null);
  const items = (list.data ?? []).filter((a) => !(a.resolved_at && gone.includes(a.id)));
  if (!items.length && telling == null) return null;
  const hide = (id: number) => { const next = [...gone, id].slice(-100); setGone(next); localStorage.setItem(HIDDEN, JSON.stringify(next)); };
  const isDist = surface === 'distributor';
  return (
    <div className="stack" style={{ gap: 6, marginBottom: 12 }} data-testid="terminal-alerts">
      {items.map((a) => a.resolved_at ? (
        <div key={a.id} className="banner ok small" style={{ display: 'block' }}>
          <div className="row between" style={{ gap: 8 }}>
            <span className="grow"><b>{t('{station} is back online', { station: a.station_name })}</b> · {t('Terminal {label} checked in again at {when}', { label: a.terminal_label, when: when(a.resolved_at) })}</span>
            {isDist && a.service_status === 'closed' && <button className="sm" onClick={() => setTelling(a.station_id)}>{t('Tell drivers it is open again')}</button>}
            <button className="sm ghost" onClick={() => hide(a.id)}>{t('Got it')}</button>
          </div>
        </div>
      ) : (
        <div key={a.id} className="banner bad small" style={{ display: 'block' }} data-testid="terminal-alert">
          <div className="row between" style={{ gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="grow">
              <b>{t('{station}: terminal {label} has not checked in for {n} min', { station: a.station_name, label: a.terminal_label, n: a.minutes_silent })}</b>
              {' · '}{t('last contact {when}', { when: when(a.last_contact_at) })}{a.attendant_name ? ` · ${t('shift of {name}', { name: a.attendant_name })}` : ''}
              <div className="muted">{isDist
                ? t('Usually the internet or power at the station: it can keep selling offline. Call the station; if it is really closed, tell the drivers.')
                : t('Check the tablet’s internet connection and power. Sales made offline sync when it reconnects.')}</div>
            </span>
            {isDist && (a.service_status === 'closed'
              ? <span className="badge">{t('Drivers told it is closed')}</span>
              : <button className="sm" onClick={() => setTelling(a.station_id)} data-testid="tell-drivers">{t('Tell drivers it is closed')}</button>)}
          </div>
        </div>
      ))}
      {telling != null && (
        <DistributorCompose kind="station_closed" stationId={telling /* the form picks close or reopen from the station's state */} onClose={() => setTelling(null)} onDone={() => { setTelling(null); list.reload(); }} />
      )}
    </div>
  );
}
