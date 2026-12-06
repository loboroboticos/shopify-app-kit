# Credit loyalty points when an order is paid

A customer earns loyalty points on every paid order and can spend them later. The `orders/paid` webhook credits them.

## Acceptance criteria

1. A paid order credits one point per whole unit of its subtotal (after discounts, before shipping and tax), rounded down. A guest order (no customer) credits nothing.
2. Shopify can deliver the same `orders/paid` webhook more than once; a redelivered order (same order id) credits its points once.
3. Points expire 365 days after they were earned; a customer's balance counts only unexpired points.
4. The webhook still authenticates the request and answers 200.
