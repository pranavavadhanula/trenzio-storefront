/** INR totals in this checkout are whole rupees. Reject unsafe inputs before conversion. */
export function orderTotalPaise(totalINR) {
  if (!Number.isSafeInteger(totalINR) || totalINR <= 0 || !Number.isSafeInteger(totalINR * 100)) {
    throw new RangeError('Invalid INR order total.');
  }
  return totalINR * 100;
}

/** Payment confirmation policy isolated for deterministic, service-free tests. */
export function shouldAutoSubmitSupplier({ environment = process.env.VERCEL_ENV, orderStatus } = {}) {
  // Payment verification and test orders in Preview must never create supplier
  // orders. Dispatch is considered only for verified paid Production orders.
  return environment === 'production' && orderStatus === 'paid';
}

// Only a committed transition can initiate automatic handoff. A distinct
// event for a capture already applied by the browser is still recorded.
export async function handoffCapturedPayment(result, submit, environment = process.env.VERCEL_ENV) {
  if (result?.duplicate !== false || result.reconciliationRequired) return null;
  const callback = result.ok === true && result.order?.status === 'paid' &&
    result.order.payment_status === 'captured' && result.order.lifecycle_state === 'PAYMENT_VERIFIED' &&
    result.order.refund_status === 'none' && result.order.refunded_paise === 0;
  const id = callback ? result.order.id : result.captureApplied === true ? result.orderId : null;
  if (!id || !shouldAutoSubmitSupplier({ environment, orderStatus: 'paid' })) return null;
  try {
    return await submit(id);
  } catch {
    // Capture is durable. Do not retry the provider from this request or
    // return raw storage/provider errors to the customer.
    return { submitted: false, reconciliationRequired: true, errorCode: 'ORDER_SUBMISSION_FAILED' };
  }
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
      [eventKey, eventType, JSON.stringify(eventType.startsWith('refund.') && payment.refundPaymentId
        ? { ...eventPayload, payload: { ...eventPayload?.payload, refund: {
            ...eventPayload?.payload?.refund, entity: {
              ...eventPayload?.payload?.refund?.entity, payment_id: payment.refundPaymentId, id: payment.refundId,
            },
          } } }
        : eventPayload)]
    );

    if (!dedup.rows?.length) {
      await client.query('COMMIT');
      transactionOpen = false;
      return { duplicate: true, orderId: null };
    }

    let orderId = null;
    let captureApplied = false;
    if (eventType.startsWith('refund.')) {
      const states = { 'refund.created': 'pending', 'refund.processed': 'processed', 'refund.failed': 'failed' };
      const state = states[eventType];
      const amount = payment.refundAmount;
      const retry = () => {
        const error = new Error('Razorpay refund requires reconciliation.');
        error.code = 'RAZORPAY_WEBHOOK_RETRYABLE';
        throw error;
      };
      if (!payment.refundPaymentId) retry();
      // The payment advisory lock above serializes this with capture and
      // other refunds. Never associate a refund by customer or amount.
      const order = (await client.query(
        'SELECT id, total_paise, currency FROM orders WHERE razorpay_payment_id=$1 FOR UPDATE',
        [payment.refundPaymentId]
      )).rows[0];
      // The event row is the durable reconciliation hold when capture has not
      // associated the payment yet. Commit it with its canonical payment ID;
      // both capture paths check this record while holding the same lock.
      // Do not create a refund row without a verified order association.
      if (!order) {
        await client.query('COMMIT');
        transactionOpen = false;
        return { duplicate: false, orderId: null, reconciliationRequired: true };
      }
      if (!state || !payment.refundPaymentId || !payment.refundId ||
          !Number.isSafeInteger(amount) || amount <= 0 || payment.refundCurrency !== 'INR') retry();
      if (order.currency !== 'INR' || !Number.isSafeInteger(Number(order.total_paise)) ||
          amount > Number(order.total_paise)) retry();
      const prior = (await client.query(
        'SELECT id, order_id, payment_id, amount_paise, status FROM refunds WHERE provider_refund_id=$1 FOR UPDATE',
        [payment.refundId]
      )).rows[0];
      if (prior && (prior.order_id !== order.id || prior.payment_id !== payment.refundPaymentId ||
          Number(prior.amount_paise) !== amount)) retry();
      // A delayed created/failed event cannot downgrade a processed refund.
      const next = prior?.status === 'processed' ? 'processed' :
        prior?.status === 'failed' && state === 'pending' ? 'failed' : state;
      if (prior) {
        await client.query('UPDATE refunds SET status=$2, updated_at=now() WHERE id=$1', [prior.id, next]);
      } else {
        await client.query(
          `INSERT INTO refunds(id,order_id,payment_id,provider_refund_id,amount_paise,status,provider_payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
          ['razorpay:' + payment.refundId, order.id, payment.refundPaymentId, payment.refundId, amount, next,
           JSON.stringify({ currency: 'INR' })]
        );
      }
      const totals = (await client.query(
        "SELECT COALESCE(sum(amount_paise) FILTER (WHERE status='processed'),0)::text AS processed FROM refunds WHERE order_id=$1 AND payment_id=$2",
        [order.id, payment.refundPaymentId]
      )).rows[0];
      const processed = Number(totals?.processed);
      if (!Number.isSafeInteger(processed) || processed < 0 || processed > Number(order.total_paise)) retry();
      const refundState = processed === Number(order.total_paise) ? 'refunded' : processed > 0 ? 'partial' : 'pending';
      const orderStatus = processed === Number(order.total_paise)
        ? 'refunded'
        : processed > 0
          ? 'partially_refunded'
          : 'refund_pending';
      const lifecycleState = processed === Number(order.total_paise) ? 'REFUNDED' : 'REFUND_PENDING';
      await client.query(
        `UPDATE orders SET status=$2, payment_status=$2, lifecycle_state=$5,
           refund_status=$3, refunded_paise=$4, updated_at=now()
         WHERE id=$1 AND status NOT IN ('cancelled','failed')`,
        [order.id, orderStatus, refundState, processed, lifecycleState]
      );
      orderId = null;
    }
    if (eventType === 'payment.captured') {
      const amount = payment.amount;
      if (
        !payment.orderId ||
        !payment.paymentId ||
        payment.status !== 'captured' ||
        payment.currency !== 'INR' ||
        (payment.amountRefunded ?? 0) !== 0 || Boolean(payment.refundStatus) ||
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
             payment_status = 'captured',
             currency = 'INR',
             total_paise = $4,
             lifecycle_state = 'PAYMENT_VERIFIED',
             paid_at = COALESCE(paid_at, now()),
             updated_at = now()
         WHERE razorpay_order_id = $1 AND status = 'pending'
           AND razorpay_payment_id IS NULL AND currency = $3
           AND payment_status = 'pending' AND lifecycle_state = 'PAYMENT_PENDING'
           AND refund_status = 'none' AND refunded_paise = 0
           AND total_inr::bigint * 100 = $4 AND total_paise = $4
         RETURNING id`,
        [payment.orderId, payment.paymentId, payment.currency, amount]
      );
      orderId = rows?.[0]?.id || null;
      captureApplied = Boolean(orderId);
      if (!orderId) {
        const existing = await client.query(
          `SELECT id, status, razorpay_payment_id, total_inr, total_paise, currency, payment_status, refund_status, refunded_paise, paid_at, lifecycle_state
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
          alreadyApplied.payment_status === 'captured' && alreadyApplied.lifecycle_state === 'PAYMENT_VERIFIED' &&
          alreadyApplied.refund_status === 'none' &&
          Number(alreadyApplied.refunded_paise) === 0 && Boolean(alreadyApplied.paid_at) &&
          Number(alreadyApplied.total_paise) === amount &&
          Number(alreadyApplied.total_inr) * 100 === amount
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
    return { duplicate: false, orderId, captureApplied };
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
export async function markCapturedPaymentOnce(pool, orderId, paymentId, amountPaise, currency, customerId = null) {
  if (!orderId || !paymentId || !Number.isSafeInteger(amountPaise) || amountPaise <= 0 || currency !== 'INR') return null;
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
       payment_status = 'captured', total_paise = $3, currency = 'INR', lifecycle_state = 'PAYMENT_VERIFIED',
       paid_at = COALESCE(paid_at, now()), updated_at = now()
       WHERE razorpay_order_id = $1 AND status = 'pending' AND razorpay_payment_id IS NULL
         AND user_id IS NOT DISTINCT FROM $5
         AND currency = $4 AND total_inr::bigint * 100 = $3 AND total_paise = $3
         AND payment_status = 'pending' AND lifecycle_state = 'PAYMENT_PENDING'
         AND refund_status = 'none' AND refunded_paise = 0
       RETURNING id, total_inr, total_paise, currency, status, payment_status, lifecycle_state, paid_at, razorpay_payment_id, razorpay_order_id, refund_status, refunded_paise`, [orderId, paymentId, amountPaise, currency, customerId]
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
  const order = await getOrder(orderId);
  if (!order) return { ok: false, status: 409, error: 'The order record could not be found.' };
  const payment = await fetchPayment(paymentId);
  if (payment.id !== paymentId || payment.order_id !== orderId) {
    return { ok: false, status: 422, error: 'Razorpay payment does not match this order.' };
  }
  if (payment.status !== 'captured') {
    return { ok: false, status: 409, error: 'Razorpay has not confirmed a captured payment yet.' };
  }
  if ((payment.amount_refunded ?? 0) !== 0 || payment.refund_status) {
    return { ok: false, status: 409, error: 'Refunded payments require reconciliation.' };
  }
  if (order.status !== 'pending' && order.status !== 'paid') {
    return { ok: false, status: 409, error: 'This order has already been processed or is no longer payable.' };
  }
  let expectedPaise;
  try { expectedPaise = orderTotalPaise(Number(order.total_inr)); } catch { expectedPaise = 0; }
  if (!expectedPaise || !Number.isSafeInteger(payment.amount) || payment.currency !== 'INR' ||
      order.currency !== 'INR' || Number(order.total_paise) !== expectedPaise ||
      payment.amount !== expectedPaise || order.razorpay_order_id !== orderId) {
    return { ok: false, status: 422, error: 'Captured payment amount does not match the order total.' };
  }
  if (order.status === 'paid' && order.razorpay_payment_id === paymentId &&
      order.payment_status === 'captured' && order.refund_status === 'none' &&
      Number(order.refunded_paise) === 0 && order.paid_at &&
      Number.isFinite(new Date(order.paid_at).getTime()) &&
      order.lifecycle_state === 'PAYMENT_VERIFIED') {
    return { ok: true, duplicate: true, order };
  }
  if (order.status !== 'pending' || order.razorpay_payment_id) {
    return { ok: false, status: 409, error: 'This order has already been processed or is no longer payable.' };
  }
  // Must be an atomic conditional update. A database error propagates so callers
  // cannot tell the customer that checkout completed when persistence failed.
  const saved = await markPaidOnce(orderId, paymentId, payment.amount, payment.currency);
  if (!saved) {
    const latest = await getOrder(orderId);
    if (latest?.status === 'paid' && latest.razorpay_payment_id === paymentId &&
        latest.payment_status === 'captured' && latest.refund_status === 'none' &&
        Number(latest.refunded_paise) === 0 && latest.paid_at &&
        Number(latest.total_paise) === expectedPaise && latest.currency === 'INR' &&
        latest.razorpay_order_id === orderId && latest.lifecycle_state === 'PAYMENT_VERIFIED') {
      return { ok: true, duplicate: true, order: latest };
    }
    return { ok: false, status: 409, error: 'This order was concurrently processed.' };
  }
  return { ok: true, duplicate: false, order: saved };
}
