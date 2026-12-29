// Pilot feedback: a 1–5 star rating with an optional comment. Drivers rate a fueling on the receipt, attendants
// rate their shift once it is closed, and everyone can rate ALFA in general from the menu.
import { useEffect, useState } from 'react';
import { api, type Surface } from './api';
import { t } from './i18n';
import { Modal, useAction } from './ui';

const STAR_LABEL = () => [t('Very bad'), t('Bad'), t('OK'), t('Good'), t('Very good')];

export function Stars({ value, onChange, size = 30 }: { value: number; onChange?: (n: number) => void; size?: number }) {
  const labels = STAR_LABEL();
  return (
    <div className="stars" role={onChange ? 'radiogroup' : undefined} aria-label={t('Rating')}>
      {[1, 2, 3, 4, 5].map((n) => onChange
        ? <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} · ${labels[n - 1]}`} title={labels[n - 1]}
            className={n <= value ? 'on' : ''} style={{ fontSize: size }} onClick={() => onChange(n)}>★</button>
        : <span key={n} className={n <= value ? 'on' : ''} style={{ fontSize: size }} aria-hidden>★</span>)}
      {!onChange && <span className="sr-only">{t('{n} out of 5', { n: value })}</span>}
    </div>
  );
}

type Ref = { context: 'fueling'; redemptionId: number } | { context: 'shift'; shiftId: number } | { context: 'general' };

/** Asks once: hidden when this person already rated the fueling or shift, a thank-you once sent. */
export function RateCard({ surface, target, title, onSent, bare }: { surface: Surface; target: Ref; title: string; onSent?: () => void; bare?: boolean }) {
  const a = api(surface);
  const [rated, setRated] = useState<boolean | null>(target.context === 'general' ? false : null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [sent, setSent] = useState(false);
  const { busy, run } = useAction();
  const refId = target.context === 'fueling' ? target.redemptionId : target.context === 'shift' ? target.shiftId : undefined;
  useEffect(() => {
    if (target.context === 'general') return;
    const q = target.context === 'fueling' ? `redemptionId=${refId}` : `shiftId=${refId}`;
    a.get(`/api/feedback/rated?${q}`).then((r: { rated: boolean }) => setRated(r.rated)).catch(() => setRated(true));
  }, [target.context, refId]);
  if (rated === null || rated) return null;
  const send = async () => {
    const ok = await run(() => a.post('/api/feedback', { context: target.context, refId, rating, comment: comment.trim() || undefined }));
    if (ok) { setSent(true); onSent?.(); }
  };
  const body = sent
    ? <p className="small" data-testid="feedback-thanks" style={{ margin: 0 }}>{t('Thank you. Your rating helps us improve ALFA.')}</p>
    : (
      <div className="stack" style={{ gap: 10 }}>
        <div className="small"><b>{title}</b></div>
        <Stars value={rating} onChange={setRating} />
        {rating > 0 && <textarea rows={2} value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)}
          placeholder={rating <= 3 ? t('What should we fix? (optional)') : t('Anything to add? (optional)')} />}
        {rating > 0 && <div><button className="sm" disabled={busy} onClick={send}>{t('Send rating')}</button></div>}
      </div>
    );
  return bare ? body : <div className="card" style={{ textAlign: 'left' }} data-testid={`rate-${target.context}`}>{body}</div>;
}

/** General feedback from the menu: one modal, any role. */
export function FeedbackModal({ surface, onClose }: { surface: Surface; onClose: () => void }) {
  return (
    <Modal title={t('Give feedback')} onClose={onClose}>
      <p className="small muted" style={{ marginTop: -6, marginBottom: 14 }}>{t('Tell the ALFA team how the pilot is going for you. The distributor reads every comment.')}</p>
      <RateCard surface={surface} target={{ context: 'general' }} title={t('How well does ALFA work for you?')} bare onSent={() => setTimeout(onClose, 1500)} />
    </Modal>
  );
}
