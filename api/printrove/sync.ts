import { handleApiRequest } from '../../server/apiRouter.mjs';

/**
 * POST /api/printrove/sync
 * Owner-only: refreshes the Printrove catalog and design library.
 */
export default async function handler(req: any, res: any) {
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(404).json({ error: 'Endpoint not found' });
  }
}
