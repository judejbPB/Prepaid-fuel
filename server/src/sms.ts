// SMS sending. No provider is set by default: messages are only recorded in the outbox ("logged"), so nothing
// is sent and nothing is paid until one is configured, e.g. once a contract is signed.
//   SMS_PROVIDER=twilio  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM (a number or sender name)
//   SMS_PROVIDER=http    SMS_HTTP_URL (+ optional SMS_HTTP_TOKEN): POSTs {"to": "+509…", "text": "…"} as JSON,
//                        for a local aggregator or operator gateway (Digicel, Natcom, …) that takes a simple call
export interface SmsProvider {
  /** "log" when nothing is really sent. */
  name: string;
  live: boolean;
  send(to: string, text: string): Promise<{ id: string | null }>;
}

export const logProvider: SmsProvider = { name: 'log', live: false, send: async () => ({ id: null }) };

export function smsFromEnv(env: Record<string, string | undefined> = process.env): SmsProvider {
  if (env.SMS_PROVIDER === 'twilio' && env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM) {
    const sid = env.TWILIO_ACCOUNT_SID, auth = Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
    return {
      name: 'twilio', live: true,
      async send(to, text) {
        const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ To: to, From: env.TWILIO_FROM!, Body: text }),
          signal: AbortSignal.timeout(15_000),
        });
        const out: any = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Twilio ${res.status}: ${out.message ?? 'error'}`);
        return { id: out.sid ?? null };
      },
    };
  }
  if (env.SMS_PROVIDER === 'http' && env.SMS_HTTP_URL) {
    return {
      name: 'http', live: true,
      async send(to, text) {
        const res = await fetch(env.SMS_HTTP_URL!, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(env.SMS_HTTP_TOKEN ? { authorization: `Bearer ${env.SMS_HTTP_TOKEN}` } : {}) },
          body: JSON.stringify({ to, text }), signal: AbortSignal.timeout(15_000),
        });
        const out: any = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`SMS gateway ${res.status}`);
        return { id: out.id != null ? String(out.id) : null };
      },
    };
  }
  return logProvider;
}

/** Haitian numbers to E.164: 8 digits get +509; numbers already with a country code keep it. Null if unusable. */
export function e164(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length === 8) return `+509${digits}`;
  if (digits.length === 11 && digits.startsWith('509')) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15 && (phone ?? '').trim().startsWith('+')) return `+${digits}`;
  return null;
}

/** SMS parts the text needs: 160 characters in one part (153 each when split), 70/67 with accents outside GSM-7. */
export function segments(text: string): number {
  const gsm = /^[\n\r -_a-zA-Z0-9@£$¥èéùìòÇØøÅå_ÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/.test(text);
  const [one, many] = gsm ? [160, 153] : [70, 67];
  return text.length <= one ? 1 : Math.ceil(text.length / many);
}
