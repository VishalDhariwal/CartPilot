-- Allow svc_identity to manage identity.outbox directly for tenancy and store lifecycle events
DROP POLICY IF EXISTS outbox_identity_policy ON identity.outbox;
CREATE POLICY outbox_identity_policy ON identity.outbox
FOR ALL TO svc_identity
USING (true) WITH CHECK (true);

