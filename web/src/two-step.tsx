import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { api, type Surface } from './api';
import { t } from './i18n';
import { Modal, useAction, useLoad } from './ui';

// Two-step sign-in (server/src/two-step.ts): a 6-digit code from an authenticator app after the password.
// Required for distributor staff in production; optional for company staff and station managers.

/** Roles that can turn it on (the same list as the server's TWO_STEP_ROLES). */
export const TWO_STEP_ROLES = ['dist_admin', 'dist_treasury', 'dist_approver', 'co_preparer', 'co_approver', 'st_manager'];

/** Sign-in, second step: the code from the app, or a recovery code. */
export function CodeStep({ surface, ticket, onDone, onBack }: { surface: Surface; ticket: string; onDone: (res: any) => void; onBack: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const { busy, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await run(() => api(surface).post('/api/auth/two-step/verify', { ticket, code }));
    if (res) onDone(res);
  };
  return (
    <form className="stack" onSubmit={submit}>
      <h2>{t('Two-step sign-in')}</h2>
      {recovery
        ? <p className="small muted">{t('Enter one of the recovery codes you saved when you set up two-step sign-in. Each code works once.')}</p>
        : <p className="small muted">{t('Open the authenticator app on your phone and enter the 6-digit code for ALFA.')}</p>}
      <label>{recovery ? t('Recovery code') : t('Code')}
        <input value={code} onChange={(e) => setCode(e.target.value)} autoFocus required autoComplete="one-time-code"
          inputMode={recovery ? 'text' : 'numeric'} maxLength={recovery ? 11 : 6} placeholder={recovery ? 'abcde-fghjk' : '123456'}
          className="mono" style={{ fontSize: 22, letterSpacing: 4 }} />
      </label>
      <button disabled={busy || code.length < 6}>{t('Sign in')}</button>
      <button type="button" className="ghost sm" onClick={() => { setRecovery(!recovery); setCode(''); }}>
        {recovery ? t('Use a code from the app') : t('Lost your phone? Use a recovery code')}
      </button>
      <button type="button" className="ghost sm" onClick={onBack}>{t('← Back')}</button>
    </form>
  );
}

/** Set-up: scan the QR code, confirm with a first code, then save the recovery codes. */
export function TwoStepSetup({ surface, onDone, onCancel }: { surface: Surface; onDone: () => void; onCancel?: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, run } = useAction();
  useEffect(() => {
    run(() => api(surface).post('/api/auth/two-step/setup')).then((s) => {
      if (!s) return;
      setSetup(s);
      QRCode.toDataURL(s.uri, { margin: 1, width: 220, errorCorrectionLevel: 'M' }).then(setQr);
    });
  }, [surface]); // eslint-disable-line react-hooks/exhaustive-deps
  const confirm = async () => {
    const res = await run(() => api(surface).post('/api/auth/two-step/enable', { code }));
    if (res) setCodes(res.recoveryCodes);
  };
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  return (
    <div className="stack">
      <ol className="small" style={{ paddingLeft: 18, margin: 0 }}>
        <li>{t('Install an authenticator app on your phone, for example Google Authenticator or Microsoft Authenticator.')}</li>
        <li>{t('In the app, add an account and scan this QR code.')}</li>
        <li>{t('Enter the 6-digit code the app shows.')}</li>
      </ol>
      <div style={{ textAlign: 'center' }}>
        {qr ? <img src={qr} alt={t('QR code for the authenticator app')} width={220} height={220} /> : <div style={{ height: 220 }} />}
      </div>
      {setup && (
        <details className="small">
          <summary>{t('Can’t scan? Enter this key in the app')}</summary>
          <div className="mono" style={{ wordBreak: 'break-all', marginTop: 6 }}>{setup.secret.match(/.{1,4}/g)?.join(' ')}</div>
        </details>
      )}
      <label>{t('Code from the app')}
        <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} inputMode="numeric" maxLength={6}
          autoComplete="one-time-code" className="mono" style={{ fontSize: 22, letterSpacing: 4 }} placeholder="123456" />
      </label>
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        {onCancel && <button className="secondary" onClick={onCancel}>{t('Cancel')}</button>}
        <button disabled={busy || !setup || code.length !== 6} onClick={confirm}>{t('Turn on two-step sign-in')}</button>
      </div>
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`ALFA — ${t('Recovery codes')}\n\n${text}\n`], { type: 'text/plain' }));
    a.download = 'alfa-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="stack">
      <div className="banner">{t('Two-step sign-in is on.')}</div>
      <p className="small">{t('Save these recovery codes somewhere safe, away from your phone (printed, or in a password manager). If you lose your phone, each code lets you sign in once. They are shown only now.')}</p>
      <div className="mono" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6, fontSize: 16 }}>
        {codes.map((c) => <div key={c}>{c}</div>)}
      </div>
      <div className="row">
        <button className="secondary sm" onClick={() => navigator.clipboard?.writeText(text)}>{t('Copy')}</button>
        <button className="secondary sm" onClick={download}>{t('Download')}</button>
        <button className="secondary sm" onClick={() => window.print()}>{t('Print')}</button>
      </div>
      <label style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 8 }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} style={{ width: 'auto' }} />{t('I saved my recovery codes')}</label>
      <button disabled={!saved} onClick={onDone}>{t('Done')}</button>
    </div>
  );
}

