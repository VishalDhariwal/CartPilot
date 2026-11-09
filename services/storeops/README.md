# Store Ops Microservice (`svc-storeops`)

**Spec 17 (§2.1, §3.1, §4.4, §4.5, §4.6, §4.7, §4.8, §5, §6, §7)**  
**Port:** 8002  
**Role:** `svc_storeops`  
**Schema:** `storeops`  
**Outbox Schema:** `storeops`

## Responsibilities
- **Today Dashboard:** Unified retail KPIs (reads cross-service contract views).
- **Cash Drawer & Day Closings:** Daily reconciliations, counted vs expected cash, discrepancy tracking.
- **Expenses:** Petty cash and operating expense recording.
- **Staff Activity:** Auditable timeline of operational events.
- **Approvals Bell Aggregator:** Aggregates pending counter approval requests (POS), ops suggestions, and flagged bills.
- **Ops Agent:** Detection of stockouts, dead stock, markdown candidates, automated PO drafts (via internal APIs to Catalog, Inventory, Procurement).
- **Push Subscriptions:** Web push notifications.
- **CSV Exports:** Secure data extraction for store owners.
