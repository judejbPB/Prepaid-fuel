// Driver restrictions: the summary chips (company roster, driver's phone) and the company's editor.
import { useState } from 'react';
import { api, cap, FUELS, gal, money } from '../api';
import { Modal, useAction, useLoad } from '../ui';
import { t } from '../i18n';

export interface Restrictions {
  grades: string[] | null;
  stations: { id: number; name: string }[] | null;
  per_fill_cap_minor: number | null;
  daily_cap_minor: number | null;
  monthly_cap_minor: number | null;
  per_fill_cap_mgal?: number | null;
  daily_cap_mgal?: number | null;
  monthly_cap_mgal?: number | null;
  vehicle_plate: string | null;
  vehicle?: Vehicle;
  plate_required: boolean;
  spent_today_minor: number;
  spent_month_minor: number;
  left_today_minor: number | null;
  left_month_minor: number | null;
  left_today_mgal?: number | null;
  left_month_mgal?: number | null;
}

export interface Vehicle { type: string | null; model: string | null; color: string | null; description: string | null }

/** "Pickup · Toyota Hilux · White · ALFA logo on the door", or null. */
export const vehicleText = (v: Vehicle | undefined | null) => {
  const parts = v ? [v.type, v.model, v.color, v.description].filter(Boolean) : [];
  return parts.length ? parts.join(' · ') : null;
};

/** One short line per rule; "No restrictions" when the driver can fuel anything, anywhere. */
export function ruleLines(r: Restrictions | undefined, currency = 'HTG'): string[] {
  if (!r) return [];
  const lines: string[] = [];
  if (r.vehicle_plate) lines.push(t('Plate {plate}', { plate: r.vehicle_plate }));
  else if (r.plate_required) lines.push(t('No plate on file'));
  if (r.grades) lines.push(t('{grades} only', { grades: r.grades.map(cap).join(', ') }));
  if (r.stations) lines.push(r.stations.length === 1 ? t('Only at {station}', { station: r.stations[0].name }) : t('{n} stations', { n: r.stations.length }));
  if (r.per_fill_cap_minor !== null) lines.push(t('Up to {amount} per fill-up', { amount: money(r.per_fill_cap_minor, currency) }));
  if (r.daily_cap_minor !== null) lines.push(t('{amount} a day', { amount: money(r.daily_cap_minor, currency) }));
  if (r.monthly_cap_minor !== null) lines.push(t('{amount} a month', { amount: money(r.monthly_cap_minor, currency) }));
  if (r.per_fill_cap_mgal != null) lines.push(t('Up to {gal} gal per fill-up', { gal: gal(r.per_fill_cap_mgal, 1) }));
  if (r.daily_cap_mgal != null) lines.push(t('{gal} gal a day', { gal: gal(r.daily_cap_mgal, 1) }));
  if (r.monthly_cap_mgal != null) lines.push(t('{gal} gal a month', { gal: gal(r.monthly_cap_mgal, 1) }));
  const v = vehicleText(r.vehicle);
  if (v) lines.push(v);
  return lines;
}

export function RulesChips({ r }: { r: Restrictions | undefined }) {
  const lines = ruleLines(r);
  if (!lines.length) return <span className="small muted">{t('No restrictions')}</span>;
  return (
    <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
      {lines.map((l) => <span key={l} className={`badge ${l === t('No plate on file') ? 'bad' : 'info'}`} style={{ whiteSpace: 'normal' }}>{l}</span>)}
    </div>
  );
}

const amountField = (minor: number | null) => (minor === null ? '' : String(minor / 100));
const toAmount = (s: string) => (s.trim() === '' ? null : Number(s));
const galField = (mgal: number | null | undefined) => (mgal == null ? '' : String(mgal / 1000));

