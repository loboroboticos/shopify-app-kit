import { authenticate } from '../shopify.server.js';
import { creditOrder } from '../points.server.js';

export async function action({ request }) {
  var { payload } = await authenticate.webhook(request);
  // console.log('orders/paid', payload.id, payload.subtotal_price);
  creditOrder(payload);
  return new Response(null, { status: 200 });
}
