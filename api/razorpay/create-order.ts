import { handleApiRequest } from '../../server/apiRouter.mjs';

/**
 * POST /api/razorpay/create-order
 * Creates a Razorpay order server-side and persists a pending order row.
 */
export default async function handler(req: any, res: any) {
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(405).json({ error: 'Method not allowed' });
  }
}
