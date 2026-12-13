-- Standards Library: the app's old search is removed (owner's decision, 13 Dec 2026).
--
-- Every library search (Ask AI, the Library API, the Claude connector) is answered by the Standards Engine since
-- PR 236 (docs/standards-engine.md); nothing in the app reads the chunks or these functions any more.
-- Removes: the search functions built on the chunks, and the chunks table with its embeddings (about 2.2 GB).
-- Keeps: standard_docs, standard_pages and search_standard_pages (the file list, the PDFs opened from the app, and
-- the page text IS Files, Required Tests and the sample tables read).
-- A copy of the table and of the functions was saved on the server before this ran:
-- /opt/qe/standards-engine/old-qe-search/. Safe to run again.

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DROP FUNCTION IF EXISTS public.search_library_hybrid(text, text, text, integer, integer, boolean, text[]);
DROP FUNCTION IF EXISTS public.search_library_chunks(text, integer, integer, boolean, text[]);
DROP FUNCTION IF EXISTS public.search_standard_chunks(text[], text, integer);
DROP FUNCTION IF EXISTS public.library_query_regulatory(text);
DROP TABLE IF EXISTS public.standard_chunks;
