-- =============================================================================
-- CartPilot demo seed: "Sharma Super Kirana", Lajpat Nagar II, New Delhi
-- =============================================================================
-- A big, busy Delhi kirana with 60 days of real-looking history, ready to demo.
--
--   * ~265 SKUs across 18 categories (atta, rice, dals, oils, masala, dry fruits,
--     dairy, bakery, biscuits, snacks, drinks, personal care, cleaning, home,
--     baby care, frozen). Loose goods (atta, dal, sugar, rice, oil, spices,
--     dry fruits, paneer) are sold by weight, packed goods by the piece.
--   * 11 distributors with purchase orders, goods receipts, batches with expiry
--     dates and weekly payments (some dues still pending).
--   * ~150 counter bills a day (cash / UPI / card), ~10 online orders a day
--     (pickup, home delivery, reserve), ratings, expenses, day closings.
--   * Every stock change is in the hash-chained stock ledger, so the ledger
--     verifies and the stock numbers add up.
--   * Right now: live orders waiting to be packed, items running low, a few out
--     of stock, some expiring soon, dead stock, draft purchase orders.
--
-- How to run (wipes and recreates ONLY this demo store, safe to re-run):
--   ./ops/seed/seed_kirana_demo.sh            or   ./bootstrap.sh seed
--   psql "postgresql://postgres:...@localhost:5432/cartpilot" -f ops/seed/kirana_demo_seed.sql
--
-- Must run as a superuser (postgres). Run migrations first.
--
-- Logins (password for all staff: Kirana@123)
--   Owner    owner@sharmakirana.in     Rajesh Sharma
--   Manager  manager@sharmakirana.in   Sunita Sharma
--   Staff    raju@sharmakirana.in      Raju Kumar
--   Staff    pooja@sharmakirana.in     Pooja Verma
--   Shoppers +919910000037, +919910000074, ... (OTP 123456 in dev mode)
-- =============================================================================

\set ON_ERROR_STOP on
SET client_min_messages = notice;

DO $$
BEGIN
    IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
        RAISE EXCEPTION 'Run the demo seed as a superuser (for example postgres). Current user: %', current_user;
    END IF;
END $$;

BEGIN;

-- Bypass tenant-context triggers and FK triggers while bulk loading.
SET LOCAL session_replication_role = replica;
SET LOCAL search_path = identity, catalog, inventory, procurement, orders, pos, storeops, market, public;
SET LOCAL TIME ZONE 'Asia/Kolkata';
SET LOCAL synchronous_commit = off;
SELECT setseed(0.2026);

