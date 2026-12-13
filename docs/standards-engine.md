# Standards Engine and the Claude connector (13 Dec 2026)

The Standards Engine is the owner's one library search (built and tested on the Mac, `All Standards Databse/Vector DB (Local)`).
On this server it runs as its own Docker project in `/opt/qe/standards-engine` (own Postgres, own index; nothing of the app's
database is used) and is joined to the app's compose network under the name `standards-engine`.

- `search_library` of the Claude connector (backend/services/mcp) asks the engine when `STANDARDS_ENGINE_URL` and
  `STANDARDS_ENGINE_KEY` are set in `deploy/oracle/.env`. The app's own search still runs first, as the user, so access
  stays as it was; its result is the answer when the engine is not set up, fails or takes more than 40 seconds.
- `get_standard_page` reads a page from the engine for a file the app's own index does not have yet.
- Ask AI in the app, the Library API and the LIMS still use the app's own search (`search_library_hybrid`).
- To switch the engine off: empty the two values in `.env`, then `docker compose ... up -d mcp`.

Measured on 13 Dec 2026 (322 test questions, 8 passages): app's own search 45.0 % of answers in the first three passages,
engine 86.6 %. The engine needs 6 to 11 seconds a question on this server (2 cores).
