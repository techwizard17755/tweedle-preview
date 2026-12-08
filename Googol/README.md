# Brome + Googol

Brome is an Electron desktop browser. Googol is the planned independent search engine built into it. This repository currently implements **Phase 1: the desktop browser shell**; Googol search results, crawling, indexing, backend services, and administration are not yet implemented. Until those systems are ready, searching from the address bar displays an explicit status page and never falls back to another search engine.

## Requirements

- Node.js 20.19+ or 22.12+
- npm
- Windows for the packaged `Brome.exe` / installer

## Develop

```powershell
npm install
npm start
```

The browser shell includes multiple tabs, URL navigation, back/forward/reload/home, bookmarks, persistent browsing history, downloads, keyboard shortcuts, and a settings panel. Browser state is stored in Electron's user-data directory, not in the project folder.

Run the navigation tests with `npm test`.

## Build for Windows

```powershell
npm run build
```

The build produces a Windows installer named `Brome-Setup-<version>.exe` in `dist`. The installed application executable is named **`Brome.exe`**. The installer creates Start Menu and desktop shortcuts.

## Remote updates

Packaged builds use `electron-updater` and the GitHub Releases provider configured in `package.json` (`techwizard17755/tweedle-preview`). The Settings panel can check for updates; available releases download in the background and install when the user restarts Brome. Development builds report that updates require a packaged release.

The repository is public. To publish a release, increment the version in `package.json`, commit the change, and push a tag named `brome-v<version>` (for example, `brome-v0.1.2`). The Windows release workflow runs the tests, builds the installer, and publishes the installer, `.blockmap`, and `latest.yml` to a **published GitHub Release**. Users can download the installer from that release or update an installed Brome through the app without reinstalling. Never commit a publishing token or secret.

## Project phases

1. **Browser shell:** implemented in this phase.
2. Googol homepage and search results UI.
3. Independent, robots-aware crawler.
4. Persistent search index and database.
5. Search and ranking over Googol's own index.
6. Connect the browser to the Googol service.
7. Search administration dashboard.
8. End-to-end testing and hardening.

No search index, crawler, server, or database is claimed to exist yet.