-- -----------------------------------------------------------------------------
-- Small helpers (temporary, dropped at the end of the session)
-- -----------------------------------------------------------------------------
CREATE FUNCTION pg_temp.nid(p_prefix text, p_key text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT p_prefix || '_' || substr(md5('cartpilot-demo:' || p_key), 1, 24) $$;

CREATE FUNCTION pg_temp.jn(p text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT COALESCE(to_json(p)::text, 'null') $$;

-- line total, same rounding as the app: q * p / u, half up
CREATE FUNCTION pg_temp.lt(q bigint, p bigint, u int) RETURNS bigint
LANGUAGE sql IMMUTABLE AS $$ SELECT (q * p * 2 + u) / (2 * u) $$;

CREATE FUNCTION pg_temp.rs(p bigint) RETURNS text
LANGUAGE sql IMMUTABLE AS $$ SELECT 'Rs ' || to_char(round(p / 100.0), 'FM999,999,990') $$;

CREATE FUNCTION pg_temp.wlabel(q int, u text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN q < 1000 THEN q || CASE WHEN u = 'ml' THEN ' ml' ELSE ' g' END
                ELSE rtrim(rtrim(to_char(q / 1000.0, 'FM999990.00'), '0'), '.')
                     || CASE WHEN u = 'ml' THEN ' L' ELSE ' kg' END END
$$;

CREATE FUNCTION pg_temp.vlabel(v text) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE m text[];
BEGIN
    IF v = 'LOOSE' THEN RETURN NULL; END IF;
    m := regexp_match(v, '^([0-9]+)X([0-9]+)(G|KG|ML|L|PC)$');
    IF m IS NOT NULL THEN RETURN m[1] || ' x ' || pg_temp.vlabel(m[2] || m[3]); END IF;
    m := regexp_match(v, '^([0-9]+)(G|KG|ML|L|PC)$');
    RETURN CASE m[2]
        WHEN 'G'  THEN m[1] || ' g'
        WHEN 'KG' THEN m[1] || ' kg'
        WHEN 'ML' THEN CASE WHEN m[1]::int >= 1000 THEN pg_temp.wlabel(m[1]::int, 'ml') ELSE m[1] || ' ml' END
        WHEN 'L'  THEN m[1] || ' L'
        WHEN 'PC' THEN m[1] || CASE WHEN m[1] = '1' THEN ' pc' ELSE ' pcs' END
    END;
END $$;

CREATE FUNCTION pg_temp.vsize(v text) RETURNS int
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE m text[];
BEGIN
    IF v = 'LOOSE' THEN RETURN NULL; END IF;
    m := regexp_match(v, '^([0-9]+)X([0-9]+)(G|KG|ML|L|PC)$');
    IF m IS NOT NULL THEN RETURN m[1]::int * pg_temp.vsize(m[2] || m[3]); END IF;
    m := regexp_match(v, '^([0-9]+)(G|KG|ML|L|PC)$');
    RETURN m[1]::int * CASE WHEN m[2] IN ('KG', 'L') THEN 1000 ELSE 1 END;
END $$;

-- stock movement staging row (hashes are chained later, in time order)
CREATE TEMP TABLE mv_tmp (
    seq bigserial PRIMARY KEY, ts timestamptz NOT NULL, product_id text NOT NULL, qty int NOT NULL,
    type text NOT NULL, batch_id text, ucost bigint, cu int NOT NULL DEFAULT 1,
    ref_type text, ref_id text, reason text, actor_type text, actor_id text, idem text NOT NULL
) ON COMMIT DROP;

CREATE FUNCTION pg_temp.mv(p_ts timestamptz, p_pid text, p_qty int, p_type text, p_batch text, p_ucost bigint,
                           p_cu int, p_ref_type text, p_ref_id text, p_reason text, p_actor_type text,
                           p_actor_id text, p_idem text) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO mv_tmp (ts, product_id, qty, type, batch_id, ucost, cu, ref_type, ref_id, reason, actor_type, actor_id, idem)
    VALUES (p_ts, p_pid, p_qty, p_type, p_batch, p_ucost, p_cu, p_ref_type, p_ref_id, p_reason, p_actor_type, p_actor_id, p_idem)
$$;

CREATE FUNCTION pg_temp.act(p_ts timestamptz, p_user text, p_action text, p_entity_type text, p_entity_id text,
                            p_summary text, p_amount bigint, p_details jsonb DEFAULT NULL) RETURNS void
LANGUAGE sql AS $$
    INSERT INTO storeops.store_activity (id, tenant_id, store_id, actor_user_id, actor_name, actor_role, action,
                                         entity_type, entity_id, summary, amount_paise, details, created_at)
    SELECT 'act_' || replace(gen_random_uuid()::text, '-', ''), 'ten_demo_sharma', 'sto_demo_sharma', u.id, u.name,
           CASE u.id WHEN 'usr_demo_owner' THEN 'owner' WHEN 'usr_demo_manager' THEN 'manager' ELSE 'staff' END,
           p_action, p_entity_type, p_entity_id, p_summary, p_amount, p_details, p_ts
    FROM identity.users u WHERE u.id = p_user
$$;

-- -----------------------------------------------------------------------------
-- 0. Remove any previous copy of this demo store (only demo rows are touched)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_t text := 'ten_demo_sharma';
    v_s text := 'sto_demo_sharma';
    r record;
BEGIN
    FOR r IN
        SELECT c.table_schema, c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
        WHERE c.column_name = 'tenant_id' AND tb.table_type = 'BASE TABLE'
          AND c.table_schema IN ('identity', 'catalog', 'inventory', 'procurement', 'orders', 'pos',
                                 'storeops', 'market', 'copilot', 'platform')
          AND NOT (c.table_schema = 'identity' AND c.table_name = 'tenants')
    LOOP
        EXECUTE format('DELETE FROM %I.%I WHERE tenant_id = $1', r.table_schema, r.table_name) USING v_t;
    END LOOP;

    FOR r IN
        SELECT c.table_schema, c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
        WHERE c.column_name = 'store_id' AND tb.table_type = 'BASE TABLE'
          AND c.table_schema IN ('identity', 'catalog', 'inventory', 'procurement', 'orders', 'pos',
                                 'storeops', 'market', 'copilot', 'platform')
          AND NOT EXISTS (SELECT 1 FROM information_schema.columns c2
                          WHERE c2.table_schema = c.table_schema AND c2.table_name = c.table_name
                            AND c2.column_name = 'tenant_id')
    LOOP
        EXECUTE format('DELETE FROM %I.%I WHERE store_id = $1', r.table_schema, r.table_name) USING v_s;
    END LOOP;

    DELETE FROM catalog.products WHERE id LIKE 'prd_demo_%' OR created_by_tenant_id = v_t;
    DELETE FROM identity.customer_addresses WHERE customer_id LIKE 'cst_demo_%';
    DELETE FROM identity.customers WHERE id LIKE 'cst_demo_%';
    DELETE FROM identity.users WHERE id LIKE 'usr_demo_%';
    DELETE FROM identity.tenants WHERE id = v_t;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Tenant, store, staff logins
-- -----------------------------------------------------------------------------
INSERT INTO tenants (id, name, legal_name, gstin, status, created_at, updated_at)
VALUES ('ten_demo_sharma', 'Sharma Super Kirana', 'Sharma Super Kirana (Prop. Rajesh Sharma)',
        '07ABCPS4821K1Z6', 'active', now() - interval '400 days', now());

INSERT INTO stores (id, tenant_id, slug, name, phone, address_line, city, state, pincode, lat, lng, timezone,
                    opening_hours, fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise,
                    status, settings, created_at, updated_at)
VALUES ('sto_demo_sharma', 'ten_demo_sharma', 'sharma-super-kirana', 'Sharma Super Kirana', '+911146012345',
        'Shop 14, Central Market, Lajpat Nagar II', 'New Delhi', 'Delhi', '110024', 28.5677, 77.2433, 'Asia/Kolkata',
        '{"mon":[["07:00","22:30"]],"tue":[["07:00","22:30"]],"wed":[["07:00","22:30"]],"thu":[["07:00","22:30"]],
          "fri":[["07:00","22:30"]],"sat":[["07:00","22:30"]],"sun":[["07:30","22:30"]]}'::jsonb,
        '["pickup","delivery","reserve"]'::jsonb, 3.0, 2000, 19900, 'live',
        '{"few_left_threshold": 5, "auto_list_on_import": true, "payment_ttl_minutes": 15,
          "reserve_hold_minutes": 120, "default_online_buffer": 1, "hide_out_of_stock_online": false,
          "allow_restricted_categories": false, "default_loose_buffer_g": 1000, "few_left_loose_g": 5000,
          "ask_ai_enabled": true, "upi_vpa": "sharmakirana@okhdfcbank", "max_staff_discount_paise": 5000,
          "free_delivery_above_paise": 49900}'::jsonb,
        now() - interval '400 days', now());

INSERT INTO users (id, email, phone, password_hash, name, is_platform_admin, created_at, updated_at) VALUES
  ('usr_demo_owner',   'owner@sharmakirana.in',   '+919810012345', crypt('Kirana@123', gen_salt('bf', 10)), 'Rajesh Sharma', false, now() - interval '400 days', now()),
  ('usr_demo_manager', 'manager@sharmakirana.in', '+919810012346', crypt('Kirana@123', gen_salt('bf', 10)), 'Sunita Sharma', false, now() - interval '400 days', now()),
  ('usr_demo_raju',    'raju@sharmakirana.in',    '+919810012347', crypt('Kirana@123', gen_salt('bf', 10)), 'Raju Kumar',    false, now() - interval '300 days', now()),
  ('usr_demo_pooja',   'pooja@sharmakirana.in',   '+919810012348', crypt('Kirana@123', gen_salt('bf', 10)), 'Pooja Verma',   false, now() - interval '200 days', now());

INSERT INTO memberships (id, user_id, tenant_id, store_id, role, created_at, updated_at) VALUES
  ('mem_demo_owner',   'usr_demo_owner',   'ten_demo_sharma', NULL,              'owner',   now() - interval '400 days', now()),
  ('mem_demo_manager', 'usr_demo_manager', 'ten_demo_sharma', 'sto_demo_sharma', 'manager', now() - interval '400 days', now()),
  ('mem_demo_raju',    'usr_demo_raju',    'ten_demo_sharma', 'sto_demo_sharma', 'staff',   now() - interval '300 days', now()),
  ('mem_demo_pooja',   'usr_demo_pooja',   'ten_demo_sharma', 'sto_demo_sharma', 'staff',   now() - interval '200 days', now());

-- -----------------------------------------------------------------------------
-- 2. Categories (shared catalog) with SKU codes
-- -----------------------------------------------------------------------------
INSERT INTO categories (id, name, restricted, default_online_buffer, few_left_threshold, sku_code) VALUES
  ('cat_atta_flour',   'Atta, Flours & Sooji',             false, 1, 5, 'FLO'),
  ('cat_rice',         'Rice & Poha',                      false, 1, 5, 'RIC'),
  ('cat_dals',         'Dals & Pulses',                    false, 1, 5, 'DAL'),
  ('cat_oils_ghee',    'Oils & Ghee',                      false, 1, 5, 'OIL'),
  ('cat_spices',       'Masala & Spices',                  false, 1, 5, 'SPI'),
  ('cat_dry_fruits',   'Dry Fruits & Nuts',                false, 1, 3, 'DRY'),
  ('cat_instant',      'Noodles, Breakfast & Ready to Eat',false, 1, 5, 'INS'),
  ('cat_bakery',       'Bread & Bakery',                   false, 2, 5, 'BAK'),
  ('cat_biscuits',     'Biscuits & Cookies',               false, 2, 8, 'BIS'),
  ('cat_frozen',       'Frozen & Ice Cream',               false, 1, 3, 'FRZ'),
  ('cat_home_kitchen', 'Home, Kitchen & Pooja',            false, 1, 3, 'HOM')
ON CONFLICT (id) DO UPDATE SET sku_code = COALESCE(categories.sku_code, EXCLUDED.sku_code);

UPDATE categories c SET sku_code = v.code
FROM (VALUES ('cat_grocery', 'GRO'), ('cat_dairy', 'DAI'), ('cat_beverages', 'BEV'), ('cat_snacks', 'SNK'),
             ('cat_personal_care', 'PER'), ('cat_household', 'CLN'), ('cat_baby_care', 'BAB')) v(id, code)
WHERE c.id = v.id AND c.sku_code IS NULL;

CREATE TEMP TABLE seed_cat_map (code text PRIMARY KEY, cat_id text NOT NULL) ON COMMIT DROP;
INSERT INTO seed_cat_map VALUES
  ('FLO','cat_atta_flour'), ('RIC','cat_rice'), ('DAL','cat_dals'), ('GRO','cat_grocery'), ('OIL','cat_oils_ghee'),
  ('SPI','cat_spices'), ('DRY','cat_dry_fruits'), ('INS','cat_instant'), ('BAK','cat_bakery'), ('BIS','cat_biscuits'),
  ('SNK','cat_snacks'), ('DAI','cat_dairy'), ('BEV','cat_beverages'), ('PER','cat_personal_care'),
  ('CLN','cat_household'), ('HOM','cat_home_kitchen'), ('BAB','cat_baby_care'), ('FRZ','cat_frozen');

-- -----------------------------------------------------------------------------
-- 3. Distributors
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE seed_suppliers (
    no int PRIMARY KEY, name text, contact text, phone text, gstin text, address text,
    terms int, lead_days int, deliver_at interval
) ON COMMIT DROP;

INSERT INTO seed_suppliers VALUES
 (1,  'Shree Balaji Traders',              'Mahesh Agarwal',  '+919811234501', '07AAKFS2231L1Z4', '2241, Naya Bazar, Delhi 110006',               15, 1, '10:15'),
 (2,  'Gupta Oil & Ghee Agency',           'Anil Gupta',      '+919811234502', '07AAJPG5512M1Z9', '45, Lahori Gate, Delhi 110006',                15, 2, '11:30'),
 (3,  'Dilli Dairy Distributors',          'Harpreet Singh',  '+919811234503', '07AABFD7781C1Z2', 'B-12, Okhla Phase II, New Delhi 110020',        3, 1, '06:20'),
 (4,  'Arora Distributors (HUL)',          'Vikas Arora',     '+919811234504', '07AACFA1190H1Z7', '16, Kalkaji Industrial Area, New Delhi 110019', 21, 2, '12:00'),
 (5,  'Sai Beverages & Snacks Agency',     'Sanjay Yadav',    '+919811234505', '07AAGFS3345B1Z1', 'C-44, Badarpur, New Delhi 110044',              14, 2, '13:00'),
 (6,  'Jain Biscuit & Confectionery Depot','Sunil Jain',      '+919811234506', '07AAEFJ8823D1Z5', '12, Chandni Chowk, Delhi 110006',               21, 2, '12:45'),
 (7,  'Kapoor FMCG Distributors',          'Rohit Kapoor',    '+919811234507', '07AABFK4471N1Z8', 'A-9, Mohan Cooperative Estate, New Delhi 110044',21, 2, '11:00'),
 (8,  'Khari Baoli Masala & Dry Fruit Co.','Imran Qureshi',   '+919811234508', '07AAHFK6620E1Z3', '5711, Khari Baoli, Delhi 110006',               15, 2, '15:00'),
 (9,  'Modern Bakery Supplies',            'Deepak Chauhan',  '+919811234509', '07AADFM2290P1Z6', '88, Garhi, East of Kailash, New Delhi 110065',   3, 1, '06:45'),
 (10, 'Ganesh Home Needs Wholesale',       'Ganesh Bansal',   '+919811234510', '07AAFFG9934Q1Z0', '19, Sadar Bazar, Delhi 110006',                 30, 2, '14:00'),
 (11, 'Bharat Personal & Baby Care Agency','Amit Malhotra',   '+919811234511', '07AAIFB5568R1Z2', '7, Jangpura Extension, New Delhi 110014',       21, 2, '12:30');

INSERT INTO procurement.suppliers (id, tenant_id, name, contact_person, phone, email, gstin, address,
                                   payment_terms_days, active, created_at, updated_at)
SELECT 'sup_demo_' || lpad(no::text, 2, '0'), 'ten_demo_sharma', name, contact, phone,
       lower(regexp_replace(split_part(name, ' ', 1), '[^A-Za-z]', '', 'g')) || '.orders@example.in',
       gstin, address, terms, true, now() - interval '380 days', now()
FROM seed_suppliers;

-- -----------------------------------------------------------------------------
-- 4. Product master
--    fam, variant, name, brand, unit(pc/g/ml), MRP, selling price, cost, GST %,
--    daily demand (pieces, or kg / L for loose), shelf life days, supplier,
--    scenario (low / out / exp / dead), old price (price changed 25 days ago)
--    Loose prices and costs are per kg (or per L).
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE seed_items (
    fam text, variant text, name text, brand text, unit text, mrp numeric, price numeric, cost numeric,
    gst int, demand numeric, shelf int, sup int, scen text, old_price numeric
) ON COMMIT DROP;

INSERT INTO seed_items VALUES
-- Atta, flours & sooji
('FLO-001','5KG','Aashirvaad Shudh Chakki Atta','Aashirvaad','pc',285,272,246,5,14,120,7,NULL,NULL),
('FLO-001','10KG','Aashirvaad Shudh Chakki Atta','Aashirvaad','pc',545,525,478,5,6,120,7,NULL,NULL),
('FLO-001','1KG','Aashirvaad Shudh Chakki Atta','Aashirvaad','pc',62,60,53,5,5,120,7,NULL,NULL),
('FLO-002','5KG','Pillsbury Chakki Fresh Atta','Pillsbury','pc',270,258,233,5,4,120,7,NULL,NULL),
('FLO-003','5KG','Fortune Chakki Fresh Atta','Fortune','pc',265,250,226,5,3,120,2,NULL,NULL),
('FLO-004','LOOSE','Chakki Atta','','g',NULL,38,31,0,25,30,1,NULL,NULL),
('FLO-005','500G','Rajdhani Besan','Rajdhani','pc',75,72,62,5,4,180,1,NULL,NULL),
('FLO-005','1KG','Rajdhani Besan','Rajdhani','pc',140,134,118,5,2,180,1,NULL,NULL),
('FLO-006','LOOSE','Besan','','g',NULL,95,79,0,3,90,1,NULL,NULL),
('FLO-007','LOOSE','Maida','','g',NULL,42,34,0,3,90,1,NULL,NULL),
('FLO-008','LOOSE','Sooji (Rava)','','g',NULL,48,39,0,3,90,1,NULL,NULL),
('FLO-009','5KG','Aashirvaad Multigrain Atta','Aashirvaad','pc',360,345,312,5,1.5,120,7,NULL,NULL),
('FLO-010','500G','Fortune Rava Sooji','Fortune','pc',38,36,30.5,5,2,180,2,NULL,NULL),
('FLO-011','100G','Weikfield Corn Flour','Weikfield','pc',25,25,19.5,18,1,365,7,NULL,NULL),
-- Rice & poha
('RIC-001','1KG','India Gate Basmati Rice Classic','India Gate','pc',230,215,189,5,3,540,1,NULL,NULL),
('RIC-001','5KG','India Gate Basmati Rice Classic','India Gate','pc',1050,989,880,5,1.2,540,1,NULL,NULL),
('RIC-002','5KG','Daawat Rozana Super Basmati Rice','Daawat','pc',520,489,438,5,2,540,1,NULL,NULL),
('RIC-002','1KG','Daawat Rozana Super Basmati Rice','Daawat','pc',115,110,96,5,2,540,1,NULL,NULL),
('RIC-003','LOOSE','Basmati Rice','','g',NULL,110,89,0,8,365,1,NULL,NULL),
('RIC-004','LOOSE','Sona Masoori Rice','','g',NULL,62,50,0,10,365,1,NULL,NULL),
('RIC-005','LOOSE','Parmal Rice','','g',NULL,48,39,0,12,365,1,NULL,NULL),
('RIC-006','LOOSE','Poha (Thick)','','g',NULL,60,48,0,3,120,1,NULL,NULL),
('RIC-007','1KG','Kohinoor Biryani Basmati Rice','Kohinoor','pc',245,229,201,5,0.6,540,1,NULL,NULL),
-- Dals & pulses
('DAL-001','LOOSE','Toor Dal','','g',NULL,165,138,0,12,180,1,'low',NULL),
('DAL-001','1KG','Toor Dal','Sharma Select','pc',175,172,146,0,4,180,1,NULL,NULL),
('DAL-001','500G','Toor Dal','Sharma Select','pc',90,88,74,0,3,180,1,NULL,NULL),
('DAL-002','LOOSE','Moong Dal','','g',NULL,135,112,0,6,180,1,NULL,NULL),
('DAL-003','LOOSE','Chana Dal','','g',NULL,98,80,0,7,180,1,NULL,NULL),
('DAL-004','LOOSE','Urad Dal Dhuli','','g',NULL,140,116,0,4,180,1,NULL,NULL),
('DAL-005','LOOSE','Masoor Dal','','g',NULL,105,86,0,5,180,1,NULL,NULL),
('DAL-006','LOOSE','Rajma Chitra','','g',NULL,160,132,0,3,240,1,NULL,NULL),
('DAL-007','LOOSE','Kabuli Chana','','g',NULL,150,124,0,3,240,1,NULL,NULL),
('DAL-008','LOOSE','Kala Chana','','g',NULL,95,78,0,2.5,240,1,NULL,NULL),
('DAL-009','LOOSE','Moong Sabut','','g',NULL,130,108,0,1.5,240,1,NULL,NULL),
('DAL-010','1KG','Tata Sampann Unpolished Toor Dal','Tata Sampann','pc',215,199,176,5,1.5,240,7,NULL,NULL),
('DAL-011','LOOSE','Urad Sabut','','g',NULL,135,112,0,1,240,1,NULL,NULL),
('DAL-012','LOOSE','Lobia','','g',NULL,120,98,0,0.6,240,1,NULL,NULL),
-- Grocery & staples
('GRO-001','LOOSE','Sugar','','g',NULL,46,41,5,25,365,1,NULL,NULL),
('GRO-001','1KG','Sugar','Sharma Select','pc',50,48,43,5,6,365,1,NULL,NULL),
('GRO-001','5KG','Sugar','Sharma Select','pc',235,228,207,5,2,365,1,NULL,NULL),
('GRO-002','1KG','Tata Salt','Tata','pc',30,30,25.5,0,10,720,7,NULL,NULL),
('GRO-003','1KG','Tata Salt Lite','Tata','pc',48,46,39,0,1,720,7,NULL,NULL),
('GRO-004','LOOSE','Jaggery (Gud)','','g',NULL,70,56,0,3,180,1,NULL,NULL),
('GRO-005','1KG','Tata Sampann Rock Salt (Sendha Namak)','Tata Sampann','pc',85,82,70,0,0.8,720,7,NULL,NULL),
('GRO-006','500G','Dabur Honey','Dabur','pc',245,235,201,5,0.8,540,11,NULL,NULL),
('GRO-007','500G','Kissan Mixed Fruit Jam','Kissan','pc',210,199,172,12,0.8,365,4,NULL,NULL),
('GRO-008','950G','Kissan Fresh Tomato Ketchup','Kissan','pc',155,148,126,12,1.2,365,4,NULL,NULL),
('GRO-009','500G','Maggi Hot & Sweet Tomato Chilli Sauce','Maggi','pc',135,128,110,12,0.8,365,7,NULL,NULL),
('GRO-010','6PC','Farm Fresh Eggs','Sharma Select','pc',54,54,45,0,4,14,3,NULL,NULL),
('GRO-010','30PC','Farm Fresh Eggs','Sharma Select','pc',240,235,205,0,1.5,14,3,NULL,NULL),
('GRO-011','200G','Lijjat Urad Papad','Lijjat','pc',75,72,60,0,1.2,180,7,NULL,NULL),
('GRO-012','500G','Mother''s Recipe Mango Pickle','Mother''s Recipe','pc',185,175,148,12,0.6,365,7,NULL,NULL),
('GRO-013','LOOSE','Sabudana','','g',NULL,110,90,0,0.8,240,1,NULL,NULL),
('GRO-014','LOOSE','Peanuts (Moongphali)','','g',NULL,150,124,0,1.5,120,1,NULL,NULL),
('GRO-015','LOOSE','Imli (Tamarind)','','g',NULL,180,145,0,0.4,180,1,NULL,NULL),
-- Oils & ghee
('OIL-001','1L','Fortune Kachi Ghani Mustard Oil','Fortune','pc',195,185,168,5,8,270,2,NULL,192),
('OIL-001','5L','Fortune Kachi Ghani Mustard Oil','Fortune','pc',925,879,810,5,1.5,270,2,NULL,899),
('OIL-002','1L','Fortune Sunlite Refined Sunflower Oil','Fortune','pc',170,160,145,5,6,270,2,'low',NULL),
('OIL-002','5L','Fortune Sunlite Refined Sunflower Oil','Fortune','pc',820,780,715,5,1,270,2,NULL,NULL),
('OIL-003','1L','Saffola Gold Refined Oil','Saffola','pc',225,210,188,5,2,270,2,NULL,NULL),
('OIL-003','5L','Saffola Gold Refined Oil','Saffola','pc',1080,1015,925,5,0.5,270,2,NULL,NULL),
('OIL-004','1L','Dhara Kachi Ghani Mustard Oil','Dhara','pc',190,180,163,5,3,270,2,NULL,NULL),
('OIL-005','LOOSE','Kachi Ghani Mustard Oil','','ml',NULL,170,148,5,6,180,2,NULL,NULL),
('OIL-006','1L','Amul Pure Ghee','Amul','pc',650,630,585,12,1.5,270,3,NULL,NULL),
('OIL-006','500ML','Amul Pure Ghee','Amul','pc',330,320,296,12,1.2,270,3,NULL,NULL),
('OIL-007','1L','Patanjali Cow Ghee','Patanjali','pc',675,650,598,12,0.6,270,2,NULL,NULL),
('OIL-008','1L','Fortune Soyabean Oil','Fortune','pc',155,148,134,5,2,270,2,NULL,NULL),
('OIL-009','500ML','Figaro Extra Virgin Olive Oil','Figaro','pc',699,650,560,5,0,540,2,'dead',NULL),
('OIL-010','1L','Dalda Vanaspati','Dalda','pc',175,168,152,5,0.8,270,2,NULL,NULL),
-- Masala & spices
('SPI-001','100G','MDH Deggi Mirch','MDH','pc',98,95,80,5,2,365,8,NULL,NULL),
('SPI-002','100G','Everest Garam Masala','Everest','pc',92,88,74,5,2,365,8,NULL,NULL),
('SPI-003','200G','Catch Turmeric (Haldi) Powder','Catch','pc',82,78,66,5,2,365,8,NULL,NULL),
('SPI-004','LOOSE','Haldi Powder','','g',NULL,280,220,5,0.8,240,8,NULL,NULL),
('SPI-005','LOOSE','Lal Mirch Powder','','g',NULL,320,255,5,0.8,240,8,NULL,NULL),
('SPI-006','LOOSE','Dhaniya Powder','','g',NULL,240,190,5,0.7,240,8,NULL,NULL),
('SPI-007','LOOSE','Jeera (Cumin Seeds)','','g',NULL,520,430,5,1,240,8,NULL,NULL),
('SPI-008','100G','MDH Chana Masala','MDH','pc',85,82,69,5,1.5,365,8,NULL,NULL),
('SPI-009','100G','Everest Kitchen King Masala','Everest','pc',88,85,71,5,1.5,365,8,NULL,NULL),
('SPI-010','25G','MDH Kasoori Methi','MDH','pc',42,40,33,5,0.8,365,8,NULL,NULL),
('SPI-011','100G','Everest Pav Bhaji Masala','Everest','pc',80,77,64,5,1,365,8,NULL,NULL),
('SPI-012','LOOSE','Rai (Mustard Seeds)','','g',NULL,140,110,5,0.4,240,8,NULL,NULL),
('SPI-013','LOOSE','Ajwain','','g',NULL,300,240,5,0.2,240,8,NULL,NULL),
('SPI-014','LOOSE','Kali Mirch (Black Pepper)','','g',NULL,900,760,5,0.15,240,8,NULL,NULL),
('SPI-015','100G','Catch Black Salt (Kala Namak)','Catch','pc',30,30,24,5,1,365,8,NULL,NULL),
('SPI-016','LOOSE','Elaichi (Green Cardamom)','','g',NULL,3200,2750,5,0.05,240,8,NULL,NULL),
('SPI-017','100G','Everest Sambhar Masala','Everest','pc',78,75,62,5,0.6,365,8,NULL,NULL),
('SPI-018','50G','Everest Compounded Hing','Everest','pc',115,110,92,5,0.5,365,8,NULL,NULL),
-- Dry fruits & nuts
('DRY-001','LOOSE','California Almonds (Badam)','','g',NULL,900,760,5,0.6,240,8,NULL,NULL),
('DRY-002','LOOSE','Cashew W320 (Kaju)','','g',NULL,1100,940,5,0.5,240,8,NULL,NULL),
('DRY-003','LOOSE','Kishmish (Raisins)','','g',NULL,380,310,5,0.4,240,8,NULL,NULL),
('DRY-004','200G','Happilo California Almonds','Happilo','pc',299,279,235,5,0.6,270,8,NULL,NULL),
('DRY-005','100G','Farmley Roasted Makhana','Farmley','pc',199,185,150,5,0.5,180,8,NULL,NULL),
('DRY-006','LOOSE','Walnut Kernels (Akhrot)','','g',NULL,1300,1100,5,0.1,180,8,NULL,NULL),
('DRY-007','500G','Lion Seedless Dates','Lion','pc',180,170,142,12,0.4,270,8,NULL,NULL),
('DRY-008','200G','Happilo Roasted Pistachios','Happilo','pc',340,320,270,5,0.2,270,8,NULL,NULL),
-- Noodles, breakfast & ready to eat
('INS-001','70G','Maggi 2-Minute Masala Noodles','Maggi','pc',14,14,12.2,12,30,270,7,NULL,NULL),
('INS-001','4X70G','Maggi 2-Minute Masala Noodles','Maggi','pc',56,56,48.5,12,6,270,7,'low',NULL),
('INS-001','12X70G','Maggi 2-Minute Masala Noodles','Maggi','pc',168,165,144,12,1.5,270,7,NULL,NULL),
('INS-002','4X70G','Sunfeast Yippee Magic Masala Noodles','Sunfeast','pc',60,58,50,12,2,270,7,NULL,NULL),
('INS-003','53G','Knorr Classic Tomato Soup','Knorr','pc',65,65,54,12,1,365,4,NULL,NULL),
('INS-004','500G','MTR Rava Idli Mix','MTR','pc',165,158,134,12,0.5,240,7,NULL,NULL),
('INS-005','475G','Kellogg''s Corn Flakes','Kellogg''s','pc',199,189,160,18,1,270,7,NULL,NULL),
('INS-006','40G','Saffola Masala Oats','Saffola','pc',15,15,12.5,18,2.5,270,7,'out',NULL),
('INS-007','1KG','Quaker Oats','Quaker','pc',205,195,166,18,0.8,270,7,NULL,NULL),
('INS-008','60G','Ching''s Secret Schezwan Instant Noodles','Ching''s Secret','pc',25,25,20.5,12,2,270,7,NULL,NULL),
('INS-009','300G','MTR Ready to Eat Dal Makhani','MTR','pc',145,140,118,12,0.4,365,7,'exp',NULL),
('INS-010','250G','Ching''s Secret Schezwan Chutney','Ching''s Secret','pc',105,100,84,12,0.6,365,7,NULL,NULL),
('INS-011','375G','Kellogg''s Chocos','Kellogg''s','pc',240,229,195,18,1,270,7,'out',NULL),
-- Bread & bakery
('BAK-001','400G','Harvest Gold White Sandwich Bread','Harvest Gold','pc',45,45,38,0,14,4,9,NULL,NULL),
('BAK-002','400G','Britannia Brown Bread','Britannia','pc',55,55,46,0,4,4,9,NULL,NULL),
('BAK-003','6PC','Modern Pav','Modern','pc',35,35,28,0,6,3,9,NULL,NULL),
('BAK-004','60G','Britannia Gobbles Fruit Cake','Britannia','pc',20,20,16,18,4,60,9,'exp',NULL),
('BAK-005','400G','English Oven Multigrain Bread','English Oven','pc',60,60,50,0,1.5,5,9,NULL,NULL),
('BAK-006','300G','Britannia Toastea Premium Rusk','Britannia','pc',55,53,45,18,3,120,9,NULL,NULL),
('BAK-007','4PC','Modern Sweet Bun','Modern','pc',40,40,32,0,2,3,9,NULL,NULL),
-- Biscuits & cookies
('BIS-001','100G','Parle-G Original Gluco Biscuits','Parle','pc',10,10,8.6,18,25,180,6,'low',NULL),
('BIS-001','800G','Parle-G Original Gluco Biscuits','Parle','pc',100,100,88,18,2,180,6,NULL,NULL),
('BIS-002','200G','Britannia Good Day Cashew Cookies','Britannia','pc',40,40,34,18,5,180,6,NULL,NULL),
('BIS-003','250G','Britannia Marie Gold','Britannia','pc',40,40,34,18,5,180,6,NULL,NULL),
('BIS-004','75G','Sunfeast Dark Fantasy Choco Fills','Sunfeast','pc',40,40,34,18,3,180,7,NULL,NULL),
('BIS-005','120G','Cadbury Oreo Vanilla Creme','Cadbury','pc',35,35,29.5,18,4,180,6,NULL,NULL),
('BIS-006','100G','Parle Hide & Seek Chocolate Chip','Parle','pc',35,35,29.5,18,3,180,6,NULL,NULL),
('BIS-007','150G','Britannia Bourbon','Britannia','pc',35,35,29.5,18,3,180,6,NULL,NULL),
('BIS-008','200G','Parle Monaco Classic','Parle','pc',40,40,34,18,2,180,6,NULL,NULL),
('BIS-009','250G','Britannia NutriChoice Digestive','Britannia','pc',60,58,49,18,2,180,6,NULL,NULL),
('BIS-010','200G','Parle Krackjack','Parle','pc',35,35,29.5,18,1.5,180,6,NULL,NULL),
('BIS-011','75G','Unibic Choco Chip Cookies','Unibic','pc',30,30,25,18,1,180,6,NULL,NULL),
('BIS-012','250G','McVitie''s Digestive','McVitie''s','pc',70,68,58,18,0.8,180,6,NULL,NULL),
('BIS-013','120G','Britannia 50-50 Maska Chaska','Britannia','pc',30,30,25,18,2,180,6,NULL,NULL),
('BIS-014','200G','Parle 20-20 Cashew Cookies','Parle','pc',40,40,34,18,1.5,180,6,NULL,NULL),
-- Snacks, namkeen & chocolates
('SNK-001','52G','Lay''s Classic Salted Chips','Lay''s','pc',20,20,16.5,12,8,120,5,NULL,NULL),
('SNK-002','52G','Lay''s India''s Magic Masala Chips','Lay''s','pc',20,20,16.5,12,10,120,5,NULL,NULL),
('SNK-003','75G','Kurkure Masala Munch','Kurkure','pc',20,20,16.5,12,10,120,5,NULL,NULL),
('SNK-004','50G','Uncle Chipps Spicy Treat','Uncle Chipps','pc',20,20,16.5,12,3,120,5,NULL,NULL),
('SNK-005','400G','Haldiram''s Aloo Bhujia','Haldiram''s','pc',115,110,94,12,4,180,5,NULL,NULL),
('SNK-005','200G','Haldiram''s Aloo Bhujia','Haldiram''s','pc',60,58,49,12,4,180,5,NULL,NULL),
('SNK-006','400G','Haldiram''s Navratan Mixture','Haldiram''s','pc',115,110,94,12,2,180,5,NULL,NULL),
('SNK-007','200G','Haldiram''s Moong Dal','Haldiram''s','pc',60,58,49,12,2,180,5,NULL,NULL),
('SNK-008','400G','Bikaji Bikaneri Bhujia','Bikaji','pc',110,105,89,12,2,180,5,NULL,NULL),
('SNK-009','66G','Bingo Mad Angles Achaari Masti','Bingo','pc',20,20,16.5,12,4,120,7,NULL,NULL),
('SNK-010','44G','Doritos Nacho Cheese','Doritos','pc',30,30,25,12,1.5,120,5,NULL,NULL),
('SNK-011','107G','Pringles Original','Pringles','pc',115,110,92,12,0.6,270,5,NULL,NULL),
('SNK-012','70G','Act II Butter Delite Popcorn','Act II','pc',35,35,29,12,1,180,5,NULL,NULL),
('SNK-013','LOOSE','Agarwal Namkeen Mixture','','g',NULL,240,180,12,2,45,5,NULL,NULL),
('SNK-014','23G','Cadbury Dairy Milk','Cadbury','pc',20,20,16.8,18,10,270,6,NULL,NULL),
('SNK-015','60G','Cadbury Dairy Milk Silk','Cadbury','pc',90,90,76,18,2,270,6,NULL,NULL),
('SNK-016','37G','Nestle KitKat','Nestle','pc',30,30,25,18,4,270,7,NULL,NULL),
('SNK-017','22G','Cadbury 5 Star','Cadbury','pc',10,10,8.4,18,8,270,6,NULL,NULL),
('SNK-018','177G','Cadbury Celebrations Gift Pack','Cadbury','pc',200,200,170,18,0.5,270,6,NULL,NULL),
('SNK-019','16PC','Ferrero Rocher','Ferrero','pc',699,699,600,18,0.15,270,6,NULL,NULL),
('SNK-020','1KG','Haldiram''s Rasgulla','Haldiram''s','pc',260,250,212,12,0.8,270,5,NULL,NULL),
('SNK-021','500G','Haldiram''s Soan Papdi','Haldiram''s','pc',180,170,142,12,0.8,180,5,NULL,NULL),
-- Dairy & eggs
('DAI-001','500ML','Amul Taaza Toned Milk','Amul','pc',28,28,26,0,70,2,3,NULL,27),
('DAI-001','1L','Amul Taaza Toned Milk','Amul','pc',56,56,52.5,0,20,2,3,NULL,54),
('DAI-002','500ML','Amul Gold Full Cream Milk','Amul','pc',34,34,32,0,40,2,3,NULL,33),
('DAI-002','1L','Amul Gold Full Cream Milk','Amul','pc',68,68,64,0,12,2,3,NULL,66),
('DAI-003','500ML','Mother Dairy Toned Milk','Mother Dairy','pc',28,28,26.2,0,40,2,3,NULL,27),
('DAI-004','500ML','Mother Dairy Cow Milk','Mother Dairy','pc',30,30,28,0,15,2,3,NULL,29),
('DAI-005','400G','Amul Masti Dahi','Amul','pc',35,35,31,5,10,7,3,NULL,NULL),
('DAI-005','1KG','Amul Masti Dahi','Amul','pc',80,78,70,5,3,7,3,NULL,NULL),
('DAI-006','200G','Mother Dairy Fresh Paneer','Mother Dairy','pc',95,95,84,5,6,7,3,NULL,NULL),
('DAI-007','100G','Amul Butter','Amul','pc',62,62,57,12,6,120,3,'low',NULL),
('DAI-007','500G','Amul Butter','Amul','pc',290,285,262,12,1,120,3,NULL,NULL),
('DAI-008','200G','Amul Cheese Slices','Amul','pc',150,146,132,12,2,120,3,NULL,NULL),
('DAI-009','250ML','Amul Fresh Cream','Amul','pc',72,70,63,5,2,45,3,'out',NULL),
('DAI-010','180ML','Amul Kool Kesar','Amul','pc',30,30,26,12,3,120,3,'exp',NULL),
('DAI-011','450ML','Mother Dairy Masala Chaach','Mother Dairy','pc',25,25,22,0,4,4,3,NULL,NULL),
('DAI-012','LOOSE','Fresh Malai Paneer','','g',NULL,420,350,5,1.5,3,3,NULL,NULL),
('DAI-013','400G','Amul Mithai Mate','Amul','pc',135,132,118,12,0.3,270,3,NULL,NULL),
-- Beverages
('BEV-001','1KG','Tata Tea Premium','Tata Tea','pc',560,535,480,5,2,540,7,NULL,NULL),
('BEV-001','250G','Tata Tea Premium','Tata Tea','pc',145,140,124,5,4,540,7,'low',NULL),
('BEV-002','500G','Brooke Bond Red Label Tea','Brooke Bond','pc',285,275,245,5,2,540,4,NULL,NULL),
('BEV-003','500G','Wagh Bakri Premium Leaf Tea','Wagh Bakri','pc',270,260,232,5,1.5,540,7,NULL,NULL),
('BEV-004','250G','Taj Mahal Tea','Brooke Bond','pc',190,182,162,5,0.6,540,4,NULL,NULL),
('BEV-005','50G','Nescafe Classic Instant Coffee','Nescafe','pc',195,190,168,18,1.5,540,7,NULL,NULL),
('BEV-006','100G','Bru Instant Coffee','Bru','pc',260,250,222,18,0.8,540,4,NULL,NULL),
('BEV-007','750ML','Coca-Cola','Coca-Cola','pc',40,40,34,28,6,180,5,NULL,NULL),
('BEV-007','2250ML','Coca-Cola','Coca-Cola','pc',99,99,85,28,3,180,5,NULL,NULL),
('BEV-008','750ML','Thums Up','Thums Up','pc',40,40,34,28,6,180,5,NULL,NULL),
('BEV-008','2250ML','Thums Up','Thums Up','pc',99,99,85,28,2,180,5,NULL,NULL),
('BEV-009','750ML','Sprite','Sprite','pc',40,40,34,28,4,180,5,NULL,NULL),
('BEV-010','600ML','Maaza Mango Drink','Maaza','pc',40,40,34,12,3,180,5,NULL,NULL),
('BEV-011','1L','Real Fruit Power Mixed Fruit Juice','Real','pc',125,120,100,12,1.5,180,5,NULL,NULL),
('BEV-012','1L','Bisleri Mineral Water','Bisleri','pc',20,20,14,18,15,365,5,NULL,NULL),
('BEV-012','5L','Bisleri Mineral Water','Bisleri','pc',75,75,58,18,2,365,5,NULL,NULL),
('BEV-013','250ML','Red Bull Energy Drink','Red Bull','pc',125,125,105,28,1,365,5,NULL,NULL),
('BEV-014','500G','Cadbury Bournvita','Cadbury','pc',245,235,205,18,1.2,365,6,NULL,NULL),
('BEV-015','500G','Horlicks Classic Malt','Horlicks','pc',270,260,228,18,0.8,365,4,NULL,NULL),
('BEV-016','500G','Tang Orange Instant Drink Mix','Tang','pc',180,170,145,18,0.4,365,6,NULL,NULL),
('BEV-017','250ML','Paper Boat Aamras','Paper Boat','pc',30,30,24,12,1.5,180,5,NULL,NULL),
('BEV-018','250ML','Sting Energy Drink','Sting','pc',20,20,16,28,4,270,5,NULL,NULL),
('BEV-019','300ML','Coca-Cola Can','Coca-Cola','pc',40,40,34,28,2,270,5,NULL,NULL),
-- Personal care
('PER-001','3X100G','Lux Soft Rose Soap','Lux','pc',140,132,112,18,3,720,4,NULL,NULL),
('PER-002','4X75G','Dettol Original Soap','Dettol','pc',180,170,146,18,2,720,10,'low',NULL),
('PER-003','4X100G','Lifebuoy Total 10 Soap','Lifebuoy','pc',140,132,112,18,2,720,4,NULL,NULL),
('PER-004','3X100G','Dove Cream Beauty Bathing Bar','Dove','pc',200,189,160,18,1,720,4,NULL,NULL),
('PER-005','4X100G','Santoor Sandal & Turmeric Soap','Santoor','pc',160,150,128,18,2,720,11,NULL,NULL),
('PER-006','200G','Colgate Strong Teeth Toothpaste','Colgate','pc',115,110,94,18,4,720,11,NULL,NULL),
('PER-007','150G','Pepsodent Germicheck Toothpaste','Pepsodent','pc',95,90,77,18,1.5,720,4,NULL,NULL),
('PER-008','150G','Closeup Red Hot Gel Toothpaste','Closeup','pc',110,105,89,18,1.5,720,4,NULL,NULL),
('PER-009','340ML','Clinic Plus Strong & Long Shampoo','Clinic Plus','pc',210,199,170,18,1,720,4,NULL,NULL),
('PER-010','180ML','Head & Shoulders Anti-Dandruff Shampoo','Head & Shoulders','pc',235,225,193,18,0.8,720,11,NULL,NULL),
('PER-011','180ML','Sunsilk Black Shine Shampoo','Sunsilk','pc',195,185,158,18,0.8,720,4,NULL,NULL),
('PER-012','200ML','Parachute Coconut Oil','Parachute','pc',100,96,82,18,3,720,11,NULL,NULL),
('PER-012','500ML','Parachute Coconut Oil','Parachute','pc',240,230,198,18,1,720,11,NULL,NULL),
('PER-013','275ML','Dabur Amla Hair Oil','Dabur','pc',160,152,130,18,1,720,11,NULL,NULL),
('PER-014','100ML','Nivea Soft Light Moisturising Cream','Nivea','pc',225,215,183,18,0.5,720,11,NULL,NULL),
('PER-015','400ML','Vaseline Intensive Care Body Lotion','Vaseline','pc',425,399,340,18,0.3,720,4,NULL,NULL),
('PER-016','1PC','Gillette Guard Razor','Gillette','pc',30,30,25,18,1,720,11,NULL,NULL),
('PER-017','15PC','Whisper Ultra Clean XL Pads','Whisper','pc',265,250,212,12,1,720,11,NULL,NULL),
('PER-018','20PC','Stayfree Secure XL Pads','Stayfree','pc',145,138,117,12,1,720,11,NULL,NULL),
('PER-019','4PC','Colgate ZigZag Toothbrush','Colgate','pc',110,105,89,18,0.8,720,11,NULL,NULL),
('PER-020','200ML','Dettol Original Liquid Handwash','Dettol','pc',99,95,80,18,1,720,10,NULL,NULL),
('PER-021','50G','Glow & Lovely Advanced Multivitamin Cream','Glow & Lovely','pc',115,110,93,18,0.6,720,4,NULL,NULL),
('PER-022','100ML','Himalaya Purifying Neem Face Wash','Himalaya','pc',185,175,148,18,0.8,720,11,NULL,NULL),
('PER-023','150ML','Fogg Fresh Deodorant','Fogg','pc',275,260,218,18,0.4,720,11,NULL,NULL),
('PER-024','80ML','Boroplus Antiseptic Cream','Boroplus','pc',145,140,118,18,0.4,720,11,NULL,NULL),
('PER-025','250ML','Dettol Antiseptic Liquid','Dettol','pc',180,172,146,18,0.6,720,10,NULL,NULL),
-- Household cleaning
('CLN-001','1KG','Surf Excel Easy Wash Detergent Powder','Surf Excel','pc',150,142,122,18,3,720,4,NULL,NULL),
('CLN-002','1KG','Tide Plus Double Power Detergent','Tide','pc',135,128,110,18,2,720,11,NULL,NULL),
('CLN-003','1KG','Ariel Matic Front Load Detergent','Ariel','pc',299,285,245,18,0.6,720,11,NULL,NULL),
('CLN-004','250G','Rin Advanced Detergent Bar','Rin','pc',30,30,25,18,4,720,4,NULL,NULL),
('CLN-005','1KG','Wheel Active Detergent Powder','Wheel','pc',75,72,62,18,3,720,4,NULL,NULL),
('CLN-006','300G','Vim Dishwash Bar','Vim','pc',35,35,29,18,5,720,4,NULL,NULL),
('CLN-007','500ML','Vim Dishwash Liquid Gel','Vim','pc',115,110,94,18,2,720,4,NULL,NULL),
('CLN-008','500ML','Harpic Power Plus Toilet Cleaner','Harpic','pc',110,105,89,18,2,720,10,NULL,NULL),
('CLN-009','975ML','Lizol Citrus Floor Cleaner','Lizol','pc',225,215,183,18,1.5,720,10,NULL,NULL),
('CLN-010','500ML','Colin Glass Cleaner','Colin','pc',130,124,105,18,0.5,720,10,NULL,NULL),
('CLN-011','860ML','Comfort After Wash Fabric Conditioner','Comfort','pc',245,235,200,18,0.4,720,4,NULL,NULL),
('CLN-012','1L','Surf Excel Matic Liquid Detergent','Surf Excel','pc',260,248,212,18,0.6,720,4,NULL,NULL),
('CLN-013','45ML','Good Knight Gold Flash Refill','Good Knight','pc',95,95,80,18,2,720,10,NULL,NULL),
('CLN-014','45ML','All Out Ultra Refill','All Out','pc',89,89,75,18,1,720,10,NULL,NULL),
('CLN-015','200ML','Hit Cockroach Killer Spray','Hit','pc',230,220,187,18,0.4,720,10,NULL,NULL),
('CLN-016','3PC','Scotch-Brite Scrub Pad','Scotch-Brite','pc',70,68,56,18,1.5,720,10,NULL,NULL),
('CLN-017','50G','Odonil Room Freshener Block','Odonil','pc',60,58,48,18,0.6,720,10,NULL,NULL),
-- Home, kitchen & pooja
('HOM-001','1PC','Cycle 3-in-1 Agarbatti','Cycle','pc',50,48,40,5,2,720,10,NULL,NULL),
('HOM-002','50G','Mangaldeep Camphor (Kapoor)','Mangaldeep','pc',85,80,66,12,0.8,720,10,NULL,NULL),
('HOM-003','10PC','Ship Safety Matches','Ship','pc',20,20,16,12,3,720,10,NULL,NULL),
('HOM-004','30PC','Garbage Bags Medium','Sharma Select','pc',99,90,70,18,1,720,10,NULL,NULL),
('HOM-005','1PC','Freshwrapp Aluminium Foil 9m','Freshwrapp','pc',110,105,86,18,0.8,720,10,NULL,NULL),
('HOM-006','4PC','Eveready AA Batteries','Eveready','pc',80,80,66,18,0.8,720,10,NULL,NULL),
('HOM-007','1PC','Philips 9W LED Bulb','Philips','pc',120,110,88,12,0.4,720,10,NULL,NULL),
('HOM-008','100PC','Paper Napkins','Sharma Select','pc',60,58,46,12,0.6,720,10,NULL,NULL),
('HOM-009','100PC','Pooja Cotton Wicks (Batti)','Sharma Select','pc',20,20,14,5,1,720,10,NULL,NULL),
('HOM-010','1PC','Steel Scrubber','Sharma Select','pc',15,15,11,18,1.5,720,10,NULL,NULL),
('HOM-011','1PC','Milton Thermosteel Bottle 1L','Milton','pc',899,849,690,18,0,720,10,'dead',NULL),
('HOM-012','2PC','Duracell Ultra AA Batteries','Duracell','pc',140,140,118,18,0,720,10,'dead',NULL),
-- Baby care
('BAB-001','34PC','Pampers All-Round Protection Pants M','Pampers','pc',699,649,560,12,0.5,720,11,NULL,NULL),
('BAB-002','28PC','MamyPoko Pants Extra Absorb L','MamyPoko','pc',599,559,480,12,0.5,720,11,NULL,NULL),
('BAB-003','42PC','Huggies Wonder Pants S','Huggies','pc',699,659,570,12,0.3,720,11,NULL,NULL),
('BAB-004','200G','Johnson''s Baby Powder','Johnson''s','pc',210,199,170,18,0.5,720,11,NULL,NULL),
('BAB-005','3X100G','Johnson''s Baby Soap','Johnson''s','pc',175,168,143,18,0.4,720,11,NULL,NULL),
('BAB-006','300G','Nestle Cerelac Wheat Apple','Nestle','pc',285,280,250,18,0.5,270,7,NULL,NULL),
('BAB-007','72PC','Himalaya Gentle Baby Wipes','Himalaya','pc',199,185,155,12,0.6,720,11,NULL,NULL),
('BAB-008','400G','Nestle Lactogen 1 Infant Formula','Nestle','pc',499,499,450,18,0.15,365,7,NULL,NULL),
('BAB-009','200ML','Johnson''s Baby Oil','Johnson''s','pc',230,220,188,18,0.2,720,11,NULL,NULL),
('BAB-010','100ML','Dabur Lal Tail','Dabur','pc',120,115,97,12,0.3,720,11,NULL,NULL),
-- Frozen & ice cream
('FRZ-001','420G','McCain French Fries','McCain','pc',155,149,126,12,1,300,5,NULL,NULL),
('FRZ-002','415G','McCain Smiles','McCain','pc',165,158,134,12,0.5,300,5,NULL,NULL),
('FRZ-003','500G','Safal Frozen Green Peas','Safal','pc',110,105,89,5,1.5,300,3,NULL,NULL),
('FRZ-004','1L','Amul Vanilla Magic Ice Cream','Amul','pc',210,210,175,18,0.8,180,3,NULL,NULL),
('FRZ-005','105ML','Kwality Wall''s Cornetto Double Chocolate','Kwality Wall''s','pc',60,60,48,18,2,180,4,NULL,NULL),
('FRZ-006','500G','Sumeru Veg Mini Samosa','Sumeru','pc',140,135,112,12,0.4,300,5,NULL,NULL),
('FRZ-007','420G','ITC Master Chef Aloo Tikki','ITC Master Chef','pc',125,120,100,12,0.3,300,7,NULL,NULL),
('FRZ-008','60ML','Amul Chocobar Ice Cream','Amul','pc',25,25,20,18,3,180,3,NULL,NULL);

-- Derived item table: ids, labels, reorder rules
CREATE TEMP TABLE si ON COMMIT DROP AS
SELECT row_number() OVER (ORDER BY s.fam, s.variant)::int AS idx,
       s.fam, s.variant, s.fam || '-' || s.variant AS sku,
       s.name AS base_name, NULLIF(s.brand, '') AS brand,
       CASE WHEN s.variant = 'LOOSE' THEN s.name || ' (Loose)' ELSE s.name || ' ' || pg_temp.vlabel(s.variant) END AS pname,
       m.cat_id, left(s.fam, 3) AS cat_code,
       CASE s.unit WHEN 'pc' THEN 'piece' ELSE s.unit END AS unit,
       (s.variant = 'LOOSE') AS loose,
       CASE WHEN s.variant = 'LOOSE' THEN 1000 ELSE 1 END AS pu,
       round(s.mrp * 100)::bigint AS mrp_p, round(s.price * 100)::bigint AS price_p,
       round(s.cost * 100)::bigint AS cost_p, round(s.old_price * 100)::bigint AS old_p,
       s.gst, s.demand, s.shelf, s.sup, COALESCE(s.scen, '') AS scen,
       'prd_demo_' || lower(regexp_replace(s.fam || '_' || s.variant, '[^A-Za-z0-9_]', '', 'g')) AS pid,
       pg_temp.vsize(s.variant) AS pack_size, pg_temp.vlabel(s.variant) AS size_label,
       NULL::jsonb AS opts, 0::numeric AS avgq, 0::numeric AS lines_w, 0::numeric AS eff,
       0 AS case_qty, NULL::text AS case_label, 0 AS rop, 0 AS roq, 0 AS opening, sp.lead_days AS lead
FROM seed_items s
JOIN seed_cat_map m ON m.code = left(s.fam, 3)
JOIN seed_suppliers sp ON sp.no = s.sup;

-- loose pack sizes offered online and as quick weights at the counter (g or ml)
UPDATE si SET opts = (CASE
    WHEN cat_code = 'SPI' THEN '[50,100,200,500]'
    WHEN cat_code = 'DRY' THEN '[100,250,500,1000]'
    WHEN cat_code = 'DAI' THEN '[200,250,500,1000]'
    WHEN cat_code = 'SNK' THEN '[100,250,500,1000]'
    WHEN unit = 'ml'      THEN '[500,1000,2000,5000]'
    WHEN demand >= 8      THEN '[500,1000,2000,5000]'
    ELSE '[250,500,1000,2000]' END)::jsonb
WHERE loose;

UPDATE si SET avgq = CASE WHEN loose
    THEN (opts->>0)::numeric * 0.3 + (opts->>1)::numeric * 0.4 + (opts->>2)::numeric * 0.2 + (opts->>3)::numeric * 0.1
    ELSE 1.42 END;

UPDATE si SET lines_w = CASE WHEN scen = 'dead' THEN 0 ELSE demand * pu / avgq END,
              eff     = CASE WHEN scen = 'dead' THEN 0 ELSE demand * pu END;

UPDATE si SET case_qty = CASE
    WHEN loose AND unit = 'ml'   THEN 15000
    WHEN loose AND demand >= 10  THEN 50000
    WHEN loose AND demand >= 2   THEN 25000
    WHEN loose AND demand >= 0.5 THEN 5000
    WHEN loose                   THEN 1000
    WHEN price_p <= 3000  THEN 24
    WHEN price_p <= 10000 THEN 12
    WHEN price_p <= 30000 THEN 6
    ELSE 3 END;

UPDATE si SET case_label = CASE
    WHEN loose AND unit = 'ml' THEN 'tin of ' || (case_qty / 1000) || ' L'
    WHEN loose THEN 'bag of ' || (case_qty / 1000) || ' kg'
    ELSE 'case of ' || case_qty END;

UPDATE si SET
    rop = CASE WHEN scen = 'dead' THEN 0
               WHEN shelf <= 4  THEN ceil(eff * 1.3)
               WHEN shelf <= 10 THEN ceil(eff * (lead + 1.5))
               ELSE ceil(eff * (lead + 3)) END,
    roq = CASE WHEN scen = 'dead' THEN case_qty
               ELSE greatest(1, ceil((CASE WHEN shelf <= 4 THEN eff * 1.6 WHEN shelf <= 10 THEN eff * 4 ELSE eff * 12 END)
                                     / case_qty)) * case_qty END;

UPDATE si SET opening = CASE WHEN scen = 'dead' THEN case_qty * 2
                             WHEN shelf <= 4 THEN roq
                             ELSE rop + roq END;

-- products (shared catalog rows created by this tenant)
INSERT INTO products (id, ean, name, brand, category_id, unit, pack_size, images, description, attributes, status,
                      created_by_tenant_id, normalized_key, created_at, updated_at)
SELECT pid, NULL, pname, brand, cat_id, unit, pack_size, '[]'::jsonb,
       CASE WHEN loose THEN 'Sold loose by weight. Price per ' || CASE WHEN unit = 'ml' THEN 'litre.' ELSE 'kg.' END END,
       jsonb_strip_nulls(jsonb_build_object('size', size_label, 'sku', sku)),
       'verified', 'ten_demo_sharma',
       lower(regexp_replace(COALESCE(brand, '') || ' ' || pname, '[^A-Za-z0-9]+', ' ', 'g')),
       now() - interval '120 days', now()
FROM si;

INSERT INTO store_products (tenant_id, store_id, product_id, store_sku, price_paise, mrp_paise, cost_paise, tax_rate_bps,
                            listed, online_price_paise, max_online_qty, online_buffer, reorder_point, reorder_qty,
                            preferred_supplier_id, active, created_at, updated_at, markdown_until, markdown_reason,
                            price_unit_qty, pack_options, quick_weights, cost_unit_qty)
SELECT 'ten_demo_sharma', 'sto_demo_sharma', pid, sku, price_p, mrp_p, cost_p, gst * 100,
       true, NULL, CASE WHEN loose THEN NULL WHEN price_p >= 50000 THEN 3 ELSE 10 END, NULL,
       CASE WHEN scen = 'dead' THEN NULL ELSE rop END, CASE WHEN scen = 'dead' THEN NULL ELSE roq END,
       'sup_demo_' || lpad(sup::text, 2, '0'), true, now() - interval '120 days', now(), NULL, NULL,
       pu, CASE WHEN loose THEN opts END, CASE WHEN loose THEN opts END, pu
FROM si;

INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
SELECT 'ten_demo_sharma', 'sto_demo_sharma', pid, COALESCE(old_p, price_p), pu, now() - interval '120 days' FROM si;
INSERT INTO price_history (tenant_id, store_id, product_id, price_paise, price_unit_qty, valid_from)
SELECT 'ten_demo_sharma', 'sto_demo_sharma', pid, price_p, pu, (current_date - 25) + time '09:05' FROM si WHERE old_p IS NOT NULL;

INSERT INTO procurement.supplier_products (tenant_id, supplier_id, product_id, supplier_sku, cost_paise, lead_time_days,
                                           moq, pack_qty, is_preferred, updated_at, purchase_unit_label,
                                           purchase_unit_qty, cost_unit_qty)
SELECT 'ten_demo_sharma', 'sup_demo_' || lpad(sup::text, 2, '0'), pid,
       upper(left(regexp_replace(COALESCE(brand, base_name), '[^A-Za-z]', '', 'g'), 4)) || '-' || lpad(idx::text, 4, '0'),
       cost_p, lead, 1, CASE WHEN loose THEN 1 ELSE case_qty END, true, now(), case_label, case_qty, pu
FROM si;

-- SKU families, tenant SKUs, counters, search aliases
INSERT INTO product_families (id, tenant_id, category_code, family_no, name, brand, normalized_name, created_at)
SELECT DISTINCT ON (fam) pg_temp.nid('fml', fam), 'ten_demo_sharma', cat_code, split_part(fam, '-', 2)::int,
       base_name, brand, lower(regexp_replace(base_name, '[^A-Za-z0-9]+', ' ', 'g')), now() - interval '120 days'
FROM si ORDER BY fam, loose, variant;

INSERT INTO tenant_skus (tenant_id, sku, product_id, family_id, variant, created_at)
SELECT 'ten_demo_sharma', sku, pid, pg_temp.nid('fml', fam), variant, now() - interval '120 days' FROM si;

INSERT INTO sku_counters (tenant_id, category_code, next_no)
SELECT 'ten_demo_sharma', cat_code, max(split_part(fam, '-', 2)::int) + 1 FROM si GROUP BY cat_code;

INSERT INTO sku_aliases (tenant_id, alias, product_id)
SELECT 'ten_demo_sharma', a.alias, si.pid
FROM (VALUES ('DAL-001', 'arhar dal'), ('DAL-001', 'tuvar dal'), ('DAL-001', 'tur dal'), ('DAL-002', 'yellow moong'),
             ('DAL-003', 'bengal gram'), ('DAL-004', 'white urad'), ('DAL-005', 'red lentil'), ('DAL-006', 'kidney beans'),
             ('DAL-007', 'chole'), ('FLO-004', 'gehun atta'), ('FLO-004', 'wheat flour'), ('FLO-006', 'gram flour'),
             ('FLO-007', 'all purpose flour'), ('FLO-008', 'semolina'), ('FLO-008', 'suji'), ('GRO-001', 'cheeni'),
             ('GRO-001', 'shakkar'), ('GRO-004', 'jaggery'), ('GRO-002', 'namak'), ('SPI-004', 'turmeric'),
             ('SPI-005', 'red chilli powder'), ('SPI-006', 'coriander powder'), ('SPI-007', 'cumin'),
             ('SPI-012', 'mustard seeds'), ('SPI-014', 'black pepper'), ('SPI-016', 'cardamom'),
             ('DRY-001', 'badam'), ('DRY-002', 'kaju'), ('DRY-003', 'raisins'), ('DRY-006', 'akhrot'),
             ('OIL-005', 'sarson tel'), ('OIL-001', 'sarson ka tel'), ('DAI-012', 'cottage cheese'),
             ('RIC-006', 'chivda'), ('GRO-014', 'groundnut'), ('BAK-003', 'pao')) a(fam, alias)
JOIN si ON si.fam = a.fam
ON CONFLICT DO NOTHING;

-- -----------------------------------------------------------------------------
-- 5. Shoppers (regulars from the neighbourhood)
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE seed_colonies (no int, name text, lat numeric, lng numeric, pin text) ON COMMIT DROP;
INSERT INTO seed_colonies VALUES
 (0, 'Lajpat Nagar II', 28.5677, 77.2433, '110024'), (1, 'Lajpat Nagar III', 28.5660, 77.2390, '110024'),
 (2, 'Lajpat Nagar IV', 28.5695, 77.2465, '110024'), (3, 'Amar Colony', 28.5640, 77.2470, '110024'),
 (4, 'Defence Colony', 28.5733, 77.2316, '110024'), (5, 'Jangpura Extension', 28.5822, 77.2442, '110014'),
 (6, 'Andrews Ganj', 28.5615, 77.2315, '110049'), (7, 'Garhi', 28.5600, 77.2440, '110065');

CREATE TEMP TABLE seed_customers ON COMMIT DROP AS
WITH fn AS (SELECT array['Aarav','Priya','Rohan','Neha','Vikram','Anjali','Karan','Pooja','Amit','Sneha','Rahul','Kavita',
                         'Sandeep','Meera','Arjun','Ritu','Manish','Simran','Gaurav','Nisha','Harpreet','Ayesha','Farhan',
                         'Deepika','Suresh','Shalini','Varun','Tanvi','Nikhil','Divya','Mohit','Swati','Jaspreet','Rekha',
                         'Imran','Sunaina','Abhishek','Pallavi','Kunal','Jyoti','Yash','Isha','Tarun','Bhavna','Siddharth',
                         'Gurleen','Naveen','Charu','Ravi','Anita'] a),
     ln AS (SELECT array['Sharma','Verma','Gupta','Malhotra','Kapoor','Arora','Singh','Khanna','Mehta','Chopra','Bansal',
                         'Agarwal','Sethi','Bhatia','Khan','Jain','Saxena','Ahuja','Kohli','Mishra','Chawla','Tandon',
                         'Grover','Sinha','Dutta','Nair','Iyer','Rawat','Bhalla','Suri'] a)
SELECT g AS no,
       'cst_demo_' || lpad(g::text, 3, '0') AS id,
       fn.a[1 + (g * 7) % 50] || ' ' || ln.a[1 + (g * 11) % 30] AS name,
       '+9199100' || lpad((g * 37 % 100000)::text, 5, '0') AS phone,
       c.name AS colony, c.pin,
       c.lat + ((g * 13 % 21) - 10) * 0.00035 AS lat, c.lng + ((g * 17 % 21) - 10) * 0.00035 AS lng,
       (ARRAY['H.No ', 'Flat ', 'House ', 'B-', 'C-', 'D-', 'E-'])[1 + g % 7] || (1 + g * 13 % 240) ||
         CASE WHEN g % 3 = 0 THEN ', 2nd Floor' WHEN g % 3 = 1 THEN ', Ground Floor' ELSE ', 1st Floor' END AS line1,
       (ARRAY['Near Gurudwara', 'Opp. Park', 'Near Metro Station', 'Behind Central Market', 'Near Mother Dairy booth',
              'Near Hanuman Mandir', NULL, NULL])[1 + g % 8] AS landmark
FROM generate_series(1, 180) g
CROSS JOIN fn CROSS JOIN ln
JOIN seed_colonies c ON c.no = (g * 5 % 13) % 8;

INSERT INTO customers (id, phone, name, email, default_address, created_at, updated_at)
SELECT id, phone, name,
       CASE WHEN no % 3 = 0 THEN lower(replace(name, ' ', '.')) || no || '@gmail.com' END,
       jsonb_build_object('label', 'Home', 'line1', line1 || ', ' || colony, 'landmark', landmark,
                          'city', 'New Delhi', 'pincode', pin, 'lat', round(lat, 6), 'lng', round(lng, 6)),
       now() - make_interval(days => 70 + (no * 29 % 300)), now()
FROM seed_customers;

INSERT INTO customer_addresses (id, customer_id, label, line1, landmark, city, pincode, lat, lng, is_default, created_at, updated_at)
SELECT 'addr_demo_' || lpad(no::text, 3, '0'), id, 'Home', line1 || ', ' || colony, landmark, 'New Delhi', pin,
       round(lat, 6), round(lng, 6), true, now() - make_interval(days => 70 + (no * 29 % 300)), now()
FROM seed_customers;

-- -----------------------------------------------------------------------------
-- 6. Simulate 60 days of trading, plus today up to now
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE ev (seq serial PRIMARY KEY, ts timestamptz NOT NULL, kind text NOT NULL, k int NOT NULL DEFAULT 0, aux text) ON COMMIT DROP;
CREATE TEMP TABLE ol (k int, idx int, qty int) ON COMMIT DROP;
CREATE INDEX ON ol (k);
CREATE TEMP TABLE oo (k int PRIMARY KEY, oid text, total bigint, cmode text, ci int) ON COMMIT DROP;
CREATE TEMP TABLE po_open (k int PRIMARY KEY, po_id text, sup int, due_day int, deliver_ts timestamptz, done boolean DEFAULT false) ON COMMIT DROP;
CREATE TEMP TABLE po_lines (k int, idx int, qty int, poi_id text) ON COMMIT DROP;
CREATE INDEX ON po_lines (k);

DO $sim$
DECLARE
    c_t  CONSTANT text := 'ten_demo_sharma';
    c_s  CONSTANT text := 'sto_demo_sharma';
    c_uo CONSTANT text := 'usr_demo_owner';
    c_um CONSTANT text := 'usr_demo_manager';
    c_ur CONSTANT text := 'usr_demo_raju';
    c_up CONSTANT text := 'usr_demo_pooja';
    c_days   CONSTANT int := 60;
    c_change CONSTANT int := 35;          -- day index when the price changes happened
    c_float  CONSTANT bigint := 500000;   -- Rs 5,000 kept in the drawer every night
    v_now   timestamptz := now();
    v_start date := current_date - 60;

    n int;
    p_id text[]; p_name text[]; p_unit text[]; p_loose boolean[]; p_pu int[];
    p_price bigint[]; p_old bigint[]; p_cost bigint[]; p_gst int[]; p_shelf int[];
    p_sup int[]; p_scen text[]; p_rop int[]; p_roq int[]; p_open int[]; p_opts jsonb[]; p_eff numeric[]; p_case int[];
    oh int[]; onorder boolean[]; lastb text[]; prevb text[];

    pool int[]; pool_n int; hr_pool int[]; hr_n int;
    lines_pool int[] := ARRAY[1,1,1,2,2,2,3,3,3,4,4,5,5,6,7,8,10,12];
    sup_n int; sup_name text[]; sup_lead int[]; sup_at interval[]; sup_due bigint[];
    c_n int; c_id text[]; c_addr jsonb[];
    base_bills int;

    v_d int; v_day date; v_dow int; v_dom int;
    e record; r record; o record;
    i int; j int; k2 int; q int; v_cnt int; nl int; v_line int; used int[]; needs int[]; qtys int[];
    v_pr bigint; v_lt bigint; v_items bigint; v_disc bigint; v_raw bigint; v_total bigint; v_amt bigint; v_val bigint;
    v_ts timestamptz; v_ts2 timestamptz; v_t1 timestamptz; v_t2 timestamptz;
    v_sale text; v_cashier text; v_mode text; v_entered text; v_req bigint; v_pk int; v_label text;
    v_oid text; v_ci int; v_fulf text; v_status text; v_cmode text; v_fee bigint; v_sub bigint;
    v_po text; v_grn text; v_bat text; v_bno text; v_exp date; v_partial boolean; v_recv text; v_rnum int;
    n_b int; n_o int; v_out text; v_stars int; v_diff bigint; v_expected bigint; v_closer text;
    bill_no int := 0; ord_no int := 0; po_no int := 0; grn_no int := 0;
    cash_sales bigint; upi_sales bigint; card_sales bigint; cash_online bigint; cash_exp bigint; cash_sup bigint;
    live_mins int[] := ARRAY[2, 6, 11, 18, 25, 34, 47, 41, 15];
    live_status text[] := ARRAY['CONFIRMED','CONFIRMED','CONFIRMED','PICKING','PICKING','READY_FOR_PICKUP','READY_FOR_PICKUP','OUT_FOR_DELIVERY','RESERVED'];
    live_fulf text[] := ARRAY['delivery','pickup','delivery','delivery','pickup','pickup','pickup','delivery','reserve'];
    dmg_reason text[] := ARRAY['Packet torn while unloading', 'Bottle broke on the shelf', 'Pouch leaking', 'Crushed in the carton', 'Rat damage in godown'];
    good_comments text[] := ARRAY['Quick delivery, everything fresh', 'Bhaiya always packs things nicely', 'Best kirana in Lajpat Nagar',
                                  'Got everything on my list', 'Delivered in 25 minutes, very good', NULL, NULL, NULL];
    ok_comments text[] := ARRAY['Good, but delivery took a bit long', 'All items fine, one was close to expiry', NULL];
    bad_comments text[] := ARRAY['Paneer was not very fresh', 'Delivery was late by 40 minutes', 'One item was missing from the bag'];
BEGIN
    -- load the item master into arrays
    SELECT count(*), array_agg(pid ORDER BY idx), array_agg(pname ORDER BY idx), array_agg(unit ORDER BY idx),
           array_agg(loose ORDER BY idx), array_agg(pu ORDER BY idx), array_agg(price_p ORDER BY idx),
           array_agg(old_p ORDER BY idx), array_agg(cost_p ORDER BY idx), array_agg(gst ORDER BY idx),
           array_agg(shelf ORDER BY idx), array_agg(sup ORDER BY idx), array_agg(scen ORDER BY idx),
           array_agg(rop ORDER BY idx), array_agg(roq ORDER BY idx), array_agg(opening ORDER BY idx),
           array_agg(opts ORDER BY idx), array_agg(eff ORDER BY idx), array_agg(case_qty ORDER BY idx)
    INTO n, p_id, p_name, p_unit, p_loose, p_pu, p_price, p_old, p_cost, p_gst, p_shelf, p_sup, p_scen,
         p_rop, p_roq, p_open, p_opts, p_eff, p_case
    FROM si;

    oh := p_open;
    onorder := array_fill(false, ARRAY[n]);
    lastb := array_fill(NULL::text, ARRAY[n]);
    prevb := array_fill(NULL::text, ARRAY[n]);

    SELECT array_agg(idx ORDER BY idx, g) INTO pool
    FROM si CROSS JOIN LATERAL generate_series(1, greatest(1, round(lines_w * 20)::int)) g
    WHERE lines_w > 0;
    pool_n := array_length(pool, 1);

    SELECT array_agg(h ORDER BY h) INTO hr_pool
    FROM (VALUES (7,6),(8,9),(9,9),(10,7),(11,6),(12,5),(13,4),(14,4),(15,4),(16,5),(17,7),(18,9),(19,10),(20,9),(21,6),(22,2)) w(h, wt),
         generate_series(1, wt);
    hr_n := array_length(hr_pool, 1);

    SELECT round(sum(lines_w) / 4.39)::int INTO base_bills FROM si;

    SELECT count(*), array_agg(name ORDER BY no), array_agg(lead_days ORDER BY no), array_agg(deliver_at ORDER BY no)
    INTO sup_n, sup_name, sup_lead, sup_at FROM seed_suppliers;
    sup_due := array_fill(0::bigint, ARRAY[sup_n]);

    SELECT count(*), array_agg(c.id ORDER BY c.id), array_agg(c.default_address || jsonb_build_object('name', c.name, 'phone', c.phone) ORDER BY c.id)
    INTO c_n, c_id, c_addr FROM identity.customers c WHERE c.id LIKE 'cst_demo_%';

    -- opening stock, one batch per item
    FOR i IN 1..n LOOP
        v_ts := v_start - 1 + time '20:00' + make_interval(secs => i);
        v_bat := pg_temp.nid('bat', 'open:' || p_id[i]);
        INSERT INTO inventory.batches (id, tenant_id, store_id, product_id, batch_number, expiry_date, initial_qty,
                                       current_qty, cost_paise, created_at, updated_at, cost_unit_qty)
        VALUES (v_bat, c_t, c_s, p_id[i], 'OPEN-' || to_char(v_start, 'YYMMDD'),
                v_start + greatest(2, p_shelf[i] - floor(random() * p_shelf[i] * 0.2)::int),
                p_open[i], 0, p_cost[i], v_ts, v_ts, p_pu[i]);
        PERFORM pg_temp.mv(v_ts, p_id[i], p_open[i], 'OPENING', v_bat, p_cost[i], p_pu[i], NULL, NULL,
                           'Initial opening stock', 'staff', c_uo, 'opening:' || p_id[i]);
        lastb[i] := v_bat;
    END LOOP;

    FOR v_d IN 0..c_days LOOP
        v_day := v_start + v_d;
        v_dow := extract(isodow FROM v_day);
        v_dom := extract(day FROM v_day);
        cash_sales := 0; upi_sales := 0; card_sales := 0; cash_online := 0; cash_exp := 0; cash_sup := 0;
        TRUNCATE ev;

        -- counter bills spread over the day
        n_b := round(base_bills * (CASE WHEN v_dow = 7 THEN 1.15 WHEN v_dow = 6 THEN 1.1 ELSE 1 END)
                                * (CASE WHEN v_dom <= 7 THEN 1.12 ELSE 1 END) * (0.9 + random() * 0.2));
        INSERT INTO ev (ts, kind)
        SELECT x, 'B' FROM (
            SELECT v_day + make_interval(hours => h, secs => CASE WHEN h = 22 THEN random() * 1790 ELSE random() * 3590 END) AS x
            FROM (SELECT hr_pool[1 + floor(random() * hr_n)::int] AS h FROM generate_series(1, n_b)) z
        ) y
        WHERE v_d < c_days OR x < v_now - interval '2 minutes';

        -- online orders (created + closed)
        n_o := 6 + floor(random() * 6)::int + CASE WHEN v_dow IN (6, 7) THEN 4 ELSE 0 END;
        FOR k2 IN 1..n_o LOOP
            ord_no := ord_no + 1;
            v_ts := v_day + make_interval(hours => 8 + floor(random() * 13)::int, secs => random() * 3500);
            v_amt := (random() * 1000)::int;
            v_out := CASE WHEN v_amt < 50 THEN 'cancel_customer' WHEN v_amt < 90 THEN 'cancel_staff'
                          WHEN v_amt < 130 THEN 'reserve' WHEN v_amt < 560 THEN 'delivery' ELSE 'pickup' END;
            v_ts2 := v_ts + make_interval(mins => CASE WHEN v_out LIKE 'cancel%' THEN 8 + floor(random() * 30)::int
                                                       ELSE 35 + floor(random() * 80)::int END);
            CONTINUE WHEN v_d = c_days AND v_ts2 >= v_now - interval '5 minutes';
            INSERT INTO ev (ts, kind, k, aux) VALUES (v_ts, 'O', ord_no, v_out), (v_ts2, 'C', ord_no, v_out);
        END LOOP;

        -- supplier deliveries due today
        INSERT INTO ev (ts, kind, k)
        SELECT deliver_ts, 'D', k FROM po_open
        WHERE due_day = v_d AND NOT done AND (v_d < c_days OR deliver_ts < v_now - interval '10 minutes');

        FOR e IN SELECT * FROM ev ORDER BY ts, seq LOOP
            IF e.kind = 'B' THEN
                ---------------------------------------------------------------- counter bill
                bill_no := bill_no + 1;
                v_sale := pg_temp.nid('pos', 'bill' || bill_no);
                v_cashier := CASE WHEN extract(hour FROM e.ts) < 14 THEN (CASE WHEN random() < 0.6 THEN c_ur ELSE c_uo END)
                                  ELSE (CASE WHEN random() < 0.6 THEN c_up ELSE c_um END) END;
                nl := lines_pool[1 + floor(random() * 18)::int];
                IF v_dom <= 7 AND random() < 0.3 THEN nl := nl + 3; END IF;
                used := '{}'; v_line := 0; v_items := 0;
                FOR k2 IN 1..nl LOOP
                    i := pool[1 + floor(random() * pool_n)::int];
                    CONTINUE WHEN i = ANY(used);
                    v_pr := CASE WHEN p_old[i] IS NOT NULL AND v_d < c_change THEN p_old[i] ELSE p_price[i] END;
                    v_req := NULL;
                    IF p_loose[i] THEN
                        v_amt := (random() * 100)::int;
                        q := (p_opts[i] ->> (CASE WHEN v_amt < 30 THEN 0 WHEN v_amt < 70 THEN 1 WHEN v_amt < 90 THEN 2 ELSE 3 END))::int;
                        v_entered := 'weight';
                        IF random() < 0.08 THEN
                            v_req := (ARRAY[2000, 3000, 5000, 10000])[1 + floor(random() * 4)::int];
                            q := (v_req * p_pu[i] / v_pr)::int;
                            v_entered := 'amount';
                            CONTINUE WHEN q < 10;
                        END IF;
                    ELSE
                        v_amt := (random() * 100)::int;
                        q := CASE WHEN v_amt < 72 THEN 1 WHEN v_amt < 92 THEN 2 WHEN v_amt < 97 THEN 3 ELSE 4 + floor(random() * 3)::int END;
                        v_entered := 'qty';
                    END IF;
                    CONTINUE WHEN oh[i] < q;
                    v_lt := pg_temp.lt(q, v_pr, p_pu[i]);
                    v_line := v_line + 1;
                    used := used || i;
                    oh[i] := oh[i] - q;
                    v_items := v_items + v_lt;
                    INSERT INTO pos.pos_sale_items (id, pos_sale_id, tenant_id, product_id, qty, unit_price_paise, line_total_paise,
                                                    created_at, tax_paise, entered_as, requested_amount_paise, price_unit_qty,
                                                    line_no, discount_paise, returned_qty, cost_paise, cost_unit_qty, store_id)
                    VALUES (pg_temp.nid('positem', v_sale || ':' || v_line), v_sale, c_t, p_id[i], q, v_pr, v_lt, e.ts,
                            round(v_lt * p_gst[i] / (100.0 + p_gst[i])), v_entered, v_req, p_pu[i], v_line, 0, 0,
                            p_cost[i], p_pu[i], c_s);
                    PERFORM pg_temp.mv(e.ts, p_id[i], -q, 'SALE_POS', NULL, NULL, p_pu[i], 'pos_sale', v_sale, NULL,
                                       'pos', v_cashier, 'pos:' || v_sale || ':' || v_line);
                END LOOP;
                CONTINUE WHEN v_line = 0;
                v_disc := CASE WHEN v_items > 100000 AND random() < 0.15
                               THEN (ARRAY[500, 1000, 1500, 2000])[1 + floor(random() * 4)::int] ELSE 0 END;
                v_raw := v_items - v_disc;
                v_total := ((v_raw + 50) / 100) * 100;
                v_amt := (random() * 100)::int;
                v_mode := CASE WHEN v_total < 10000 THEN (CASE WHEN v_amt < 60 THEN 'cash' ELSE 'upi' END)
                               WHEN v_total > 150000 AND v_amt < 20 THEN 'card'
                               WHEN v_amt < 8 THEN 'card' WHEN v_amt < 63 THEN 'upi' ELSE 'cash' END;
                INSERT INTO pos.pos_sales (id, tenant_id, store_id, cashier_user_id, client_txn_id, total_paise, payment_mode,
                                           order_id, created_at, sold_at, items_total_paise, discount_paise, round_off_paise,
                                           payment_ref, upi_confirmed, price_source, needs_review, review_reason, status)
                VALUES (v_sale, c_t, c_s, v_cashier, 'demo-bill-' || bill_no, v_total, v_mode, NULL, e.ts, e.ts, v_items,
                        v_disc, v_total - v_raw,
                        CASE v_mode WHEN 'upi' THEN 'UPI/' || (400000000000 + floor(random() * 99999999999))::bigint
                                    WHEN 'card' THEN 'CARD-XX' || lpad(floor(random() * 10000)::int::text, 4, '0') END,
                        v_mode = 'upi', 'live', false, NULL, 'completed');
                IF v_mode = 'cash' THEN cash_sales := cash_sales + v_total;
                ELSIF v_mode = 'upi' THEN upi_sales := upi_sales + v_total;
                ELSE card_sales := card_sales + v_total; END IF;

            ELSIF e.kind = 'O' THEN
                ---------------------------------------------------------------- online order placed
                v_oid := pg_temp.nid('ord', 'order' || e.k);
                v_ci := 1 + floor(c_n * power(random(), 2))::int;
                v_fulf := CASE e.aux WHEN 'delivery' THEN 'delivery' WHEN 'pickup' THEN 'pickup' WHEN 'reserve' THEN 'reserve'
                                     ELSE (CASE WHEN random() < 0.6 THEN 'delivery' ELSE 'pickup' END) END;
                SELECT ts INTO v_ts2 FROM ev WHERE kind = 'C' AND k = e.k;
                nl := 3 + floor(random() * 6)::int;
                used := '{}'; v_line := 0; v_sub := 0;
                FOR k2 IN 1..nl LOOP
                    i := pool[1 + floor(random() * pool_n)::int];
                    CONTINUE WHEN i = ANY(used);
                    v_pr := CASE WHEN p_old[i] IS NOT NULL AND v_d < c_change THEN p_old[i] ELSE p_price[i] END;
                    IF p_loose[i] THEN
                        v_pk := (p_opts[i] ->> floor(random() * 3)::int)::int;
                        v_cnt := CASE WHEN random() < 0.15 THEN 2 ELSE 1 END;
                        q := v_pk * v_cnt;
                        v_lt := v_cnt * pg_temp.lt(v_pk, v_pr, p_pu[i]);
                        v_label := v_cnt || ' x ' || pg_temp.wlabel(v_pk, p_unit[i]);
                    ELSE
                        q := CASE WHEN random() < 0.75 THEN 1 ELSE 2 END;
                        v_lt := q * v_pr;
                        v_label := NULL;
                    END IF;
                    CONTINUE WHEN oh[i] < q;
                    oh[i] := oh[i] - q;
                    used := used || i;
                    v_line := v_line + 1;
                    v_sub := v_sub + v_lt;
                    INSERT INTO orders.order_items (id, order_id, tenant_id, product_id, name_snapshot, qty, unit_price_paise,
                                                    line_total_paise, created_at, tax_paise, price_unit_qty, pack_label,
                                                    cost_paise, cost_unit_qty, store_id)
                    VALUES (pg_temp.nid('itm', v_oid || ':' || v_line), v_oid, c_t, p_id[i], p_name[i], q, v_pr, v_lt, e.ts,
                            round(v_lt * p_gst[i] / (100.0 + p_gst[i])), p_pu[i], v_label, p_cost[i], p_pu[i], c_s);
                    INSERT INTO ol VALUES (e.k, i, q);
                    INSERT INTO inventory.reservations (id, tenant_id, store_id, order_id, product_id, qty, status, expires_at, created_at, updated_at)
                    VALUES (pg_temp.nid('res', v_oid || ':' || i), c_t, c_s, v_oid, p_id[i], q,
                            CASE WHEN e.aux LIKE 'cancel%' THEN 'released' ELSE 'converted' END,
                            e.ts + interval '120 minutes', e.ts, v_ts2);
                END LOOP;
                CONTINUE WHEN v_line = 0;
                v_fee := CASE WHEN v_fulf = 'delivery' AND v_sub < 49900 THEN 2000 ELSE 0 END;
                v_cmode := CASE WHEN e.aux LIKE 'cancel%' THEN NULL WHEN random() < 0.55 THEN 'upi' ELSE 'cash' END;
                v_status := CASE WHEN e.aux LIKE 'cancel%' THEN 'CANCELLED' ELSE 'COMPLETED' END;
                INSERT INTO orders.orders (id, tenant_id, store_id, customer_id, channel, fulfillment, status, subtotal_paise,
                                           delivery_fee_paise, discount_paise, total_paise, payment_status, pickup_code,
                                           delivery_address, idempotency_key, created_at, updated_at, collected_mode)
                VALUES (v_oid, c_t, c_s, c_id[v_ci], CASE WHEN random() < 0.08 THEN 'mcp_agent' ELSE 'web' END, v_fulf,
                        v_status, v_sub, v_fee, 0, v_sub + v_fee, 'pay_at_store',
                        CASE WHEN v_fulf = 'pickup' THEN (100000 + floor(random() * 900000))::int::text END,
                        CASE WHEN v_fulf = 'delivery' THEN c_addr[v_ci] END, 'demo-' || v_oid, e.ts, v_ts2, v_cmode);
                INSERT INTO oo VALUES (e.k, v_oid, v_sub + v_fee, v_cmode, v_ci);

                v_t1 := e.ts + (v_ts2 - e.ts) * 0.2;
                v_t2 := e.ts + (v_ts2 - e.ts) * 0.55;
                INSERT INTO orders.order_events (order_id, tenant_id, from_status, to_status, actor_type, actor_id, note, created_at, store_id)
                SELECT v_oid, c_t, x.f, x.t, x.a, x.u, x.note, x.ts, c_s
                FROM (VALUES
                    (1, NULL, CASE WHEN v_fulf = 'reserve' THEN 'RESERVED' ELSE 'CONFIRMED' END, 'customer', c_id[v_ci], NULL, e.ts),
                    (2, 'CONFIRMED', 'PICKING', 'staff', c_ur, NULL, v_t1),
                    (3, 'PICKING', CASE WHEN v_fulf = 'delivery' THEN 'OUT_FOR_DELIVERY' ELSE 'READY_FOR_PICKUP' END, 'staff', c_up, NULL, v_t2),
                    (4, CASE WHEN v_fulf = 'delivery' THEN 'OUT_FOR_DELIVERY' ELSE 'READY_FOR_PICKUP' END, 'COMPLETED', 'staff', c_ur, NULL, v_ts2),
                    (5, 'RESERVED', 'COMPLETED', 'pos', c_uo, 'Paid at counter', v_ts2),
                    (6, 'CONFIRMED', 'CANCELLED', 'customer', c_id[v_ci], 'Ordered by mistake', v_ts2),
                    (7, 'PICKING', 'CANCELLED', 'staff', c_um, 'Item not available, customer informed', v_ts2)
                ) x(step, f, t, a, u, note, ts)
                WHERE CASE e.aux
                        WHEN 'reserve' THEN x.step IN (1, 5)
                        WHEN 'cancel_customer' THEN x.step IN (1, 6)
                        WHEN 'cancel_staff' THEN x.step IN (1, 2, 7)
                        ELSE x.step IN (1, 2, 3, 4) END;

            ELSIF e.kind = 'C' THEN
                ---------------------------------------------------------------- online order closed
                SELECT * INTO o FROM oo WHERE oo.k = e.k;
                CONTINUE WHEN NOT FOUND;
                IF e.aux LIKE 'cancel%' THEN
                    FOR r IN SELECT * FROM ol WHERE ol.k = e.k LOOP
                        oh[r.idx] := oh[r.idx] + r.qty;
                    END LOOP;
                ELSE
                    FOR r IN SELECT * FROM ol WHERE ol.k = e.k ORDER BY idx LOOP
                        PERFORM pg_temp.mv(e.ts, p_id[r.idx], -r.qty, 'SALE_ONLINE', NULL, NULL, p_pu[r.idx], 'order', o.oid,
                                           NULL, 'system', NULL, 'order:' || o.oid || ':' || p_id[r.idx] || ':sale');
                    END LOOP;
                    IF o.cmode = 'cash' THEN cash_online := cash_online + o.total; END IF;
                    IF random() < 0.45 THEN
                        v_amt := (random() * 100)::int;
                        v_stars := CASE WHEN v_amt < 55 THEN 5 WHEN v_amt < 85 THEN 4 WHEN v_amt < 95 THEN 3 WHEN v_amt < 98 THEN 2 ELSE 1 END;
                        v_ts := least(e.ts + make_interval(mins => 30 + floor(random() * 900)::int), v_now - interval '1 minute');
                        INSERT INTO market.order_ratings (order_id, tenant_id, store_id, customer_id, stars, tags, comment,
                                                          store_reply, store_replied_at, hidden, created_at, updated_at)
                        VALUES (o.oid, c_t, c_s, c_id[o.ci], v_stars,
                                CASE WHEN v_stars >= 4 THEN (CASE floor(random() * 3)::int WHEN 0 THEN ARRAY['fresh','on_time']
                                                                            WHEN 1 THEN ARRAY['well_packed','polite']
                                                                            ELSE ARRAY['on_time','good_prices'] END)
                                     WHEN v_stars = 3 THEN ARRAY['late']
                                     ELSE ARRAY['missing_item'] END,
                                CASE WHEN v_stars >= 5 THEN good_comments[1 + floor(random() * 8)::int]
                                     WHEN v_stars = 4 THEN ok_comments[1 + floor(random() * 3)::int]
                                     ELSE bad_comments[1 + floor(random() * 3)::int] END,
                                CASE WHEN v_stars <= 3 THEN 'Sorry about this. We have spoken to the team and it will not happen again. - Rajesh' END,
                                CASE WHEN v_stars <= 3 THEN least(v_ts + interval '3 hours', v_now) END,
                                false, v_ts, v_ts);
                    ELSIF v_d >= c_days - 7 THEN
                        INSERT INTO market.ratable_orders (order_id, customer_id, store_id, completed_at, created_at)
                        VALUES (o.oid, c_id[o.ci], c_s, e.ts, e.ts);
                    END IF;
                END IF;

            ELSIF e.kind = 'D' THEN
                ---------------------------------------------------------------- supplier delivery
                SELECT * INTO o FROM po_open WHERE po_open.k = e.k;
                grn_no := grn_no + 1;
                v_grn := pg_temp.nid('grn', 'grn' || grn_no);
                v_recv := CASE WHEN extract(hour FROM e.ts) < 9 THEN c_ur WHEN extract(hour FROM e.ts) < 14 THEN c_um ELSE c_up END;
                v_partial := o.sup NOT IN (3, 9) AND random() < 0.08;
                v_val := 0; v_cnt := 0;
                FOR r IN SELECT * FROM po_lines WHERE po_lines.k = e.k ORDER BY idx LOOP
                    v_cnt := v_cnt + 1;
                    q := r.qty;
                    IF v_partial AND v_cnt = 1 THEN
                        q := CASE WHEN p_loose[r.idx] THEN greatest(1000, (r.qty * 0.6 / 1000)::int * 1000) ELSE greatest(1, (r.qty * 0.6)::int) END;
                    END IF;
                    v_bat := pg_temp.nid('bat', v_grn || ':' || r.idx);
                    v_bno := 'L' || to_char(v_day, 'YYMMDD') || '-' || upper(substr(md5(v_bat), 1, 4));
                    v_exp := v_day + greatest(1, p_shelf[r.idx] - floor(random() * p_shelf[r.idx] * 0.2)::int);
                    INSERT INTO inventory.batches (id, tenant_id, store_id, product_id, batch_number, expiry_date, initial_qty,
                                                   current_qty, cost_paise, created_at, updated_at, cost_unit_qty)
                    VALUES (v_bat, c_t, c_s, p_id[r.idx], v_bno, v_exp, q, 0, p_cost[r.idx], e.ts, e.ts, p_pu[r.idx]);
                    INSERT INTO procurement.grn_items (id, grn_id, tenant_id, product_id, received_qty, unit_cost_paise,
                                                       batch_number, expiry_date, cost_unit_qty, store_id)
                    VALUES (pg_temp.nid('grni', v_grn || ':' || r.idx), v_grn, c_t, p_id[r.idx], q, p_cost[r.idx], v_bno, v_exp, p_pu[r.idx], c_s);
                    UPDATE procurement.po_items SET received_qty = q WHERE id = r.poi_id;
                    PERFORM pg_temp.mv(e.ts, p_id[r.idx], q, 'RECEIPT', v_bat, p_cost[r.idx], p_pu[r.idx], 'grn', v_grn, NULL,
                                       'staff', v_recv, 'grn:' || v_grn || ':' || p_id[r.idx]);
                    oh[r.idx] := oh[r.idx] + q;
                    onorder[r.idx] := false;
                    prevb[r.idx] := lastb[r.idx];
                    lastb[r.idx] := v_bat;
                    v_val := v_val + pg_temp.lt(q, p_cost[r.idx], p_pu[r.idx]);
                END LOOP;
                INSERT INTO procurement.goods_receipts (id, tenant_id, store_id, po_id, grn_number, supplier_invoice_no,
                                                        received_at, received_by_user_id, notes, created_at)
                VALUES (v_grn, c_t, c_s, o.po_id, 'GRN-' || to_char(v_day, 'YYYYMMDD') || '-' || upper(right(v_grn, 5)),
                        'INV/' || to_char(v_day, 'YY') || '/' || lpad((o.sup * 1000 + grn_no)::text, 6, '0'), e.ts, v_recv,
                        CASE WHEN v_partial THEN 'Supplier sent less than ordered on one item' END, e.ts);
                UPDATE procurement.purchase_orders
                SET status = CASE WHEN v_partial THEN 'partially_received' ELSE 'received' END, updated_at = e.ts
                WHERE id = o.po_id;
                UPDATE po_open SET done = true WHERE po_open.k = e.k;
                sup_due[o.sup] := sup_due[o.sup] + v_val;
                PERFORM pg_temp.act(e.ts, v_recv, 'goods_received', 'goods_receipt', v_grn,
                                    'Received ' || v_cnt || ' items from ' || sup_name[o.sup] || ' worth ' || pg_temp.rs(v_val), v_val);
            END IF;
        END LOOP;

        ---------------------------------------------------------------- expenses
        IF v_d < c_days OR v_now > v_day + time '16:30' THEN
            v_amt := (8 + floor(random() * 15)::int) * 1000;
            INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
            VALUES (pg_temp.nid('exp', 'tea' || v_d), c_t, c_s, v_day, 'tea_snacks', v_amt, 'cash', 'Chai and samosa for staff', c_ur, v_day + time '16:20');
            cash_exp := cash_exp + v_amt;
        END IF;
        IF v_d < c_days THEN
            IF v_dom = 1 THEN
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at) VALUES
                  (pg_temp.nid('exp', 'sal1' || v_d), c_t, c_s, v_day, 'salary', 1600000, 'bank', 'Salary - Raju Kumar (' || to_char(v_day - 1, 'Mon') || ')', c_uo, v_day + time '11:00'),
                  (pg_temp.nid('exp', 'sal2' || v_d), c_t, c_s, v_day, 'salary', 1450000, 'bank', 'Salary - Pooja Verma (' || to_char(v_day - 1, 'Mon') || ')', c_uo, v_day + time '11:02'),
                  (pg_temp.nid('exp', 'sal3' || v_d), c_t, c_s, v_day, 'salary', 1200000, 'cash', 'Salary - Sonu (delivery boy, ' || to_char(v_day - 1, 'Mon') || ')', c_uo, v_day + time '11:05');
                cash_exp := cash_exp + 1200000;
                PERFORM pg_temp.act(v_day + time '11:06', c_uo, 'expense_add', 'expense', NULL, 'Paid staff salaries for ' || to_char(v_day - 1, 'Month'), 4250000);
            END IF;
            IF v_dom = 5 THEN
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'rent' || v_d), c_t, c_s, v_day, 'rent', 8500000, 'bank', 'Shop rent - ' || to_char(v_day, 'Mon YYYY'), c_uo, v_day + time '10:30');
                PERFORM pg_temp.act(v_day + time '10:31', c_uo, 'expense_add', 'expense', NULL, 'Added expense: shop rent ' || pg_temp.rs(8500000), 8500000);
            END IF;
            IF v_dom = 10 THEN
                v_amt := (14000 + floor(random() * 3000)::int) * 100;
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'elec' || v_d), c_t, c_s, v_day, 'electricity', v_amt, 'bank', 'BSES electricity bill', c_um, v_day + time '12:15');
                PERFORM pg_temp.act(v_day + time '12:16', c_um, 'expense_add', 'expense', NULL, 'Added expense: electricity ' || pg_temp.rs(v_amt), v_amt);
            END IF;
            IF v_dow = 1 THEN
                v_amt := (60 + floor(random() * 36)::int) * 1000;
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'tempo' || v_d), c_t, c_s, v_day, 'transport', v_amt, 'cash', 'Tempo to Naya Bazar and Khari Baoli', c_uo, v_day + time '09:40');
                cash_exp := cash_exp + v_amt;
            END IF;
            IF v_d % 10 = 4 THEN
                v_amt := (12 + floor(random() * 7)::int) * 10000;
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'pack' || v_d), c_t, c_s, v_day, 'packaging', v_amt, 'upi', 'Carry bags, cling wrap and tape', c_um, v_day + time '15:10');
            END IF;
            IF v_d = 23 THEN
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'repair' || v_d), c_t, c_s, v_day, 'repairs', 350000, 'cash', 'Visi cooler compressor repair', c_uo, v_day + time '13:30');
                cash_exp := cash_exp + 350000;
                PERFORM pg_temp.act(v_day + time '13:31', c_uo, 'expense_add', 'expense', NULL, 'Added expense: cooler repair ' || pg_temp.rs(350000), 350000);
            END IF;
            IF v_d = 41 THEN
                INSERT INTO storeops.expenses (id, tenant_id, store_id, spent_on, category, amount_paise, paid_from, note, created_by, created_at)
                VALUES (pg_temp.nid('exp', 'pest' || v_d), c_t, c_s, v_day, 'other', 180000, 'upi', 'Pest control (quarterly)', c_um, v_day + time '18:00');
            END IF;
        END IF;

        IF v_d = c_change THEN
            FOR i IN 1..n LOOP
                IF p_old[i] IS NOT NULL THEN
                    PERFORM pg_temp.act(v_day + time '09:05', c_uo, 'price_change', 'product', p_id[i],
                                        'Changed price of ' || p_name[i] || ' from ' || pg_temp.rs(p_old[i]) || ' to ' || pg_temp.rs(p_price[i]),
                                        p_price[i], jsonb_build_object('old_price_paise', p_old[i], 'new_price_paise', p_price[i]));
                END IF;
            END LOOP;
        END IF;

        CONTINUE WHEN v_d = c_days;   -- today is still open: no closing, no night jobs

        ---------------------------------------------------------------- supplier payments
        IF v_dow = 6 THEN
            FOR j IN 1..sup_n LOOP
                CONTINUE WHEN j IN (3, 9) OR sup_due[j] < 500000;
                v_amt := floor(sup_due[j] * 0.8 / 100000) * 100000;
                CONTINUE WHEN v_amt <= 0;
                v_mode := CASE WHEN j % 4 = 0 THEN 'cheque' WHEN j % 3 = 0 THEN 'upi' ELSE 'bank' END;
                INSERT INTO procurement.supplier_payments (id, tenant_id, store_id, supplier_id, amount_paise, paid_from, paid_on,
                                                           reference, note, created_by, created_at)
                VALUES (pg_temp.nid('spay', v_d || ':' || j), c_t, c_s, 'sup_demo_' || lpad(j::text, 2, '0'), v_amt, v_mode, v_day,
                        CASE v_mode WHEN 'cheque' THEN 'CHQ ' || (100000 + v_d * 37 + j) WHEN 'upi' THEN 'UPI/' || (500000000000 + v_d * 1013 + j)
                                    ELSE 'NEFT/UTR' || (300000000 + v_d * 977 + j) END,
                        'Weekly payment', c_uo, v_day + time '17:30' + make_interval(mins => j));
                sup_due[j] := sup_due[j] - v_amt;
                PERFORM pg_temp.act(v_day + time '17:30' + make_interval(mins => j), c_uo, 'supplier_paid', 'supplier',
                                    'sup_demo_' || lpad(j::text, 2, '0'), 'Paid ' || pg_temp.rs(v_amt) || ' to ' || sup_name[j], v_amt);
            END LOOP;
        END IF;
        FOREACH j IN ARRAY ARRAY[3, 9] LOOP
                v_amt := floor(sup_due[j] / 10000) * 10000;
                CONTINUE WHEN v_amt <= 0;
                v_mode := CASE WHEN c_float + cash_sales + cash_online - cash_exp - cash_sup - v_amt > 300000 THEN 'cash' ELSE 'upi' END;
                INSERT INTO procurement.supplier_payments (id, tenant_id, store_id, supplier_id, amount_paise, paid_from, paid_on,
                                                           reference, note, created_by, created_at)
                VALUES (pg_temp.nid('spay', v_d || ':' || j), c_t, c_s, 'sup_demo_' || lpad(j::text, 2, '0'), v_amt, v_mode, v_day,
                        CASE WHEN v_mode = 'upi' THEN 'UPI/' || (600000000000 + v_d * 1013 + j) END,
                        'Daily payment to delivery man', c_um, v_day + time '20:00' + make_interval(mins => j));
                sup_due[j] := sup_due[j] - v_amt;
                IF v_mode = 'cash' THEN cash_sup := cash_sup + v_amt; END IF;
                PERFORM pg_temp.act(v_day + time '20:00' + make_interval(mins => j), c_um, 'supplier_paid', 'supplier',
                                    'sup_demo_' || lpad(j::text, 2, '0'), 'Paid ' || pg_temp.rs(v_amt) || ' (' || v_mode || ') to ' || sup_name[j], v_amt);
        END LOOP;

        ---------------------------------------------------------------- night: write-offs, counts
        v_ts := v_day + time '22:35';
        FOR i IN 1..n LOOP
            IF p_shelf[i] <= 7 AND oh[i] > 0 AND p_scen[i] <> 'dead' AND random() < 0.22 THEN
                q := CASE WHEN p_loose[i] THEN least(oh[i], 100 * (1 + floor(random() * 3)::int))
                          ELSE least(oh[i], 1 + floor(random() * 3)::int) END;
                PERFORM pg_temp.mv(v_ts, p_id[i], -q, 'EXPIRED', COALESCE(prevb[i], lastb[i]), p_cost[i], p_pu[i], NULL, NULL,
                                   'Past expiry date, removed from shelf', 'staff', c_up, 'expire:' || v_day || ':' || p_id[i]);
                oh[i] := oh[i] - q;
            END IF;
        END LOOP;
        IF random() < 0.35 THEN
            i := pool[1 + floor(random() * pool_n)::int];
            IF NOT p_loose[i] AND oh[i] > 0 THEN
                PERFORM pg_temp.mv(v_ts + interval '2 minutes', p_id[i], -1, 'DAMAGE', lastb[i], p_cost[i], p_pu[i], NULL, NULL,
                                   dmg_reason[1 + floor(random() * 5)::int], 'staff', c_um, 'damage:' || v_day || ':' || p_id[i]);
                oh[i] := oh[i] - 1;
            END IF;
        END IF;
        IF v_dow = 7 THEN
            used := '{}';
            FOR k2 IN 1..6 LOOP
                i := pool[1 + floor(random() * pool_n)::int];
                CONTINUE WHEN i = ANY(used);
                q := (ARRAY[-2, -1, -1, 1])[1 + floor(random() * 4)::int] * CASE WHEN p_loose[i] THEN 150 ELSE 1 END;
                CONTINUE WHEN oh[i] + q < 0;
                used := used || i;
                PERFORM pg_temp.mv(v_ts + interval '5 minutes', p_id[i], q, 'ADJUSTMENT_COUNT', NULL, NULL, p_pu[i], 'count_session',
                                   pg_temp.nid('cnt', 'count' || v_d), 'Physical count adjustment', 'staff', c_um,
                                   'count:' || pg_temp.nid('cnt', 'count' || v_d) || ':' || p_id[i]);
                oh[i] := oh[i] + q;
            END LOOP;
        END IF;
        IF v_d = c_days - 3 THEN
            FOR i IN 1..n LOOP
                IF p_scen[i] = 'out' AND oh[i] > 0 THEN
                    PERFORM pg_temp.mv(v_ts + interval '6 minutes', p_id[i], -oh[i], 'ADJUSTMENT_COUNT', NULL, NULL, p_pu[i], 'count_session',
                                       pg_temp.nid('cnt', 'countfix' || v_d), 'Count found less than system (damaged packs thrown out)', 'staff', c_um,
                                       'count:' || pg_temp.nid('cnt', 'countfix' || v_d) || ':' || p_id[i]);
                    oh[i] := 0;
                END IF;
            END LOOP;
        END IF;

        ---------------------------------------------------------------- night: reorder from distributors
        FOR j IN 1..sup_n LOOP
            needs := '{}'; qtys := '{}';
            FOR i IN 1..n LOOP
                CONTINUE WHEN p_sup[i] <> j OR onorder[i] OR p_scen[i] = 'dead' OR oh[i] > p_rop[i];
                CONTINUE WHEN p_scen[i] = 'out' AND v_d >= 35;          -- distributor out of stock, nothing comes
                q := p_roq[i];
                IF p_scen[i] = 'low' AND v_d >= c_days - 14 THEN        -- owner ordered short, ends the period low
                    CONTINUE WHEN v_d + sup_lead[j] >= c_days - 1;
                    q := ceil((p_eff[i] * (c_days - v_d - sup_lead[j]) + 0.5 * p_rop[i] - (oh[i] - p_eff[i] * sup_lead[j]))
                              / p_case[i]) * p_case[i];
                    CONTINUE WHEN q <= 0;
                END IF;
                needs := needs || i;
                qtys := qtys || q;
            END LOOP;
            CONTINUE WHEN cardinality(needs) = 0;
            po_no := po_no + 1;
            v_po := pg_temp.nid('po', 'po' || po_no);
            v_ts := v_day + time '22:40' + make_interval(mins => j);
            v_val := 0;
            FOR k2 IN 1..cardinality(needs) LOOP
                i := needs[k2]; q := qtys[k2];
                INSERT INTO procurement.po_items (id, po_id, tenant_id, product_id, order_qty, unit_cost_paise, line_cost_paise,
                                                  received_qty, cost_unit_qty, store_id)
                VALUES (pg_temp.nid('poi', v_po || ':' || i), v_po, c_t, p_id[i], q, p_cost[i],
                        pg_temp.lt(q, p_cost[i], p_pu[i]), 0, p_pu[i], c_s);
                INSERT INTO po_lines VALUES (po_no, i, q, pg_temp.nid('poi', v_po || ':' || i));
                v_val := v_val + pg_temp.lt(q, p_cost[i], p_pu[i]);
                onorder[i] := true;
            END LOOP;
            INSERT INTO procurement.purchase_orders (id, tenant_id, store_id, supplier_id, po_number, status, total_cost_paise,
                                                     expected_delivery_date, issued_at, created_by_user_id, notes, created_at, updated_at)
            VALUES (v_po, c_t, c_s, 'sup_demo_' || lpad(j::text, 2, '0'),
                    'PO-' || to_char(v_day, 'YYYYMMDD') || '-' || upper(right(v_po, 5)), 'issued', v_val,
                    v_start + v_d + sup_lead[j], v_ts, CASE WHEN v_dow IN (6, 7) THEN c_um ELSE c_uo END,
                    CASE WHEN j IN (3, 9) THEN 'Daily standing order' END, v_ts, v_ts);
            INSERT INTO po_open (k, po_id, sup, due_day, deliver_ts)
            VALUES (po_no, v_po, j, v_d + sup_lead[j],
                    (v_start + v_d + sup_lead[j]) + sup_at[j] + make_interval(mins => floor(random() * 40)::int));
        END LOOP;

        ---------------------------------------------------------------- day closing
        v_expected := c_float + cash_sales + cash_online - cash_exp - cash_sup;
        v_amt := (random() * 100)::int;
        v_diff := CASE WHEN v_amt < 80 THEN 0 WHEN v_amt < 94 THEN -(1 + floor(random() * 20)::int) * 1000
                       ELSE (1 + floor(random() * 5)::int) * 1000 END;
        v_closer := CASE WHEN v_dow IN (6, 7) THEN c_um ELSE c_uo END;
        INSERT INTO storeops.day_closings (id, tenant_id, store_id, business_date, opening_cash_paise, cash_sales_paise,
                                           cash_from_online_paise, cash_refunds_paise, cash_expenses_paise,
                                           cash_supplier_payments_paise, expected_cash_paise, counted_cash_paise,
                                           difference_paise, kept_in_drawer_paise, upi_paise, card_paise, note, status,
                                           closed_by, closed_at)
        VALUES (pg_temp.nid('close', v_day::text), c_t, c_s, v_day, c_float, cash_sales, cash_online, 0, cash_exp, cash_sup,
                v_expected, v_expected + v_diff, v_diff, c_float, upi_sales, card_sales,
                CASE WHEN v_diff < 0 THEN 'Short in drawer, counted twice' WHEN v_diff > 0 THEN 'Extra cash, probably change not given' END,
                'closed', v_closer, v_day + time '22:50');
        PERFORM pg_temp.act(v_day + time '22:50', v_closer, 'day_close', 'day_closing', pg_temp.nid('close', v_day::text),
                            'Closed the day. Cash counted ' || pg_temp.rs(v_expected + v_diff)
                            || CASE WHEN v_diff < 0 THEN ', short by ' || pg_temp.rs(-v_diff)
                                    WHEN v_diff > 0 THEN ', extra ' || pg_temp.rs(v_diff) ELSE ', matched' END,
                            v_expected + v_diff);
    END LOOP;

    ---------------------------------------------------------------- live orders right now
    FOR k2 IN 1..array_length(live_mins, 1) LOOP
        ord_no := ord_no + 1;
        v_oid := pg_temp.nid('ord', 'order' || ord_no);
        v_ts := v_now - make_interval(mins => live_mins[k2]);
        v_ci := 1 + ((k2 * 23) % c_n);
        v_fulf := live_fulf[k2];
        v_status := live_status[k2];
        nl := 2 + (k2 % 5);
        used := '{}'; v_line := 0; v_sub := 0; v_cnt := 0;
        WHILE v_line < nl AND v_cnt < 500 LOOP
            v_cnt := v_cnt + 1;
            i := pool[1 + floor(random() * pool_n)::int];
            CONTINUE WHEN i = ANY(used) OR p_scen[i] IN ('out', 'low');
            IF p_loose[i] THEN
                v_pk := (p_opts[i] ->> 1)::int; q := v_pk;
                v_lt := pg_temp.lt(v_pk, p_price[i], p_pu[i]);
                v_label := '1 x ' || pg_temp.wlabel(v_pk, p_unit[i]);
            ELSE
                q := 1 + (k2 + v_line) % 2; v_lt := q * p_price[i]; v_label := NULL;
            END IF;
            CONTINUE WHEN oh[i] < q + 2;
            oh[i] := oh[i] - q;
            used := used || i;
            v_line := v_line + 1;
            v_sub := v_sub + v_lt;
            INSERT INTO orders.order_items (id, order_id, tenant_id, product_id, name_snapshot, qty, unit_price_paise,
                                            line_total_paise, created_at, tax_paise, price_unit_qty, pack_label,
                                            cost_paise, cost_unit_qty, store_id)
            VALUES (pg_temp.nid('itm', v_oid || ':' || v_line), v_oid, c_t, p_id[i], p_name[i], q, p_price[i], v_lt, v_ts,
                    round(v_lt * p_gst[i] / (100.0 + p_gst[i])), p_pu[i], v_label, p_cost[i], p_pu[i], c_s);
            INSERT INTO inventory.reservations (id, tenant_id, store_id, order_id, product_id, qty, status, expires_at, created_at, updated_at)
            VALUES (pg_temp.nid('res', v_oid || ':' || i), c_t, c_s, v_oid, p_id[i], q, 'active', v_ts + interval '120 minutes', v_ts, v_ts);
        END LOOP;
        v_fee := CASE WHEN v_fulf = 'delivery' AND v_sub < 49900 THEN 2000 ELSE 0 END;
        v_t1 := v_ts + make_interval(mins => greatest(1, live_mins[k2] / 4));
        v_t2 := v_ts + make_interval(mins => greatest(2, live_mins[k2] * 2 / 3));
        INSERT INTO orders.orders (id, tenant_id, store_id, customer_id, channel, fulfillment, status, subtotal_paise,
                                   delivery_fee_paise, discount_paise, total_paise, payment_status, pickup_code,
                                   delivery_address, expires_at, idempotency_key, created_at, updated_at, collected_mode)
        VALUES (v_oid, c_t, c_s, c_id[v_ci], CASE WHEN k2 = 2 THEN 'mcp_agent' ELSE 'web' END, v_fulf, v_status, v_sub, v_fee, 0,
                v_sub + v_fee, 'pay_at_store',
                CASE WHEN v_fulf = 'pickup' THEN (100000 + floor(random() * 900000))::int::text END,
                CASE WHEN v_fulf = 'delivery' THEN c_addr[v_ci] END,
                CASE WHEN v_fulf = 'reserve' THEN v_ts + interval '120 minutes' END,
                'demo-' || v_oid, v_ts,
                CASE v_status WHEN 'CONFIRMED' THEN v_ts WHEN 'PICKING' THEN v_t1 WHEN 'RESERVED' THEN v_ts ELSE v_t2 END, NULL);
        INSERT INTO orders.order_events (order_id, tenant_id, from_status, to_status, actor_type, actor_id, note, created_at, store_id)
        SELECT v_oid, c_t, x.f, x.t, x.a, x.u, NULL, x.ts, c_s
        FROM (VALUES
            (1, NULL, CASE WHEN v_fulf = 'reserve' THEN 'RESERVED' ELSE 'CONFIRMED' END, 'customer', c_id[v_ci], v_ts),
            (2, 'CONFIRMED', 'PICKING', 'staff', c_ur, v_t1),
            (3, 'PICKING', v_status, 'staff', c_up, v_t2)
        ) x(step, f, t, a, u, ts)
        WHERE x.step = 1
           OR (x.step = 2 AND v_status IN ('PICKING', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY'))
           OR (x.step = 3 AND v_status IN ('READY_FOR_PICKUP', 'OUT_FOR_DELIVERY'));
    END LOOP;

    ---------------------------------------------------------------- draft purchase orders for items running low
    FOR j IN 1..sup_n LOOP
        needs := '{}';
        FOR i IN 1..n LOOP
            IF p_sup[i] = j AND NOT onorder[i] AND p_scen[i] IN ('low', 'out') THEN needs := needs || i; END IF;
        END LOOP;
        CONTINUE WHEN cardinality(needs) = 0;
        po_no := po_no + 1;
        v_po := pg_temp.nid('po', 'po' || po_no);
        v_ts := least(v_now - interval '40 minutes', current_date + time '09:15');
        v_val := 0;
        FOREACH i IN ARRAY needs LOOP
            INSERT INTO procurement.po_items (id, po_id, tenant_id, product_id, order_qty, unit_cost_paise, line_cost_paise,
                                              received_qty, cost_unit_qty, store_id)
            VALUES (pg_temp.nid('poi', v_po || ':' || i), v_po, c_t, p_id[i], p_roq[i], p_cost[i],
                    pg_temp.lt(p_roq[i], p_cost[i], p_pu[i]), 0, p_pu[i], c_s);
            v_val := v_val + pg_temp.lt(p_roq[i], p_cost[i], p_pu[i]);
        END LOOP;
        INSERT INTO procurement.purchase_orders (id, tenant_id, store_id, supplier_id, po_number, status, total_cost_paise,
                                                 expected_delivery_date, issued_at, created_by_user_id, notes, created_at, updated_at)
        VALUES (v_po, c_t, c_s, 'sup_demo_' || lpad(j::text, 2, '0'),
                'PO-' || to_char(current_date, 'YYYYMMDD') || '-' || upper(right(v_po, 5)), 'draft', v_val,
                current_date + sup_lead[j], NULL, c_um, 'Running low - check and send to distributor', v_ts, v_ts);
    END LOOP;

    RAISE NOTICE 'Simulated % counter bills, % online orders, % purchase orders, % goods receipts',
        bill_no, ord_no, po_no, grn_no;
END $sim$;

-- -----------------------------------------------------------------------------
-- 7. Hash-chain every stock movement in time order (same rules as inventory/app/audit.py)
-- -----------------------------------------------------------------------------
DO $chain$
DECLARE
    c_t CONSTANT text := 'ten_demo_sharma';
    c_s CONSTANT text := 'sto_demo_sharma';
    v_prev text := repeat('0', 64);
    v_last timestamptz := '-infinity';
    v_cts timestamptz;
    v_mid text;
    v_canon text;
    v_hash text;
    r record;
BEGIN
    FOR r IN SELECT * FROM mv_tmp ORDER BY ts, seq LOOP
        v_cts := greatest(r.ts, v_last + interval '1 millisecond');
        v_last := v_cts;
        v_mid := 'mov_' || substr(md5('cartpilot-demo:mov' || r.seq), 1, 24);
        v_canon := '{"actor_id":' || pg_temp.jn(r.actor_id)
                || ',"actor_type":' || pg_temp.jn(r.actor_type)
                || ',"batch_id":' || pg_temp.jn(r.batch_id)
                || ',"id":' || pg_temp.jn(v_mid)
                || ',"idempotency_key":' || pg_temp.jn(r.idem)
                || ',"product_id":' || pg_temp.jn(r.product_id)
                || ',"qty_delta":' || r.qty
                || ',"reason":' || pg_temp.jn(r.reason)
                || ',"ref_id":' || pg_temp.jn(r.ref_id)
                || ',"ref_type":' || pg_temp.jn(r.ref_type)
                || ',"store_id":' || pg_temp.jn(c_s)
                || ',"tenant_id":' || pg_temp.jn(c_t)
                || ',"type":' || pg_temp.jn(r.type)
                || ',"unit_cost_paise":' || COALESCE(r.ucost::text, 'null') || '}';
        v_hash := encode(digest(v_prev || v_canon, 'sha256'), 'hex');
        INSERT INTO inventory.stock_movements (id, tenant_id, store_id, product_id, qty_delta, type, batch_id, unit_cost_paise,
                                               ref_type, ref_id, reason, actor_type, actor_id, idempotency_key, prev_hash,
                                               hash, created_at, cost_unit_qty, occurred_at)
        VALUES (v_mid, c_t, c_s, r.product_id, r.qty, r.type, r.batch_id, r.ucost, r.ref_type, r.ref_id, r.reason,
                r.actor_type, r.actor_id, r.idem, v_prev, v_hash, v_cts, r.cu, r.ts);
        v_prev := v_hash;
    END LOOP;
    INSERT INTO inventory.store_chain_heads (store_id, tenant_id, last_hash, last_movement_id, updated_at)
    VALUES (c_s, c_t, v_prev, v_mid, now());
END $chain$;

-- -----------------------------------------------------------------------------
-- 8. Stock levels, batches, expiring items, open issues, read models
-- -----------------------------------------------------------------------------
INSERT INTO stock_levels (tenant_id, store_id, product_id, on_hand, reserved, version, updated_at)
SELECT 'ten_demo_sharma', 'sto_demo_sharma', product_id, sum(qty_delta), 0, count(*), max(created_at)
FROM stock_movements WHERE store_id = 'sto_demo_sharma' GROUP BY product_id;

UPDATE stock_levels sl SET reserved = x.q
FROM (SELECT product_id, sum(qty) AS q FROM reservations
      WHERE store_id = 'sto_demo_sharma' AND status = 'active' GROUP BY product_id) x
WHERE sl.store_id = 'sto_demo_sharma' AND sl.product_id = x.product_id;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM stock_levels WHERE store_id = 'sto_demo_sharma' AND (on_hand < 0 OR reserved > on_hand)) THEN
        RAISE EXCEPTION 'Demo seed produced negative or over-reserved stock';
    END IF;
END $$;

-- remaining stock sits in the newest batches (oldest sold first)
UPDATE batches b SET current_qty = x.cur, updated_at = now()
FROM (
    SELECT b2.id,
           greatest(0, least(b2.initial_qty, sl.on_hand - (sum(b2.initial_qty) OVER w - b2.initial_qty))) AS cur
    FROM batches b2
    JOIN stock_levels sl ON sl.store_id = b2.store_id AND sl.product_id = b2.product_id
    WHERE b2.store_id = 'sto_demo_sharma'
    WINDOW w AS (PARTITION BY b2.product_id ORDER BY b2.created_at DESC, b2.id ROWS UNBOUNDED PRECEDING)
) x
WHERE b.id = x.id;

-- a few items whose current stock expires in the next few days
WITH latest AS (
    SELECT DISTINCT ON (b.product_id) b.id, b.batch_number, b.product_id, si.idx
    FROM batches b JOIN si ON si.pid = b.product_id
    WHERE b.store_id = 'sto_demo_sharma' AND si.scen = 'exp' AND b.current_qty > 0
    ORDER BY b.product_id, b.created_at DESC
)
UPDATE batches b SET expiry_date = current_date + 3 + (l.idx % 4)
FROM latest l WHERE b.id = l.id;

UPDATE procurement.grn_items g SET expiry_date = b.expiry_date
FROM batches b JOIN si ON si.pid = b.product_id AND si.scen = 'exp'
WHERE g.store_id = 'sto_demo_sharma' AND g.product_id = b.product_id AND g.batch_number = b.batch_number;

-- customer problems on recent online orders
INSERT INTO orders.order_issues (id, tenant_id, store_id, order_id, customer_id, kind, item_ids, message, status,
                                 resolution, store_note, resolved_by, resolved_at, created_at, updated_at)
SELECT 'iss_demo_' || rn, o.tenant_id, o.store_id, o.id, o.customer_id,
       CASE rn WHEN 1 THEN 'missing_item' WHEN 2 THEN 'damaged_item' ELSE 'late' END,
       ARRAY[(SELECT oi.id FROM orders.order_items oi WHERE oi.order_id = o.id ORDER BY oi.id LIMIT 1)],
       CASE rn WHEN 1 THEN 'One item was not in my bag. Please send it.'
               WHEN 2 THEN 'The packet was torn when it reached me.'
               ELSE 'Delivery came 45 minutes late.' END,
       CASE rn WHEN 3 THEN 'resolved' ELSE 'open' END,
       CASE rn WHEN 3 THEN 'apology' END,
       CASE rn WHEN 3 THEN 'Called the customer and apologised. Rain delay.' END,
       CASE rn WHEN 3 THEN 'usr_demo_manager' END,
       CASE rn WHEN 3 THEN o.updated_at + interval '2 hours' END,
       o.updated_at + interval '40 minutes', o.updated_at + interval '40 minutes'
FROM (SELECT o.*, row_number() OVER (ORDER BY o.updated_at DESC) AS rn
      FROM orders.orders o
      WHERE o.store_id = 'sto_demo_sharma' AND o.status = 'COMPLETED' AND o.fulfillment = 'delivery'
        AND o.updated_at < now() - interval '3 hours') o
WHERE rn <= 3;

-- two counter bills billed offline today that need a price check
UPDATE pos.pos_sales SET price_source = 'offline_snapshot', needs_review = true,
       review_reason = 'Billed while offline, price may be old'
WHERE id IN (SELECT id FROM pos.pos_sales WHERE store_id = 'sto_demo_sharma' AND created_at >= current_date
             ORDER BY created_at OFFSET 5 LIMIT 2);

-- store rating from shopper reviews
UPDATE stores st SET rating_avg = x.avg, rating_count = x.cnt
FROM (SELECT round(avg(stars), 1) AS avg, count(*) AS cnt FROM market.order_ratings WHERE store_id = 'sto_demo_sharma') x
WHERE st.id = 'sto_demo_sharma';

-- inventory read model of selling rules
INSERT INTO sellable_rules (store_id, product_id, tenant_id, listed, active, unit, online_buffer, max_online_qty,
                            pack_options, default_online_buffer, category_id, store_settings, updated_at)
SELECT sp.store_id, sp.product_id, sp.tenant_id, sp.listed, sp.active, p.unit, sp.online_buffer, sp.max_online_qty,
       sp.pack_options, c.default_online_buffer, p.category_id, st.settings, now()
FROM store_products sp
JOIN products p ON p.id = sp.product_id
JOIN categories c ON c.id = p.category_id
JOIN stores st ON st.id = sp.store_id
WHERE sp.store_id = 'sto_demo_sharma';

-- marketplace read models
INSERT INTO market.store_directory (store_id, tenant_id, slug, name, phone, address_line, city, state, pincode, lat, lng,
                                    status, settings, updated_at, timezone, opening_hours, fulfillment_modes,
                                    delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count)
SELECT id, tenant_id, slug, name, phone, address_line, city, state, pincode, lat, lng, status, settings, now(), timezone,
       opening_hours, fulfillment_modes, delivery_radius_km, delivery_fee_paise, min_order_paise, rating_avg, rating_count
FROM stores WHERE id = 'sto_demo_sharma';

INSERT INTO market.listing_search (store_id, product_id, tenant_id, store_slug, store_name, store_lat, store_lng, store_status,
                                   product_name, brand, category_id, category_name, image_url, price_paise, availability,
                                   available_qty, visible, search_tsv, updated_at, mrp_paise, unit, price_unit_qty, pack_options)
SELECT sp.store_id, sp.product_id, sp.tenant_id, st.slug, st.name, st.lat, st.lng, st.status,
       p.name, p.brand, p.category_id, c.name, NULL, COALESCE(sp.online_price_paise, sp.price_paise),
       CASE WHEN a.avail <= 0 THEN 'out_of_stock' WHEN a.avail <= a.thresh THEN 'few_left' ELSE 'in_stock' END,
       greatest(a.avail, 0), sp.listed AND sp.active,
       setweight(to_tsvector('english', p.name), 'A') || setweight(to_tsvector('english', COALESCE(p.brand, '')), 'B')
         || setweight(to_tsvector('english', c.name), 'C'),
       now(), sp.mrp_paise, p.unit, sp.price_unit_qty, sp.pack_options
FROM store_products sp
JOIN products p ON p.id = sp.product_id
JOIN categories c ON c.id = p.category_id
JOIN stores st ON st.id = sp.store_id
JOIN stock_levels sl ON sl.store_id = sp.store_id AND sl.product_id = sp.product_id
CROSS JOIN LATERAL (
    SELECT sl.on_hand - sl.reserved - COALESCE(sp.online_buffer,
               CASE WHEN p.unit IN ('g', 'ml') THEN (st.settings->>'default_loose_buffer_g')::int END,
               c.default_online_buffer, (st.settings->>'default_online_buffer')::int, 1) AS avail,
           CASE WHEN p.unit IN ('g', 'ml') THEN (st.settings->>'few_left_loose_g')::int
                ELSE COALESCE(c.few_left_threshold, (st.settings->>'few_left_threshold')::int, 5) END AS thresh
) a
WHERE sp.store_id = 'sto_demo_sharma';

-- -----------------------------------------------------------------------------
-- 9. Summary
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    v_items int; v_bills int; v_sales bigint; v_orders int; v_live int; v_mov int; v_low int; v_out int; v_exp int;
    v_today bigint; v_due bigint;
BEGIN
    SELECT count(*) INTO v_items FROM store_products WHERE store_id = 'sto_demo_sharma';
    SELECT count(*), sum(total_paise) INTO v_bills, v_sales FROM pos.pos_sales WHERE store_id = 'sto_demo_sharma';
    SELECT COALESCE(sum(total_paise), 0) INTO v_today FROM pos.pos_sales WHERE store_id = 'sto_demo_sharma' AND created_at >= current_date;
    SELECT count(*) INTO v_orders FROM orders.orders WHERE store_id = 'sto_demo_sharma';
    SELECT count(*) INTO v_live FROM orders.orders WHERE store_id = 'sto_demo_sharma' AND status NOT IN ('COMPLETED', 'CANCELLED');
    SELECT count(*) INTO v_mov FROM stock_movements WHERE store_id = 'sto_demo_sharma';
    SELECT count(*) INTO v_low FROM stock_levels sl JOIN store_products sp USING (store_id, product_id)
        WHERE sl.store_id = 'sto_demo_sharma' AND sl.on_hand > 0 AND sl.on_hand <= sp.reorder_point;
    SELECT count(*) INTO v_out FROM stock_levels WHERE store_id = 'sto_demo_sharma' AND on_hand = 0;
    SELECT count(*) INTO v_exp FROM batches WHERE store_id = 'sto_demo_sharma' AND current_qty > 0 AND expiry_date <= current_date + 7;
    SELECT COALESCE((SELECT sum(gi.received_qty::numeric * gi.unit_cost_paise / gi.cost_unit_qty) FROM procurement.grn_items gi WHERE gi.store_id = 'sto_demo_sharma'), 0)
         - COALESCE((SELECT sum(amount_paise) FROM procurement.supplier_payments WHERE store_id = 'sto_demo_sharma'), 0)
      INTO v_due;
    RAISE NOTICE '--------------------------------------------------------------';
    RAISE NOTICE 'Sharma Super Kirana demo is ready';
    RAISE NOTICE '  items: %, counter bills: % (Rs %), today so far: Rs %', v_items, v_bills, round(v_sales / 100.0), round(v_today / 100.0);
    RAISE NOTICE '  online orders: % (% live right now), stock movements: %', v_orders, v_live, v_mov;
    RAISE NOTICE '  running low: %, out of stock: %, batches expiring within 7 days: %', v_low, v_out, v_exp;
    RAISE NOTICE '  owed to distributors: Rs %', round(v_due / 100.0);
    RAISE NOTICE '  login: owner@sharmakirana.in / Kirana@123';
    RAISE NOTICE '--------------------------------------------------------------';
END $$;

COMMIT;
