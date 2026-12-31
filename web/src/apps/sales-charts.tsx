// Sales charts for the dashboards, built to judge performance: every bar is compared with the period just before
// (and stations with their target), ranked on one baseline. Clicking a bar drills down in place (the whole panel
// narrows to that fuel, station or company, shown as removable chips); "Open details" goes to the full page.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, cap, gal, money, type Surface } from '../api';
import { ChartCard, compact, CompareBars, Change, LineChart } from '../charts';
import { locale, t } from '../i18n';
import { Modal, useAction, useLoad, useMe } from '../ui';

const PERIODS: [number, () => string][] = [[1, () => t('Today')], [7, () => t('7 days')], [30, () => t('30 days')], [90, () => t('90 days')]];
const PREV: Record<number, () => string> = { 1: () => t('Yesterday, same time'), 7: () => t('Previous 7 days'), 30: () => t('Previous 30 days'), 90: () => t('Previous 90 days') };

export interface Filters { stationId?: number; grade?: string; companyId?: number }
export interface Drill {
  /** Full page for what the panel is narrowed to. */
  open: (f: Filters, s: any) => string;
  /** Page for one point of the trend (a day or, for today, the day itself). */
  point: (key: string, s: any, f: Filters) => string;
  /** Show the by-station chart (Bandari only). */
  stations?: boolean;
}

