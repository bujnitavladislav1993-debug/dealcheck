// ============================================================================
//  /api/anketa-ack
//  Sends the client a short "we got your анкета" e-mail right after they submit.
//
//  Why it exists: Vlad's first text to a new lead comes from a number the
//  client has never seen, so phones file it under Unknown Senders / Spam and
//  the lead never reads it. This e-mail tells every client (California or
//  not) which number the text will come from and where to look for it.
//
//  The lead itself still goes to Vlad through Web3Forms from the browser;
//  this endpoint only sends the acknowledgment and never blocks the form.
//
//  The body is a fixed template. Only the first name and the car are taken
//  from the request, both trimmed and HTML-escaped, and sends are rate-limited
//  per IP and per address so the endpoint can't be used to mail arbitrary text.
// ============================================================================
import { sendBrevoEmail } from './lib/brevo.js';

const PHONE_DISPLAY = '(949) 870-7365';
const PHONE_TEL     = '+19498707365';

const esc = v => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const clean = (v, max) => String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i;

// True when the counter for `key` is over `limit` within `windowSecs`. Fails open.
async function overLimit(key, limit, windowSecs) {
  const base  = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!base || !token) return false;
  try {
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const r = await fetch(`${base}/incr/${encodeURIComponent(key)}`, auth);
    const n = (await r.json()).result;
    if (n === 1) await fetch(`${base}/expire/${encodeURIComponent(key)}/${windowSecs}`, auth);
    return n > limit;
  } catch (e) {
    return false;
  }
}

function buildHtml({ name, car, california }) {
  const hello = name ? `Здравствуйте, ${esc(name)}!` : 'Здравствуйте!';
  const carLine = car
    ? `<p style="margin:0 0 14px">Я получил вашу анкету на подбор автомобиля (<b>${esc(car)}</b>) и уже её смотрю.</p>`
    : `<p style="margin:0 0 14px">Я получил вашу анкету на подбор автомобиля и уже её смотрю.</p>`;
  const smsBody = encodeURIComponent(name
    ? `Здравствуйте, Влад! Это ${name}, я заполнил(а) анкету на aidealcheck.com.`
    : 'Здравствуйте, Влад! Я заполнил(а) анкету на aidealcheck.com.');
  const textFirst = california
    ? `<p style="margin:0 0 14px">Самый быстрый способ: напишите мне первым(ой) на этот номер. Тогда мой ответ точно не попадёт в спам.</p>
       <p style="margin:0 0 18px"><a href="sms:${PHONE_TEL}?&body=${smsBody}" style="display:inline-block;background:#0C447C;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:8px">Написать Владу SMS</a></p>`
    : '';
  return `<!doctype html><html lang="ru"><body style="margin:0;padding:0;background:#f6f5f1">
<div style="max-width:560px;margin:0 auto;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:15px;line-height:1.6;color:#1a1a18">
  <div style="background:#ffffff;border:1px solid #e5e3dd;border-radius:12px;padding:24px 22px">
    <p style="margin:0 0 14px;font-size:17px;font-weight:700">${hello}</p>
    ${carLine}
    <div style="background:#fff8e6;border:1px solid #ecd9a0;border-radius:10px;padding:14px 16px;margin:0 0 16px">
      <p style="margin:0 0 6px;font-weight:700">Я напишу вам SMS с номера ${PHONE_DISPLAY}</p>
      <p style="margin:0">Это новый для вашего телефона номер, поэтому сообщение может попасть в <b>«Неизвестные отправители»</b> (Unknown Senders) или в <b>«Спам»</b>. Пожалуйста, проверьте эти папки и сохраните мой номер в контакты.</p>
    </div>
    ${textFirst}
    <p style="margin:0 0 14px">Иногда я также звоню с этого же номера. Вы тоже можете позвонить или написать мне сами: <a href="tel:${PHONE_TEL}" style="color:#0C447C;font-weight:600">${PHONE_DISPLAY}</a>.</p>
    <p style="margin:0 0 4px">Влад</p>
    <p style="margin:0;color:#6b6a65;font-size:13px">DealCheck · автоброкер · <a href="https://aidealcheck.com" style="color:#6b6a65">aidealcheck.com</a></p>
  </div>
  <p style="margin:14px 4px 0;color:#8a8983;font-size:12px;line-height:1.5">Вы получили это письмо, потому что заполнили анкету на aidealcheck.com. Если это были не вы, просто проигнорируйте его.<br>
  English: I received your form. I will text you from ${PHONE_DISPLAY}. Please check Unknown Senders or Spam and save my number.</p>
</div></body></html>`;
}

export default async function handler(req, res) {
  // GET ?health=1 reports whether mail credentials are present (never values).
  if (req.method === 'GET' && req.query?.health) {
    return res.status(200).json({
      ok: true,
      brevoKey:  !!process.env.BREVO_API_KEY,
      brevoFrom: !!process.env.BREVO_FROM_EMAIL,
      redis:     !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
    });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const b = req.body || {};
  const email = clean(b.email, 160).toLowerCase();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'bad_email' });

  // First name only, letters/spaces/hyphens — nothing that could carry a link.
  const name = clean(b.name, 60).replace(/[^\p{L}\p{M} '\-.]/gu, '').split(' ')[0].slice(0, 30);
  const car  = clean(b.car, 80).replace(/https?:\S*|www\.\S*/gi, '').replace(/[<>]/g, '').trim();
  const zip  = clean(b.zip, 10).replace(/\D/g, '').slice(0, 5);
  // California ZIP codes run 90001–96162.
  const zipNum = zip.length === 5 ? parseInt(zip, 10) : 0;
  const california = zipNum >= 90001 && zipNum <= 96162;

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  if (ip && await overLimit(`anketaack:ip:${ip}`, 5, 3600))      return res.status(429).json({ error: 'rate_limited' });
  if (await overLimit(`anketaack:to:${email}`, 2, 24 * 3600))     return res.status(200).json({ ok: true, skipped: 'already_sent' });

  const sent = await sendBrevoEmail({
    to: email,
    toName: name || undefined,
    subject: `Анкета получена — напишу вам с номера ${PHONE_DISPLAY}`,
    html: buildHtml({ name, car, california }),
    tags: ['anketa-ack'],
  });
  if (!sent) return res.status(502).json({ error: 'email_failed' });
  return res.status(200).json({ ok: true, california });
}
