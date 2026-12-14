const STORE_EMAIL = 'support.creatorbazaar@gmail.com';

export async function onRequestPost(context) {
  const { request, env } = context;

  let data;
  try {
    data = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  const refId = String(data.refId || `CB-${Date.now()}`).slice(0, 64);
  const kind = String(data.kind || 'inquiry').slice(0, 32);
  const name = String(data.name || '').slice(0, 120);
  const email = String(data.email || '').slice(0, 160);
  const phone = String(data.phone || '').slice(0, 40);
  const paymentMethod = String(data.paymentMethod || '').slice(0, 60);
  const utr = String(data.utr || '').slice(0, 80);
  const coupon = String(data.coupon || '').slice(0, 40);
  const amountInr = String(data.amountInr || '').slice(0, 40);
  const subject = String(data.subject || `Creator Bazaar ${kind}`).slice(0, 200);
  const details = String(data.details || '').slice(0, 4000);

  if (env.DB) {
    await env.DB.prepare(
      `INSERT INTO submissions (ref_id, kind, name, email, phone, payment_method, utr, coupon, amount_inr, subject, details)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(refId, kind, name, email, phone, paymentMethod, utr, coupon, amountInr, subject, details)
      .run();
  }

  // Best-effort background email forward (does not block buyer checkout response)
  context.waitUntil(
    (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        await fetch(`https://formsubmit.co/ajax/${STORE_EMAIL}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Origin: 'https://creatorbazaar.pages.dev',
            Referer: 'https://creatorbazaar.pages.dev/'
          },
          body: JSON.stringify({
            _subject: subject,
            _replyto: email || STORE_EMAIL,
            _template: 'table',
            _captcha: 'false',
            Ref_ID: refId,
            Type: kind,
            Name: name,
            Email: email,
            Phone: phone,
            Payment_Method: paymentMethod,
            UTR: utr,
            Coupon: coupon,
            Amount_INR: amountInr,
            Details: details
          }),
          signal: controller.signal
        });
      } catch {
        // D1 already persisted the submission reliably
      } finally {
        clearTimeout(timer);
      }
    })()
  );

  return Response.json({ ok: true, saved: Boolean(env.DB), refId });
}
