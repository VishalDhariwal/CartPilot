#!/usr/bin/env python3
"""
Generate and Validate 100 Tough Real-World Evaluation Queries for CartPilot Copilot.
Validates all 100 expected SQL statements directly against the running PostgreSQL database.
"""

import json
import os
import sys
from pathlib import Path
import psycopg2
import psycopg2.extras
import yaml

DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = int(os.getenv("DB_PORT", "5432"))
DB_NAME = os.getenv("DB_NAME", "cartpilot")
DB_USER = os.getenv("DB_COPILOT_USER", "cartpilot_copilot")
DB_PASS = os.getenv("DB_COPILOT_PASS", "cartpilot_copilot_secret_pass")

TENANT_ID = "ten_demo_sharma"
STORE_ID = "sto_demo_sharma"

# 100 Tough Cases Definition
CASES = [
    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 1: Dead Stock, Slow Moving & Capital Lock-in (Queries 1-10)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_001_dead_stock_capital",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Which items haven't sold in the last 7 days and how much purchase capital is locked in them?",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, unit_label, cost_price_rupees, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE (days_since_last_sale >= 7 OR days_since_last_sale IS NULL) AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Identifies high-value inventory items that haven't registered any counter or online sale for at least a week, highlighting total locked purchase capital so the shop owner can initiate bundles or clearance promotions.",
        "compare": "set",
        "business_rationale": "Kirana stores operate on tight working capital; cash trapped in non-moving items directly chokes cash flow for restocking fast-moving staples.",
    },
    {
        "id": "tough_002_dead_stock_hinglish",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Pichle 10 din se kaunsa maal bilkul nahi bika aur uski total purchase cost kitni hai?",
        "expected_sql": """
            SELECT item_name, in_stock_qty, unit_label, cost_price_rupees, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE (days_since_last_sale >= 10 OR days_since_last_sale IS NULL) AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "suggested_answer": "Pichle 10 din se stagnant stock ki list purchase cost aur remaining stock quantity ke saath, taaki owner turant discount ya supplier return plan kar sake.",
        "compare": "set",
        "business_rationale": "Natural Hinglish phrasing commonly used by Indian grocery shopkeepers to identify slow-moving capital.",
    },
    {
        "id": "tough_003_category_capital_share",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Top 5 categories by total inventory stock value at cost currently sitting on shelves",
        "expected_sql": """
            SELECT category, count(*) AS items_count, round(sum(stock_value_at_cost_rupees), 2) AS total_inventory_cost_rupees
            FROM copilot.items
            WHERE in_stock_qty > 0
            GROUP BY category
            ORDER BY total_inventory_cost_rupees DESC
            LIMIT 5;
        """,
        "suggested_answer": "Category-wise inventory valuation at purchase cost, showing which sections of the store represent the largest share of inventory investment.",
        "compare": "set",
        "business_rationale": "Helps the store owner balance capital allocation across high-value categories like edible oils and ghee vs low-value packaged snacks.",
    },
    {
        "id": "tough_004_never_sold_items",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Products that have never had a recorded sale with remaining stock on hand",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, unit_label, stock_value_at_cost_rupees
            FROM copilot.items
            WHERE days_since_last_sale IS NULL AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "suggested_answer": "Lists zero-sale items currently occupying shelf space, along with their locked capital cost.",
        "compare": "set",
        "business_rationale": "Critical audit for newly introduced products that have failed to generate initial trial demand.",
    },
    {
        "id": "tough_005_high_stock_slow_velocity",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Very Hard",
        "question": "Items with more than 15 units in stock that haven't sold in the last 5 days",
        "expected_sql": """
            SELECT item_name, brand, in_stock_qty, unit_label, counter_price_rupees, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE in_stock_qty > 15 AND (days_since_last_sale >= 5 OR days_since_last_sale IS NULL)
            ORDER BY in_stock_qty DESC;
        """,
        "suggested_answer": "Flags overstocked slow movers with high unit quantities that are in danger of gathering dust or nearing expiry.",
        "compare": "set",
        "business_rationale": "Prevents overstocking on discretionary items where bulk ordering was done without consistent customer demand.",
    },
    {
        "id": "tough_006_locked_capital_over_threshold",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Sabse zyada working capital fasa hua stock kaunsa hai jiska holding cost 3000 rupaye se zyada hai?",
        "expected_sql": """
            SELECT item_name, brand, in_stock_qty, unit_label, cost_price_rupees, stock_value_at_cost_rupees
            FROM copilot.items
            WHERE stock_value_at_cost_rupees >= 3000 AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "suggested_answer": "Top high-investment stock items holding over ₹3,000 in purchase capital.",
        "compare": "set",
        "business_rationale": "Helps the owner monitor top line inventory risk items that tie up substantial liquid funds.",
    },
    {
        "id": "tough_007_vague_stock",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Vague",
        "question": "stock",
        "expected_sql": """
            SELECT category, count(*) AS total_items, sum(in_stock_qty) AS total_units, round(sum(stock_value_at_cost_rupees), 2) AS total_cost_rupees
            FROM copilot.items
            WHERE in_stock_qty > 0
            GROUP BY category
            ORDER BY total_cost_rupees DESC;
        """,
        "suggested_answer": "Overall store inventory summary across categories with unit counts and purchase valuation.",
        "compare": "set",
        "business_rationale": "One-word inquiry giving the store owner a quick breakdown of inventory across all shelves.",
    },
    {
        "id": "tough_008_aging_inventory_over_7_days",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Very Hard",
        "question": "List items where inventory holding value exceeds 2000 rupees and days since last sale is 5 or more",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, stock_value_at_cost_rupees, days_since_last_sale
            FROM copilot.items
            WHERE stock_value_at_cost_rupees >= 2000 AND (days_since_last_sale >= 5 OR days_since_last_sale IS NULL)
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "suggested_answer": "Identifies large capital blocks that have become dormant in the last week.",
        "compare": "set",
        "business_rationale": "High-value dormant items need immediate promotional placement near checkout or bundle offers.",
    },
    {
        "id": "tough_009_inactive_items_with_stock",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Hard",
        "question": "Inactive or archived products that still have non-zero stock on hand",
        "expected_sql": """
            SELECT item_name, item_sku, in_stock_qty, unit_label, stock_value_at_cost_rupees, is_active
            FROM copilot.items
            WHERE is_active = false AND in_stock_qty > 0
            ORDER BY stock_value_at_cost_rupees DESC;
        """,
        "suggested_answer": "Detects ghost inventory: archived items that have physical stock remaining but cannot be easily sold.",
        "compare": "set",
        "business_rationale": "System discrepancy check preventing physical products from being forgotten in backroom storage.",
    },
    {
        "id": "tough_010_negative_or_zero_margin_items",
        "category": "Dead Stock & Capital Lock-in",
        "difficulty": "Very Hard",
        "question": "Aise items jinka selling price cost price ke barabar ya kam hai (zero or negative gross profit)",
        "expected_sql": """
            SELECT item_name, counter_price_rupees, cost_price_rupees, margin_rupees, margin_pct
            FROM copilot.items
            WHERE counter_price_rupees <= cost_price_rupees AND is_active = true
            ORDER BY margin_rupees ASC;
        """,
        "suggested_answer": "Alerts the owner to accidental pricing errors where products are selling below or at cost.",
        "compare": "set",
        "business_rationale": "Crucial pricing guardrail audit to prevent cash-bleeding products due to supplier price hikes not reflected in retail.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 2: Sales Velocity, Reorder Levels & Stockout Risk (Queries 11-20)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_011_low_stock_reorder_level",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Hard",
        "question": "Fast moving items running low on stock that are at or below reorder level right now",
        "expected_sql": """
            SELECT item_name, brand, in_stock_qty, unit_label, reorder_point_qty, reorder_qty, preferred_supplier
            FROM copilot.items
            WHERE is_low_stock = true AND in_stock_qty > 0
            ORDER BY in_stock_qty ASC
            LIMIT 10;
        """,
        "suggested_answer": "Displays items nearing exhaustion alongside their reorder quantity and preferred supplier for immediate purchase order creation.",
        "compare": "set",
        "business_rationale": "Prevents stockouts on core revenue drivers by triggering timely supplier reorders.",
    },
    {
        "id": "tough_012_low_stock_supplier_hinglish",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Hard",
        "question": "Aise fast moving items jo khatam hone wale hain aur unka supplier kaun hai?",
        "expected_sql": """
            SELECT item_name, in_stock_qty, reorder_point_qty, preferred_supplier, counter_price_rupees
            FROM copilot.items
            WHERE is_low_stock = true
            ORDER BY in_stock_qty ASC;
        """,
        "suggested_answer": "Low stock items mapped to their regular vendor so the merchant can WhatsApp or call the distributor.",
        "compare": "set",
        "business_rationale": "Distributor routing for reordering is the daily bread-and-butter of kirana inventory management.",
    },
    {
        "id": "tough_013_out_of_stock_catalog",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Hard",
        "question": "Items that are completely out of stock and their suggested reorder quantity",
        "expected_sql": """
            SELECT item_name, brand, category, reorder_qty, preferred_supplier, days_since_last_sale
            FROM copilot.items
            WHERE is_out_of_stock = true AND is_active = true
            ORDER BY days_since_last_sale ASC NULLS LAST;
        """,
        "suggested_answer": "Complete stockout report prioritized by how recently they were selling.",
        "compare": "set",
        "business_rationale": "Prioritizes restocking for recently active SKUs over dead catalog entries.",
    },
    {
        "id": "tough_014_out_of_stock_listed_online",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Very Hard",
        "question": "Out of stock items that are still listed online on the customer storefront",
        "expected_sql": """
            SELECT item_name, item_sku, in_stock_qty, listed_online, online_price_rupees
            FROM copilot.items
            WHERE in_stock_qty <= 0 AND listed_online = true;
        """,
        "suggested_answer": "Highlights out-of-stock products actively visible on web storefront to prevent customer order fulfillment failures.",
        "compare": "set",
        "business_rationale": "Critical e-commerce fulfillment check: selling zero-stock items online leads to order cancellations and angry shoppers.",
    },
    {
        "id": "tough_015_high_reserved_online_ratio",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Very Hard",
        "question": "Items where reserved quantity for online orders is taking up more than 30% of available stock",
        "expected_sql": """
            SELECT item_name, in_stock_qty, reserved_for_orders_qty, unit_label,
                   round((reserved_for_orders_qty / nullif(in_stock_qty, 0)) * 100, 1) AS reserved_pct
            FROM copilot.items
            WHERE in_stock_qty > 0 AND reserved_for_orders_qty > 0 AND (reserved_for_orders_qty / in_stock_qty) >= 0.3
            ORDER BY reserved_pct DESC;
        """,
        "suggested_answer": "Identifies items where online orders have locked up shelf inventory, restricting counter walk-in sales.",
        "compare": "set",
        "business_rationale": "Omnichannel inventory balancing: ensures online reserves don't starve walk-in counter customers.",
    },
    {
        "id": "tough_016_top_quantity_sold_7_days",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Hard",
        "question": "Top 10 highest quantity sold items across counter bills this week",
        "expected_sql": """
            SELECT item_name, category, unit_label, round(sum(qty), 2) AS total_qty_sold,
                   round(sum(net_rupees), 2) AS total_revenue_rupees
            FROM copilot.counter_bill_lines
            WHERE sale_date >= current_date - 6
            GROUP BY item_name, category, unit_label
            ORDER BY total_qty_sold DESC
            LIMIT 10;
        """,
        "suggested_answer": "Fastest moving products by physical volume over the past 7 days.",
        "compare": "set",
        "business_rationale": "Identifies volume drivers for shelf space allocation and bulk procurement discounts.",
    },
    {
        "id": "tough_017_fastest_fmcg_hinglish",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Hard",
        "question": "Pichle 7 din mein dukan par sabse tez bikne wale top 5 items kaunse hain?",
        "expected_sql": """
            SELECT item_name, round(sum(qty), 2) AS units_sold, round(sum(net_rupees), 2) AS revenue_rupees
            FROM copilot.counter_bill_lines
            WHERE sale_date >= current_date - 6
            GROUP BY item_name
            ORDER BY units_sold DESC
            LIMIT 5;
        """,
        "suggested_answer": "Top 5 fast-moving items in natural Hinglish query format.",
        "compare": "set",
        "business_rationale": "Quick merchant check to ensure top sellers are prominently displayed and well-stocked.",
    },
    {
        "id": "tough_018_vague_milk",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Vague",
        "question": "milk",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, unit_label, counter_price_rupees, mrp_rupees
            FROM copilot.items
            WHERE item_name ILIKE '%milk%' OR category ILIKE '%dairy%'
            ORDER BY in_stock_qty DESC
            LIMIT 10;
        """,
        "suggested_answer": "Inventory and pricing status for all milk and dairy items currently stocked in store.",
        "compare": "set",
        "business_rationale": "Single-word product search commonly typed by store owners checking dairy availability.",
    },
    {
        "id": "tough_019_stockout_risk_fast_depletion",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Expert",
        "question": "Stockout risk: Items with stock less than 5 units that sold at least 5 units in the past 7 days",
        "expected_sql": """
            SELECT i.item_name, i.in_stock_qty, i.unit_label, round(sum(cbl.qty), 1) AS sold_last_7_days, i.preferred_supplier
            FROM copilot.items i
            JOIN copilot.counter_bill_lines cbl ON cbl.item_sku = i.item_sku
            WHERE cbl.sale_date >= current_date - 6 AND i.in_stock_qty < 5 AND i.in_stock_qty > 0
            GROUP BY i.item_name, i.in_stock_qty, i.unit_label, i.preferred_supplier
            HAVING sum(cbl.qty) >= 5
            ORDER BY i.in_stock_qty ASC;
        """,
        "suggested_answer": "Cross-joins catalog stock with POS bill lines to identify SKUs with high sales momentum and critically low stock.",
        "compare": "set",
        "business_rationale": "High-accuracy predictive stockout alert preventing immediate lost sales.",
    },
    {
        "id": "tough_020_vague_atta",
        "category": "Stockout & Reorder Risk",
        "difficulty": "Vague",
        "question": "atta",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, unit_label, counter_price_rupees, mrp_rupees
            FROM copilot.items
            WHERE item_name ILIKE '%atta%' OR item_name ILIKE '%flour%'
            ORDER BY in_stock_qty DESC;
        """,
        "suggested_answer": "Stock quantities and prices for all wheat flour (atta) variants in stock.",
        "compare": "set",
        "business_rationale": "Staple inventory lookup for high-volume grocery essentials.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 3: Gross Margin, Pricing & Profitability Deep-Dives (Queries 21-30)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_021_top_margin_categories",
        "category": "Margin & Profitability",
        "difficulty": "Hard",
        "question": "Top 5 categories with the highest average gross margin percentage currently in catalog",
        "expected_sql": """
            SELECT category, count(*) AS items_count, round(avg(margin_pct), 2) AS avg_margin_pct
            FROM copilot.items
            WHERE is_active = true AND margin_pct IS NOT NULL
            GROUP BY category
            ORDER BY avg_margin_pct DESC
            LIMIT 5;
        """,
        "suggested_answer": "Ranks store departments by pricing power and markup percentage.",
        "compare": "set",
        "business_rationale": "Identifies high-margin categories (personal care, spices, snacks) to prioritize in cross-selling.",
    },
    {
        "id": "tough_022_top_profit_items_hinglish",
        "category": "Margin & Profitability",
        "difficulty": "Hard",
        "question": "Sabse zyada munafa (profit in rupees) dene wale top 10 items is hafte",
        "expected_sql": """
            SELECT item_name, category, round(sum(qty), 1) AS qty_sold, round(sum(profit_rupees), 2) AS total_profit_rupees
            FROM copilot.counter_bill_lines
            WHERE sale_date >= current_date - 6 AND profit_rupees IS NOT NULL
            GROUP BY item_name, category
            ORDER BY total_profit_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Top 10 absolute rupee profit drivers across POS sales over the past week.",
        "compare": "set",
        "business_rationale": "Distinguishes products that generate actual bank balance vs products that merely generate high volume.",
    },
    {
        "id": "tough_023_daily_profit_comparison",
        "category": "Margin & Profitability",
        "difficulty": "Very Hard",
        "question": "Total gross profit earned from counter bills today vs yesterday",
        "expected_sql": """
            SELECT sale_date, round(sum(profit_rupees), 2) AS total_gross_profit_rupees,
                   round(sum(net_rupees), 2) AS net_sales_rupees,
                   round((sum(profit_rupees) / nullif(sum(net_rupees), 0)) * 100, 2) AS overall_margin_pct
            FROM copilot.counter_bill_lines
            WHERE sale_date IN (current_date, current_date - 1) AND profit_rupees IS NOT NULL
            GROUP BY sale_date
            ORDER BY sale_date DESC;
        """,
        "suggested_answer": "Day-over-day profit comparison tracking gross margin percentage stability.",
        "compare": "set",
        "business_rationale": "Ensures the merchant tracks profit alongside revenue day-to-day.",
    },
    {
        "id": "tough_024_brand_revenue_profit",
        "category": "Margin & Profitability",
        "difficulty": "Very Hard",
        "question": "Brand-wise net revenue and total profit earned this month, ordered by profit",
        "expected_sql": """
            SELECT i.brand, round(sum(cbl.net_rupees), 2) AS total_revenue_rupees,
                   round(sum(cbl.profit_rupees), 2) AS total_profit_rupees,
                   round((sum(cbl.profit_rupees) / nullif(sum(cbl.net_rupees), 0)) * 100, 2) AS profit_margin_pct
            FROM copilot.counter_bill_lines cbl
            JOIN copilot.items i ON i.item_sku = cbl.item_sku
            WHERE cbl.sale_date >= date_trunc('month', current_date) AND i.brand IS NOT NULL
            GROUP BY i.brand
            ORDER BY total_profit_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Ranks manufacturer brands by profitability contribution to negotiate better wholesale margins.",
        "compare": "set",
        "business_rationale": "Vendor negotiation leverage: knowing which FMCG brands deliver high profit vs low margin.",
    },
    {
        "id": "tough_025_sabse_mehnga_item",
        "category": "Margin & Profitability",
        "difficulty": "Operational",
        "question": "sabse mehnga item",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, counter_price_rupees, mrp_rupees
            FROM copilot.items
            ORDER BY counter_price_rupees DESC
            LIMIT 1;
        """,
        "suggested_answer": "The highest priced retail product currently stocked in the store catalog.",
        "compare": "set",
        "business_rationale": "Colloquial Hinglish query for premium inventory valuation.",
    },
    {
        "id": "tough_026_high_margin_brands_hinglish",
        "category": "Margin & Profitability",
        "difficulty": "Hard",
        "question": "Kaunse brands par hume 20 percent se zyada margin mil raha hai?",
        "expected_sql": """
            SELECT brand, count(*) AS products_count, round(avg(margin_pct), 2) AS avg_margin_pct
            FROM copilot.items
            WHERE margin_pct >= 20 AND brand IS NOT NULL AND is_active = true
            GROUP BY brand
            ORDER BY avg_margin_pct DESC;
        """,
        "suggested_answer": "High-margin brand roster yielding over 20% gross margins.",
        "compare": "set",
        "business_rationale": "Directly guides store staff on which brands to recommend when customers ask for generic suggestions.",
    },
    {
        "id": "tough_027_loose_vs_packaged_margins",
        "category": "Margin & Profitability",
        "difficulty": "Very Hard",
        "question": "Profit margin comparison between loose commodities vs packaged branded items",
        "expected_sql": """
            SELECT sold_as, count(*) AS total_items, round(avg(margin_pct), 2) AS avg_margin_pct,
                   round(avg(margin_rupees), 2) AS avg_rupee_margin_per_unit
            FROM copilot.items
            WHERE is_active = true AND margin_pct IS NOT NULL
            GROUP BY sold_as;
        """,
        "suggested_answer": "Compares margin profiles of loose bulk items vs pre-packaged goods.",
        "compare": "set",
        "business_rationale": "Loose items usually carry higher gross margins (25-35%) than branded FMCG (8-15%), validating retail mix strategy.",
    },
    {
        "id": "tough_028_discount_share_of_sales",
        "category": "Margin & Profitability",
        "difficulty": "Hard",
        "question": "Total discount given on counter bills this month and discount as percentage of gross sales",
        "expected_sql": """
            SELECT round(sum(discount_rupees), 2) AS total_discount_rupees,
                   round(sum(items_total_rupees), 2) AS gross_sales_rupees,
                   round(sum(bill_total_rupees), 2) AS net_sales_rupees,
                   round((sum(discount_rupees) / nullif(sum(items_total_rupees), 0)) * 100, 2) AS discount_pct_of_sales
            FROM copilot.counter_bills
            WHERE sale_date >= date_trunc('month', current_date) AND status <> 'cancelled';
        """,
        "suggested_answer": "Monthly discount audit measuring overall discount leakage across counter bills.",
        "compare": "set",
        "business_rationale": "Prevents counter cashiers from over-discounting to regular friends or bargaining shoppers.",
    },
    {
        "id": "tough_029_five_cheapest_items",
        "category": "Margin & Profitability",
        "difficulty": "Operational",
        "question": "5 cheapest items in stock",
        "expected_sql": """
            SELECT item_name, brand, category, in_stock_qty, counter_price_rupees, mrp_rupees
            FROM copilot.items
            WHERE in_stock_qty > 0
            ORDER BY counter_price_rupees ASC
            LIMIT 5;
        """,
        "suggested_answer": "The 5 lowest-priced products currently available in stock.",
        "compare": "set",
        "business_rationale": "Useful for impulse buy checkout displays and change tender alternatives.",
    },
    {
        "id": "tough_030_category_profit_contribution",
        "category": "Margin & Profitability",
        "difficulty": "Very Hard",
        "question": "Net profit contribution by category across completed counter bills this month",
        "expected_sql": """
            SELECT category, round(sum(net_rupees), 2) AS category_revenue_rupees,
                   round(sum(profit_rupees), 2) AS category_profit_rupees,
                   round((sum(profit_rupees) / nullif(sum(net_rupees), 0)) * 100, 2) AS category_margin_pct
            FROM copilot.counter_bill_lines
            WHERE sale_date >= date_trunc('month', current_date) AND profit_rupees IS NOT NULL
            GROUP BY category
            ORDER BY category_profit_rupees DESC;
        """,
        "suggested_answer": "Department-level profitability breakdown showing which category drives net cash income.",
        "compare": "set",
        "business_rationale": "Directly informs shop floor layout and inventory replenishment budget.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 4: Counter POS, Payment Tender & Cashier Audit (Queries 31-40)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_031_last_5_bills",
        "category": "Counter POS & Tender Split",
        "difficulty": "Operational",
        "question": "last 5 bills",
        "expected_sql": """
            SELECT bill_code, sold_at, cashier_name, payment_mode, bill_total_rupees
            FROM copilot.counter_bills
            ORDER BY sold_at DESC
            LIMIT 5;
        """,
        "suggested_answer": "The 5 most recent counter transactions with cashier names, payment modes, and bill totals.",
        "compare": "set",
        "business_rationale": "Quick verification when a customer disputes a payment or requests a duplicate receipt reprint.",
    },
    {
        "id": "tough_032_ten_bills_decreasing_price",
        "category": "Counter POS & Tender Split",
        "difficulty": "Operational",
        "question": "10 bills with decreasing price",
        "expected_sql": """
            SELECT bill_code, sold_at, cashier_name, payment_mode, bill_total_rupees
            FROM copilot.counter_bills
            ORDER BY bill_total_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Top 10 highest-value counter billing transactions ranked by total amount in descending order.",
        "compare": "set",
        "business_rationale": "Analyzes the highest in-store basket sizes rung up at physical checkout counters.",
    },
    {
        "id": "tough_033_who_is_on_counter",
        "category": "Counter POS & Tender Split",
        "difficulty": "Operational",
        "question": "who is on counter?",
        "expected_sql": """
            SELECT DISTINCT cashier_name
            FROM copilot.counter_bills
            WHERE sale_date = current_date AND cashier_name IS NOT NULL;
        """,
        "suggested_answer": "Active cashiers who have rung up counter bills on the POS registers today.",
        "compare": "set",
        "business_rationale": "Allows owner to check register staffing attendance and active counter clerks.",
    },
    {
        "id": "tough_034_vague_sales",
        "category": "Counter POS & Tender Split",
        "difficulty": "Vague",
        "question": "sales",
        "expected_sql": """
            SELECT sale_date, total_sales_rupees, counter_sales_rupees, online_sales_rupees, bills_count, online_orders_completed
            FROM copilot.daily_sales
            WHERE sale_date = current_date;
        """,
        "suggested_answer": "Today's gross sales performance split across in-store counter bills and completed online orders.",
        "compare": "set",
        "business_rationale": "One-word vague query answering the shopkeeper's core daily question: how much did the shop make today?",
    },
    {
        "id": "tough_035_offline_synced_bills_month",
        "category": "Counter POS & Tender Split",
        "difficulty": "Hard",
        "question": "Total counter bills made offline and synced later in the last 30 days",
        "expected_sql": """
            SELECT count(*) AS offline_bills_count, round(sum(bill_total_rupees), 2) AS offline_sales_rupees
            FROM copilot.counter_bills
            WHERE made_offline = true AND sale_date >= current_date - 29 AND status <> 'cancelled';
        """,
        "suggested_answer": "Count and revenue volume punched while POS terminal was disconnected from internet.",
        "compare": "set",
        "business_rationale": "Monitors network reliability and offline sync volume to verify cloud sync integrity.",
    },
    {
        "id": "tough_036_bills_flagged_audit_check",
        "category": "Counter POS & Tender Split",
        "difficulty": "Hard",
        "question": "Bills flagged for audit check (needs_check = true) due to price or inventory discrepancies",
        "expected_sql": """
            SELECT bill_code, sale_date, cashier_name, payment_mode, bill_total_rupees, status
            FROM copilot.counter_bills
            WHERE needs_check = true AND sale_date >= current_date - 30
            ORDER BY sale_date DESC
            LIMIT 10;
        """,
        "suggested_answer": "Audit queue of counter receipts flagged for manual review.",
        "compare": "set",
        "business_rationale": "Catches offline billing anomalies where sold price differed from current server catalog price.",
    },
    {
        "id": "tough_037_morning_vs_evening_basket",
        "category": "Counter POS & Tender Split",
        "difficulty": "Very Hard",
        "question": "Average bill value comparison between morning (before 12 PM) and evening (after 5 PM) today",
        "expected_sql": """
            SELECT CASE WHEN hour < 12 THEN 'Morning (< 12 PM)' ELSE 'Evening (>= 5 PM)' END AS time_band,
                   count(*) AS bills_count, round(avg(bill_total_rupees), 2) AS avg_bill_rupees,
                   round(sum(bill_total_rupees), 2) AS total_revenue_rupees
            FROM copilot.counter_bills
            WHERE sale_date = current_date AND (hour < 12 OR hour >= 17) AND status <> 'cancelled'
            GROUP BY CASE WHEN hour < 12 THEN 'Morning (< 12 PM)' ELSE 'Evening (>= 5 PM)' END;
        """,
        "suggested_answer": "Compares morning quick runs (milk, bread) vs evening monthly grocery shopping basket sizes.",
        "compare": "set",
        "business_rationale": "Guides promotional timing: morning shoppers buy fresh daily items, evening shoppers buy full pantry provisions.",
    },
    {
        "id": "tough_038_busiest_day_of_week",
        "category": "Counter POS & Tender Split",
        "difficulty": "Hard",
        "question": "Busiest shopping day of the week based on total revenue over the last 30 days",
        "expected_sql": """
            SELECT weekday, count(*) AS total_bills, round(sum(bill_total_rupees), 2) AS total_revenue_rupees,
                   round(avg(bill_total_rupees), 2) AS avg_bill_size
            FROM copilot.counter_bills
            WHERE sale_date >= current_date - 29 AND status <> 'cancelled'
            GROUP BY weekday
            ORDER BY total_revenue_rupees DESC;
        """,
        "suggested_answer": "Day-of-week ranking showing weekend surges (Saturday/Sunday) vs weekday baseline.",
        "compare": "set",
        "business_rationale": "Enables the owner to schedule supplier deliveries on slower weekdays (Tuesday/Wednesday).",
    },
    {
        "id": "tough_039_highest_single_bill_month",
        "category": "Counter POS & Tender Split",
        "difficulty": "Hard",
        "question": "Highest single counter bill value this month and the cashier who billed it",
        "expected_sql": """
            SELECT bill_code, sale_date, sold_at, cashier_name, payment_mode, bill_total_rupees
            FROM copilot.counter_bills
            WHERE sale_date >= date_trunc('month', current_date) AND status <> 'cancelled'
            ORDER BY bill_total_rupees DESC
            LIMIT 1;
        """,
        "suggested_answer": "Top single receipt record for the current month.",
        "compare": "set",
        "business_rationale": "Identifies mega-ticket monthly family pantry orders.",
    },
    {
        "id": "tough_040_upi_today_hinglish",
        "category": "Counter POS & Tender Split",
        "difficulty": "Hard",
        "question": "Aaj subah se kitne bills UPI se pay huye aur unka total collection kitna hai?",
        "expected_sql": """
            SELECT count(*) AS upi_bills_count, coalesce(round(sum(bill_total_rupees), 2), 0) AS total_upi_collection_rupees
            FROM copilot.counter_bills
            WHERE sale_date = current_date AND payment_mode = 'upi' AND status <> 'cancelled';
        """,
        "suggested_answer": "Today's instant UPI settlement count and total rupee collection.",
        "compare": "value",
        "business_rationale": "Kirana owner uses this at midday to check how much digital money hit their merchant QR account.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 5: Returns, Cancellations & Voided Receipts (Queries 41-50)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_041_refunds_by_mode_7_days",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Total customer refunds and cancelled bills in the last 7 days by payment refund mode",
        "expected_sql": """
            SELECT given_back_by, count(*) AS return_count, round(sum(amount_given_back_rupees), 2) AS total_refunded_rupees
            FROM copilot.counter_returns
            WHERE return_date >= current_date - 6
            GROUP BY given_back_by
            ORDER BY total_refunded_rupees DESC;
        """,
        "suggested_answer": "Refund totals categorized by tender type returned to shopper (Cash vs UPI).",
        "compare": "set",
        "business_rationale": "Tracks cash leaving drawer on customer returns to ensure drawer balances at closing.",
    },
    {
        "id": "tough_042_staff_returns_processed",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Staff members who processed the most returns or cancelled bills this month",
        "expected_sql": """
            SELECT by_person, count(*) AS returns_handled_count, round(sum(amount_given_back_rupees), 2) AS total_refunded_rupees
            FROM copilot.counter_returns
            WHERE return_date >= date_trunc('month', current_date) AND by_person IS NOT NULL
            GROUP BY by_person
            ORDER BY total_refunded_rupees DESC;
        """,
        "suggested_answer": "Audit of staff processing refunds and voids.",
        "compare": "set",
        "business_rationale": "Prevents cashier collusion or phantom return scams.",
    },
    {
        "id": "tough_043_return_reasons_hinglish",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Pichle 30 din mein kitna maal customer se return aaya aur kya reason bataya gaya?",
        "expected_sql": """
            SELECT coalesce(reason, 'No reason specified') AS return_reason, count(*) AS return_events_count,
                   round(sum(amount_given_back_rupees), 2) AS total_refund_rupees
            FROM copilot.counter_returns
            WHERE return_date >= current_date - 29
            GROUP BY reason
            ORDER BY total_refund_rupees DESC;
        """,
        "suggested_answer": "Customer return breakdown by stated complaint reason (damaged, expired, wrong item).",
        "compare": "set",
        "business_rationale": "Customer satisfaction feedback loop and quality control with distributors.",
    },
    {
        "id": "tough_044_damaged_unsellable_returns",
        "category": "Returns & Voided Receipts",
        "difficulty": "Very Hard",
        "question": "Returned items that were damaged or expired and could NOT be put back on shelf",
        "expected_sql": """
            SELECT return_date, bill_code, by_person, reason, amount_given_back_rupees, put_back_on_shelf
            FROM copilot.counter_returns
            WHERE put_back_on_shelf = false AND return_date >= current_date - 30
            ORDER BY return_date DESC;
        """,
        "suggested_answer": "Inventory shrinkage audit from customer returns that were complete write-offs.",
        "compare": "set",
        "business_rationale": "Determines return claims to be submitted back to FMCG distributors for vendor credit.",
    },
    {
        "id": "tough_045_return_rate_percentage",
        "category": "Returns & Voided Receipts",
        "difficulty": "Very Hard",
        "question": "Return rate: Refunded rupees as a percentage of total counter sales this month",
        "expected_sql": """
            SELECT round(sum(counter_returns_rupees), 2) AS total_refunds_rupees,
                   round(sum(counter_sales_rupees), 2) AS gross_sales_rupees,
                   round((sum(counter_returns_rupees) / nullif(sum(counter_sales_rupees), 0)) * 100, 2) AS return_rate_pct
            FROM copilot.daily_sales
            WHERE sale_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Overall store return percentage metric.",
        "compare": "set",
        "business_rationale": "Retail benchmark: Kirana return rate should stay under 1.5%. Higher rates indicate poor product handling or bad batches.",
    },
    {
        "id": "tough_046_cancelled_bills_today",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Counter bills with status 'cancelled' today and total voided amount",
        "expected_sql": """
            SELECT count(*) AS cancelled_bills_count, coalesce(round(sum(bill_total_rupees), 2), 0) AS total_voided_amount_rupees
            FROM copilot.counter_bills
            WHERE sale_date = current_date AND status = 'cancelled';
        """,
        "suggested_answer": "Today's voided receipts report.",
        "compare": "value",
        "business_rationale": "Checks for register operator errors or abandoned queues during peak rush.",
    },
    {
        "id": "tough_047_most_returned_products",
        "category": "Returns & Voided Receipts",
        "difficulty": "Very Hard",
        "question": "Top 5 most frequently returned products across counter bill lines",
        "expected_sql": """
            SELECT item_name, category, count(*) AS return_instances, round(sum(returned_qty), 1) AS total_returned_qty
            FROM copilot.counter_bill_lines
            WHERE returned_qty > 0 AND sale_date >= current_date - 30
            GROUP BY item_name, category
            ORDER BY total_returned_qty DESC
            LIMIT 5;
        """,
        "suggested_answer": "Identifies problematic products with high customer return frequency.",
        "compare": "set",
        "business_rationale": "Helps owner de-list poor quality brands or investigate packaging defects.",
    },
    {
        "id": "tough_048_cash_vs_upi_refund_split",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Returns processed where refund was paid out in cash vs UPI in the last 14 days",
        "expected_sql": """
            SELECT given_back_by, count(*) AS returns_count, round(sum(amount_given_back_rupees), 2) AS total_refund_rupees
            FROM copilot.counter_returns
            WHERE return_date >= current_date - 13
            GROUP BY given_back_by;
        """,
        "suggested_answer": "Tender breakdown of refunds issued over two weeks.",
        "compare": "set",
        "business_rationale": "Protects against cash drawer drains when refunds should ideally be reversed digitally.",
    },
    {
        "id": "tough_049_cancelled_online_orders_loss",
        "category": "Returns & Voided Receipts",
        "difficulty": "Hard",
        "question": "Total value of cancelled online orders this month",
        "expected_sql": """
            SELECT count(*) AS cancelled_orders_count, coalesce(round(sum(order_total_rupees), 2), 0) AS lost_sales_rupees
            FROM copilot.online_orders
            WHERE status = 'Cancelled' AND order_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Quantifies lost sales revenue due to cancelled e-commerce deliveries.",
        "compare": "value",
        "business_rationale": "Lost online orders indicate fulfillment bottlenecks or stock mismatches.",
    },
    {
        "id": "tough_050_high_quantity_single_returns",
        "category": "Returns & Voided Receipts",
        "difficulty": "Very Hard",
        "question": "Customer returns where returned quantity was 2 or more units in a single transaction",
        "expected_sql": """
            SELECT sale_date, bill_code, item_name, returned_qty, unit_label, cashier_name
            FROM copilot.counter_bill_lines
            WHERE returned_qty >= 2 AND sale_date >= current_date - 30
            ORDER BY returned_qty DESC;
        """,
        "suggested_answer": "High-volume single return incidents requiring manager review.",
        "compare": "set",
        "business_rationale": "Flags potential commercial customer returns or defective cases.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 6: Online Orders, Delivery Fulfillment & Bottlenecks (Queries 51-60)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_051_latest_order",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Operational",
        "question": "give me the latest order",
        "expected_sql": """
            SELECT order_code, placed_at, customer_first_name, pickup_or_delivery, order_total_rupees, status
            FROM copilot.online_orders
            ORDER BY placed_at DESC
            LIMIT 1;
        """,
        "suggested_answer": "The most recently placed online order details: order code, time placed, customer first name, delivery type, total amount, and current fulfillment status.",
        "compare": "set",
        "business_rationale": "Quick operational lookup used by store staff to view the latest incoming online order.",
    },
    {
        "id": "tough_052_ten_orders_decreasing_price",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Operational",
        "question": "give me 10 orders with decreasing price",
        "expected_sql": """
            SELECT order_code, order_date, customer_first_name, pickup_or_delivery, order_total_rupees, status
            FROM copilot.online_orders
            ORDER BY order_total_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Top 10 highest-value online customer orders sorted in descending order of total price.",
        "compare": "set",
        "business_rationale": "Helps the shopkeeper identify top basket-size digital orders and loyal high-spending shoppers.",
    },
    {
        "id": "tough_053_vague_orders",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Vague",
        "question": "orders",
        "expected_sql": """
            SELECT order_code, placed_at, customer_first_name, pickup_or_delivery, order_total_rupees, status
            FROM copilot.online_orders
            ORDER BY placed_at DESC
            LIMIT 10;
        """,
        "suggested_answer": "Recent online store orders with customer names, fulfillment channels, values, and status.",
        "compare": "set",
        "business_rationale": "Handles concise or vague shorthand inquiries from busy merchants checking recent orders.",
    },
    {
        "id": "tough_054_pending_orders",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Operational",
        "question": "pending orders",
        "expected_sql": """
            SELECT order_code, placed_at, customer_first_name, pickup_or_delivery, order_total_rupees, status
            FROM copilot.online_orders
            WHERE status IN ('New', 'Packing', 'Ready', 'On the way')
            ORDER BY placed_at ASC;
        """,
        "suggested_answer": "All open orders currently pending packing, dispatch, or pickup, ordered by oldest placement time.",
        "compare": "set",
        "business_rationale": "Real-time queue check to prioritize dispatch before dispatch SLAs expire.",
    },
    {
        "id": "tough_055_top_items_ordered_online",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Hard",
        "question": "Top 10 most popular products ordered via online storefront this month",
        "expected_sql": """
            SELECT item_name, category, count(*) AS order_appearances, round(sum(qty), 1) AS total_qty_ordered,
                   round(sum(line_total_rupees), 2) AS total_online_revenue_rupees
            FROM copilot.online_order_lines
            WHERE order_date >= date_trunc('month', current_date)
            GROUP BY item_name, category
            ORDER BY total_online_revenue_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "Online customer best-seller list.",
        "compare": "set",
        "business_rationale": "Online app merchandising: ensure these top 10 items are featured on the app banner.",
    },
    {
        "id": "tough_056_late_evening_online_orders",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Very Hard",
        "question": "Online orders placed during late evening (after 8 PM) and their total value",
        "expected_sql": """
            SELECT count(*) AS evening_orders_count, coalesce(round(sum(order_total_rupees), 2), 0) AS evening_revenue_rupees,
                   round(avg(order_total_rupees), 2) AS avg_evening_order_rupees
            FROM copilot.online_orders
            WHERE hour >= 20 AND order_date >= current_date - 14 AND status = 'Done';
        """,
        "suggested_answer": "Late-evening convenience ordering volume.",
        "compare": "set",
        "business_rationale": "Determines whether keeping delivery staff until 10 PM is profitable.",
    },
    {
        "id": "tough_057_fulfillment_efficiency_brackets",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Very Hard",
        "question": "Fulfillment speed brackets: orders completed in under 20 mins vs 20-40 mins vs over 40 mins",
        "expected_sql": """
            SELECT CASE
                     WHEN minutes_to_complete <= 20 THEN 'Fast (<= 20 mins)'
                     WHEN minutes_to_complete <= 40 THEN 'Standard (21-40 mins)'
                     ELSE 'Slow (> 40 mins)'
                   END AS speed_bracket,
                   count(*) AS orders_count,
                   round((count(*) * 100.0 / sum(count(*)) OVER ()), 1) AS pct_of_total
            FROM copilot.online_orders
            WHERE status = 'Done' AND order_date >= current_date - 30 AND minutes_to_complete IS NOT NULL
            GROUP BY CASE
                       WHEN minutes_to_complete <= 20 THEN 'Fast (<= 20 mins)'
                       WHEN minutes_to_complete <= 40 THEN 'Standard (21-40 mins)'
                       ELSE 'Slow (> 40 mins)'
                     END
            ORDER BY orders_count DESC;
        """,
        "suggested_answer": "Speed tier breakdown for online deliveries.",
        "compare": "set",
        "business_rationale": "Operations SLA monitoring to ensure hyper-local speed advantage over quick-commerce dark stores.",
    },
    {
        "id": "tough_058_pay_at_store_completion",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Hard",
        "question": "Aise online orders jinka payment store par hona tha (paid_where = 'at store') aur kitne Done huye",
        "expected_sql": """
            SELECT status, count(*) AS orders_count, round(sum(order_total_rupees), 2) AS total_value_rupees
            FROM copilot.online_orders
            WHERE paid_where = 'at store' AND order_date >= date_trunc('month', current_date)
            GROUP BY status
            ORDER BY orders_count DESC;
        """,
        "suggested_answer": "Tracks pay-at-store reserve orders to check pickup abandonment rates.",
        "compare": "set",
        "business_rationale": "Reserve orders that get abandoned tie up inventory on shelves and need restocking.",
    },
    {
        "id": "tough_059_online_vs_counter_monthly",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Hard",
        "question": "Total online sales revenue this month compared to counter sales revenue",
        "expected_sql": """
            SELECT round(sum(counter_sales_rupees), 2) AS total_counter_sales_rupees,
                   round(sum(online_sales_rupees), 2) AS total_online_sales_rupees,
                   round(sum(total_sales_rupees), 2) AS combined_net_sales_rupees,
                   round((sum(online_sales_rupees) / nullif(sum(total_sales_rupees), 0)) * 100, 2) AS online_share_pct
            FROM copilot.daily_sales
            WHERE sale_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Monthly omnichannel sales mix (Store counter vs E-commerce website).",
        "compare": "set",
        "business_rationale": "Tracks growth of digital channel revenue over time.",
    },
    {
        "id": "tough_060_timed_out_online_orders",
        "category": "Online Orders & Fulfillment",
        "difficulty": "Hard",
        "question": "Orders with status 'Timed out' or 'Cancelled' and their lost revenue impact this month",
        "expected_sql": """
            SELECT status, count(*) AS dropped_orders_count, coalesce(round(sum(order_total_rupees), 2), 0) AS lost_revenue_rupees
            FROM copilot.online_orders
            WHERE status IN ('Timed out', 'Cancelled') AND order_date >= date_trunc('month', current_date)
            GROUP BY status;
        """,
        "suggested_answer": "Lost opportunity revenue from unaccepted or customer-cancelled digital orders.",
        "compare": "set",
        "business_rationale": "Highlights store responsiveness: timed-out orders happen when shop staff don't accept incoming orders within 5 minutes.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 7: Supplier Ledgers, Payables & Procurement (Queries 61-70)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_061_supplier_dues_ranked",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Total outstanding dues to all suppliers ranked by amount owed in rupees",
        "expected_sql": """
            SELECT supplier_name, amount_due_rupees, total_received_rupees, total_paid_rupees, payment_terms_days, last_delivery_date
            FROM copilot.suppliers
            WHERE amount_due_rupees > 0
            ORDER BY amount_due_rupees DESC;
        """,
        "suggested_answer": "Vendor payable ledger showing who the store owes money to.",
        "compare": "set",
        "business_rationale": "Cash outflow management: helps owner prioritize weekly vendor cheque or NEFT payments.",
    },
    {
        "id": "tough_062_supplier_overdue_credit_terms",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Very Hard",
        "question": "Suppliers where the payment is overdue beyond their agreed credit payment terms",
        "expected_sql": """
            SELECT supplier_name, amount_due_rupees, payment_terms_days, last_delivery_date,
                   (current_date - last_delivery_date) AS days_since_delivery
            FROM copilot.suppliers
            WHERE amount_due_rupees > 0 AND (current_date - last_delivery_date) > payment_terms_days
            ORDER BY (current_date - last_delivery_date - payment_terms_days) DESC;
        """,
        "suggested_answer": "Overdue supplier accounts that have crossed credit limit days.",
        "compare": "set",
        "business_rationale": "Prevents distributors from halting deliveries due to overdue unpaid credit lines.",
    },
    {
        "id": "tough_063_supplier_ledger_sharma_traders",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Sharma Traders se kitne rupaye ka maal receive hua aur kitna pay kiya aur balance kitna hai?",
        "expected_sql": """
            SELECT supplier_name, total_received_rupees, total_paid_rupees, amount_due_rupees, payment_terms_days, last_delivery_date
            FROM copilot.suppliers
            WHERE supplier_name ILIKE '%Sharma Traders%';
        """,
        "suggested_answer": "Supplier Khata statement for Sharma Traders.",
        "compare": "set",
        "business_rationale": "Single-vendor reconciliation when resolving payment statements.",
    },
    {
        "id": "tough_064_goods_received_last_7_days",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Goods received in the last 7 days: supplier name, total invoice value, and date",
        "expected_sql": """
            SELECT received_date, supplier_name, count(*) AS items_received_count, round(sum(value_rupees), 2) AS total_inward_value_rupees
            FROM copilot.goods_received
            WHERE received_date >= current_date - 6
            GROUP BY received_date, supplier_name
            ORDER BY received_date DESC;
        """,
        "suggested_answer": "Weekly Goods Received Note (GRN) audit showing inward inventory shipments.",
        "compare": "set",
        "business_rationale": "Verifies physical bills entered into the system against warehouse delivery challans.",
    },
    {
        "id": "tough_065_supplier_item_breadth",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Which supplier delivers the highest number of distinct catalog items to our shop?",
        "expected_sql": """
            SELECT supplier_name, items_supplied_count, total_received_rupees, amount_due_rupees
            FROM copilot.suppliers
            ORDER BY items_supplied_count DESC
            LIMIT 5;
        """,
        "suggested_answer": "Supplier breadth analysis: identifies anchor distributors handling the widest product range.",
        "compare": "set",
        "business_rationale": "Consolidating orders with broad-line distributors reduces delivery coordination overhead.",
    },
    {
        "id": "tough_066_top_3_suppliers_volume",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Top 3 suppliers by total goods value received all-time and current balance due",
        "expected_sql": """
            SELECT supplier_name, total_received_rupees, amount_due_rupees, payment_terms_days
            FROM copilot.suppliers
            ORDER BY total_received_rupees DESC
            LIMIT 3;
        """,
        "suggested_answer": "Top 3 major supplier partners by cumulative purchase volume.",
        "compare": "set",
        "business_rationale": "Identifies key supplier relationships that warrant annual rebate or incentive discussions.",
    },
    {
        "id": "tough_067_edible_oil_recent_grn",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Very Hard",
        "question": "Recent deliveries of edible oils with batch numbers and expiry dates",
        "expected_sql": """
            SELECT received_date, supplier_name, item_name, qty, unit_label, cost_per_unit_rupees, batch_number, expiry_date
            FROM copilot.goods_received
            WHERE (item_name ILIKE '%oil%' OR item_name ILIKE '%tel%') AND received_date >= current_date - 30
            ORDER BY received_date DESC
            LIMIT 5;
        """,
        "suggested_answer": "Inward batch tracking for high-value cooking oils.",
        "compare": "set",
        "business_rationale": "Verifies purchase cost and batch expiry compliance upon receipt from oil mills.",
    },
    {
        "id": "tough_068_dormant_suppliers_with_dues",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Very Hard",
        "question": "Suppliers who have not made any delivery in the last 30 days but still have amount due",
        "expected_sql": """
            SELECT supplier_name, amount_due_rupees, last_delivery_date, (current_date - last_delivery_date) AS days_since_delivery
            FROM copilot.suppliers
            WHERE amount_due_rupees > 0 AND (current_date - last_delivery_date) >= 30
            ORDER BY amount_due_rupees DESC;
        """,
        "suggested_answer": "Dormant vendor ledger balances where deliveries have stopped but money remains unpaid.",
        "compare": "set",
        "business_rationale": "Prevents lingering unpaid liabilities on inactive vendor relationships.",
    },
    {
        "id": "tough_069_monthly_inward_vs_payments",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Total goods received inward value this month across all deliveries",
        "expected_sql": """
            SELECT round(sum(value_rupees), 2) AS total_inward_inventory_rupees, count(*) AS total_items_received_count
            FROM copilot.goods_received
            WHERE received_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Total purchase investment received into store stock this month.",
        "compare": "value",
        "business_rationale": "Tracks procurement spending against monthly revenue targets.",
    },
    {
        "id": "tough_070_average_vendor_credit_terms",
        "category": "Supplier Ledgers & Payables",
        "difficulty": "Hard",
        "question": "Average payment terms days across active vendors in our supplier directory",
        "expected_sql": """
            SELECT round(avg(payment_terms_days), 1) AS avg_credit_terms_days,
                   min(payment_terms_days) AS shortest_terms_days,
                   max(payment_terms_days) AS longest_terms_days
            FROM copilot.suppliers;
        """,
        "suggested_answer": "Credit terms benchmark across suppliers.",
        "compare": "set",
        "business_rationale": "Working capital benchmarking: shorter credit terms require faster inventory turnover.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 8: Cash Register Audit, Discrepancies & Expenses (Queries 71-80)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_071_cash_shortages_month",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Daily cash closing discrepancies: list days with cash shortages (difference_rupees < 0) this month",
        "expected_sql": """
            SELECT business_date, closed_by, expected_cash_rupees, counted_cash_rupees, difference_rupees, note
            FROM copilot.cash_closings
            WHERE business_date >= date_trunc('month', current_date) AND difference_rupees < 0
            ORDER BY difference_rupees ASC;
        """,
        "suggested_answer": "Cash drawer shortage audit identifying days when physically counted cash was less than billing system expectations.",
        "compare": "set",
        "business_rationale": "Internal loss prevention: detects till theft or change-giving errors at POS.",
    },
    {
        "id": "tough_072_net_cash_discrepancy_month",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Net cash discrepancy (total shortage minus excess) across all registers closed this month",
        "expected_sql": """
            SELECT coalesce(round(sum(difference_rupees), 2), 0) AS net_cash_discrepancy_rupees,
                   count(*) AS total_closings_count
            FROM copilot.cash_closings
            WHERE business_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Cumulative net cash register variance for the month.",
        "compare": "value",
        "business_rationale": "Net till reconciliation to determine overall monthly drawer leakage.",
    },
    {
        "id": "tough_073_staff_closing_large_mismatch",
        "category": "Cash Audit & Expenses",
        "difficulty": "Very Hard",
        "question": "Which staff members closed cash shifts that had more than 100 rupees difference?",
        "expected_sql": """
            SELECT closed_by, count(*) AS mismatch_count, round(sum(abs(difference_rupees)), 2) AS total_absolute_error_rupees
            FROM copilot.cash_closings
            WHERE abs(difference_rupees) > 100 AND business_date >= current_date - 60
            GROUP BY closed_by
            ORDER BY total_absolute_error_rupees DESC;
        """,
        "suggested_answer": "Associates repeated till discrepancies with specific closing staff.",
        "compare": "set",
        "business_rationale": "Identifies staff requiring cashier retraining on bill counting and change dispensation.",
    },
    {
        "id": "tough_074_vague_expenses",
        "category": "Cash Audit & Expenses",
        "difficulty": "Vague",
        "question": "expenses",
        "expected_sql": """
            SELECT spent_on, category, amount_rupees, paid_from, note
            FROM copilot.expenses
            ORDER BY spent_on DESC
            LIMIT 10;
        """,
        "suggested_answer": "Recent operational expenses recorded by the store, including rent, utilities, and daily petty cash.",
        "compare": "set",
        "business_rationale": "One-word inquiry for reviewing recent store operational overheads.",
    },
    {
        "id": "tough_075_petty_cash_tea_snacks",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Total petty cash spent directly from the cash drawer on tea and snacks this month",
        "expected_sql": """
            SELECT coalesce(round(sum(amount_rupees), 2), 0) AS tea_snacks_rupees, count(*) AS expense_instances
            FROM copilot.expenses
            WHERE category = 'tea_snacks' AND paid_from = 'cash' AND spent_on >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Petty cash drawer expense tally for refreshments.",
        "compare": "value",
        "business_rationale": "Controls informal daily cash withdrawals by staff for tea/chhai-paani.",
    },
    {
        "id": "tough_076_rent_electricity_hinglish",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Is mahine bijli ka bill aur dukan ka rent kitna bhara gaya?",
        "expected_sql": """
            SELECT category, coalesce(round(sum(amount_rupees), 2), 0) AS amount_paid_rupees
            FROM copilot.expenses
            WHERE category IN ('rent', 'electricity') AND spent_on >= date_trunc('month', current_date)
            GROUP BY category;
        """,
        "suggested_answer": "Fixed utility and occupancy costs for the current month.",
        "compare": "set",
        "business_rationale": "Monitors primary fixed overhead obligations.",
    },
    {
        "id": "tough_077_operating_expense_ratio",
        "category": "Cash Audit & Expenses",
        "difficulty": "Expert",
        "question": "Operational expense ratio: Total expenses this month as a percentage of total net sales",
        "expected_sql": """
            WITH exp AS (
                SELECT coalesce(sum(amount_rupees), 0) AS total_expenses
                FROM copilot.expenses
                WHERE spent_on >= date_trunc('month', current_date)
            ),
            rev AS (
                SELECT coalesce(sum(total_sales_rupees), 0) AS total_revenue
                FROM copilot.daily_sales
                WHERE sale_date >= date_trunc('month', current_date)
            )
            SELECT round(exp.total_expenses, 2) AS total_expenses_rupees,
                   round(rev.total_revenue, 2) AS total_revenue_rupees,
                   round((exp.total_expenses / nullif(rev.total_revenue, 0)) * 100, 2) AS expense_to_sales_pct
            FROM exp, rev;
        """,
        "suggested_answer": "Store Opex ratio comparing total operating expenses directly to net sales revenue.",
        "compare": "set",
        "business_rationale": "High-level financial health KPI; profitable kiranas target opex-to-sales below 6-8%.",
    },
    {
        "id": "tough_078_expenses_by_payment_channel",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Expenses paid via UPI vs paid in cash this month",
        "expected_sql": """
            SELECT paid_from, count(*) AS transactions_count, round(sum(amount_rupees), 2) AS total_rupees
            FROM copilot.expenses
            WHERE spent_on >= date_trunc('month', current_date)
            GROUP BY paid_from
            ORDER BY total_rupees DESC;
        """,
        "suggested_answer": "Expense outflow channel breakdown.",
        "compare": "set",
        "business_rationale": "Reconciles bank statement UPI debits vs drawer cash receipts.",
    },
    {
        "id": "tough_079_cash_closings_with_reasons",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Day cash closings where the note explained a reason for cash mismatch",
        "expected_sql": """
            SELECT business_date, closed_by, difference_rupees, note
            FROM copilot.cash_closings
            WHERE difference_rupees <> 0 AND note IS NOT NULL AND length(trim(note)) > 0
            ORDER BY business_date DESC
            LIMIT 5;
        """,
        "suggested_answer": "Register variance remarks log.",
        "compare": "set",
        "business_rationale": "Qualitative audit trail for cash discrepancy explanations.",
    },
    {
        "id": "tough_080_largest_single_expense",
        "category": "Cash Audit & Expenses",
        "difficulty": "Hard",
        "question": "Highest expense single transaction recorded in the last 60 days",
        "expected_sql": """
            SELECT spent_on, category, amount_rupees, paid_from, note
            FROM copilot.expenses
            WHERE spent_on >= current_date - 59
            ORDER BY amount_rupees DESC
            LIMIT 1;
        """,
        "suggested_answer": "Peak single expense record (typically monthly rent or staff salaries).",
        "compare": "set",
        "business_rationale": "Pinpoints the single largest cash outflow for treasury planning.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 9: Expiry Tracking, Shrinkage & Inventory Ledger (Queries 81-90)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_081_batches_expiring_next_7_days",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Batches expiring in the next 7 days that still have stock on hand",
        "expected_sql": """
            SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
            FROM copilot.expiring_batches
            WHERE days_to_expiry BETWEEN 0 AND 7 AND qty > 0
            ORDER BY days_to_expiry ASC;
        """,
        "suggested_answer": "Critical expiry alert for batches expiring within a week.",
        "compare": "set",
        "business_rationale": "Urgent markdown or clearance needed before stock becomes an unsellable total loss.",
    },
    {
        "id": "tough_082_already_expired_stock",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Expired batches (expiry_date < current_date) with remaining quantity that must be removed",
        "expected_sql": """
            SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
            FROM copilot.expiring_batches
            WHERE days_to_expiry < 0 AND qty > 0
            ORDER BY days_to_expiry ASC;
        """,
        "suggested_answer": "Immediate shelf clearance alert for already expired items.",
        "compare": "set",
        "business_rationale": "Food safety compliance and brand reputation: selling expired items leads to penalties and customer anger.",
    },
    {
        "id": "tough_083_damaged_expired_stock_changes",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Very Hard",
        "question": "Total quantity of stock written off due to 'Damaged' or 'Expired' reasons this month",
        "expected_sql": """
            SELECT reason_label, count(*) AS incidents_count, round(sum(abs(change_qty)), 2) AS total_units_written_off
            FROM copilot.stock_changes
            WHERE reason_label IN ('Damaged', 'Expired') AND change_date >= date_trunc('month', current_date)
            GROUP BY reason_label;
        """,
        "suggested_answer": "Shrinkage write-off audit categorizing spoilage vs physical damage.",
        "compare": "set",
        "business_rationale": "Quantifies physical product wastage for distributor credit claims.",
    },
    {
        "id": "tough_084_stock_count_fix_adjustments",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Inventory audit adjustments: stock changes with reason 'Stock count fix' in the last 30 days",
        "expected_sql": """
            SELECT change_date, item_name, change_qty, unit_label, by_person, note
            FROM copilot.stock_changes
            WHERE reason_label = 'Stock count fix' AND change_date >= current_date - 29
            ORDER BY change_date DESC
            LIMIT 10;
        """,
        "suggested_answer": "Manual inventory adjustment log from cycle counts.",
        "compare": "set",
        "business_rationale": "Audits physical inventory count corrections to uncover unrecorded shrinkage or theft.",
    },
    {
        "id": "tough_085_staff_price_override_activity",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Audit log of staff who performed price changes or stock overrides this month",
        "expected_sql": """
            SELECT activity_date, person, role, what, summary, amount_rupees
            FROM copilot.staff_activity
            WHERE what IN ('Changed price', 'Price override', 'Stock count fix') AND activity_date >= date_trunc('month', current_date)
            ORDER BY happened_at DESC;
        """,
        "suggested_answer": "Privileged staff actions log for price edits and stock changes.",
        "compare": "set",
        "business_rationale": "Ensures store managers or staff do not tamper with pricing or inventory records without audit trails.",
    },
    {
        "id": "tough_086_expiring_batches_high_stock",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Very Hard",
        "question": "Batches expiring within 30 days with more than 10 units in stock (urgent promotion candidate)",
        "expected_sql": """
            SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
            FROM copilot.expiring_batches
            WHERE days_to_expiry BETWEEN 0 AND 30 AND qty > 10
            ORDER BY qty DESC;
        """,
        "suggested_answer": "Highlights high-volume stock batches nearing expiry.",
        "compare": "set",
        "business_rationale": "Candidate for 'Buy 1 Get 1' or 30% discount counter clearance before expiry occurs.",
    },
    {
        "id": "tough_087_milk_stock_movements_today",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Very Hard",
        "question": "Stock movements for milk items today: sales, inward shipments, and returns",
        "expected_sql": """
            SELECT item_name, reason_label, round(sum(change_qty), 1) AS net_qty_change, unit_label
            FROM copilot.stock_changes
            WHERE change_date = current_date AND item_name ILIKE '%milk%'
            GROUP BY item_name, reason_label, unit_label
            ORDER BY item_name, net_qty_change ASC;
        """,
        "suggested_answer": "Daily milk reconciliation tracking morning delivery receipts vs counter sales.",
        "compare": "set",
        "business_rationale": "Ensures daily milk packets delivered by Amul/Mother Dairy match counter billing records.",
    },
    {
        "id": "tough_088_expiry_15_days_hinglish",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Aise kaunse batches hain jo agle 15 din me expire honge aur unme kitna maal bacha hai?",
        "expected_sql": """
            SELECT item_name, batch_number, expiry_date, days_to_expiry, qty, unit_label
            FROM copilot.expiring_batches
            WHERE days_to_expiry BETWEEN 0 AND 15 AND qty > 0
            ORDER BY days_to_expiry ASC;
        """,
        "suggested_answer": "15-day expiry horizon list in natural Hinglish.",
        "compare": "set",
        "business_rationale": "Gives the shopkeeper a two-week window to run clearance promotions.",
    },
    {
        "id": "tough_089_goods_received_short_expiry",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Expert",
        "question": "Goods received where expiry date was less than 60 days from the date of receipt",
        "expected_sql": """
            SELECT received_date, supplier_name, item_name, batch_number, expiry_date,
                   (expiry_date - received_date) AS shelf_life_days_on_delivery, qty, unit_label
            FROM copilot.goods_received
            WHERE expiry_date IS NOT NULL AND (expiry_date - received_date) < 60 AND received_date >= current_date - 60
            ORDER BY shelf_life_days_on_delivery ASC;
        """,
        "suggested_answer": "Identifies vendors who dumped near-expiry stock on the shop during inward deliveries.",
        "compare": "set",
        "business_rationale": "Supplier accountability: prevents distributors from passing their aging warehouse stock onto the kirana store.",
    },
    {
        "id": "tough_090_damaged_repack_reasons",
        "category": "Expiry & Inventory Ledger",
        "difficulty": "Hard",
        "question": "Breakdown of stock movements by reason label over the last 14 days",
        "expected_sql": """
            SELECT reason_label, count(*) AS events_count, round(sum(change_qty), 2) AS total_delta_qty
            FROM copilot.stock_changes
            WHERE change_date >= current_date - 13
            GROUP BY reason_label
            ORDER BY events_count DESC;
        """,
        "suggested_answer": "Complete inventory flow audit showing sales, receipts, damages, and count fixes.",
        "compare": "set",
        "business_rationale": "360-degree inventory balance check confirming overall stock movement sanity.",
    },

    # ══════════════════════════════════════════════════════════════════════════
    # CATEGORY 10: Customer Satisfaction, Issues & Comprehensive P&L (Queries 91-100)
    # ══════════════════════════════════════════════════════════════════════════
    {
        "id": "tough_091_average_customer_rating",
        "category": "Customer Ratings & P&L",
        "difficulty": "Hard",
        "question": "What is our average customer rating for online orders this month and total reviews count?",
        "expected_sql": """
            SELECT round(avg(stars), 2) AS avg_stars, count(*) AS total_reviews_count,
                   count(*) FILTER (WHERE stars = 5) AS five_star_count,
                   count(*) FILTER (WHERE stars <= 2) AS low_star_count
            FROM copilot.ratings
            WHERE rated_date >= date_trunc('month', current_date);
        """,
        "suggested_answer": "Customer sentiment KPI showing average star rating and positive/negative review breakdown.",
        "compare": "set",
        "business_rationale": "High ratings drive repeat online ordering and algorithmic preference in local delivery apps.",
    },
    {
        "id": "tough_092_low_star_reviews_complaints",
        "category": "Customer Ratings & P&L",
        "difficulty": "Hard",
        "question": "Customer reviews with 1 or 2 stars and the feedback tags or comments left by customer",
        "expected_sql": """
            SELECT rated_date, order_code, stars, tags, comment
            FROM copilot.ratings
            WHERE stars <= 2
            ORDER BY rated_date DESC
            LIMIT 5;
        """,
        "suggested_answer": "Critical review log containing customer complaints for immediate recovery outreach.",
        "compare": "set",
        "business_rationale": "Enables proactive customer service call-backs before disappointed customers churn.",
    },
    {
        "id": "tough_093_any_complaints",
        "category": "Customer Ratings & P&L",
        "difficulty": "Operational",
        "question": "any complaints?",
        "expected_sql": """
            SELECT reported_date, order_code, kind, status, resolution
            FROM copilot.customer_issues
            WHERE status = 'open'
            ORDER BY reported_date DESC;
        """,
        "suggested_answer": "All currently unresolved customer complaints, categorized by issue kind.",
        "compare": "set",
        "business_rationale": "Customer service check to ensure no open grievances or pending customer refunds.",
    },
    {
        "id": "tough_094_most_common_complaint_kind",
        "category": "Customer Ratings & P&L",
        "difficulty": "Hard",
        "question": "Most common customer issue kind (missing item, damaged, quality, late delivery) this month",
        "expected_sql": """
            SELECT kind, count(*) AS total_reports,
                   round((count(*) * 100.0 / sum(count(*)) OVER ()), 1) AS percentage_share
            FROM copilot.customer_issues
            WHERE reported_date >= date_trunc('month', current_date)
            GROUP BY kind
            ORDER BY total_reports DESC;
        """,
        "suggested_answer": "Root-cause breakdown of customer complaints.",
        "compare": "set",
        "business_rationale": "If missing items dominate, packers need checklist training; if damaged dominates, delivery bags need reinforcement.",
    },
    {
        "id": "tough_095_repeat_online_customers",
        "category": "Customer Ratings & P&L",
        "difficulty": "Very Hard",
        "question": "Repeat customers: distinct customer first names with more than 2 completed online orders",
        "expected_sql": """
            SELECT customer_first_name, count(*) AS completed_orders_count,
                   round(sum(order_total_rupees), 2) AS total_spent_rupees,
                   round(avg(order_total_rupees), 2) AS avg_order_value_rupees
            FROM copilot.online_orders
            WHERE status = 'Done' AND customer_first_name IS NOT NULL
            GROUP BY customer_first_name
            HAVING count(*) >= 2
            ORDER BY completed_orders_count DESC, total_spent_rupees DESC
            LIMIT 10;
        """,
        "suggested_answer": "VIP customer leaderboard recognizing top repeat online shoppers.",
        "compare": "set",
        "business_rationale": "Repeat customers generate 70% of kirana profitability; owner should offer personalized loyalty perks.",
    },
    {
        "id": "tough_096_issue_resolution_outcomes",
        "category": "Customer Ratings & P&L",
        "difficulty": "Hard",
        "question": "Customer complaints that were successfully resolved and the resolution outcome applied",
        "expected_sql": """
            SELECT coalesce(resolution, 'Pending resolution') AS resolution_method, count(*) AS cases_count
            FROM copilot.customer_issues
            WHERE reported_date >= date_trunc('month', current_date)
            GROUP BY resolution
            ORDER BY cases_count DESC;
        """,
        "suggested_answer": "Resolution methodology audit for resolved customer tickets.",
        "compare": "set",
        "business_rationale": "Evaluates cost of customer appeasement (replacements delivered vs simple apologies).",
    },
    {
        "id": "tough_097_top_product_pairs_basket",
        "category": "Customer Ratings & P&L",
        "difficulty": "Expert",
        "question": "Top 5 product pairs most frequently purchased together on counter bills (market basket analysis)",
        "expected_sql": """
            SELECT a.item_name AS product_a, b.item_name AS product_b, count(*) AS times_bought_together
            FROM copilot.counter_bill_lines a
            JOIN copilot.counter_bill_lines b ON a.bill_code = b.bill_code AND a.item_sku < b.item_sku
            WHERE a.sale_date >= current_date - 14
            GROUP BY a.item_name, b.item_name
            ORDER BY times_bought_together DESC
            LIMIT 5;
        """,
        "suggested_answer": "Market basket cross-sell affinity pairs.",
        "compare": "set",
        "business_rationale": "Cross-selling and shelf placement: placing frequently co-purchased items (e.g. tea and sugar, bread and butter) side-by-side increases ticket size.",
    },
    {
        "id": "tough_098_positive_rating_tags",
        "category": "Customer Ratings & P&L",
        "difficulty": "Hard",
        "question": "Orders where customers left high 5-star ratings with positive comments",
        "expected_sql": """
            SELECT rated_date, order_code, stars, tags, comment
            FROM copilot.ratings
            WHERE stars = 5 AND comment IS NOT NULL AND length(trim(comment)) > 0
            ORDER BY rated_date DESC
            LIMIT 5;
        """,
        "suggested_answer": "Top positive customer testimonials.",
        "compare": "set",
        "business_rationale": "Staff motivation and marketing quotes for store promotion.",
    },
    {
        "id": "tough_099_net_store_profit_month",
        "category": "Customer Ratings & P&L",
        "difficulty": "Expert",
        "question": "Net store profit: Net sales revenue minus cost of goods sold minus total operating expenses this month",
        "expected_sql": """
            WITH sales AS (
                SELECT coalesce(sum(net_rupees), 0) AS total_revenue,
                       coalesce(sum(cost_rupees), 0) AS total_cogs,
                       coalesce(sum(profit_rupees), 0) AS gross_profit
                FROM copilot.counter_bill_lines
                WHERE sale_date >= date_trunc('month', current_date)
            ),
            exp AS (
                SELECT coalesce(sum(amount_rupees), 0) AS total_expenses
                FROM copilot.expenses
                WHERE spent_on >= date_trunc('month', current_date)
            )
            SELECT round(sales.total_revenue, 2) AS net_revenue_rupees,
                   round(sales.total_cogs, 2) AS cogs_rupees,
                   round(sales.gross_profit, 2) AS gross_profit_rupees,
                   round(exp.total_expenses, 2) AS expenses_rupees,
                   round(sales.gross_profit - exp.total_expenses, 2) AS net_profit_rupees,
                   round(((sales.gross_profit - exp.total_expenses) / nullif(sales.total_revenue, 0)) * 100, 2) AS net_profit_margin_pct
            FROM sales, exp;
        """,
        "suggested_answer": "Full Store Profit & Loss (P&L) statement: Net Revenue - Cost of Goods Sold = Gross Profit, Gross Profit - Operating Expenses = Net Take-Home Profit.",
        "compare": "set",
        "business_rationale": "The single most critical question every shop owner cares about: How much net profit did the business actually take home after all costs and expenses?",
    },
    {
        "id": "tough_100_full_business_summary_hinglish",
        "category": "Customer Ratings & P&L",
        "difficulty": "Expert",
        "question": "Dukan ka pichle 30 din ka total business summary: Total Sales, Gross Profit, Total Expenses aur Net Profit",
        "expected_sql": """
            WITH sales AS (
                SELECT coalesce(sum(net_rupees), 0) AS total_revenue,
                       coalesce(sum(profit_rupees), 0) AS gross_profit
                FROM copilot.counter_bill_lines
                WHERE sale_date >= current_date - 29
            ),
            exp AS (
                SELECT coalesce(sum(amount_rupees), 0) AS total_expenses
                FROM copilot.expenses
                WHERE spent_on >= current_date - 29
            )
            SELECT round(sales.total_revenue, 2) AS total_sales_30d,
                   round(sales.gross_profit, 2) AS gross_profit_30d,
                   round(exp.total_expenses, 2) AS total_expenses_30d,
                   round(sales.gross_profit - exp.total_expenses, 2) AS net_take_home_profit_30d,
                   round(((sales.gross_profit - exp.total_expenses) / nullif(sales.total_revenue, 0)) * 100, 2) AS net_profit_margin_pct
            FROM sales, exp;
        """,
        "suggested_answer": "Comprehensive 30-day executive financial summary for the store owner in natural Kirana Hinglish.",
        "compare": "set",
        "business_rationale": "Executive dashboard snapshot providing the complete high-level health of the kirana retail enterprise.",
    },
]


