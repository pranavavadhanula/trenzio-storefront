/** Payment confirmation policy isolated for deterministic, service-free tests. */
export function shouldAutoSubmitSupplier({ environment = process.env.VERCEL_ENV, orderStatus } = {}) {
  // Payment verification and test orders in Preview must never create supplier
  // orders. Dispatch is considered only for verified paid Production orders.
  return environment === 'production' && orderStatus === 'paid';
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
