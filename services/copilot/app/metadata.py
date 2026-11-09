"""
Canonical Schema Metadata for CartPilot Copilot.
Spec 14 §3: Single source of truth driving system prompt, validator allow-lists,
UI suggestions, and the /schema endpoint.
"""

from typing import Any, Dict, List, Optional, Set

COPILOT_SCHEMA: Dict[str, Dict[str, Any]] = {
    "copilot.items": {
        "friendly_name": "Items & Inventory",
        "description": "Products available in this shop (both active and archived), with current stock and prices.",
        "grain": "one row per item in this shop",
        "sensitivity": "mixed",
        "columns": [
            {"name": "item_sku", "type": "text", "description": "Canonical SKU code (e.g. FLO-001-5KG). Use = after upper-casing or LIKE 'FLO-001-%'."},
            {"name": "item_name", "type": "text", "description": "Display name of the item. Use ILIKE '%term%'."},
            {"name": "brand", "type": "text", "description": "Brand name of the item."},
            {"name": "category", "type": "text", "description": "Category name."},
            {"name": "sold_as", "type": "text", "enum": ["pack", "loose"], "description": "'loose' for items sold by weight/volume (dal, rice, oil), 'pack' for packaged items."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
            {"name": "in_stock_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Current quantity in stock in display units (kg/L for loose, pcs for pack)."},
            {"name": "counter_price_rupees", "type": "numeric", "unit": "INR", "description": "Selling price at counter per display unit (per pc or per kg/L)."},
            {"name": "online_price_rupees", "type": "numeric", "unit": "INR", "description": "Online selling price per display unit."},
            {"name": "mrp_rupees", "type": "numeric", "unit": "INR", "description": "Maximum retail price printed on the pack or standard loose MRP."},
            {"name": "cost_price_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Purchase cost price per display unit."},
            {"name": "stock_value_at_cost_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total value of current in-stock inventory at purchase cost."},
            {"name": "listed_online", "type": "bool", "description": "Whether the product is currently visible on the customer web storefront."},
            {"name": "is_active", "type": "bool", "description": "True if active in the shop catalog, false if archived."},
            {"name": "last_sold_at", "type": "timestamptz", "description": "Shop local timestamp when this item was last sold. NULL if the item has never been sold."},
            {"name": "days_since_last_sale", "type": "int", "unit": "days", "description": "Number of days elapsed since the item was last sold. NULL if the item has never been sold (never-sold items have days_since_last_sale IS NULL)."},
            {"name": "nearest_expiry_date", "type": "date", "description": "Earliest expiry date among in-stock batches of this item."},
            {"name": "reorder_point_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Reorder level set by the shop, in display units. NULL if not set."},
            {"name": "reorder_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Usual quantity ordered from the supplier when restocking, in display units."},
            {"name": "is_low_stock", "type": "bool", "description": "True when stock is at or below the reorder level. Use this for 'low stock', 'running out', 'kam hai', 'mangwana hai'."},
            {"name": "is_out_of_stock", "type": "bool", "description": "True when nothing is left (khatam)."},
            {"name": "preferred_supplier", "type": "text", "description": "Supplier this item is usually ordered from."},
            {"name": "reserved_for_orders_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Quantity held for online orders that are not packed/collected yet."},
            {"name": "margin_pct", "type": "numeric", "unit": "%", "money": True, "description": "Gross profit margin percentage: 100 * (counter_price - cost_price) / counter_price. Use for margin questions (e.g. margin_pct > 25)."},
            {"name": "margin_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Gross profit in rupees per unit (counter_price - cost_price)."},
        ],
        "sample_questions": [
            "Which items haven't sold in 30 days?",
            "Items running low on stock",
            "Total inventory stock value at cost",
        ],
    },
    "copilot.daily_sales": {
        "friendly_name": "Daily Sales",
        "description": "Daily sales totals and high-level KPIs aggregated by local shop date. Always use this for revenue, sales totals, and multi-day trends.",
        "grain": "one row per local calendar date",
        "sensitivity": "mixed",
        "columns": [
            {"name": "sale_date", "type": "date", "description": "Local date of sales. Use current_date for today, current_date - 1 for yesterday."},
            {"name": "counter_sales_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Gross counter bill sales before subtracting returns."},
            {"name": "online_sales_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Completed online order sales."},
            {"name": "counter_returns_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total refunds given back on counter returns."},
            {"name": "total_sales_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Net revenue (counter sales + online sales - returns). Primary sales KPI."},
            {"name": "bills_count", "type": "int", "description": "Number of non-cancelled counter bills issued on this date."},
            {"name": "online_orders_completed", "type": "int", "description": "Number of online orders completed on this date."},
            {"name": "avg_bill_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Average counter bill value (counter sales divided by bills count)."},
        ],
        "sample_questions": [
            "Aaj kitna becha?",
            "Total sales this week",
            "Compare sales today with yesterday",
        ],
    },
    "copilot.counter_bills": {
        "friendly_name": "Counter Bills",
        "description": "Counter receipts generated at the POS counter.",
        "grain": "one row per counter bill",
        "sensitivity": "mixed",
        "columns": [
            {"name": "bill_code", "type": "text", "description": "Short bill number shown on customer receipt (first 8 chars)."},
            {"name": "sold_at", "type": "timestamptz", "description": "Local timestamp when the bill was rung up."},
            {"name": "sale_date", "type": "date", "description": "Local date of the bill."},
            {"name": "hour", "type": "int", "description": "Hour of the day (0-23) in shop local time."},
            {"name": "weekday", "type": "text", "description": "Short weekday name ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun')."},
            {"name": "cashier_name", "type": "text", "description": "Name of the staff cashier who billed this order. Use ILIKE."},
            {"name": "payment_mode", "type": "text", "enum": ["cash", "upi", "card"], "description": "Tender type used for payment."},
            {"name": "items_total_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Subtotal before discounts and round-off."},
            {"name": "discount_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total discount given on this bill."},
            {"name": "round_off_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Round-off adjustment (can be positive or negative)."},
            {"name": "bill_total_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Final amount paid by customer for this bill."},
            {"name": "status", "type": "text", "enum": ["completed", "partially_returned", "returned", "cancelled"], "description": "Bill status. Exclude 'cancelled' when counting sales or bills."},
            {"name": "made_offline", "type": "bool", "description": "True if bill was punched while device was offline and synced later."},
            {"name": "needs_check", "type": "bool", "description": "True if offline price or inventory mismatch flagged this bill for audit."},
        ],
        "sample_questions": [
            "How many bills today?",
            "Sales by payment mode today",
            "Sales by hour today",
        ],
    },
    "copilot.counter_bill_lines": {
        "friendly_name": "Counter Bill Lines",
        "description": "Individual items sold on counter bills.",
        "grain": "one row per item line on a counter bill",
        "sensitivity": "mixed",
        "columns": [
            {"name": "bill_code", "type": "text", "description": "Bill code linking to counter_bills."},
            {"name": "sale_date", "type": "date", "description": "Local date of the sale."},
            {"name": "hour", "type": "int", "description": "Hour of sale (0-23)."},
            {"name": "cashier_name", "type": "text", "description": "Staff cashier name. Use ILIKE."},
            {"name": "item_sku", "type": "text", "description": "Canonical SKU code of the item sold (e.g. FLO-001-5KG)."},
            {"name": "item_name", "type": "text", "description": "Item name. Use ILIKE '%term%'."},
            {"name": "category", "type": "text", "description": "Category name."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
            {"name": "qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Quantity sold in display units (kg/L/pcs)."},
            {"name": "line_total_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Gross line price before line-level discount."},
            {"name": "discount_share_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Discount applied on this line."},
            {"name": "net_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Net revenue for this line (line_total minus discount)."},
            {"name": "cost_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Purchase cost of the sold item (NULL if cost was not recorded)."},
            {"name": "profit_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Net profit (net_rupees minus cost_rupees). NULL if cost is unknown."},
            {"name": "returned_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Quantity later returned on this line."},
            {"name": "entered_as", "type": "text", "enum": ["qty", "weight", "amount"], "description": "How cashier entered the item on POS."},
        ],
        "sample_questions": [
            "Top 10 items this week by quantity",
            "Profit by category this month",
            "How much atta was sold today?",
        ],
    },
    "copilot.online_orders": {
        "friendly_name": "Online Orders",
        "description": "Online customer orders placed via the store website or agent.",
        "grain": "one row per online order",
        "sensitivity": "mixed",
        "columns": [
            {"name": "order_code", "type": "text", "description": "Short order number."},
            {"name": "placed_at", "type": "timestamptz", "description": "Local timestamp when customer placed order."},
            {"name": "order_date", "type": "date", "description": "Local date order was placed."},
            {"name": "hour", "type": "int", "description": "Hour of order placement (0-23)."},
            {"name": "status", "type": "text", "enum": ["New", "Packing", "Ready", "On the way", "Done", "Cancelled", "Timed out", "Waiting for payment"], "description": "Plain human status. Only 'Done' counts as a completed sale. Open orders = New, Packing, Ready, On the way."},
            {"name": "pickup_or_delivery", "type": "text", "enum": ["pickup", "delivery", "reserve"], "description": "Fulfillment method ('reserve' = keep aside, customer pays at the counter)."},
            {"name": "customer_first_name", "type": "text", "description": "First name of customer only. Never contains full name, phone or address."},
            {"name": "items_count", "type": "int", "description": "Number of distinct items in order."},
            {"name": "order_total_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total order amount in rupees."},
            {"name": "paid_where", "type": "text", "enum": ["online", "at store"], "description": "'online' via Razorpay or 'at store' on pickup."},
            {"name": "completed_at", "type": "timestamptz", "description": "Timestamp when order reached Done status."},
            {"name": "minutes_to_complete", "type": "int", "unit": "mins", "description": "Fulfillment duration in minutes from placement to completion."},
        ],
        "sample_questions": [
            "How many online orders today?",
            "Average fulfillment time for delivery orders",
            "Online sales this week",
        ],
    },
    "copilot.online_order_lines": {
        "friendly_name": "Online Order Lines",
        "description": "Item details for online customer orders.",
        "grain": "one row per line on an online order",
        "sensitivity": "mixed",
        "columns": [
            {"name": "order_code", "type": "text", "description": "Order code linking to online_orders."},
            {"name": "order_date", "type": "date", "description": "Date order was placed."},
            {"name": "item_sku", "type": "text", "description": "Canonical SKU code of the item ordered (e.g. FLO-001-5KG)."},
            {"name": "item_name", "type": "text", "description": "Item name at the time of purchase. Use ILIKE '%term%'."},
            {"name": "category", "type": "text", "description": "Category name."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
            {"name": "qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Quantity ordered in display units."},
            {"name": "pack_label", "type": "text", "description": "Selected pack option label (e.g. '500g', '1 kg', 'Pack of 3')."},
            {"name": "line_total_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Line total price paid by customer."},
            {"name": "cost_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Cost snapshot for this line."},
            {"name": "profit_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Profit on this line."},
        ],
        "sample_questions": [
            "Top items ordered online this month",
            "Online sales of dairy items",
        ],
    },
    "copilot.stock_changes": {
        "friendly_name": "Stock Movements",
        "description": "Audit ledger of inventory changes (sales, restocks, damages, count fixes).",
        "grain": "one row per stock movement event",
        "sensitivity": "none",
        "columns": [
            {"name": "changed_at", "type": "timestamptz", "description": "Local timestamp when stock change occurred."},
            {"name": "change_date", "type": "date", "description": "Local date of the stock movement."},
            {"name": "item_sku", "type": "text", "description": "Canonical SKU code of the item affected (e.g. FLO-001-5KG)."},
            {"name": "item_name", "type": "text", "description": "Item name. Use ILIKE '%term%'."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
            {"name": "change_qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Delta in stock in display units (positive for additions, negative for reductions)."},
            {"name": "reason_label", "type": "text", "description": "Human reason: 'Sold at counter', 'Online order', 'Received from supplier', 'Stock count fix', 'Damaged', 'Expired', 'Returned by customer', 'Returned to supplier', 'Opening stock', 'Repacked'."},
            {"name": "by_person", "type": "text", "description": "Person or agent who initiated the movement."},
            {"name": "note", "type": "text", "description": "Audit note or reference."},
        ],
        "sample_questions": [
            "Stock adjustments this month",
            "How much damaged goods were written off this week?",
            "Stock movements for sugar yesterday",
        ],
    },
    "copilot.counter_returns": {
        "friendly_name": "Counter Returns & Voids",
        "description": "Counter bills that were returned or cancelled, and cash refunds given back.",
        "grain": "one row per return or cancelled bill",
        "sensitivity": "mixed",
        "columns": [
            {"name": "returned_at", "type": "timestamptz", "description": "Local timestamp when return occurred."},
            {"name": "return_date", "type": "date", "description": "Local date of return."},
            {"name": "bill_code", "type": "text", "description": "Original bill code."},
            {"name": "kind", "type": "text", "enum": ["return", "cancelled bill"], "description": "'return' for item returns, 'cancelled bill' for voided bills."},
            {"name": "amount_given_back_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Refund amount paid back to customer."},
            {"name": "given_back_by", "type": "text", "enum": ["cash", "upi", "card", "none"], "description": "Payment mode used for refund."},
            {"name": "by_person", "type": "text", "description": "Cashier or manager who processed the return."},
            {"name": "reason", "type": "text", "description": "Customer return reason."},
            {"name": "put_back_on_shelf", "type": "bool", "description": "True if item was restocked, false if damaged/written off."},
        ],
        "sample_questions": [
            "Who cancelled bills today?",
            "Total refunds given this week",
            "Returns by reason this month",
        ],
    },
    "copilot.goods_received": {
        "friendly_name": "Goods Received (GRN)",
        "description": "Shipments and inward stock received from suppliers.",
        "grain": "one row per received item line",
        "sensitivity": "mixed",
        "columns": [
            {"name": "received_at", "type": "timestamptz", "description": "Local timestamp of receipt."},
            {"name": "received_date", "type": "date", "description": "Local date when stock arrived."},
            {"name": "supplier_name", "type": "text", "description": "Name of supplier. Use ILIKE."},
            {"name": "item_sku", "type": "text", "description": "Canonical SKU code of the item received (e.g. FLO-001-5KG)."},
            {"name": "item_name", "type": "text", "description": "Item name. Use ILIKE '%term%'."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
            {"name": "qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Quantity received in display units."},
            {"name": "cost_per_unit_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Cost per display unit (per pc or per kg/L)."},
            {"name": "value_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total invoice cost value of this received line."},
            {"name": "batch_number", "type": "text", "description": "Batch code printed on pack."},
            {"name": "expiry_date", "type": "date", "description": "Batch expiry date."},
        ],
        "sample_questions": [
            "Goods received this week",
            "What did we receive from Sharma Traders?",
            "Recent deliveries for cooking oil",
        ],
    },
    "copilot.suppliers": {
        "friendly_name": "Suppliers & Dues",
        "description": "Vendors who supply inventory to this shop, with total goods received, payments made, and outstanding balance due.",
        "grain": "one row per supplier",
        "sensitivity": "mixed",
        "columns": [
            {"name": "supplier_name", "type": "text", "description": "Vendor name. Use ILIKE."},
            {"name": "items_supplied_count", "type": "int", "description": "Number of catalog items supplied by this vendor."},
            {"name": "total_received_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total value of all goods ever received from this supplier."},
            {"name": "total_paid_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Total payments made to this supplier."},
            {"name": "amount_due_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Current unpaid balance owed to supplier (total received minus total paid)."},
            {"name": "payment_terms_days", "type": "int", "unit": "days", "description": "Agreed credit payment window in days."},
            {"name": "last_delivery_date", "type": "date", "description": "Most recent delivery date from this vendor."},
        ],
        "sample_questions": [
            "How much do I owe suppliers?",
            "Which supplier is owed the most?",
            "Payment terms for suppliers",
        ],
    },
    "copilot.expenses": {
        "friendly_name": "Store Expenses",
        "description": "Operational expenses of the store (rent, electricity, tea/snacks, staff salaries, repairs, packaging).",
        "grain": "one row per store expense",
        "sensitivity": "money",
        "columns": [
            {"name": "spent_on", "type": "date", "description": "Date expense was incurred."},
            {"name": "category", "type": "text", "enum": ["rent", "electricity", "salary", "transport", "tea_snacks", "repairs", "packaging", "other"], "description": "Expense category."},
            {"name": "amount_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Expense amount in rupees."},
            {"name": "paid_from", "type": "text", "enum": ["cash", "upi", "bank"], "description": "Drawer cash or bank account used to pay."},
            {"name": "note", "type": "text", "description": "Description note."},
        ],
        "sample_questions": [
            "Expenses this month by category",
            "Total rent and electricity spent this year",
            "How much cash was spent on tea and snacks this week?",
        ],
    },
    "copilot.cash_closings": {
        "friendly_name": "Day Cash Closings",
        "description": "End-of-day register closing records and cash drawer reconciliation.",
        "grain": "one row per daily cash closing",
        "sensitivity": "money",
        "columns": [
            {"name": "business_date", "type": "date", "description": "Business date being closed."},
            {"name": "expected_cash_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "System calculated cash that should be in the drawer."},
            {"name": "counted_cash_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Actual cash physically counted in the drawer."},
            {"name": "difference_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Discrepancy (counted minus expected). Negative means cash shortage."},
            {"name": "closed_by", "type": "text", "description": "Staff member who completed the closing."},
            {"name": "note", "type": "text", "description": "Closing remarks or variance explanation."},
        ],
        "sample_questions": [
            "Cash differences this month",
            "Any cash shortages in the last 7 days?",
        ],
    },
    "copilot.staff_activity": {
        "friendly_name": "Staff Activity Log",
        "description": "Audit trail of important actions taken by store staff and cashiers.",
        "grain": "one row per staff audit action",
        "sensitivity": "mixed",
        "columns": [
            {"name": "happened_at", "type": "timestamptz", "description": "Local timestamp of the action."},
            {"name": "activity_date", "type": "date", "description": "Local date of the activity."},
            {"name": "person", "type": "text", "description": "Staff member name. Use ILIKE."},
            {"name": "role", "type": "text", "description": "Staff member role (owner, manager, staff)."},
            {"name": "what", "type": "text", "description": "Action label, e.g. 'Day closing', 'Received stock', 'Paid supplier', 'Added expense', 'Changed price', 'Price override', 'Stock count fix', 'Cancelled bill', 'Processed return', 'Added item', 'Edited item', 'Cancelled online order', 'Discount over limit'."},
            {"name": "summary", "type": "text", "description": "Short explanation of the action."},
            {"name": "amount_rupees", "type": "numeric", "unit": "INR", "money": True, "description": "Monetary value associated with the action if applicable."},
        ],
        "sample_questions": [
            "What did staff do today?",
            "Who approved discounts this week?",
            "Price overrides performed this month",
        ],
    },
    "copilot.expiring_batches": {
        "friendly_name": "Expiring Batches",
        "description": "Batches of inventory with recorded expiry dates and remaining stock.",
        "grain": "one row per batch with remaining stock",
        "sensitivity": "none",
        "columns": [
            {"name": "item_name", "type": "text", "description": "Item name. Use ILIKE '%term%'."},
            {"name": "batch_number", "type": "text", "description": "Manufacturer batch code."},
            {"name": "expiry_date", "type": "date", "description": "Expiry date printed on batch."},
            {"name": "days_to_expiry", "type": "int", "unit": "days", "description": "Days remaining until expiry date (negative if already expired)."},
            {"name": "qty", "type": "numeric", "unit": "kg/L/pcs", "description": "Remaining stock in display units."},
            {"name": "unit_label", "type": "text", "enum": ["kg", "L", "pcs"], "description": "Display unit: kg, L or pcs."},
        ],
        "sample_questions": [
            "Which items expire in the next 30 days?",
            "Any expired stock on the shelf?",
            "Batches expiring soonest",
        ],
    },
    "copilot.ratings": {
        "friendly_name": "Customer Ratings",
        "description": "Star ratings, tags and feedback comments left by customers on online orders.",
        "grain": "one row per order rating",
        "sensitivity": "none",
        "columns": [
            {"name": "rated_date", "type": "date", "description": "Date rating was submitted."},
            {"name": "order_code", "type": "text", "description": "Short order code."},
            {"name": "stars", "type": "int", "unit": "stars", "description": "Rating out of 5 stars (1 to 5)."},
            {"name": "tags", "type": "text[]", "description": "Feedback tags selected by customer."},
            {"name": "comment", "type": "text", "description": "Customer written review comment."},
        ],
        "sample_questions": [
            "What is our average customer rating this month?",
            "Recent 1-star or 2-star ratings",
            "Customer feedback comments this week",
        ],
    },
    "copilot.customer_issues": {
        "friendly_name": "Customer Issues",
        "description": "Reported customer issues on orders (missing items, damaged goods, delivery delays).",
        "grain": "one row per customer order issue",
        "sensitivity": "none",
        "columns": [
            {"name": "reported_date", "type": "date", "description": "Date issue was reported."},
            {"name": "order_code", "type": "text", "description": "Short order code."},
            {"name": "kind", "type": "text", "enum": ["missing_item", "wrong_item", "damaged_item", "quality", "late", "other"], "description": "Category of the customer issue."},
            {"name": "status", "type": "text", "enum": ["open", "in_progress", "resolved", "closed"], "description": "Resolution status."},
            {"name": "resolution", "type": "text", "description": "Outcome: 'replaced', 'delivered_missing', 'apology', 'not_valid', 'other'."},
        ],
        "sample_questions": [
            "How many open customer issues?",
            "Common issue categories this month",
            "Unresolved complaints",
        ],
    },
}


def get_allowed_schema(role: str, staff_can_see_money: bool = False) -> Dict[str, Dict[str, Any]]:
    """
    Filter metadata based on user role and store settings (Spec 14 §3.2).
    - Owner/Manager: sees all views and all columns.
    - Staff without staff_can_see_money:
        - Drops views with sensitivity='money' (expenses, cash_closings)
        - Drops any column marked money=True
    """
    can_see_money = role in ("owner", "manager") or staff_can_see_money

    filtered: Dict[str, Dict[str, Any]] = {}
    for view_name, meta in COPILOT_SCHEMA.items():
        if not can_see_money and meta.get("sensitivity") == "money":
            continue

        allowed_cols = []
        for col in meta["columns"]:
            if not can_see_money and col.get("money"):
                continue
            allowed_cols.append(col)

        view_copy = dict(meta)
        view_copy["columns"] = allowed_cols
        filtered[view_name] = view_copy

    return filtered


def get_view_friendly_names() -> Dict[str, str]:
    """Returns mapping from view name to human-friendly title."""
    return {k: v.get("friendly_name", k.split(".")[-1].replace("_", " ").title()) for k, v in COPILOT_SCHEMA.items()}


def get_schema_overview(role: str, staff_can_see_money: bool = False) -> List[Dict[str, Any]]:
    """
    Returns simplified schema summary for GET /api/stores/{id}/ask/schema.
    Powers 'What can I ask?' side panel in frontend.
    """
    allowed = get_allowed_schema(role, staff_can_see_money)
    result = []
    for view_name, meta in allowed.items():
        result.append({
            "view_name": view_name,
            "friendly_name": meta.get("friendly_name", view_name),
            "description": meta.get("description", ""),
            "columns": [{"name": c["name"], "description": c.get("description", "")} for c in meta["columns"]],
            "sample_questions": meta.get("sample_questions", []),
        })
    return result


def _schema_column_kinds() -> Dict[str, str]:
    kinds: Dict[str, str] = {}
    for meta in COPILOT_SCHEMA.values():
        for c in meta["columns"]:
            t, u = c.get("type", ""), c.get("unit")
            if u == "INR":
                k = "money"
            elif u == "kg/L/pcs":
                k = "qty"
            elif t in ("date", "timestamptz"):
                k = "date"
            elif t in ("int", "numeric"):
                k = "number"
            elif t == "bool":
                k = "bool"
            else:
                k = "text"
            kinds.setdefault(c["name"], k)
    return kinds


_SCHEMA_KINDS = _schema_column_kinds()


def get_column_kind(column_name: str, unit: Optional[str] = None) -> str:
    """
    Determines UI formatting kind for a column: exact view column first, then the alias name.
    Returns: 'money' | 'qty' | 'date' | 'number' | 'percent' | 'bool' | 'text'
    """
    col = column_name.lower()
    if col in _SCHEMA_KINDS and unit is None:
        return _SCHEMA_KINDS[col]
    if col.endswith("_pct") or "percent" in col or col.endswith("_share"):
        return "percent"
    if (
        unit == "INR"
        or col.endswith("_rupees")
        or col.endswith("_paise")
        or any(m in col for m in ("sales", "revenue", "profit", "price", "amount", "rupees", "balance", "cost", "discount", "difference"))
    ):
        return "money"
    if col.endswith("_qty") or unit in ("kg/L/pcs", "kg", "L", "pcs", "pieces") or "quantity" in col:
        return "qty"
    if col.endswith("_date") or col.endswith("_at") or "date" in col or "time" in col:
        return "date"
    if (
        col.endswith("_count")
        or col.endswith("_days")
        or col in ("hour", "stars", "minutes_to_complete")
        or "bills" in col
        or "orders" in col
    ):
        return "number"
    return "text"
