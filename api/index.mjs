import { handleApiRequest } from '../server/apiRouter.mjs';

export const config = {
  api: {
    bodyParser: false,
  },
};

export default async function handler(req, res) {
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    let apiPath = parsed.searchParams.get('__apiPath');

    if (apiPath == null && req.query?.__apiPath != null) {
      apiPath = Array.isArray(req.query.__apiPath)
        ? req.query.__apiPath.join('/')
        : String(req.query.__apiPath);
    }

    if (apiPath != null) {
      parsed.searchParams.delete('__apiPath');
      const qs = parsed.searchParams.toString();
      const normalizedPath = String(apiPath).replace(/^\/+/, '');
      req.url = `/api/${normalizedPath}${qs ? `?${qs}` : ''}`;
    }
  } catch {
    // Keep original req.url on fallback
  }

  const handled = await handleApiRequest(req, res);
  if (!handled) {
    res.status(404).json({ error: 'Endpoint not found' });
  }
}
