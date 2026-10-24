-- Stock ledger page support.
-- 1. Allow RETURN_TO_SUPPLIER (Buying → return goods to supplier was failing the type check).
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_type_check CHECK (type IN (
    'OPENING', 'RECEIPT', 'SALE_POS', 'SALE_ONLINE', 'RETURN',
    'ADJUSTMENT_COUNT', 'DAMAGE', 'EXPIRED', 'TRANSFER_OUT', 'TRANSFER_IN',
    'REPACK_OUT', 'REPACK_IN', 'SALE_UNRECORDED', 'RETURN_TO_SUPPLIER'
));

-- 2. Date-range reads for the ledger (by sale time, then by record time)
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_time
    ON stock_movements (store_id, (COALESCE(occurred_at, created_at)));

-- 3. Staff actions (order handover, stock fix, repack, supplier returns) record actor_type 'staff';
--    the original check only allowed 'user', so those stock movements were being rejected.
ALTER TABLE stock_movements DROP CONSTRAINT IF EXISTS stock_movements_actor_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_actor_type_check
    CHECK (actor_type IN ('user', 'staff', 'customer', 'agent', 'system', 'pos'));
