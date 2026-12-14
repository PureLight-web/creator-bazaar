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

  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount < 1) {
    return Response.json({ ok: false, error: 'Invalid order amount.' }, { status: 400 });
  }

  const mode = env.CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production';
  const baseUrl = mode === 'sandbox' ? 'https://sandbox.cashfree.com/pg/orders' : 'https://api.cashfree.com/pg/orders';

  const orderId = String(data.refId || `CB-${Math.floor(100000 + Math.random() * 900000)}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 45);
  const name = String(data.name || 'Creator Bazaar Buyer').slice(0, 100);
  const email = String(data.email || 'support.creatorbazaar@gmail.com').slice(0, 150);
  const rawDigits = String(data.phone || '').replace(/\D/g, '');
  const phone = rawDigits.length >= 10 ? rawDigits.slice(-10) : '9999999999';
  const coupon = String(data.coupon || '').slice(0, 40);
  const details = String(data.details || '').slice(0, 4000);

  const origin = new URL(request.url).origin;
  const cfPayload = {
    order_id: orderId,
    order_amount: Number(amount.toFixed(2)),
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
      .bind(orderId, name, email, phone, coupon, `Rs ${amount}`, `Cashfree Order ${orderId}`, details)
      .run();
  }

  return Response.json({
    ok: true,
    mode,
    order_id: cfJson.order_id,
    payment_session_id: cfJson.payment_session_id
  });
}
