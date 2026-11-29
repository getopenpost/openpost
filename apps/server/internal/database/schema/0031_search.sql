-- One search design for list endpoints.
--
-- Text people write (post titles and text, comments, messages, alt text,
-- design titles) uses full-text search: openpost_search_document() over the
-- openpost_search configuration (simple + unaccent), matched with
-- openpost_search_query(), which accepts web-search syntax ("phrases",
-- -exclusions, or) and treats every word as a prefix so search-as-you-type
-- finds "launch" from "launc".
--
-- Short identifiers (emails, names, handles, filenames, tag names) use
-- pg_trgm substring matching: openpost_unaccent(column) ILIKE
-- openpost_unaccent('%term%').
--
-- Both families use expression indexes rather than stored columns, so row
-- shapes, SELECT * scans and COPY stay unchanged. Queries must repeat the
-- indexed expression exactly; internal/textsearch builds them.

-- unaccent() is STABLE because its dictionary is looked up by name at run
-- time. Naming the dictionary by schema makes the wrapper safe to mark
-- IMMUTABLE for index expressions. The extension may live outside public.
DO $$
DECLARE
	extension_schema name;
BEGIN
	SELECT namespace.nspname INTO STRICT extension_schema
	FROM pg_extension extension
	JOIN pg_namespace namespace ON namespace.oid = extension.extnamespace
	WHERE extension.extname = 'unaccent';

	EXECUTE format($function$
		CREATE FUNCTION public.openpost_unaccent(value text) RETURNS text
		LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
		RETURN %1$I.unaccent(%2$L::regdictionary, value)
	$function$, extension_schema, format('%I.unaccent', extension_schema));

	EXECUTE 'CREATE TEXT SEARCH CONFIGURATION public.openpost_search (COPY = pg_catalog.simple)';
	EXECUTE format(
		'ALTER TEXT SEARCH CONFIGURATION public.openpost_search ALTER MAPPING FOR hword, hword_part, word WITH %I.unaccent, pg_catalog.simple',
		extension_schema
	);
END
$$;

CREATE FUNCTION public.openpost_search_document(value text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN to_tsvector('public.openpost_search'::regconfig, coalesce(value, ''));

-- websearch_to_tsquery() never fails on user input. Its normalized text form
-- is then reparsed with every lexeme marked as a prefix (:*). The cast keeps
-- lexemes verbatim, so hyphenated words keep their parts.
CREATE FUNCTION public.openpost_search_query(query text) RETURNS tsquery
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN regexp_replace(
	websearch_to_tsquery('public.openpost_search'::regconfig, query)::text,
	'''(\s|$)', ''':*\1', 'g'
)::tsquery;

-- Full-text indexes.
CREATE INDEX publications_search_idx ON publications
	USING gin (openpost_search_document(title || ' ' || source_text));
CREATE INDEX engagement_items_search_idx ON engagement_items
	USING gin (openpost_search_document(body));
CREATE INDEX conversations_search_idx ON conversations
	USING gin (openpost_search_document(last_message_preview));
CREATE INDEX direct_messages_search_idx ON direct_messages
	USING gin (openpost_search_document(body));
CREATE INDEX media_attachments_search_idx ON media_attachments
	USING gin (openpost_search_document(alt_text));
CREATE INDEX design_documents_search_idx ON design_documents
	USING gin (openpost_search_document(title));

-- Trigram indexes.
CREATE INDEX users_email_trgm_idx ON users
	USING gin (openpost_unaccent(email) gin_trgm_ops);
CREATE INDEX users_display_name_trgm_idx ON users
	USING gin (openpost_unaccent(display_name) gin_trgm_ops);
CREATE INDEX workspace_invitations_email_trgm_idx ON workspace_invitations
	USING gin (openpost_unaccent(email) gin_trgm_ops);
CREATE INDEX engagement_items_author_name_trgm_idx ON engagement_items
	USING gin (openpost_unaccent(author_name) gin_trgm_ops);
CREATE INDEX engagement_items_author_handle_trgm_idx ON engagement_items
	USING gin (openpost_unaccent(author_handle) gin_trgm_ops);
CREATE INDEX conversations_counterpart_name_trgm_idx ON conversations
	USING gin (openpost_unaccent(counterpart_name) gin_trgm_ops);
CREATE INDEX conversations_counterpart_handle_trgm_idx ON conversations
	USING gin (openpost_unaccent(counterpart_handle) gin_trgm_ops);
CREATE INDEX media_attachments_filename_trgm_idx ON media_attachments
	USING gin (openpost_unaccent(original_filename) gin_trgm_ops);
CREATE INDEX media_tags_name_trgm_idx ON media_tags
	USING gin (openpost_unaccent(name) gin_trgm_ops);