def test_and_validate_queries():
    print(f"Connecting to Postgres at {DB_HOST}:{DB_PORT}/{DB_NAME} as {DB_USER}...")
    conn = psycopg2.connect(
        host=DB_HOST,
        port=DB_PORT,
        dbname=DB_NAME,
        user=DB_USER,
        password=DB_PASS,
    )
    conn.autocommit = True
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)

    cur.execute(f"SET app.tenant_id = '{TENANT_ID}';")
    cur.execute(f"SET app.store_id = '{STORE_ID}';")

    print(f"Validating all {len(CASES)} queries against database views...")
    passed = 0
    errors = []

    for idx, c in enumerate(CASES, 1):
        cid = c["id"]
        sql = c["expected_sql"].strip()
        try:
            cur.execute(sql)
            rows = cur.fetchall()
            passed += 1
            # print(f"  [{idx:03d}/100] OK: {cid} (returned {len(rows)} rows)")
        except Exception as e:
            errors.append((cid, str(e), sql))
            print(f"  [{idx:03d}/100] FAILED: {cid} -> {e}")

    cur.close()
    conn.close()

    if errors:
        print(f"\n❌ Validation failed on {len(errors)} queries!")
        for cid, err, sql in errors:
            print(f"\nID: {cid}\nError: {err}\nSQL:\n{sql}")
        sys.exit(1)

    print(f"\n✅ ALL {passed}/100 QUERIES ARE 100% VALID POSTGRESQL AND EXECUTED SUCCESSFULLY!")


