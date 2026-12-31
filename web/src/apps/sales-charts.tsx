// Sales charts for the dashboards: trend, by fuel, by station (Bandari only) and by company. Every bar and
// point opens the page behind it; each chart can switch to a table.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, cap, gal, money, type Surface } from '../api';
import { ChartCard, compact, HBars, LineChart } from '../charts';
import { locale, t } from '../i18n';
import { useLoad } from '../ui';

const PERIODS: [number, () => string][] = [[1, () => t('Today')], [7, () => t('7 days')], [30, () => t('30 days')], [90, () => t('90 days')]];

export interface Drill {
  grade: (grade: string, s: any) => string;
  station?: (id: number) => string;
  company: (id: number | null, s: any) => string;
  point: (key: string, s: any) => string;
}

const label = (key: string, by: string) =>
  by === 'hour' ? `${key}h` : new Date(`${key}T12:00:00`).toLocaleDateString(locale, { day: 'numeric', month: 'short' });

export function SalesCharts({ surface, drill, stationId }: { surface: Surface; drill: Drill; stationId?: number }) {
  const [days, setDays] = useState(30);
  const navigate = useNavigate();
  const { data: s } = useLoad(() => api(surface).get(`/api/sales/summary?days=${days}${stationId ? `&stationId=${stationId}` : ''}`), [days, stationId], 60000);
  const fmt = (v: number) => money(v);
  const axis = (v: number) => compact(v / 100, locale);
  const lines = (x: any) => [`${gal(x.mgal, 1)} gal`, t('{n} fueling(s)', { n: x.count })];
  const table = (rows: any[], name: (x: any) => string) => (
    <table><thead><tr><th></th><th className="r">{t('Sales')}</th><th className="r">{t('Gallons')}</th><th className="r">{t('Fuelings')}</th></tr></thead>
      <tbody>{rows.map((x, i) => <tr key={i}><td>{name(x)}</td><td className="r num">{money(x.minor)}</td><td className="r num">{gal(x.mgal, 1)}</td><td className="r num">{x.count}</td></tr>)}</tbody></table>
  );
  const empty = t('No sales in this period.');
  return (
    <div className="mt" data-testid="sales-charts">
      <div className="row between" style={{ alignItems: 'center', marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>{t('Fuel sales')}{s ? <span className="small muted" style={{ fontWeight: 400 }}> · {money(s.minor)} · {gal(s.mgal, 1)} gal</span> : null}</h2>
        <div className="period" role="group" aria-label={t('Period')}>
          {PERIODS.map(([d, l]) => <button key={d} className={d === days ? 'sm' : 'secondary sm'} aria-pressed={d === days} onClick={() => setDays(d)}>{l()}</button>)}
        </div>
      </div>
      {s && (
        <>
          <ChartCard title={t('Sales trend')} sub={s.by === 'hour' ? t('By hour, today') : t('By day · click a day to see its sales')}
            chart={<LineChart points={s.trend.map((p: any) => ({ label: label(p.key, s.by), value: p.minor, lines: lines(p) }))} format={fmt} axisFormat={axis}
              onSelect={(i) => navigate(drill.point(s.trend[i].key, s))} />}
            table={table(s.trend, (p) => label(p.key, s.by))} />
          <div className={`grid ${drill.station ? 'g3' : 'g2'} mt`}>
            <ChartCard title={t('By fuel')}
              chart={<HBars rows={s.by_grade.map((g: any) => ({ name: cap(g.grade), value: g.minor, lines: lines(g) }))} format={fmt} empty={empty}
                onSelect={(i) => navigate(drill.grade(s.by_grade[i].grade, s))} />}
              table={table(s.by_grade, (g) => cap(g.grade))} />
            {drill.station && (
              <ChartCard title={t('By station')}
                chart={<HBars rows={s.by_station.map((x: any) => ({ name: x.name, value: x.minor, lines: lines(x) }))} format={fmt} empty={empty}
                  onSelect={(i) => navigate(drill.station!(s.by_station[i].id))} />}
                table={table(s.by_station, (x) => x.name)} />
            )}
            <ChartCard title={t('By company')}
              chart={<HBars rows={s.by_company.map((x: any) => ({ name: x.name ?? '—', value: x.minor, lines: lines(x) }))} format={fmt} empty={empty}
                onSelect={(i) => navigate(drill.company(s.by_company[i].id, s))} />}
              table={table(s.by_company, (x) => x.name ?? '—')} />
          </div>
        </>
      )}
    </div>
  );
}
