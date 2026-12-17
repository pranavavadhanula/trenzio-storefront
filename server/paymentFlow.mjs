/** Payment confirmation policy isolated for deterministic, service-free tests. */
export function shouldAutoSubmitSupplier({ environment = process.env.VERCEL_ENV, orderStatus } = {}) {
  // Payment verification and test orders in Preview must never create supplier
  // orders. Dispatch is considered only for verified paid Production orders.
  return environment === 'production' && orderStatus === 'paid';
}

/**
 * Persist a Razorpay webhook's deduplication record and captured-payment
 * transition in one PostgreSQL transaction. If the order update fails, the
 * deduplication row rolls back too, allowing Razorpay's retry to be processed.
 */
export async function processRazorpayWebhookEvent({
  pool,
  eventKey,
  eventType,
  eventPayload,
  payment = {},
}) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool is required to process Razorpay webhooks.');
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;

    // Serialize capture and refund processing for the same payment, including
    // refunds that arrive before the capture has been persisted.
    const paymentId = eventType.startsWith('refund.') ? payment.refundPaymentId : payment.paymentId;
    if ((eventType === 'payment.captured' || eventType.startsWith('refund.')) && paymentId) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`razorpay:${paymentId}`]);
    }

    const dedup = await client.query(
      `INSERT INTO webhook_events (id, provider, event_type, payload)
       VALUES ($1, 'razorpay', $2, $3)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [eventKey, eventType, JSON.stringify(eventPayload)]
    );

    if (!dedup.rows?.length) {
      await client.query('COMMIT');
      transactionOpen = false;
      return { duplicate: true, orderId: null };
    }

    let orderId = null;
    if (eventType.startsWith('refund.')) {
      if (!payment.refundPaymentId || !payment.refundId) {
        const error = new Error('Razorpay refund webhook is incomplete.');
        error.code = 'RAZORPAY_WEBHOOK_RETRYABLE';
        throw error;
      }
      // Hold even a pending or failed refund for manual reconciliation. Keep
      // cancelled orders cancelled and never restore a refunded order to paid.
      await client.query(
        `UPDATE orders SET status = 'refund_pending', updated_at = now()
         WHERE razorpay_payment_id = $1 AND status IN ('paid', 'processing', 'refund_pending')
         RETURNING id`, [payment.refundPaymentId]
      );
      orderId = null; // Refunds must never initiate fulfilment.
    }
    if (eventType === 'payment.captured') {
      const amount = Number(payment.amount);
      if (
        !payment.orderId ||
        !payment.paymentId ||
        payment.status !== 'captured' ||
        payment.currency !== 'INR' ||
        Number(payment.amountRefunded || 0) !== 0 || Boolean(payment.refundStatus) ||
        !Number.isSafeInteger(amount) ||
        amount <= 0
      ) {
        const error = new Error('Captured Razorpay webhook is incomplete or has invalid payment details.');
        error.code = 'RAZORPAY_WEBHOOK_RETRYABLE';
        throw error;
      }

      const refund = await client.query(
        `SELECT id FROM webhook_events WHERE provider = 'razorpay'
         AND event_type LIKE 'refund.%' AND payload #>> '{payload,refund,entity,payment_id}' = $1 LIMIT 1`,
        [payment.paymentId]
      );
      if (refund.rows.length) {
        const error = new Error('Captured payment has a recorded refund and requires reconciliation.');
        error.code = 'RAZORPAY_WEBHOOK_RETRYABLE';
        throw error;
      }
      const { rows } = await client.query(
        `UPDATE orders
         SET status = 'paid',
             razorpay_payment_id = $2,
             paid_at = COALESCE(paid_at, now()),
             updated_at = now()
         WHERE razorpay_order_id = $1 AND status = 'pending'
           AND razorpay_payment_id IS NULL AND currency = $3
           AND total_inr * 100 = $4
         RETURNING id`,
        [payment.orderId, payment.paymentId, payment.currency, amount]
      );
      orderId = rows?.[0]?.id || null;
      if (!orderId) {
        const existing = await client.query(
          `SELECT id, status, razorpay_payment_id, total_inr, currency
           FROM orders
           WHERE razorpay_order_id = $1
           FOR UPDATE`,
          [payment.orderId]
        );
        const alreadyApplied = existing.rows?.[0];
        const sameCapturedPayment = Boolean(
          alreadyApplied &&
          alreadyApplied.status === 'paid' &&
          alreadyApplied.razorpay_payment_id === payment.paymentId &&
          alreadyApplied.currency === payment.currency &&
          Number(alreadyApplied.total_inr) * 100 === Number(payment.amount)
        );
        if (!sameCapturedPayment) {
          const error = new Error('Captured Razorpay payment could not be applied to a payable Trevori order.');
          error.code = 'RAZORPAY_WEBHOOK_RETRYABLE';
          throw error;
        }
        // The callback path may have committed this exact capture already.
        // Treat it as applied, while still recording this distinct webhook ID.
        orderId = alreadyApplied.id;
      }
    }

    await client.query('COMMIT');
    transactionOpen = false;
    return { duplicate: false, orderId };
  } catch (error) {
    if (transactionOpen) {
      await client.query('ROLLBACK').catch(() => {});
    }
    throw error;
  } finally {
    client.release();
  }
}

