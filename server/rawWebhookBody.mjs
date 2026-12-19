import { AuthError } from './auth.mjs';

// Node requests must be read from the stream before accessing any body getter.
export async function readRawWebhookBody(req, maxBytes) {
  if (typeof req.on !== 'function') {
    const body = req.body;
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) {
      throw new AuthError('Original webhook body is required.', 400);
    }
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    if (!bytes.length) throw new AuthError('Empty webhook body.', 400);
    if (bytes.length > maxBytes) throw new AuthError('Request payload is too large.', 413);
    return bytes;
  }
  if (req.readableEnded || req.destroyed || req.aborted) {
    throw new AuthError('Webhook body is unavailable.', 400);
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const fail = () => reject(new AuthError('Webhook body is unavailable.', 400));
    req.once('error', fail);
    req.once('aborted', fail);
    req.once('close', () => { if (!req.readableEnded) fail(); });
    req.on('data', chunk => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) {
        reject(new AuthError('Request payload is too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(bytes);
    });
    req.once('end', () => {
      if (!size) reject(new AuthError('Empty webhook body.', 400));
      else resolve(Buffer.concat(chunks));
    });
  });
}
