# Brome + Googol

Brome is a Windows desktop browser. Googol is its independent web-search project. This repository now includes a runnable Googol website, its own crawler, a SQLite full-text index, result ranking, and a crawl dashboard.

Googol returns only pages it has crawled and indexed itself. It does not use or fall back to another search engine. A new database starts empty, so results appear only after you add seeds and run the crawler.

## Requirements

- Node.js 22.12 or newer
- npm
- Windows for building the Brome desktop installer

## Run the Googol website

```powershell
npm install
Copy-Item .env.example .env
npm run googol
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) for search or [http://127.0.0.1:8787/admin](http://127.0.0.1:8787/admin) for crawler administration. Add one or more public website seed URLs, then choose **Start crawling**. Crawling is opt-in. The crawler uses the honest `GoogolBot` user agent, checks robots.txt, honors crawl-delay, uses a one-request-at-a-time queue, and limits page size and crawl depth.

The index is stored in `search/data/googol.sqlite` using Node's built-in SQLite and FTS5 full-text search. Keep this data directory on persistent storage when hosting the service; it is ignored by Git.

### Configuration

Copy `.env.example` to `.env`. Useful settings:

- `PORT`: website port (default `8787`)
- `HOST`: listener address (default `127.0.0.1`)
- `GOOGOL_DB_PATH`: SQLite file path
- `GOOGOL_SEEDS`: optional comma-separated initial seed URLs
- `GOOGOL_CRAWL_DELAY_MS`: minimum per-site request delay, at least 1000 ms
- `GOOGOL_MAX_PAGES_PER_RUN`: crawl budget for each start (default `100`)
- `GOOGOL_MAX_PAGE_BYTES`: maximum downloaded response size
- `GOOGOL_MAX_DEPTH`: link depth from each seed
- `GOOGOL_RECRAWL_DAYS`: age before a page becomes eligible for scheduled recrawling

The server binds to localhost by default. To expose it publicly, set `HOST=0.0.0.0`, configure a long random `GOOGOL_ADMIN_TOKEN`, use HTTPS at the hosting layer, and provide persistent disk storage for the SQLite database. The admin dashboard then requires that token. Do not commit `.env` or the admin token. No public Googol service is deployed by this repository yet.

## Search behavior and current limits

- Web, image, news, and video filters show only matching metadata extracted from Googol-crawled pages.
- Search results are ranked using the local FTS5 index, title and heading matches, page quality, link counts, and freshness.
- Suggestions use the local search history and Googol's own indexed page titles.
- Pagination is computed from matching indexed pages. An empty index or no matches is shown clearly; no results are fabricated.
- Search statistics and crawl status are stored locally. The crawler serializes requests and blocks non-public IP destinations.
- This is an early, single-process search service, not a production-scale global index. Use a persistent host and monitor its disk and crawl queue before opening it to public traffic.

Run tests with:

```powershell
npm test
```

## Run Brome

```powershell
npm start
```

Brome starts its own local Googol search service automatically; there is no second terminal or separate install step. The service listens only on the local machine using an available port, and its index is saved in Brome's user-data folder so it persists between launches. The address bar sends search text to this index and opens web addresses directly. Searches never fall back to another provider.

Brome also restores your open tabs on the next launch and supports `Ctrl+L` (address bar), `Ctrl+T` (new tab), `Ctrl+Shift+T` (reopen closed tab), `Ctrl+Tab` (switch tabs), `Ctrl+W` (close tab), `Ctrl+R`/`F5` (reload), `Ctrl+D` (bookmark), `Ctrl+H` (history), and `Ctrl+J` (downloads).

To run Googol as a separate website instead, use `npm run googol`; this starts the web service at `http://127.0.0.1:8787`. Set `GOOGOL_URL` to a hosted Googol URL only if you want Brome to use that service instead of its built-in local one. Do not run two crawlers against the same SQLite database simultaneously.

### Remote Brome interface

The desktop shell loads the Brome interface from `https://techwizard17755.github.io/tweedle-preview/` and falls back to its bundled interface when the remote site is unavailable. Changes to `Googol/src/renderer/` are deployed by the GitHub Pages workflow, so interface styling and behavior can update without reinstalling. The remote interface is restricted to that trusted HTTPS origin before receiving the desktop API bridge.

This only updates the interface. Browser and Googol backend changes—including crawler and ranking logic—still require a Brome software update. Googol's crawler and SQLite index continue running locally; GitHub Pages does not host search data.

Build the Windows installer with `npm run build`. It creates a `Brome.exe` application and an installer named `Brome-Setup-<version>.exe`. Published GitHub Releases include the updater metadata, allowing installed copies to update on restart without reinstalling.

## Release updates

The public repository is `techwizard17755/tweedle-preview`. To publish a Brome release, increment the version in `package.json`, commit, and push a tag named `brome-v<version>`. The Windows GitHub Actions workflow runs tests, builds the installer, and publishes the installer, block map, and `latest.yml` to a public release.