export function RestrictionsModal({ surface, emp, onClose, onDone }: { surface: 'corporate' | 'distributor'; emp: any; onClose: () => void; onDone: () => void }) {
  const r: Restrictions = emp.restrictions;
  const stations = useLoad<any[]>(() => api(surface).get('/api/stations'), []);
  const [grades, setGrades] = useState<string[]>(r.grades ?? [...FUELS]);
  const [anyStation, setAnyStation] = useState(!r.stations);
  const [picked, setPicked] = useState<number[]>(r.stations?.map((s) => s.id) ?? []);
  const [perFill, setPerFill] = useState(amountField(r.per_fill_cap_minor));
  const [daily, setDaily] = useState(amountField(r.daily_cap_minor));
  const [monthly, setMonthly] = useState(amountField(r.monthly_cap_minor));
  const [perFillGal, setPerFillGal] = useState(galField(r.per_fill_cap_mgal));
  const [dailyGal, setDailyGal] = useState(galField(r.daily_cap_mgal));
  const [monthlyGal, setMonthlyGal] = useState(galField(r.monthly_cap_mgal));
  const [plate, setPlate] = useState(r.vehicle_plate ?? '');
  const [vehicle, setVehicle] = useState({
    type: r.vehicle?.type ?? '', model: r.vehicle?.model ?? '', color: r.vehicle?.color ?? '', description: r.vehicle?.description ?? '',
  });
  const setV = (k: keyof typeof vehicle) => (e: { target: { value: string } }) => setVehicle({ ...vehicle, [k]: e.target.value });
  const { busy, run } = useAction();
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const save = async () => {
    const out = await run(() => api(surface).post(`/api/employees/${emp.id}/restrictions`, {
      grades: grades.length === FUELS.length ? null : grades,
      stationIds: anyStation ? null : picked,
      perFill: toAmount(perFill), daily: toAmount(daily), monthly: toAmount(monthly),
      perFillGal: toAmount(perFillGal), dailyGal: toAmount(dailyGal), monthlyGal: toAmount(monthlyGal),
      plate: plate.trim() || null,
      vehicle: Object.fromEntries(Object.entries(vehicle).map(([k, v]) => [k, v.trim() || null])),
    }), t('Restrictions saved'));
    if (out) onDone();
  };
  const invalid = !grades.length || (!anyStation && !picked.length) || [perFill, daily, monthly, perFillGal, dailyGal, monthlyGal].some((v) => v.trim() !== '' && !(Number(v) > 0));
  return (
    <Modal title={t('Restrictions · {name}', { name: emp.name })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('Checked at the pump, online and offline. Leave a limit empty for no limit.')}</p>
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>{t('Fuel types')}</div>
          <div className="row" style={{ gap: 16 }}>
            {FUELS.map((g) => (
              <label key={g} className="row" style={{ flexDirection: 'row', gap: 6 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={grades.includes(g)} onChange={() => setGrades(toggle(grades, g))} /> {cap(g)}
              </label>
            ))}
          </div>
        </div>
        <div>
          <div className="small" style={{ fontWeight: 600, marginBottom: 4 }}>{t('Stations')}</div>
          <label className="row" style={{ flexDirection: 'row', gap: 6 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={anyStation} onChange={(e) => setAnyStation(e.target.checked)} /> {t('Any ALFA station')}
          </label>
          {!anyStation && (
            <div className="stack" style={{ gap: 4, maxHeight: 180, overflowY: 'auto', marginTop: 6, paddingLeft: 4 }}>
              {stations.data?.filter((s) => s.status === 'active' || picked.includes(s.id)).map((s) => (
                <label key={s.id} className="row" style={{ flexDirection: 'row', gap: 6 }}>
                  <input type="checkbox" style={{ width: 'auto' }} checked={picked.includes(s.id)} onChange={() => setPicked(toggle(picked, s.id))} /> {s.name}
                  {s.address && <span className="small muted">{s.address}</span>}
                </label>
              ))}
            </div>
          )}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 120px' }}>{t('Per fill-up (HTG)')}<input type="number" min="0" step="0.01" value={perFill} onChange={(e) => setPerFill(e.target.value)} /></label>
          <label style={{ flex: '1 1 120px' }}>{t('Per day (HTG)')}<input type="number" min="0" step="0.01" value={daily} onChange={(e) => setDaily(e.target.value)} /></label>
          <label style={{ flex: '1 1 120px' }}>{t('Per month (HTG)')}<input type="number" min="0" step="0.01" value={monthly} onChange={(e) => setMonthly(e.target.value)} /></label>
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 120px' }}>{t('Per fill-up (gallons)')}<input type="number" min="0" step="0.1" value={perFillGal} onChange={(e) => setPerFillGal(e.target.value)} /></label>
          <label style={{ flex: '1 1 120px' }}>{t('Per day (gallons)')}<input type="number" min="0" step="0.1" value={dailyGal} onChange={(e) => setDailyGal(e.target.value)} /></label>
          <label style={{ flex: '1 1 120px' }}>{t('Per month (gallons)')}<input type="number" min="0" step="0.1" value={monthlyGal} onChange={(e) => setMonthlyGal(e.target.value)} /></label>
        </div>
        <p className="small muted">{t('Limits in HTG and in gallons can be used together: whichever is reached first applies.')}</p>
        <label>{t('Vehicle plate')}{r.plate_required ? ` (${t('required')})` : ''}
          <input className="mono" placeholder="AA-12345" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} />
        </label>
        <div className="small" style={{ fontWeight: 600 }}>{t('Vehicle')}</div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label style={{ flex: '1 1 140px' }}>{t('Type')}<input list="vehicle-types" placeholder={t('Pickup')} maxLength={120} value={vehicle.type} onChange={setV('type')} /></label>
          <label style={{ flex: '1 1 140px' }}>{t('Make and model')}<input placeholder="Toyota Hilux" maxLength={120} value={vehicle.model} onChange={setV('model')} /></label>
          <label style={{ flex: '1 1 140px' }}>{t('Color')}<input placeholder={t('White')} maxLength={120} value={vehicle.color} onChange={setV('color')} /></label>
        </div>
        <datalist id="vehicle-types">
          {[t('Car'), t('Pickup'), t('SUV'), t('Van'), t('Truck'), t('Bus'), t('Motorcycle'), t('Generator')].map((v) => <option key={v} value={v} />)}
        </datalist>
        <label>{t('Description')}<input placeholder={t('e.g. company logo on the doors, fleet number 12')} maxLength={120} value={vehicle.description} onChange={setV('description')} /></label>
        <p className="small muted">{t('The attendant sees the plate and the vehicle before fueling; the plate is printed on the receipt.')}</p>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || invalid} onClick={save}>{t('Save')}</button>
        </div>
      </div>
    </Modal>
  );
}
