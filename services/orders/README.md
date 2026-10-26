# CartPilot Orders Microservice (`orders`)

**Port:** `8008`  
**Schema:** `orders`  
**Role:** `svc_orders`  
**Spec Reference:** Spec 17 (§2.1, §4.1, §4.2, §4.3, §4.5, §5, §6, Track C4)

---

## Responsibilities & Domain Ownership

The Orders microservice owns:
1. **Customer Order Placement & Tracking:**
   - Authoritative pricing recalculated from `catalog.v_store_prices`.
   - Synchronous inventory reservation via `POST http://inventory:8006/internal/reservations`.
   - Idempotent order placement on `(customer_id, idempotency_key)`.
2. **Merchant Order Lifecycle:**
   - Inbox summary polling for new orders.
   - Live order boards, picking, packing, handover with 6-digit pickup verification, and delivery completion.
3. **Problem & Issue Reports (`orders.order_issues`):**
   - Customer problem filings, photo attachments, store staff resolutions.
4. **Payment Webhook Processing (`orders.processed_webhooks`):**
   - Razorpay payment webhooks with durable deduplication and re-reservation on late capture.
5. **Event Emission:**
   - Emits `orders.order_status_changed`, `order.changed`, and `order.placed` into `orders.outbox`.
   - Consumed by `worker-inventory-consumer` to convert holds to `SALE_ONLINE` movements or release reservations.
