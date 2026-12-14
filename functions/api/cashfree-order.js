const SERVER_CATALOG = Object.freeze({
  r1: 425, r2: 339, r3: 339, r4: 849, r5: 339,
  r6: 424, r7: 339, r8: 339, r9: 339, r10: 339,
  r11: 339, r12: 339, r13: 339, r14: 424, r15: 339,
  r16: 339, r17: 339, r18: 339, r19: 254,
  c1: 1700, c2: 849,
  s2: 2125, s3: 4249,
  vc1q: 965, vc1y: 2762, vc2q: 1932, vc2y: 4605
});

const OFFER_TIERS = [9, 13, 16];

function getActiveServerOffer(now = new Date()) {
  // Use IST (UTC+05:30) consistently with the storefront
  const ist = new Date(now.getTime() + 19800000);
  const m = ist.getUTCMonth() + 1;
  const d = ist.getUTCDate();
  let prefix = 'WEEK';
  if (m === 12 && d >= 10 && d <= 26) prefix = 'XMAS';
  else if ((m === 12 && d >= 27) || (m === 1 && d <= 5)) prefix = 'NEWYEAR';
  else if (m === 1 && d >= 20 && d <= 28) prefix = 'REPUBLIC';
  else if (m === 2 && d >= 7 && d <= 15) prefix = 'LOVE';
  else if ((m === 3 && d >= 20) || (m === 4 && d <= 25)) prefix = 'EASTER';
  else if (m === 8 && d >= 10 && d <= 18) prefix = 'FREEDOM';
  else if ((m === 10 && d >= 15) || (m === 11 && d <= 15)) prefix = 'DIWALI';
  else if ((m === 11 && d >= 20) || (m === 12 && d <= 2)) prefix = 'BFCM';

  const startOfYear = new Date(Date.UTC(ist.getUTCFullYear(), 0, 0));
  const dayOfYear = Math.floor((ist - startOfYear) / 86400000);
  const pct = OFFER_TIERS[dayOfYear % OFFER_TIERS.length];
  return { code: `${prefix}${pct}`, pct };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.CASHFREE_APP_ID || !env.CASHFREE_SECRET_KEY) {
    return Response.json({ ok: false, error: 'Cashfree credentials are not configured.' }, { status: 500 });
  }

  let data;
  try {
    data = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  // Strictly compute order total on the server from canonical catalog prices (prevents price tampering)
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length === 0 || items.length > 25) {
    return Response.json({ ok: false, error: 'Order must contain 1 to 25 valid items.' }, { status: 400 });
  }

  let subtotal = 0;
  const verifiedItems = [];
  for (const item of items) {
    const id = String(item?.id || '').trim();
    const unitPrice = Object.prototype.hasOwnProperty.call(SERVER_CATALOG, id) ? SERVER_CATALOG[id] : null;
    const qty = Number(item?.qty);
    if (!unitPrice || !Number.isInteger(qty) || qty < 1 || qty > 20) {
      return Response.json({ ok: false, error: `Invalid item or quantity for "${id}".` }, { status: 400 });
    }
    subtotal += unitPrice * qty;
    verifiedItems.push(`${id}x${qty}@${unitPrice}`);
  }

  const enteredCoupon = String(data.coupon || '').trim().toUpperCase();
  const activeOffer = getActiveServerOffer();
  let discount = 0;
  let appliedCoupon = '';
  if (enteredCoupon) {
    if (enteredCoupon !== activeOffer.code) {
      return Response.json({ ok: false, error: `Invalid or expired promo code "${enteredCoupon}".` }, { status: 400 });
    }
    discount = Math.round(subtotal * (activeOffer.pct / 100));
    appliedCoupon = activeOffer.code;
  }

  const serverFinalTotal = Math.max(1, subtotal - discount);

  const mode = env.CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production';
  const baseUrl = mode === 'sandbox' ? 'https://sandbox.cashfree.com/pg/orders' : 'https://api.cashfree.com/pg/orders';

  const orderId = `CB-${Math.floor(100000 + Math.random() * 900000)}`;
  const name = String(data.name || 'Creator Bazaar Buyer').slice(0, 100);
  const email = String(data.email || 'support.creatorbazaar@gmail.com').slice(0, 150);
  const rawDigits = String(data.phone || '').replace(/\D/g, '');
  const phone = rawDigits.length >= 10 ? rawDigits.slice(-10) : '9999999999';
  const details = `${verifiedItems.join(', ')}${appliedCoupon ? ` | Coupon: ${appliedCoupon} (-Rs ${discount})` : ''}`;

  const origin = new URL(request.url).origin;
  const cfPayload = {
    order_id: orderId,
    order_amount: Number(serverFinalTotal.toFixed(2)),
    order_currency: 'INR',
    customer_details: {
      customer_id: `cust_${orderId}`.slice(0, 45),
      customer_name: name,
      customer_email: email,
      customer_phone: phone
    },
    order_meta: {
      return_url: `${origin}/?cf_order_id={order_id}`
    },
    order_note: `Creator Bazaar Order ${orderId}`.slice(0, 200)
  };

  const cfRes = await fetch(baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-version': '2023-08-01',
      'x-client-id': env.CASHFREE_APP_ID,
      'x-client-secret': env.CASHFREE_SECRET_KEY
    },
    body: JSON.stringify(cfPayload)
  });

  const cfJson = await cfRes.json().catch(() => ({}));
  if (!cfRes.ok || !cfJson.payment_session_id) {
    return Response.json(
      { ok: false, error: cfJson.message || 'Cashfree order creation failed.', code: cfJson.code || null },
      { status: 502 }
    );
  }

  if (env.DB) {
    await env.DB.prepare(
      `INSERT INTO submissions (ref_id, kind, name, email, phone, payment_method, utr, coupon, amount_inr, subject, details, status)
       VALUES (?, 'order', ?, ?, ?, 'Cashfree PG', '', ?, ?, ?, ?, 'payment_initiated')`
    )
      .bind(orderId, name, email, phone, appliedCoupon, `Rs ${serverFinalTotal}`, `Cashfree Order ${orderId}`, details)
      .run();
  }

  return Response.json({
    ok: true,
    mode,
    order_id: cfJson.order_id,
    amount_inr: serverFinalTotal,
    payment_session_id: cfJson.payment_session_id
  });
}
