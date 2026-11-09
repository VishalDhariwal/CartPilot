-- Grant USAGE on schema identity and SELECT on published cross-schema views to svc_copilot
-- per Spec 16 §3.3 (v_store_profile and v_staff_names)

GRANT USAGE ON SCHEMA identity TO svc_copilot;
GRANT SELECT ON identity.v_store_profile, identity.v_staff_names TO svc_copilot;
