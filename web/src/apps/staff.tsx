// Staff accounts (distributor admins only): who has access, and the everyday fixes — a forgotten password, a
// locked account, a lost phone, someone who left. The server refuses changes to the admin's own account, so the
// screen does not offer them; every change is in the audit log.
import { useMemo, useState } from 'react';
import { api, when } from '../api';
import { Empty, Modal, PageHead, roleLabel, useAction, useLoad, useMe } from '../ui';
import { t } from '../i18n';
import { NetworkModal } from './Distributor';

const d = api('distributor');

type StaffRow = {
  id: number; name: string; login: string; role: string; status: string;
  company_name: string | null; station_name: string | null;
  two_step: number; must_change_password: number; last_sign_in: string | null; locked_until: string | null;
};

// No 0/O or 1/l/I: the password is read out over the phone or copied from a screen.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function temporaryPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export function StaffPage() {
  const me = useMe();
  const users = useLoad<StaffRow[]>(() => d.get('/api/users'), []);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<'all' | 'active' | 'disabled' | 'attention'>('all');
  const [modal, setModal] = useState<null | { kind: 'password' | 'disable' | 'add'; user?: StaffRow }>(null);
  const { busy, run } = useAction();

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (users.data ?? []).filter((u) => {
      if (show === 'active' && u.status !== 'active') return false;
      if (show === 'disabled' && u.status === 'active') return false;
      if (show === 'attention' && !u.locked_until && !u.must_change_password) return false;
      return !q || [u.name, u.login, u.company_name, u.station_name, roleLabel(u.role)].some((v) => v?.toLowerCase().includes(q));
    });
  }, [users.data, query, show]);

  if (me.role !== 'dist_admin') {
    return <><PageHead eyebrow={t('Security')} title={t('Staff accounts')} /><Empty>{t('Only a distributor admin can manage staff accounts.')}</Empty></>;
  }

  const counts = {
    active: users.data?.filter((u) => u.status === 'active').length ?? 0,
    disabled: users.data?.filter((u) => u.status !== 'active').length ?? 0,
    attention: users.data?.filter((u) => u.locked_until || u.must_change_password).length ?? 0,
  };

  const enable = async (u: StaffRow) => {
    if (await run(() => d.post(`/api/users/${u.id}/status`, { active: true }), t('{name} can sign in again', { name: u.name }))) users.reload();
  };
  const unlock = async (u: StaffRow) => {
    if (await run(() => d.post(`/api/users/${u.id}/unlock`), t('{name} can try again now', { name: u.name }))) users.reload();
  };
  const resetTwoStep = async (u: StaffRow) => {
    if (!confirm(t('Reset two-step sign-in for {name}? They will be signed out everywhere and set it up again at their next sign-in. Only do this after checking who is asking (in person or by phone).', { name: u.name }))) return;
    if (await run(() => d.post(`/api/users/${u.id}/two-step/reset`), t('Two-step sign-in reset'))) users.reload();
  };

  return (
    <>
      <PageHead eyebrow={t('Security')} title={t('Staff accounts')}>
        <button onClick={() => setModal({ kind: 'add' })}>{t('Add staff user')}</button>
      </PageHead>
      <p className="muted small" style={{ marginTop: -8 }}>
        {t('Before you change an account for someone, check who is asking: in person, or by calling them back on a number you already have.')}
      </p>
      <div className="card white table-wrap">
        <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginBottom: 12, alignItems: 'stretch' }}>
          <input placeholder={t('Search name, login, company or station')} value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: '1 1 220px', width: 'auto' }} />
          <select value={show} onChange={(e) => setShow(e.target.value as typeof show)} style={{ flex: '0 1 auto', width: 'auto' }}>
            <option value="all">{t('Everyone')} ({users.data?.length ?? 0})</option>
            <option value="active">{t('Active')} ({counts.active})</option>
            <option value="disabled">{t('Disabled')} ({counts.disabled})</option>
            <option value="attention">{t('Locked or waiting for a new password')} ({counts.attention})</option>
          </select>
        </div>
        <table>
          <thead><tr><th>{t('Name')}</th><th>{t('Role')}</th><th>{t('Status')}</th><th>{t('Two-step sign-in')}</th><th>{t('Last sign-in')}</th><th></th></tr></thead>
          <tbody>
            {rows.map((u) => {
              const self = u.id === me.userId;
              const active = u.status === 'active';
              return (
                <tr key={u.id} style={active ? undefined : { opacity: 0.65 }}>
                  <td><b>{u.name}</b>{self && <span className="badge info" style={{ marginLeft: 6 }}>{t('You')}</span>}
                    <div className="mono small muted">{u.login}</div></td>
                  <td>{roleLabel(u.role)}<div className="small muted">{u.company_name ?? u.station_name ?? 'BOUSOL'}</div></td>
                  <td>
                    {active ? <span className="badge ok">{t('Active')}</span> : <span className="badge bad">{t('Disabled')}</span>}
                    {u.locked_until && <div style={{ marginTop: 4 }}><span className="badge warn">{t('Locked until {time}', { time: when(u.locked_until) })}</span></div>}
                    {!!u.must_change_password && <div style={{ marginTop: 4 }}><span className="badge">{t('Has a temporary password')}</span></div>}
                  </td>
                  <td>{u.two_step ? <span className="badge ok">{t('Turned on')}</span> : <span className="badge">{t('Not turned on')}</span>}</td>
                  <td className="small">{when(u.last_sign_in)}</td>
                  <td className="r">
                    {self ? <span className="small muted">{t('Another admin can change this account')}</span> : (
                      <div className="row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6, whiteSpace: 'nowrap' }}>
                        {u.locked_until && active && <button className="sm" disabled={busy} onClick={() => unlock(u)}>{t('Unlock')}</button>}
                        {active && <button className="sm secondary" disabled={busy} onClick={() => setModal({ kind: 'password', user: u })}>{t('Reset password')}</button>}
                        {active && !!u.two_step && <button className="sm secondary" disabled={busy} onClick={() => resetTwoStep(u)}>{t('Reset two-step')}</button>}
                        {active
                          ? <button className="sm danger" disabled={busy} onClick={() => setModal({ kind: 'disable', user: u })}>{t('Disable')}</button>
                          : <button className="sm secondary" disabled={busy} onClick={() => enable(u)}>{t('Enable')}</button>}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {users.data && !rows.length && <Empty>{t('No staff account matches.')}</Empty>}
      </div>
      {modal?.kind === 'password' && modal.user && <ResetPasswordModal user={modal.user} onClose={() => { setModal(null); users.reload(); }} />}
      {modal?.kind === 'disable' && modal.user && <DisableModal user={modal.user} onClose={() => setModal(null)} onDone={() => { setModal(null); users.reload(); }} />}
      {modal?.kind === 'add' && <AddStaffModal onClose={() => setModal(null)} onDone={() => { setModal(null); users.reload(); }} />}
    </>
  );
}

function ResetPasswordModal({ user, onClose }: { user: StaffRow; onClose: () => void }) {
  const [password, setPassword] = useState(temporaryPassword);
  const [done, setDone] = useState(false);
  const { busy, run } = useAction();
  const save = async () => {
    if (await run(() => d.post(`/api/users/${user.id}/password`, { temporary: password }))) setDone(true);
  };
  const copy = async () => { try { await navigator.clipboard.writeText(password); } catch { /* the password is on screen */ } };
  if (done) {
    return (
      <Modal title={t('Temporary password for {name}', { name: user.name })} onClose={onClose}>
        <div className="stack">
          <p>{t('Give this to {name} in person or read it out on the phone. It is shown only once.', { name: user.name })}</p>
          <div className="code mono" style={{ fontSize: 26, textAlign: 'center', letterSpacing: 1 }}>{password}</div>
          <p className="small muted">{t('They sign in with it and must choose their own password straight away. They have been signed out everywhere, and two-step sign-in stays as it was.')}</p>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="secondary" onClick={copy}>{t('Copy')}</button>
            <button onClick={onClose}>{t('Done')}</button>
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal title={t('Reset password · {name}', { name: user.name })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('Only do this after checking who is asking. {name} will be signed out everywhere and must choose a new password at the next sign-in.', { name: user.name })}</p>
        <label>{t('Temporary password')}
          <div className="row" style={{ gap: 6 }}>
            <input className="mono" value={password} onChange={(e) => setPassword(e.target.value)} style={{ flex: 1 }} />
            <button className="secondary sm" type="button" onClick={() => setPassword(temporaryPassword())}>{t('New one')}</button>
          </div>
        </label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button disabled={busy || password.trim().length < 10} onClick={save}>{t('Reset password')}</button>
        </div>
      </div>
    </Modal>
  );
}

function DisableModal({ user, onClose, onDone }: { user: StaffRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, run } = useAction();
  const save = async () => {
    const res = await run(() => d.post(`/api/users/${user.id}/status`, { active: false, reason: reason.trim() }));
    if (res) onDone();
  };
  return (
    <Modal title={t('Disable {name}', { name: user.name })} onClose={onClose}>
      <div className="stack">
        <p className="small muted">{t('{name} is signed out on every device at once and cannot sign in until an admin enables the account again. Their history stays.', { name: user.name })}</p>
        <label>{t('Reason')}<input placeholder={t('For example: left the company, phone stolen')} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="secondary" onClick={onClose}>{t('Cancel')}</button>
          <button className="danger" disabled={busy || reason.trim().length < 3} onClick={save}>{t('Disable account')}</button>
        </div>
      </div>
    </Modal>
  );
}

function AddStaffModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const companies = useLoad(() => d.get('/api/distributor/dashboard'), []);
  const stations = useLoad(() => d.get('/api/stations'), []);
  if (!companies.data || !stations.data) return null;
  return <NetworkModal modal={{ kind: 'user' }} stations={stations.data} companies={companies.data.companies} onClose={onClose} onDone={onDone} />;
}
