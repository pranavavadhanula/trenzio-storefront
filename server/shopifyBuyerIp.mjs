import { isIP } from 'node:net';

export class ShopifyBuyerIpError extends Error {
  constructor() {
    super('A trusted, externally routable buyer IP is unavailable for this Shopify request.');
    this.name = 'ShopifyBuyerIpError';
    this.status = 503;
    this.code = 'SHOPIFY_BUYER_IP_UNAVAILABLE';
  }
}

function isSafeIpv4(address) {
  const octets = address.split('.').map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b, c] = octets;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
}

function ipv6Words(address) {
  let value = address.toLowerCase();
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const ipv4 = value.slice(lastColon + 1);
    if (isIP(ipv4) !== 4 || !isSafeIpv4(ipv4)) return null;
    const octets = ipv4.split('.').map(Number);
    value = `${value.slice(0, lastColon)}:${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const words = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right].map((part) => Number.parseInt(part, 16));
  return words.length === 8 && words.every((word) => Number.isInteger(word) && word >= 0 && word <= 0xffff) ? words : null;
}

function isSafeIpv6(address) {
  const words = ipv6Words(address);
  if (!words) return false;
  const allZeroExceptLast = words.slice(0, 7).every((word) => word === 0);
  if (words.every((word) => word === 0) || (allZeroExceptLast && words[7] <= 1)) return false;
  const mappedIpv4 = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  if (mappedIpv4) {
    const address4 = [words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join('.');
    return isSafeIpv4(address4);
  }
  const first = words[0];
  return !((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00 ||
    first < 0x2000 || first > 0x3fff || (first === 0x2001 && words[1] <= 0x01ff) ||
    (first === 0x2001 && words[1] === 0x0db8) || first === 0x2002 || first === 0x3fff);
}

export function isSafeShopifyBuyerIp(value) {
  const address = String(value || '').trim();
  const version = isIP(address);
  return version === 4 ? isSafeIpv4(address) : version === 6 ? isSafeIpv6(address) : false;
}

/** Trust only Vercel's platform-supplied address in Vercel, otherwise the direct socket peer. */
export function getTrustedShopifyBuyerIp(req) {
  const onVercel = process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
  const forwarded = req?.headers?.['x-vercel-forwarded-for'];
  const address = onVercel
    ? (typeof forwarded === 'string' && !forwarded.includes(',') ? forwarded.trim() : '')
    : String(req?.socket?.remoteAddress || '').trim();
  if (!isSafeShopifyBuyerIp(address)) throw new ShopifyBuyerIpError();
  return address;
}