const label = (key: string, by: string) =>
  by === 'hour' ? `${key}h` : new Date(`${key}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' });

export function SalesCharts({ surface, drill }: { surface: Surface; drill: Drill }) {
  const me = useMe();
  const navigate = useNavigate();
  const [days, setDays] = useState(30);
  const [gallons, setGallons] = useState(false);
  const [f, setF] = useState<Filters>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState(false);
  const q = new URLSearchParams({ days: String(days), ...(f.stationId ? { stationId: String(f.stationId) } : {}), ...(f.grade ? { grade: f.grade } : {}), ...(f.companyId ? { companyId: String(f.companyId) } : {}) }).toString();
  const { data: s, reload } = useLoad(() => api(surface).get(`/api/sales/summary?${q}`), [q], 60000);

  const val = (x: any) => (gallons ? x.mgal : x.minor);
  const prev = (x: any) => (gallons ? x.prev_mgal : x.prev_minor);
  const fmt = (v: number) => (gallons ? `${gal(v, 1)} gal` : money(v));
  const axis = (v: number) => compact(gallons ? v / 1000 : v / 100, locale);
  const lines = (x: any) => [gallons ? money(x.minor) : `${gal(x.mgal, 1)} gal`, t('{n} fueling(s)', { n: x.count })];
  const narrow = (k: keyof Filters, v: any, name: string) => { setF({ ...f, [k]: v }); setNames({ ...names, [k]: name }); };
  const drop = (k: keyof Filters) => { const n = { ...f }; delete n[k]; setF(n); };
  const prevLabel = PREV[days]();
  const empty = t('No sales in this period.');
  const table = (rows: any[], name: (x: any) => string, target = false) => (
    <table><thead><tr><th></th><th className="r">{t('Sales')}</th><th className="r">{prevLabel}</th><th className="r">{t('Change')}</th><th className="r">{t('Gallons')}</th>{target && <th className="r">{t('Target')}</th>}</tr></thead>
      <tbody>{rows.map((x, i) => (
        <tr key={i}><td>{name(x)}</td><td className="r num">{money(x.minor)}</td><td className="r num">{money(x.prev_minor)}</td><td className="r"><Change now={val(x)} prev={prev(x)} /></td>
          <td className="r num">{gal(x.mgal, 1)}</td>{target && <td className="r num">{x.target_mgal != null ? `${gal(x.target_mgal, 0)} gal` : '—'}</td>}</tr>
      ))}</tbody></table>
  );
  const chips: [keyof Filters, string][] = (['stationId', 'grade', 'companyId'] as (keyof Filters)[]).filter((k) => f[k] != null)
    .map((k) => [k, k === 'grade' ? cap(String(f.grade)) : names[k] ?? '…']);
  const rowsOf = (list: any[], name: (x: any) => string, target = false) =>
    list.map((x) => ({ name: name(x), value: val(x), prev: prev(x), target: target && gallons ? x.target_mgal : null, lines: lines(x) }));

  return (
    <div className="mt" data-testid="sales-charts">
      <div className="row between" style={{ alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t('Fuel sales')}
          {s ? <span className="small muted" style={{ fontWeight: 400 }}> · {fmt(val(s))} <Change now={val(s)} prev={prev(s)} /> {t('vs {period}', { period: prevLabel.toLowerCase() })}</span> : null}
        </h2>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <div className="period" role="group" aria-label={t('Measure')}>
            <button className={gallons ? 'secondary sm' : 'sm'} aria-pressed={!gallons} onClick={() => setGallons(false)}>HTG</button>
            <button className={gallons ? 'sm' : 'secondary sm'} aria-pressed={gallons} onClick={() => setGallons(true)} data-testid="m-gal">{t('Gallons')}</button>
          </div>
          <div className="period" role="group" aria-label={t('Period')}>
            {PERIODS.map(([d, l]) => <button key={d} className={d === days ? 'sm' : 'secondary sm'} aria-pressed={d === days} onClick={() => setDays(d)}>{l()}</button>)}
          </div>
        </div>
      </div>
      {chips.length > 0 && (
        <div className="crumbs" data-testid="crumbs">
          <span className="small muted">{t('Showing only:')}</span>
          {chips.map(([k, name]) => <span key={k} className="crumb">{name}<button aria-label={t('Remove filter {name}', { name })} onClick={() => drop(k)}>×</button></span>)}
          <button className="ghost sm" onClick={() => setF({})}>{t('Show all')}</button>
          {s && <Link to={drill.open(f, s)} className="small" data-testid="open-details">{t('Open details →')}</Link>}
        </div>
      )}
      {s && (
        <>
          <ChartCard title={t('Sales trend')} sub={`${s.by === 'hour' ? t('By hour, today') : t('By day · click a day to see its sales')} · ${t('dashed: {period}', { period: prevLabel.toLowerCase() })}`}
            chart={<LineChart points={s.trend.map((p: any) => ({ label: label(p.key, s.by), value: val(p), lines: [...lines(p), `${prevLabel}: ${fmt(prev(p))}`] }))}
              compare={s.trend.map(prev)} format={fmt} axisFormat={axis} onSelect={(i) => navigate(drill.point(s.trend[i].key, s, f))} />}
            table={table(s.trend, (p) => label(p.key, s.by))} />
          <div className={`grid ${drill.stations && !f.stationId ? 'g3' : 'g2'} mt`}>
            {!f.grade && (
              <ChartCard title={t('By fuel')} sub={t('Click a fuel to drill down')}
                chart={<CompareBars rows={rowsOf(s.by_grade, (g) => cap(g.grade))} format={fmt} empty={empty} prevLabel={prevLabel}
                  onSelect={(i) => narrow('grade', s.by_grade[i].grade, cap(s.by_grade[i].grade))} />}
                table={table(s.by_grade, (g) => cap(g.grade))} />
            )}
            {drill.stations && !f.stationId && (
              <ChartCard title={t('By station')} sub={gallons ? t('Click a station to drill down') : t('Switch to gallons to see targets')}
                action={me.role === 'dist_admin' ? <button className="sm ghost" onClick={() => setTargets(true)} data-testid="set-targets">{t('Set targets')}</button> : undefined}
                chart={<CompareBars rows={rowsOf(s.by_station, (x) => x.name, true)} format={fmt} empty={empty} prevLabel={prevLabel}
                  onSelect={(i) => narrow('stationId', s.by_station[i].id, s.by_station[i].name)} />}
                table={table(s.by_station, (x) => x.name, true)} />
            )}
            {!f.companyId && (
              <ChartCard title={t('By company')} sub={t('Click a company to drill down')}
                chart={<CompareBars rows={rowsOf(s.by_company, (x) => x.name ?? '—')} format={fmt} empty={empty} prevLabel={prevLabel}
                  onSelect={(i) => { const c = s.by_company[i]; if (c.id) narrow('companyId', c.id, c.name); }} />}
                table={table(s.by_company, (x) => x.name ?? '—')} />
            )}
          </div>
        </>
      )}
      {targets && s && <TargetsModal stations={s.by_station} onClose={() => setTargets(false)} onSaved={() => { setTargets(false); setGallons(true); reload(); }} />}
    </div>
  );
}

/** Bandari sets every station's monthly target for ALFA sales, in gallons, in one place. */
function TargetsModal({ stations, onClose, onSaved }: { stations: any[]; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Record<number, string>>(() => Object.fromEntries(stations.map((s) => [s.id, s.monthly_target_mgal != null ? String(s.monthly_target_mgal / 1000) : ''])));
  const { busy, run } = useAction();
  const bad = Object.values(v).some((x) => x.trim() !== '' && !(Number(x.replace(',', '.')) >= 0));
  const save = async () => {
    const targets = stations.map((s) => ({ stationId: s.id, gallons: v[s.id].trim() === '' ? null : Number(v[s.id].replace(',', '.')) }));
    if (await run(() => api('distributor').post('/api/stations/targets', { targets }), t('Targets saved'))) onSaved();
  };
  return (
    <Modal title={t('Monthly targets')} onClose={onClose}>
      <p className="small muted">{t('Gallons a month each station should sell through ALFA. Charts prorate it to the period shown. Leave empty for no target.')}</p>
      <div className="stack">
        {[...stations].sort((a, b) => a.name.localeCompare(b.name)).map((s) => (
          <label key={s.id}>{s.name}<input inputMode="decimal" placeholder={t('No target')} value={v[s.id]} onChange={(e) => setV({ ...v, [s.id]: e.target.value })} data-testid={`target-${s.id}`} /></label>
        ))}
      </div>
      <div className="row mt" style={{ justifyContent: 'flex-end' }}>
        <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
        <button disabled={busy || bad} onClick={save} data-testid="save-targets">{t('Save targets')}</button>
      </div>
    </Modal>
  );
}
