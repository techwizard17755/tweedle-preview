const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, dialog } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const { autoUpdater } = require('electron-updater');
const { normalizeNavigation, buildGoogolUrl } = require('./navigation');
const { serializeTabUrl, restoreSession, restoreTabUrl } = require('./session-state');
const { resolveBrowserShortcut } = require('./browser-shortcuts');
const { REMOTE_UI_URL, isTrustedUiUrl } = require('./remote-ui');

const CHROME_HEIGHT = 132;
const DEFAULT_HOME = 'brome://home';
const LOCAL_UI_PATH = path.join(__dirname, 'renderer', 'index.html');
const LOCAL_UI_URL = pathToFileURL(LOCAL_UI_PATH).href;
const STORE_PATH = path.join(app.getPath('userData'), 'browser-data.json');

try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

let googolUrl = process.env.GOOGOL_URL ? buildGoogolUrl(process.env.GOOGOL_URL) : null;
let googolService;
let googolShutdownStarted = false;

let window;
let activeTabId = null;
let nextTabId = 1;
let tabs = [];
let store = { bookmarks: [], history: [], downloads: [], openTabs: [], activeTabIndex: 0 };
let updateState = { status: 'idle', message: 'Updates are available in packaged builds.' };
let restoringTabs = false;
let browserUiInitialized = false;
let remoteUiFallbackMessage = '';
const recentlyClosedTabs = [];

function readStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const saved = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      store = {
        bookmarks: Array.isArray(saved.bookmarks) ? saved.bookmarks : [],
        history: Array.isArray(saved.history) ? saved.history : [],
        downloads: Array.isArray(saved.downloads) ? saved.downloads : [],
        openTabs: Array.isArray(saved.openTabs) ? saved.openTabs.filter(url => typeof url === 'string').slice(0, 100) : [],
        activeTabIndex: Number.isInteger(saved.activeTabIndex) ? Math.max(0, saved.activeTabIndex) : 0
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

function handleUi(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!window || event.sender !== window.webContents || !isTrustedUiUrl(event.senderFrame?.url, LOCAL_UI_URL)) {
      throw new Error('Rejected a request from an untrusted Brome interface.');
    }
    return handler(event, ...args);
  });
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

function persistTabs() {
  if (restoringTabs) return;
  const savedTabs = tabs
    .map(tab => ({ id: tab.id, url: serializeTabUrl(tab.url, googolUrl) }))
    .filter(tab => tab.url);
  store.openTabs = savedTabs.map(tab => tab.url);
  const activeIndex = savedTabs.findIndex(tab => tab.id === activeTabId);
  store.activeTabIndex = activeIndex < 0 ? 0 : activeIndex;
  saveStore();
}

function navigateTab(tab, input) {
  const destination = normalizeNavigation(input);
  const isSearch = destination.kind === 'search';
  const url = destination.kind === 'url'
    ? destination.url
    : isSearch ? buildGoogolUrl(googolUrl, destination.query) : buildGoogolUrl(googolUrl);
  tab.url = url;
  tab.title = isSearch ? `Googol: ${destination.query}` : url;
  persistTabs();
  tab.view.webContents.loadURL(url).catch(error => {
    if (!error.message.includes('ERR_ABORTED')) {
      sendToRenderer('browser:error', `Unable to open ${url}: ${error.message}`);
    }
  });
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
  contents.on('before-input-event', (event, input) => handleBrowserShortcut(event, input, tab));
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
    }
    persistTabs();
    publishSnapshot();
  });
  contents.on('did-navigate-in-page', (_event, url) => {
    if (/^https?:/i.test(url)) {
      tab.url = url;
      persistTabs();
    }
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

function selectTab(id) {
  if (!tabs.some(tab => tab.id === id)) return;
  activeTabId = id;
  updateViewBounds();
  persistTabs();
  publishSnapshot();
}

function closeTab(id) {
  const index = tabs.findIndex(tab => tab.id === id);
  if (index < 0) return;
  const [tab] = tabs.splice(index, 1);
  const lastUrl = serializeTabUrl(tab.url, googolUrl);
  if (lastUrl) recentlyClosedTabs.unshift(lastUrl);
  recentlyClosedTabs.splice(10);
  window.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  if (!tabs.length) createTab(DEFAULT_HOME);
  else if (activeTabId === id) {
    activeTabId = tabs[Math.min(index, tabs.length - 1)].id;
    updateViewBounds();
  }
  persistTabs();
  publishSnapshot();
}

function reopenLastClosedTab() {
  const savedUrl = recentlyClosedTabs.shift();
  const url = restoreTabUrl(savedUrl, googolUrl);
  if (url) createTab(url);
}

function selectAdjacentTab(direction) {
  const currentIndex = tabs.findIndex(tab => tab.id === activeTabId);
  if (currentIndex < 0 || tabs.length < 2) return;
  const nextIndex = (currentIndex + direction + tabs.length) % tabs.length;
  selectTab(tabs[nextIndex].id);
}

function handleBrowserShortcut(event, input, tab) {
  const command = resolveBrowserShortcut(input);
  if (!command) return;

  event.preventDefault();
  switch (command) {
    case 'focus-address':
    case 'history':
    case 'downloads':
    case 'settings':
      sendToRenderer('browser:command', command);
      break;
    case 'new-tab':
      createTab(DEFAULT_HOME);
      break;
    case 'reopen-tab':
      reopenLastClosedTab();
      break;
    case 'close-tab':
      closeTab(tab.id);
      break;
    case 'next-tab':
      selectAdjacentTab(1);
      break;
    case 'previous-tab':
      selectAdjacentTab(-1);
      break;
    case 'reload':
      tab.view.webContents.reload();
      break;
    case 'bookmark':
      if (/^https?:/i.test(tab.url) && !store.bookmarks.some(item => item.url === tab.url)) {
        store.bookmarks.unshift({ title: tab.title, url: tab.url });
        saveStore();
        publishSnapshot();
      }
      break;
    case 'back':
      if (tab.view.webContents.navigationHistory.canGoBack()) tab.view.webContents.navigationHistory.goBack();
      break;
    case 'forward':
      if (tab.view.webContents.navigationHistory.canGoForward()) tab.view.webContents.navigationHistory.goForward();
      break;
  }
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
    icon: path.join(__dirname, 'renderer', 'brome.ico'),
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
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUiUrl(url, LOCAL_UI_URL)) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedUiUrl(url, LOCAL_UI_URL)) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !isTrustedUiUrl(url, LOCAL_UI_URL)) {
      shell.openExternal(url).catch(error => console.error('Unable to open external link:', error));
    }
    return { action: 'deny' };
  });
  window.on('resize', updateViewBounds);
  window.on('closed', () => { window = null; });
  window.webContents.on('did-finish-load', () => {
    if (browserUiInitialized) {
      publishSnapshot();
      return;
    }
    browserUiInitialized = true;
    const session = restoreSession(store.openTabs, store.activeTabIndex, googolUrl);
    restoringTabs = true;
    try {
      for (const url of session.tabs) createTab(url, false);
    } finally {
      restoringTabs = false;
    }
    activeTabId = tabs[session.activeTabIndex].id;
    updateViewBounds();
    persistTabs();
    publishSnapshot();
    if (remoteUiFallbackMessage) sendToRenderer('browser:error', remoteUiFallbackMessage);
    setupUpdater();
  });
  loadBrowserUi().catch(error => {
    console.error('Unable to load Brome interface:', error);
    dialog.showErrorBox('Brome could not start', `Unable to load the browser interface: ${error.message}`);
    app.quit();
  });
}