/** Required but not set up yet: shown instead of the app until it is on. */
export function TwoStepRequired({ surface, onDone, onSignOut }: { surface: Surface; onDone: () => void; onSignOut: () => void }) {
  return (
    <div className="login-wrap">
      <div className="login-card">
        <h1>{t('Set up two-step sign-in')}</h1>
        <p className="small muted">{t('Your account can move money, so it needs a code from your phone in addition to your password. This takes about two minutes.')}</p>
        <TwoStepSetup surface={surface} onDone={onDone} />
        <button className="ghost sm" onClick={onSignOut}>{t('Sign out')}</button>
      </div>
    </div>
  );
}

/** From the side menu: turn it on, get new recovery codes, or turn it off where it is optional. */
export function TwoStepSettings({ surface, onClose }: { surface: Surface; onClose: () => void }) {
  const status = useLoad(() => api(surface).get('/api/auth/two-step'), []);
  const [mode, setMode] = useState<'view' | 'setup' | 'codes' | 'off'>('view');
  const [input, setInput] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const { busy, run } = useAction();
  const s = status.data;
  const newCodes = async () => {
    const res = await run(() => api(surface).post('/api/auth/two-step/recovery-codes', { code: input }));
    if (res) setCodes(res.recoveryCodes);
  };
  const turnOff = async () => {
    if (await run(() => api(surface).post('/api/auth/two-step/disable', { password: input }), t('Two-step sign-in is off.'))) onClose();
  };
  return (
    <Modal title={t('Two-step sign-in')} onClose={onClose}>
      {!s ? null : codes ? <RecoveryCodes codes={codes} onDone={onClose} />
        : mode === 'setup' ? <TwoStepSetup surface={surface} onDone={onClose} onCancel={() => setMode('view')} />
        : mode === 'codes' ? (
          <div className="stack">
            <p className="small muted">{t('Your current recovery codes will stop working. Enter a code from the app to confirm.')}</p>
            <label>{t('Code from the app')}<input value={input} onChange={(e) => setInput(e.target.value.replace(/\D/g, ''))} inputMode="numeric" maxLength={6} className="mono" /></label>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="secondary" onClick={() => setMode('view')}>{t('Cancel')}</button>
              <button disabled={busy || input.length !== 6} onClick={newCodes}>{t('Get new recovery codes')}</button>
            </div>
          </div>
        ) : mode === 'off' ? (
          <div className="stack">
            <p className="small muted">{t('Your account will be protected by your password only. Enter your password to confirm.')}</p>
            <label>{t('Current password')}<input type="password" autoComplete="current-password" value={input} onChange={(e) => setInput(e.target.value)} /></label>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="secondary" onClick={() => setMode('view')}>{t('Cancel')}</button>
              <button className="danger" disabled={busy || !input} onClick={turnOff}>{t('Turn off')}</button>
            </div>
          </div>
        ) : (
          <div className="stack">
            <p className="small">{s.enabled
              ? t('On. After your password, ALFA asks for a code from the authenticator app on your phone.')
              : t('Off. Turn it on so that a stolen password is not enough to get into your account.')}</p>
            {s.enabled && <p className="small muted">{t('Recovery codes left: {n}', { n: s.recoveryCodesLeft })}</p>}
            {s.required && <p className="small muted">{t('Required for distributor staff.')}</p>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              {!s.enabled && <button onClick={() => setMode('setup')}>{t('Turn on two-step sign-in')}</button>}
              {s.enabled && <button className="secondary" onClick={() => { setInput(''); setMode('codes'); }}>{t('Get new recovery codes')}</button>}
              {s.enabled && !s.required && <button className="secondary" onClick={() => { setInput(''); setMode('off'); }}>{t('Turn off')}</button>}
            </div>
          </div>
        )}
    </Modal>
  );
}
