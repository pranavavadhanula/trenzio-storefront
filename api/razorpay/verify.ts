import { handleApiRequest } from '../../server/apiRouter.mjs';

/**
 * POST /api/razorpay/verify
 * Verifies the payment signature and marks the stored order as paid.
 */
export default async function handler(req: any, res: any) {
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(405).json({ error: 'Method not allowed' });
  }
}
