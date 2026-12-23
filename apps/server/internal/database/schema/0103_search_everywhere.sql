-- Search that works in every language OpenPost ships in, and that reads the
-- same on every database.
--
-- 0031 relied on the database locale to change case and to tell letters from
-- punctuation. The bundled server runs in the C locale, where only ASCII has
-- either. It also read a run of Japanese, Chinese or Korean as one word, so
-- only its beginning could be found.
--
-- Both sides of a match now go through the same steps: compatibility forms and
-- decomposed accents are unified, accents and case go, Arabic letter variants
-- and the article are unified, and a run of Japanese, Chinese or Korean becomes
-- its overlapping pairs of characters. A query asks for those pairs in order.
DO $$
DECLARE
	extension_schema name;
	case_rules text;
BEGIN
	SELECT namespace.nspname INTO STRICT extension_schema
	FROM pg_extension extension
	JOIN pg_namespace namespace ON namespace.oid = extension.extnamespace
	WHERE extension.extname = 'unaccent';

	-- A server built without ICU keeps the rules of its own locale.
	SELECT format('COLLATE pg_catalog.%I', collname) INTO case_rules
	FROM pg_collation WHERE collname IN ('und-x-icu', 'pg_c_utf8') AND collnamespace = 'pg_catalog'::regnamespace
	ORDER BY collname DESC LIMIT 1;

	EXECUTE format($function$
		CREATE OR REPLACE FUNCTION public.openpost_unaccent(value text) RETURNS text
		LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
		RETURN lower(%1$I.unaccent(%2$L::regdictionary, normalize(value, NFKC)) %3$s)
	$function$, extension_schema, format('%I.unaccent', extension_schema), coalesce(case_rules, ''));
END
$$;

-- The cost tells the planner to read an index rather than every row again. With
-- the default, a word found in most posts took 30 times longer.
CREATE FUNCTION public.openpost_search_words(value text) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE COST 4000 AS $$
DECLARE
	words text := public.openpost_unaccent(value);
BEGIN
	-- Plain ASCII needs none of the rest, and most text is.
	IF octet_length(words) = char_length(words) THEN
		RETURN words;
	END IF;
	words := regexp_replace(words, '[\u00a0-\u00bf\u060c\u061b\u061f\u2000-\u2bff\u3000-\u3004\u3008-\u3030\u303d-\u303f\u30fb\ufe00-\ufe6f\U0001f000-\U0001faff]+', ' ', 'g');
	IF words ~ '[\u0600-\u06ff]' THEN
		words := translate(words, 'أإآٱىةـًٌٍَُِّْ', 'اااايه');
		words := regexp_replace(words, '(^|[^\u0621-\u06d3])و?ال([\u0621-\u06d3]{2})', '\1\2', 'g');
	END IF;
	IF words ~ '[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]' THEN
		-- Double every character, drop the first of each run, then read in twos.
		words := regexp_replace(words, '([\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff])', '\1\1', 'g');
		words := regexp_replace(words, '(^|[^\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff])[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]', '\1 ', 'g');
		words := regexp_replace(words, '([\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]{1,2})', '\1 ', 'g');
	END IF;
	RETURN words;
END
$$;

CREATE OR REPLACE FUNCTION public.openpost_search_document(value text) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN to_tsvector('public.openpost_search'::regconfig, public.openpost_search_words(coalesce(value, '')));

-- The pairs of one run are a phrase, unless the person already wrote phrases.
-- The last character of a run needs no pair of its own.
CREATE OR REPLACE FUNCTION public.openpost_search_query(query text) RETURNS tsquery
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN regexp_replace(
	websearch_to_tsquery('public.openpost_search'::regconfig, CASE WHEN query LIKE '%"%'
		THEN public.openpost_search_words(query)
		ELSE regexp_replace(
			regexp_replace(public.openpost_search_words(query),
				'((?:[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]{2} +)+)(?:[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff](?= |$))?', ' "\1" ', 'g'),
			'- +"', '-"', 'g')
		END)::text,
	'''(\s|$)', ''':*\1', 'g'
)::tsquery;

-- The indexes hold what the old functions returned.
REINDEX INDEX publications_search_idx;
REINDEX INDEX direct_messages_search_idx;
REINDEX INDEX design_documents_search_idx;
REINDEX INDEX users_email_trgm_idx;
REINDEX INDEX users_display_name_trgm_idx;
REINDEX INDEX workspace_invitations_email_trgm_idx;
REINDEX INDEX engagement_items_author_name_trgm_idx;
REINDEX INDEX engagement_items_author_handle_trgm_idx;
REINDEX INDEX conversations_counterpart_name_trgm_idx;
REINDEX INDEX conversations_counterpart_handle_trgm_idx;
REINDEX INDEX media_attachments_filename_trgm_idx;
REINDEX INDEX media_tags_name_trgm_idx;

-- A comment is also who wrote it, a file also its name, and a note also where it
-- came from. One index per table answers all of it. internal/textsearch holds
-- the same expressions.
DROP INDEX engagement_items_search_idx;
CREATE INDEX engagement_items_search_idx ON engagement_items
	USING gin (openpost_search_document(body || ' ' || author_name || ' ' || author_handle));
DROP INDEX conversations_search_idx;
CREATE INDEX conversations_search_idx ON conversations
	USING gin (openpost_search_document(counterpart_name || ' ' || counterpart_handle || ' ' || last_message_preview));
DROP INDEX media_attachments_search_idx;
CREATE INDEX media_attachments_search_idx ON media_attachments
	USING gin (openpost_search_document(coalesce(alt_text, '') || ' ' || translate(coalesce(original_filename, ''), '/.:-_=&#%+', '          ')));
DROP INDEX scratchpad_text_idx;
CREATE INDEX scratchpad_text_idx ON scratchpad_items
	USING gin (openpost_search_document(text || ' ' || draft_text || ' ' || source_excerpt || ' ' || source_author || ' ' || translate(source_url, '/.:-_=&#%+', '          ')));

-- A post is also its later thread parts and what each network says differently.
CREATE INDEX publication_segments_search_idx ON publication_segments
	USING gin (openpost_search_document(title || ' ' || body || ' ' || description));
CREATE INDEX rendition_segments_search_idx ON rendition_segments
	USING gin (openpost_search_document(title || ' ' || body || ' ' || description))
	WHERE body_override IS NOT NULL OR title_override IS NOT NULL OR description_override IS NOT NULL OR source_overrides_json <> '[]';

CREATE INDEX tracked_links_search_idx ON tracked_links
	USING gin (openpost_search_document(title || ' ' || campaign || ' ' || tags::text || ' ' || translate(domain || ' ' || slug || ' ' || destination, '/.:-_=&#%+', '          ')));
