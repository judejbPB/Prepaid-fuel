import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { UPDATE_REQUIRED_EVENT } from '../api';
import { t } from '../i18n';
import { LangToggle } from '../i18n/LangToggle';
import { BrandLogo, Modal } from '../ui';

type AppKind = 'wallet' | 'station';
interface AppInfo {
  current: { kind: AppKind; build: number } | null;
  apps: Record<AppKind, { minBuild: number; downloadUrl: string }>;
}

/** Download links and minimum builds (public, from /api/app). */
function useAppInfo() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    let live = true;
    fetch('/api/app').then((r) => (r.ok ? r.json() : null)).then((d) => live && setInfo(d)).catch(() => {});
    return () => { live = false; };
  }, []);
  return info;
}

function useQr(text: string | undefined, width = 200) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (text) QRCode.toDataURL(text, { margin: 1, width, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(null));
  }, [text, width]);
  return qr;
}

/** The page companies send their drivers to: /app. */
export const driverAppLink = () => `${location.origin}/app`;

const STEPS = [
  [t('Download'), t('Tap the button below on your Android phone. The file is called ALFA-Wallet.apk.')],
  [t('Allow the install'), t('Open the downloaded file. If Android asks, allow installing apps from your browser, then tap Install.')],
  [t('Sign in'), t('Open ALFA Wallet and sign in with the phone number and password your company gave you.')],
  [t('Secure your phone'), t('Choose your 4-digit PIN. Your wallet is then tied to this phone; your company can move it to a new one.')],
];