/** The browser verification path shares the refund lock and hold check. */
export async function markCapturedPaymentOnce(pool, orderId, paymentId) {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`razorpay:${paymentId}`]);
    const refund = await client.query(
      `SELECT id FROM webhook_events WHERE provider = 'razorpay'
       AND event_type LIKE 'refund.%' AND payload #>> '{payload,refund,entity,payment_id}' = $1 LIMIT 1`, [paymentId]
    );
    if (refund.rows.length) {
      await client.query('ROLLBACK');
      open = false;
      return null;
    }
    const saved = await client.query(
      `UPDATE orders SET status = 'paid', razorpay_payment_id = $2,
       paid_at = COALESCE(paid_at, now()), updated_at = now()
       WHERE razorpay_order_id = $1 AND status = 'pending' AND razorpay_payment_id IS NULL
       RETURNING id, total_inr, currency, status, razorpay_payment_id`, [orderId, paymentId]
    );
    await client.query('COMMIT');
    open = false;
    return saved.rows[0] || null;
  } catch (error) {
    if (open) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function confirmCapturedPayment({
  orderId,
  paymentId,
  signature,
  verifySignature,
  fetchPayment,
  getOrder,
  markPaidOnce,
}) {
  if (!verifySignature({ orderId, paymentId, signature })) {
    return { ok: false, status: 422, error: 'Payment signature verification failed.' };
  }
  const payment = await fetchPayment(paymentId);
  const order = await getOrder(orderId);
  if (!order) return { ok: false, status: 409, error: 'The order record could not be found.' };
  if (payment.id !== paymentId || payment.order_id !== orderId) {
    return { ok: false, status: 422, error: 'Razorpay payment does not match this order.' };
  }
  if (payment.status !== 'captured') {
    return { ok: false, status: 409, error: 'Razorpay has not confirmed a captured payment yet.' };
  }
  if (Number(payment.amount_refunded || 0) !== 0 || payment.refund_status) {
    return { ok: false, status: 409, error: 'Refunded payments require reconciliation.' };
  }
  if (payment.currency !== 'INR' || Number(payment.amount) !== Number(order.total_inr) * 100) {
    return { ok: false, status: 422, error: 'Captured payment amount does not match the order total.' };
  }
  if (order.status === 'paid' && order.razorpay_payment_id === paymentId) {
    return { ok: true, duplicate: true, order };
  }
  if (order.status !== 'pending' || order.razorpay_payment_id) {
    return { ok: false, status: 409, error: 'This order has already been processed or is no longer payable.' };
  }
  // Must be an atomic conditional update. A database error propagates so callers
  // cannot tell the customer that checkout completed when persistence failed.
  const saved = await markPaidOnce(orderId, paymentId);
  if (!saved) {
    const latest = await getOrder(orderId);
    if (latest?.status === 'paid' && latest.razorpay_payment_id === paymentId) {
      return { ok: true, duplicate: true, order: latest };
    }
    return { ok: false, status: 409, error: 'This order was concurrently processed.' };
  }
  return { ok: true, duplicate: false, order: saved };
}
