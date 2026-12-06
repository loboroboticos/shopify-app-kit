import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyHmac(raw, header, secret = process.env.SHOPIFY_API_SECRET ?? '') {
  if (!header) return false;
  const expected = createHmac('sha256', secret).update(raw, 'utf8').digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
}
