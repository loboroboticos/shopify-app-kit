// Stand-in for the Shopify app package's server module: verifies the webhook HMAC and returns the parsed body.
// The real module is configured once here; routes import `authenticate` from this file only.
import { verifyHmac } from './hmac.server.js';

export const authenticate = {
  async webhook(request) {
    const raw = await request.text();
    if (!verifyHmac(raw, request.headers.get('x-shopify-hmac-sha256'))) {
      throw new Response(null, { status: 401 });
    }
    return { topic: request.headers.get('x-shopify-topic'), payload: JSON.parse(raw) };
  },
};
