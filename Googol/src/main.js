const { app, BrowserWindow, WebContentsView, ipcMain, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { autoUpdater } = require('electron-updater');
const { normalizeNavigation } = require('./navigation');

const CHROME_HEIGHT = 132;
const DEFAULT_HOME = 'brome://home';
const STORE_PATH = path.join(app.getPath('userData'), 'browser-data.json');

let window;
let activeTabId = null;
let nextTabId = 1;
let tabs = [];
let store = { bookmarks: [], history: [], downloads: [] };
let updateState = { status: 'idle', message: 'Updates are available in packaged builds.' };

function readStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const saved = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      store = {
        bookmarks: Array.isArray(saved.bookmarks) ? saved.bookmarks : [],
        history: Array.isArray(saved.history) ? saved.history : [],
        downloads: Array.isArray(saved.downloads) ? saved.downloads : []
      };
    }
  } catch (error) {
    console.error('Unable to read browser data:', error);
    store = { bookmarks: [], history: [], downloads: [] };
  }
}

function saveStore() {
  try {
    fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
    const temporaryPath = `${STORE_PATH}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(store, null, 2));
    fs.renameSync(temporaryPath, STORE_PATH);
  } catch (error) {
    console.error('Unable to save browser data:', error);
    sendToRenderer('browser:error', `Could not save browser data: ${error.message}`);
  }
}

function sendToRenderer(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function displayTitle(tab) {
  return tab.title || (tab.url === DEFAULT_HOME ? 'New tab' : tab.url);
}

function getSnapshot() {
  return {
    tabs: tabs.map(tab => ({
      id: tab.id,
      title: displayTitle(tab),
      url: tab.url,
      loading: tab.loading
    })),
    activeTabId,
    canGoBack: activeTab()?.view.webContents.navigationHistory.canGoBack() ?? false,
    canGoForward: activeTab()?.view.webContents.navigationHistory.canGoForward() ?? false,
    bookmarks: store.bookmarks,
    history: store.history,
    downloads: store.downloads,
    updates: updateState
  };
}

function activeTab() {
  return tabs.find(tab => tab.id === activeTabId);
}

function publishSnapshot() {
  sendToRenderer('browser:state', getSnapshot());
}

function internalPage(query = '') {
  const escapedQuery = query.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
  const title = query ? `Searching Googol for “${escapedQuery}”` : 'Googol';
  const content = query
    ? `<p class="notice">Googol is being built. Search is not available yet, and no other search engine is used.</p><p class="query">“${escapedQuery}”</p>`
    : '<p class="notice">An independent search index is planned. Googol will not show results until its own crawler and index are ready.</p>';

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
    *{box-sizing:border-box}body{margin:0;background:#fff;color:#202124;font:16px Arial,sans-serif;display:grid;min-height:100vh;place-items:center}
    main{text-align:center;width:min(620px,90vw);padding-bottom:10vh}.brand{font-size:64px;font-weight:600;letter-spacing:-5px;color:#4285f4}.brand span:nth-child(2){color:#ea4335}.brand span:nth-child(3){color:#fbbc05}.brand span:nth-child(4){color:#34a853}
    .search{margin:30px auto 18px;border:1px solid #dfe1e5;border-radius:28px;padding:14px 20px;box-shadow:0 1px 5px #20212420;color:#5f6368;text-align:left}.notice{font-size:14px;color:#5f6368;line-height:1.6}.query{font-weight:600}
    small{display:block;color:#9aa0a6;margin-top:45px}
  </style></head><body><main><div class="brand" aria-label="Googol"><span>G</span><span>o</span><span>o</span><span>g</span>ol</div><div class="search">${escapedQuery || 'Search Googol or enter a web address'}</div>${content}<small>Brome browser · Googol independent search</small></main></body></html>`;
}

function navigateTab(tab, input) {
  const destination = normalizeNavigation(input);
  if (destination.kind === 'url') {
    tab.url = destination.url;
    tab.title = destination.url;
    tab.view.webContents.loadURL(destination.url).catch(error => {
      if (!error.message.includes('ERR_ABORTED')) {
        sendToRenderer('browser:error', `Unable to open ${destination.url}: ${error.message}`);
      }
    });
  } else {
    const query = destination.kind === 'search' ? destination.query : '';
    tab.url = query ? `googol://search?q=${encodeURIComponent(query)}` : DEFAULT_HOME;
    tab.title = query ? `Googol: ${query}` : 'New tab';
    tab.view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(internalPage(query))}`);
  }
  tab.loading = true;
  publishSnapshot();
}

function createTab(input = DEFAULT_HOME, makeActive = true) {
  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const tab = { id: nextTabId++, view, title: 'New tab', url: DEFAULT_HOME, loading: false };
  tabs.push(tab);
  window.contentView.addChildView(view);

  const contents = view.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    createTab(url, true);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!url.startsWith('http:') && !url.startsWith('https:') && !url.startsWith('file:') && !url.startsWith('data:')) {
      event.preventDefault();
    }
  });
  contents.on('page-title-updated', (_event, title) => {
    tab.title = title;
    publishSnapshot();
  });
  contents.on('did-navigate', (_event, url) => {
    tab.url = url.startsWith('data:') ? tab.url : url;
    tab.loading = false;
    if (/^https?:/i.test(url)) {
      store.history.unshift({ url, title: tab.title, visitedAt: new Date().toISOString() });
      store.history = store.history.slice(0, 1000);
      saveStore();
    }
    publishSnapshot();
  });
  contents.on('did-navigate-in-page', (_event, url) => {
    if (/^https?:/i.test(url)) tab.url = url;
    publishSnapshot();
  });
  contents.on('did-start-loading', () => {
    tab.loading = true;
    publishSnapshot();
  });
  contents.on('did-stop-loading', () => {
    tab.loading = false;
    publishSnapshot();
  });
  contents.on('render-process-gone', (_event, details) => {
    sendToRenderer('browser:error', `A page stopped unexpectedly (${details.reason}).`);
  });
  contents.on('will-prevent-unload', event => event.preventDefault());

  if (makeActive) {
    activeTabId = tab.id;
    updateViewBounds();
  }
  navigateTab(tab, input);
  return tab;
}

function updateViewBounds() {
  const selected = activeTab();
  for (const tab of tabs) tab.view.setVisible(tab.id === activeTabId);
  if (!selected || !window) return;
  const [width, height] = window.getContentSize();
  selected.view.setBounds({
    x: 0,
    y: CHROME_HEIGHT,
    width: Math.max(0, width),
    height: Math.max(0, height - CHROME_HEIGHT)
  });
}

function setUpdateState(status, message) {
  updateState = { status, message };
  publishSnapshot();
}

function setupUpdater() {
  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.on('checking-for-update', () => setUpdateState('checking', 'Checking for Brome updates…'));
  autoUpdater.on('update-available', info => setUpdateState('available', `Brome ${info.version} is downloading.`));
  autoUpdater.on('update-not-available', () => setUpdateState('current', 'Brome is up to date.'));
  autoUpdater.on('download-progress', progress => {
    setUpdateState('downloading', `Downloading update: ${Math.round(progress.percent)}%`);
  });
  autoUpdater.on('update-downloaded', () => {
    setUpdateState('ready', 'Update downloaded. Restart Brome to install it.');
  });
  autoUpdater.on('error', error => {
    console.error('Brome updater error:', error);
    setUpdateState('error', `Update check failed: ${error.message}`);
  });
  autoUpdater.checkForUpdates().catch(error => {
    console.error('Brome updater check failed:', error);
    setUpdateState('error', `Update check failed: ${error.message}`);
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 760,
    minHeight: 540,
    backgroundColor: '#f8f9fa',
    title: 'Brome',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#e9edf3',
      symbolColor: '#202124',
      height: 44
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  window.on('resize', updateViewBounds);
  window.on('closed', () => { window = null; });
  window.webContents.on('did-finish-load', () => {
    createTab(DEFAULT_HOME);
    publishSnapshot();
    setupUpdater();
  });
}

ipcMain.handle('browser:get-state', () => getSnapshot());
ipcMain.handle('browser:navigate', (_event, input) => {
  const tab = activeTab();
  if (tab) navigateTab(tab, input);
});
ipcMain.handle('browser:new-tab', (_event, input) => createTab(input || DEFAULT_HOME));
ipcMain.handle('browser:select-tab', (_event, id) => {
  if (tabs.some(tab => tab.id === id)) {
    activeTabId = id;
    updateViewBounds();
    publishSnapshot();
  }
});
ipcMain.handle('browser:close-tab', (_event, id) => {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return;
  const [tab] = tabs.splice(index, 1);
  window.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (!tabs.length) createTab(DEFAULT_HOME);
  else if (activeTabId === id) {
    activeTabId = tabs[Math.min(index, tabs.length - 1)].id;
    updateViewBounds();
  }
  publishSnapshot();
});
ipcMain.handle('browser:back', () => activeTab()?.view.webContents.navigationHistory.goBack());
ipcMain.handle('browser:forward', () => activeTab()?.view.webContents.navigationHistory.goForward());
ipcMain.handle('browser:reload', () => activeTab()?.view.webContents.reload());
ipcMain.handle('browser:home', () => {
  const tab = activeTab();
  if (tab) navigateTab(tab, DEFAULT_HOME);
});
ipcMain.handle('browser:add-bookmark', () => {
  const tab = activeTab();
  if (!tab || !/^https?:/i.test(tab.url)) return;
  if (!store.bookmarks.some(bookmark => bookmark.url === tab.url)) {
    store.bookmarks.unshift({ title: tab.title, url: tab.url });
    saveStore();
  }
  publishSnapshot();
});
ipcMain.handle('browser:remove-bookmark', (_event, url) => {
  store.bookmarks = store.bookmarks.filter(bookmark => bookmark.url !== url);
  saveStore();
  publishSnapshot();
});
ipcMain.handle('browser:open-url', (_event, url) => {
  const tab = activeTab();
  if (tab) navigateTab(tab, url);
});
ipcMain.handle('browser:clear-history', () => {
  store.history = [];
  saveStore();
  publishSnapshot();
});
ipcMain.handle('browser:open-downloads-folder', () => shell.openPath(app.getPath('downloads')));
ipcMain.handle('browser:check-updates', async () => {
  if (!app.isPackaged) {
    setUpdateState('development', 'Remote updates are available after Brome is packaged and published.');
    return;
  }
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    setUpdateState('error', `Update check failed: ${error.message}`);
  }
});
ipcMain.handle('browser:restart-to-update', () => autoUpdater.quitAndInstall());
ipcMain.handle('browser:quit', () => app.quit());

app.whenReady().then(() => {
  readStore();
  session.defaultSession.on('will-download', (_event, item) => {
    const entry = {
      filename: item.getFilename(),
      url: item.getURL(),
      state: 'downloading',
      startedAt: new Date().toISOString()
    };
    store.downloads.unshift(entry);
    item.on('updated', (_event, state) => {
      entry.state = state === 'interrupted' ? 'interrupted' : 'downloading';
      entry.receivedBytes = item.getReceivedBytes();
      entry.totalBytes = item.getTotalBytes();
      publishSnapshot();
    });
    item.once('done', (_event, state) => {
      entry.state = state;
      entry.path = item.getSavePath();
      saveStore();
      publishSnapshot();
    });
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', saveStore);