async function loadBrowserUi() {
  try {
    const response = await fetch(REMOTE_UI_URL, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Remote interface returned HTTP ${response.status}.`);
    if (!isTrustedUiUrl(response.url, LOCAL_UI_URL)) throw new Error('Remote interface redirected outside its trusted location.');
    await window.loadURL(REMOTE_UI_URL);
  } catch (error) {
    remoteUiFallbackMessage = `Using the bundled Brome interface because the remote version could not be loaded: ${error.message}`;
    console.error(remoteUiFallbackMessage);
    await window.loadFile(LOCAL_UI_PATH);
  }
}

handleUi('browser:get-state', () => getSnapshot());
handleUi('browser:navigate', (_event, input) => {
  const tab = activeTab();
  if (tab) navigateTab(tab, input);
});
handleUi('browser:new-tab', (_event, input) => createTab(input || DEFAULT_HOME));
handleUi('browser:select-tab', (_event, id) => {
  selectTab(id);
});
handleUi('browser:close-tab', (_event, id) => {
  closeTab(id);
});
handleUi('browser:reopen-last-tab', () => reopenLastClosedTab());
handleUi('browser:back', () => activeTab()?.view.webContents.navigationHistory.goBack());
handleUi('browser:forward', () => activeTab()?.view.webContents.navigationHistory.goForward());
handleUi('browser:reload', () => activeTab()?.view.webContents.reload());
handleUi('browser:home', () => {
  const tab = activeTab();
  if (tab) navigateTab(tab, DEFAULT_HOME);
});
handleUi('browser:add-bookmark', () => {
  const tab = activeTab();
  if (!tab || !/^https?:/i.test(tab.url)) return;
  if (!store.bookmarks.some(bookmark => bookmark.url === tab.url)) {
    store.bookmarks.unshift({ title: tab.title, url: tab.url });
    saveStore();
  }
  publishSnapshot();
});
handleUi('browser:remove-bookmark', (_event, url) => {
  store.bookmarks = store.bookmarks.filter(bookmark => bookmark.url !== url);
  saveStore();
  publishSnapshot();
});
handleUi('browser:open-url', (_event, url) => {
  const tab = activeTab();
  if (tab) navigateTab(tab, url);
});
handleUi('browser:clear-history', () => {
  store.history = [];
  saveStore();
  publishSnapshot();
});
handleUi('browser:open-downloads-folder', () => shell.openPath(app.getPath('downloads')));
handleUi('browser:check-updates', async () => {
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
handleUi('browser:restart-to-update', () => autoUpdater.quitAndInstall());
handleUi('browser:quit', () => app.quit());

async function startApplication() {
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
  if (!googolUrl) {
    process.env.GOOGOL_EMBEDDED = '1';
    process.env.HOST = '127.0.0.1';
    process.env.PORT = '0';
    process.env.GOOGOL_DB_PATH = process.env.GOOGOL_DB_PATH
      || path.join(app.getPath('userData'), 'Googol', 'googol.sqlite');
    const servicePath = path.join(__dirname, '..', 'search', 'server.js');
    googolService = require(servicePath);
    const address = await googolService.ready;
    if (!address || typeof address === 'string') {
      throw new Error('Googol did not return a local server address.');
    }
    googolUrl = `http://127.0.0.1:${address.port}/`;
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.whenReady().then(startApplication).catch(error => {
  console.error('Unable to start Brome with Googol:', error);
  dialog.showErrorBox('Brome could not start', `Googol could not be started: ${error.message}`);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', event => {
  saveStore();
  if (!googolService || googolShutdownStarted) return;
  event.preventDefault();
  googolShutdownStarted = true;
  googolService.close().then(() => {
    googolService = null;
    app.quit();
  }).catch(error => {
    console.error('Unable to stop Googol cleanly:', error);
    app.exit(1);
  });
});
