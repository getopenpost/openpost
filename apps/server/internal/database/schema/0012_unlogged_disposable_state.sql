-- Disposable state skips the write-ahead log. After a PostgreSQL crash these
-- tables come back empty, which only resets rate-limit windows, drops cached
-- stock searches and inbox presence, and releases provider stream leases
-- (holders fail their next renewal and stop; receipts stay deduplicated).
-- They are also absent on physical replicas.
ALTER TABLE auth_rate_limits SET UNLOGGED;
ALTER TABLE feedback_rate_limit_windows SET UNLOGGED;
ALTER TABLE stock_search_cache SET UNLOGGED;
ALTER TABLE inbox_activity SET UNLOGGED;
ALTER TABLE provider_inbox_transport_leases SET UNLOGGED;