export function DriverAppPage() {
  const info = useAppInfo();
  const url = info?.apps.wallet.downloadUrl;
  const pageQr = useQr(driverAppLink(), 180);
  return (
    <div className="landing dark">
      <div className="inner" style={{ maxWidth: 760 }}>
        <div className="row between"><BrandLogo large /><LangToggle dark /></div>
        <div className="eyebrow" style={{ marginTop: 20 }}>{t('For drivers · Android')}</div>
        <h1>{t('ALFA Wallet')}</h1>
        <p className="lede">{t('Your company fuel money on your phone. Scan the station QR, check the amount, approve with your PIN and keep the receipt.')}</p>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', margin: '24px 0' }}>
          <a className="btn big" href={url ?? '#'} aria-disabled={!url} download>{t('Download for Android')}</a>
          <Link className="btn ghost-dark" to="/employee">{t('Use it in the browser instead')}</Link>
        </div>
        <div className="steps steps-4">
          {STEPS.map(([title, text], i) => (
            <div className="step" key={title}>
              <div className="n">0{i + 1}</div>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
        <div className="row" style={{ gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
          {pageQr && <img src={pageQr} alt={t('QR code of this page')} width={140} height={140} style={{ borderRadius: 8, background: '#fff' }} />}
          <p className="small" style={{ color: '#cfcee6', maxWidth: 420 }}>
            {t('On a computer? Scan this code with the driver’s phone to open this page there.')}<br />
            {t('iPhone: use the wallet in Safari and add it to the home screen.')}
          </p>
        </div>
        <p className="small" style={{ color: '#cfcee6', marginTop: 28 }}>
          <Link to="/guides/driver" style={{ color: 'var(--accent-on-dark)' }}>{t('Driver guide')}</Link> · <Link to="/privacy" style={{ color: 'var(--accent-on-dark)' }}>{t('Privacy policy')}</Link> · {t('ALFA · powered by BOUSOL')}
        </p>
      </div>
    </div>
  );
}

const PRIVACY: [string, string[]][] = [
  [t('Who we are'), [
    t('ALFA is a prepaid fuel service run by the fuel distributor, built on the BOUSOL platform. Your employer gives you fuel money in ALFA Wallet; you spend it at partner stations.'),
  ]],
  [t('What we keep'), [
    t('Your name, phone number, department and, when your company asks for it, your vehicle plate. Your employer enters these.'),
    t('Your PIN, stored only as a one-way hash that nobody can read back.'),
    t('An identifier for the phone your wallet is tied to, so a stolen password alone cannot spend your money.'),
    t('Every allocation, purchase, refund and receipt: the amount, fuel, station, time and the attendant who served you.'),
  ]],
  [t('Camera'), [
    t('The camera is used only while you scan a station’s QR code. Images stay on your phone; they are never recorded or sent.'),
  ]],
  [t('Location'), [
    t('Your location is used only when you ask for stations near you, to centre the map. It is not tracked in the background and not stored.'),
  ]],
  [t('Who sees it'), [
    t('Your employer sees your balance, purchases and restrictions. The station sees the purchase it served. The distributor sees everything needed to run, audit and settle the service.'),
    t('We do not sell your data or use it for advertising. We share it only when the law requires it.'),
  ]],
  [t('How long we keep it'), [
    t('Financial records are kept as long as the law and audits require. When you leave your company, your wallet is closed and any balance returns to the company.'),
  ]],
  [t('Your choices'), [
    t('Ask your company administrator to correct your details, move your wallet to a new phone or close it. For anything else, contact the distributor’s support.'),
  ]],
];

export function PrivacyPage() {
  return (
    <div className="landing dark">
      <div className="inner privacy" style={{ maxWidth: 760 }}>
        <div className="row between"><BrandLogo large /><LangToggle dark /></div>
        <div className="eyebrow" style={{ marginTop: 20 }}>{t('ALFA Wallet and ALFA Station')}</div>
        <h1 style={{ fontSize: 'clamp(32px, 6vw, 52px)' }}>{t('Privacy policy')}</h1>
        {PRIVACY.map(([title, items]) => (
          <section key={title}>
            <h2>{title}</h2>
            {items.map((p) => <p key={p}>{p}</p>)}
          </section>
        ))}
        <p className="small" style={{ color: '#cfcee6', marginTop: 28 }}><Link to="/app" style={{ color: 'var(--accent-on-dark)' }}>{t('Get the driver app')}</Link></p>
      </div>
    </div>
  );
}

/** Full-screen notice when the server says this Android build is too old (426 update_required). */
export function UpdateGate() {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const on = () => setBlocked(true);
    window.addEventListener(UPDATE_REQUIRED_EVENT, on);
    return () => window.removeEventListener(UPDATE_REQUIRED_EVENT, on);
  }, []);
  if (!blocked) return null;
  return <UpdateScreen />;
}

function UpdateScreen() {
  const info = useAppInfo();
  const kind = info?.current?.kind ?? (location.pathname.startsWith('/station') ? 'station' : 'wallet');
  const url = info?.apps[kind].downloadUrl;
  return (
    <div className="update-gate" role="alertdialog" aria-label={t('Update required')}>
      <div className="update-card">
        <BrandLogo />
        <h2>{t('Update required')}</h2>
        <p>{t('This version of the app is too old. Install the update to continue')}.</p>
        <p className="small muted">{t('Your balance and history are safe on the server; nothing is lost when you update.')}</p>
        <a className="btn big" href={url ?? '#'} aria-disabled={!url}>{t('Download the update')}</a>
        <p className="small muted">{t('Then open the downloaded file and tap Update.')}</p>
      </div>
    </div>
  );
}

/** Corporate roster: the link and QR code that gets a driver onto the app. */
export function InviteDriversModal({ company, onClose }: { company: string; onClose: () => void }) {
  const link = driverAppLink();
  const qr = useQr(link, 220);
  const [copied, setCopied] = useState(false);
  const message = t('{company} pays your fuel with ALFA Wallet. Install the app here: {link} — then sign in with your phone number and the password we gave you.', { company, link });
  const copy = async () => {
    try { await navigator.clipboard.writeText(message); setCopied(true); } catch { setCopied(false); }
  };
  return (
    <Modal title={t('Get drivers on the app')} onClose={onClose}>
      <p className="small muted">{t('Send drivers this link, or let them scan the code. The page has the Android download and install steps in French and English.')}</p>
      <div className="row" style={{ gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        {qr && <img src={qr} alt={t('QR code of the driver app page')} width={180} height={180} />}
        <div className="stack" style={{ flex: 1, minWidth: 200, gap: 8 }}>
          <div className="mono small" style={{ wordBreak: 'break-all' }}>{link}</div>
          <textarea readOnly rows={5} value={message} aria-label={t('Message to send')} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button onClick={copy}>{copied ? t('Copied') : t('Copy message')}</button>
            <a className="btn secondary" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">{t('Send by WhatsApp')}</a>
          </div>
        </div>
      </div>
    </Modal>
  );
}