def save_dataset():
    out_json = Path(__file__).resolve().parent.parent / "evals" / "copilot_tough_100_eval.json"
    out_yaml = Path(__file__).resolve().parent.parent / "backend" / "copilot" / "evals" / "golden_tough_100.yaml"

    dataset = {
        "version": "2.0",
        "description": "CartPilot 100 Tough Real-World Kirana Retail Evaluation Suite",
        "total_cases": len(CASES),
        "target_tenant": TENANT_ID,
        "target_store": STORE_ID,
        "categories": list(dict.fromkeys(c["category"] for c in CASES)),
        "cases": CASES,
    }

    out_json.parent.mkdir(parents=True, exist_ok=True)
    with open(out_json, "w", encoding="utf-8") as f:
        json.dump(dataset, f, indent=2, ensure_ascii=False)
    print(f"Saved JSON dataset to {out_json} ({len(CASES)} cases)")

    # Also save YAML for golden test runner compatibility
    yaml_data = {
        "version": "2.0",
        "description": "CartPilot 100 Tough Real-World Kirana Retail Evaluation Suite",
        "cases": [
            {
                "id": c["id"],
                "question": c["question"],
                "category": c["category"],
                "difficulty": c["difficulty"],
                "compare": c.get("compare", "set"),
                "expected_sql": c["expected_sql"].strip(),
                "suggested_answer": c["suggested_answer"].strip(),
                "business_rationale": c["business_rationale"].strip(),
            }
            for c in CASES
        ],
    }

    out_yaml.parent.mkdir(parents=True, exist_ok=True)
    with open(out_yaml, "w", encoding="utf-8") as f:
        yaml.dump(yaml_data, f, default_flow_style=False, sort_keys=False, allow_unicode=True)
    print(f"Saved YAML dataset to {out_yaml} ({len(CASES)} cases)")


if __name__ == "__main__":
    test_and_validate_queries()
    save_dataset()

