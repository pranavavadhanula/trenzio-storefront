import { handleApiRequest } from '../../server/apiRouter.mjs';

/**
 * GET /api/printrove/designs
 * Owner-only: returns artwork uploaded to Printrove.
 */
export default async function handler(req: any, res: any) {
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(404).json({ error: 'Endpoint not found' });
  }
}
