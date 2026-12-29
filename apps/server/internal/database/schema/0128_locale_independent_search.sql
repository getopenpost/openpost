-- Full-text search that does not depend on the database's libc LC_CTYPE.
--
-- PostgreSQL's built-in default text search parser classifies letters through
-- the database locale's iswalpha/iswalnum. On macOS with libc en_US.UTF-8,
-- CJK, Arabic and several other scripts are classified as blank tokens and
-- dropped by to_tsvector() and websearch_to_tsquery().
--
-- openpost_search_words() already normalizes compatibility forms, folds case
-- and accents with a locale-independent collation, strips Unicode punctuation
-- and splits CJK into overlapping pairs. Building the tsvector and tsquery
-- directly from those tokens keeps every language working identically across
-- C, C.UTF-8, ICU and libc locales on Linux and macOS.

CREATE OR REPLACE FUNCTION public.openpost_search_document(value text) RETURNS tsvector
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE COST 4000 AS $$
DECLARE
	result text;
BEGIN
	SELECT string_agg('''' || token || ''':' || LEAST(position, 16383), ' ')
	INTO result
	FROM regexp_split_to_table(
		public.openpost_search_words(coalesce(value, '')),
		'[^0-9a-z\u0080-\U0010ffff]+'
	) WITH ORDINALITY AS part(token, position)
	WHERE token <> '' AND octet_length(token) <= 2046;

	RETURN coalesce(result, '')::tsvector;
END
$$;

CREATE OR REPLACE FUNCTION public.openpost_search_query(query text) RETURNS tsquery
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
	prepared text := public.openpost_unaccent(query);
	parts text[] := string_to_array(prepared, '"');
	part_count int := coalesce(array_length(parts, 1), 0);
	idx int;
	segment text;
	field text;
	words text;
	clause text;
	token_count int;
	negated boolean;
	negated_next boolean := false;
	pending_or boolean := false;
	result text := '';
BEGIN
	FOR idx IN 1..part_count LOOP
		segment := parts[idx];
		IF idx % 2 = 0 AND idx < part_count THEN
			negated := negated_next;
			negated_next := false;
			words := public.openpost_search_words(segment);
			SELECT string_agg('''' || token || ''':*', ' <-> ' ORDER BY position), count(*)
			INTO clause, token_count
			FROM regexp_split_to_table(words, '[^0-9a-z\u0080-\U0010ffff]+') WITH ORDINALITY AS part(token, position)
			WHERE token <> '' AND octet_length(token) <= 2046;
			IF token_count > 0 THEN
				IF token_count > 1 THEN
					clause := '(' || clause || ')';
				END IF;
				IF negated THEN
					clause := '!' || clause;
				END IF;
				IF result = '' THEN
					result := clause;
				ELSIF pending_or THEN
					result := result || ' | ' || clause;
				ELSE
					result := result || ' & ' || clause;
				END IF;
				pending_or := false;
			END IF;
		ELSE
			IF idx + 1 < part_count AND segment ~ '(^|[ \t\r\n])-+$' THEN
				negated_next := true;
				segment := regexp_replace(segment, '(^|[ \t\r\n])-+$', '\1');
			END IF;
			IF octet_length(segment) <> char_length(segment) THEN
				segment := regexp_replace(segment, '[\u00a0-\u00bf\u060c\u061b\u061f\u2000-\u2bff\u3000-\u3004\u3008-\u3030\u303d-\u303f\u30fb\ufe00-\ufe6f\U0001f000-\U0001faff]+', ' ', 'g');
			END IF;
			segment := regexp_replace(segment, '[^-0-9a-z\u0080-\U0010ffff]+', ' ', 'g');
			FOR field IN
				SELECT part
				FROM regexp_split_to_table(segment, ' +') AS part
				WHERE part <> ''
			LOOP
				IF field = 'or' THEN
					IF result <> '' THEN
						pending_or := true;
					END IF;
					CONTINUE;
				END IF;
				negated := left(field, 1) = '-';
				IF negated THEN
					field := ltrim(field, '-');
				END IF;
				IF field = '' THEN
					CONTINUE;
				END IF;
				words := public.openpost_search_words(field);
				IF words ~ '[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]' THEN
					words := regexp_replace(
						words,
						'((?:[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]{2} +)+)[\u3005\u3041-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff] *$',
						'\1'
					);
				END IF;
				SELECT string_agg('''' || token || ''':*', ' <-> ' ORDER BY position), count(*)
				INTO clause, token_count
				FROM regexp_split_to_table(words, '[^0-9a-z\u0080-\U0010ffff]+') WITH ORDINALITY AS part(token, position)
				WHERE token <> '' AND octet_length(token) <= 2046;
				IF token_count > 0 THEN
					IF token_count > 1 THEN
						clause := '(' || clause || ')';
					END IF;
					IF negated THEN
						clause := '!' || clause;
					END IF;
					IF result = '' THEN
						result := clause;
					ELSIF pending_or THEN
						result := result || ' | ' || clause;
					ELSE
						result := result || ' & ' || clause;
					END IF;
					pending_or := false;
				END IF;
			END LOOP;
		END IF;
	END LOOP;
	RETURN result::tsquery;
END
$$;

-- Rebuild every full-text index so stored vectors match the new tokenizer.
REINDEX INDEX conversations_search_idx;
REINDEX INDEX design_documents_search_idx;
REINDEX INDEX direct_messages_search_idx;
REINDEX INDEX engagement_items_search_idx;
REINDEX INDEX media_attachments_search_idx;
REINDEX INDEX publication_segments_search_idx;
REINDEX INDEX publications_search_idx;
REINDEX INDEX rendition_segments_search_idx;
REINDEX INDEX scratchpad_text_idx;
REINDEX INDEX tracked_links_search_idx;
