import { handleApiRequest } from '../../server/apiRouter.mjs';

export default async function handler(req: any, res: any) {
  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(404).json({ error: 'Endpoint not found' });
  }
}
