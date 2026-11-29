-- Every timestamp becomes timestamptz. v7 wrote UTC wall time into the naive
-- columns (the session time zone is UTC), so each value is read as UTC.
--
-- The column list comes from the catalog, not from a fixed list: databases
-- that v7 migrated from older releases carry legacy tables and columns that a
-- fresh v7.43.2 schema does not have. One ALTER per table rewrites it once.
DO $$
DECLARE
	target record;
BEGIN
	FOR target IN
		SELECT c.table_name,
			string_agg(
				format('ALTER COLUMN %1$I TYPE timestamptz USING %1$I AT TIME ZONE ''UTC''', c.column_name),
				', ' ORDER BY c.ordinal_position
			) AS changes
		FROM information_schema.columns c
		JOIN information_schema.tables t
			ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
		WHERE c.table_schema = 'public' AND c.data_type = 'timestamp without time zone'
		GROUP BY c.table_name
		ORDER BY c.table_name
	LOOP
		EXECUTE format('ALTER TABLE public.%I %s', target.table_name, target.changes);
	END LOOP;
END
$$;
