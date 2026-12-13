# Standards Engine: the one Standards Library search (13 Dec 2026)

The Standards Engine is the owner's library search (built and tested on the Mac, `All Standards Databse/Vector DB (Local)`).
On this server it runs as its own Docker project in `/opt/qe/standards-engine` (own Postgres, own index; nothing of the app's
database is used) and is joined to the app's compose network under the name `standards-engine`.

Owner's decision, 13 Dec 2026: every library search of the app goes to the engine, and the app's old search (chunks,
embeddings, `search_library_hybrid`, the `standards-embed` service) is removed. There is no second search behind it: when
the engine does not answer, the search says so.

| Where | How it asks the engine |
|---|---|
| Ask AI in the app (IS Files' Ask, Ask over the whole library) | `POST /functions/v1/standards/search` (signed-in staff; the caller must be able to read `standard_docs`) |
| Factory Test Report → Update Requirements: the grade's row and the section's row of a table, with column headings | `POST /functions/v1/standards/pages` (signed-in staff; the file must be in `standard_docs`) |
| Library API for the owner's other apps (`POST /library/search`, API key) | functions service, same engine call |
| Claude connector (`search_library`, and `get_standard_page` for a file the app's index does not have) | mcp service |

Settings: `STANDARDS_ENGINE_URL` (`http://standards-engine:8770`) and `STANDARDS_ENGINE_KEY` in `deploy/oracle/.env`, read by
the `functions` and `mcp` services. The key is made on the server with `python engine.py newkey <name>`.

Still the app's own tables: `standard_docs` and `standard_pages` (the file list, the PDFs opened from the app, the page text
that IS Files, Required Tests and the sample tables read) and the page word search `search_standard_pages`.

Measured on 13 Dec 2026 (322 test questions, 8 passages): the old search had the answer in the first three passages for
45.0 %, the engine for 86.6 %. The engine needs 6 to 11 seconds a question on this server (2 cores).
