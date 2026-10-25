-- Attach service RLS policies for svc_identity and svc_monolith on identity tables
-- users, tenants, customers, customer_addresses, and otp_codes

DO $$
BEGIN
    -- users
    DROP POLICY IF EXISTS users_service_isolation ON identity.users;
    CREATE POLICY users_service_isolation ON identity.users
    FOR ALL TO svc_identity, svc_monolith
    USING (true)
    WITH CHECK (true);

    -- tenants
    DROP POLICY IF EXISTS tenants_service_isolation ON identity.tenants;
    CREATE POLICY tenants_service_isolation ON identity.tenants
    FOR ALL TO svc_identity, svc_monolith
    USING (true)
    WITH CHECK (true);

    -- customers
    DROP POLICY IF EXISTS customers_service_isolation ON identity.customers;
    CREATE POLICY customers_service_isolation ON identity.customers
    FOR ALL TO svc_identity, svc_monolith
    USING (true)
    WITH CHECK (true);

    -- customer_addresses
    DROP POLICY IF EXISTS customer_addresses_service_isolation ON identity.customer_addresses;
    CREATE POLICY customer_addresses_service_isolation ON identity.customer_addresses
    FOR ALL TO svc_identity, svc_monolith
    USING (true)
    WITH CHECK (true);

    -- otp_codes
    DROP POLICY IF EXISTS otp_codes_service_isolation ON identity.otp_codes;
    CREATE POLICY otp_codes_service_isolation ON identity.otp_codes
    FOR ALL TO svc_identity, svc_monolith
    USING (true)
    WITH CHECK (true);
END;
$$;
