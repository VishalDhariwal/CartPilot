# CartPilot Procurement Microservice

**Service:** `procurement`  
**Port:** `8009`  
**Database Role:** `svc_procurement`  
**Database Schema:** `procurement`  
**Spec Reference:** Spec 17 (§2.1, §4.3, §4.5, §4.7, §5, Track C3)  

---

## Domain & Responsibilities

The Procurement microservice is responsible for:
1. **Suppliers Directory:** Supplier profiles, GSTINs, contact info, and payment terms (`suppliers`).
2. **Supplier Catalog Mapping:** Supplier-specific SKUs, lead times, bag/wholesale units (e.g. bori/box) and MOQ (`supplier_products`).
3. **Purchase Orders (POs):** Draft PO creation, validation, line totals, and issuing (`purchase_orders`, `po_items`).
4. **Goods Receipt Notes (GRNs):** Physical receipt of goods against POs with batch numbers and expiry dates (`goods_receipts`, `grn_items`).
5. **Supplier Dues & Payments:** Outstanding dues computation, payment recording, and payment audit logs (`supplier_payments`).
6. **Supplier Returns:** Return of damaged or rejected goods to suppliers (`supplier_returns`).
7. **Internal API:** `POST /internal/purchase-orders` for Ops Agent automated PO generation.
8. **Decoupled Event Emission:** Emits `procurement.goods_received` and `procurement.supplier_return_recorded` via `procurement.outbox`. Stock updates and cost recalculations are processed asynchronously by Inventory and Catalog worker consumers.
