const STORE_EMAIL = 'support.creatorbazaar@gmail.com';

export async function onRequestGet(context) {
  const { request, env } = context;
  const orderId = new URL(request.url).searchParams.get('order_id');

  if (!orderId) {
    return Response.json({ ok: false, error: 'Missing order_id' }, { status: 400 });
  }
  if (!env.CASHFREE_APP_ID || !env.CASHFREE_SECRET_KEY) {
    return Response.json({ ok: false, error: 'Cashfree credentials not configured.' }, { status: 500 });
  }

  const mode = env.CASHFREE_ENV === 'sandbox' ? 'sandbox' : 'production';
  const baseUrl = mode === 'sandbox'
    ? `https://sandbox.cashfree.com/pg/orders/${encodeURIComponent(orderId)}`
    : `https://api.cashfree.com/pg/orders/${encodeURIComponent(orderId)}`;

  const cfRes = await fetch(baseUrl, {
    method: 'GET',
    headers: {
      'x-api-version': '2023-08-01',
      'x-client-id': env.CASHFREE_APP_ID,
      'x-client-secret': env.CASHFREE_SECRET_KEY
    }
  });

  const cfJson = await cfRes.json().catch(() => ({}));
  if (!cfRes.ok) {
    return Response.json({ ok: false, error: cfJson.message || 'Verification failed' }, { status: 502 });
  }

  const orderStatus = cfJson.order_status || 'ACTIVE';
  if (orderStatus === 'PAID' && env.DB) {
    await env.DB.prepare(
      `UPDATE submissions SET status = 'PAID', utr = ? WHERE ref_id = ?`
    )
      .bind(String(cfJson.cf_order_id || orderId), orderId)
      .run();

    context.waitUntil(
      fetch(`https://formsubmit.co/ajax/${STORE_EMAIL}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: 'https://creatorbazaar.pages.dev',
          Referer: 'https://creatorbazaar.pages.dev/'
        },
        body: JSON.stringify({
          _subject: `PAID Order ${orderId} - INR ${cfJson.order_amount}`,
          _template: 'table',
          _captcha: 'false',
          Order_ID: orderId,
          Cashfree_Order_ID: cfJson.cf_order_id,
          Amount_INR: cfJson.order_amount,
          Status: orderStatus,
          Customer_Email: cfJson.customer_details?.customer_email || ''
        })
      }).catch(() => {})
    );
  }

  return Response.json({
    ok: true,
    order_id: cfJson.order_id,
    order_status: orderStatus,
    order_amount: cfJson.order_amount,
    cf_order_id: cfJson.cf_order_id || null
  });
}
