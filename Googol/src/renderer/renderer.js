const elements = {
  tabs: document.getElementById('tabs'),
  address: document.getElementById('address'),
  addressForm: document.getElementById('address-form'),
  bookmarks: document.getElementById('bookmarks'),
  panel: document.getElementById('panel'),
  toast: document.getElementById('toast'),
  pageArea: document.getElementById('page-area'),
  bookmark: document.getElementById('bookmark'),
  back: document.getElementById('back'),
  forward: document.getElementById('forward')
};

let browserState = {
  tabs: [], activeTabId: null, canGoBack: false, canGoForward: false,
  bookmarks: [], history: [], downloads: [], updates: { status: 'idle', message: '' }
};
let toastTimer;

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.add('hidden'), 4200);
}

function activeTab() {
  return browserState.tabs.find(tab => tab.id === browserState.activeTabId);
}

function renderTabs() {
  elements.tabs.replaceChildren();
  for (const tab of browserState.tabs) {
    const button = document.createElement('button');
    button.className = `tab${tab.id === browserState.activeTabId ? ' active' : ''}`;
    button.title = tab.title;
    button.addEventListener('click', () => window.brome.selectTab(tab.id));

    const indicator = document.createElement('span');
    indicator.className = 'tab-indicator';
    indicator.textContent = tab.loading ? '●' : '◉';
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.title;
    const close = document.createElement('span');
    close.className = 'tab-close';
    close.setAttribute('role', 'button');
    close.setAttribute('aria-label', `Close ${tab.title}`);
    close.textContent = '×';
    close.addEventListener('click', event => {
      event.stopPropagation();
      window.brome.closeTab(tab.id);
    });
    button.append(indicator, title, close);
    elements.tabs.append(button);
  }
}

function renderBookmarks() {
  elements.bookmarks.replaceChildren();
  for (const bookmark of browserState.bookmarks.slice(0, 12)) {
    const button = document.createElement('button');
    button.className = 'bookmark-item';
    button.textContent = bookmark.title || bookmark.url;
    button.title = bookmark.url;
    button.addEventListener('click', () => window.brome.openUrl(bookmark.url));
    elements.bookmarks.append(button);
  }
}

function renderState(state) {
  browserState = state;
  renderTabs();
  renderBookmarks();
  elements.back.disabled = !state.canGoBack;
  elements.forward.disabled = !state.canGoForward;
  const tab = activeTab();
  if (tab && document.activeElement !== elements.address) {
    elements.address.value = tab.url.startsWith('googol://') ? new URL(tab.url).searchParams.get('q') : tab.url === 'brome://home' ? '' : tab.url;
  }
  const saved = tab && state.bookmarks.some(bookmark => bookmark.url === tab.url);
  elements.bookmark.classList.toggle('saved', Boolean(saved));
  elements.bookmark.textContent = saved ? '★' : '☆';
  if (!elements.panel.classList.contains('hidden') && elements.panel.dataset.view === 'settings') {
    showSettings();
  }
}

function panelHeader(title, actionText, onAction) {
  const header = document.createElement('div');
  header.className = 'panel-heading';
  const heading = document.createElement('h2');
  heading.textContent = title;
  header.append(heading);
  if (actionText) {
    const action = document.createElement('button');
    action.textContent = actionText;
    action.addEventListener('click', onAction);
    header.append(action);
  } else {
    const close = document.createElement('button');
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close panel');
    close.addEventListener('click', hidePanel);
    header.append(close);
  }
  return header;
}

function addEntry(container, titleText, urlText, onClick, metaText) {
  const entry = document.createElement('button');
  entry.className = 'panel-entry';
  const title = document.createElement('span');
  title.className = 'entry-title';
  title.textContent = titleText || urlText;
  entry.append(title);
  if (urlText) {
    const url = document.createElement('span');
    url.className = 'entry-url';
    url.textContent = urlText;
    entry.append(url);
  }
  if (metaText) {
    const meta = document.createElement('span');
    meta.className = 'entry-meta';
    meta.textContent = metaText;
    entry.append(meta);
  }
  entry.addEventListener('click', onClick);
  container.append(entry);
}

function showPanel(title, build, actionText, onAction) {
  elements.panel.replaceChildren(panelHeader(title, actionText, onAction));
  elements.panel.dataset.view = title === 'Brome settings' ? 'settings' : 'other';
  build(elements.panel);
  elements.panel.classList.remove('hidden');
}

function hidePanel() {
  elements.panel.classList.add('hidden');
}

function showHistory() {
  showPanel('History', panel => {
    if (!browserState.history.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Pages you visit will appear here.';
      panel.append(empty);
    }
    for (const item of browserState.history.slice(0, 100)) {
      addEntry(panel, item.title, item.url, () => {
        window.brome.openUrl(item.url);
        hidePanel();
      }, new Date(item.visitedAt).toLocaleString());
    }
  }, 'Clear', async () => {
    await window.brome.clearHistory();
    showHistory();
  });
}

function showDownloads() {
  showPanel('Downloads', panel => {
    if (!browserState.downloads.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = 'Your downloads will appear here.';
      panel.append(empty);
    }
    for (const item of browserState.downloads.slice(0, 80)) {
      addEntry(panel, item.filename, item.path || item.url, () => {}, item.state);
    }
    const folder = document.createElement('button');
    folder.className = 'secondary';
    folder.textContent = 'Open downloads folder';
    folder.addEventListener('click', () => window.brome.openDownloadsFolder());
    panel.append(folder);
  });
}

function showSettings() {
  showPanel('Brome settings', panel => {
    const section = document.createElement('section');
    section.className = 'panel-section';
    const heading = document.createElement('h3');
    heading.textContent = 'Software updates';
    const message = document.createElement('p');
    message.className = 'update-message';
    message.textContent = browserState.updates.message || 'Check for updates.';
    section.append(heading, message);
    if (browserState.updates.status === 'ready') {
      const restart = document.createElement('button');
      restart.className = 'secondary';
      restart.textContent = 'Restart to update';
      restart.addEventListener('click', () => window.brome.restartToUpdate());
      section.append(restart);
    } else {
      const check = document.createElement('button');
      check.className = 'secondary';
      check.textContent = 'Check for updates';
      check.addEventListener('click', async () => {
        await window.brome.checkUpdates();
        showSettings();
      });
      section.append(check);
    }
    panel.append(section);

    const about = document.createElement('section');
    about.className = 'panel-section';
    const aboutHeading = document.createElement('h3');
    aboutHeading.textContent = 'About Brome';
    const aboutText = document.createElement('p');
    aboutText.className = 'update-message';
    aboutText.textContent = 'A desktop browser with Googol, an independent search project.';
    about.append(aboutHeading, aboutText);
    panel.append(about);
  });
}

elements.addressForm.addEventListener('submit', event => {
  event.preventDefault();
  window.brome.navigate(elements.address.value);
  elements.address.blur();
});
document.getElementById('new-tab').addEventListener('click', () => window.brome.newTab());
document.getElementById('back').addEventListener('click', () => window.brome.back());
document.getElementById('forward').addEventListener('click', () => window.brome.forward());
document.getElementById('reload').addEventListener('click', () => window.brome.reload());
document.getElementById('home').addEventListener('click', () => window.brome.home());
elements.bookmark.addEventListener('click', () => {
  const tab = activeTab();
  if (!tab || !/^https?:/i.test(tab.url)) return;
  const saved = browserState.bookmarks.some(bookmark => bookmark.url === tab.url);
  if (saved) window.brome.removeBookmark(tab.url);
  else window.brome.addBookmark();
});
document.getElementById('history').addEventListener('click', showHistory);
document.getElementById('downloads').addEventListener('click', showDownloads);
document.getElementById('settings').addEventListener('click', showSettings);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') hidePanel();
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (modifier && key === 'l') {
    event.preventDefault();
    elements.address.focus();
    elements.address.select();
  }
  if (modifier && event.shiftKey && key === 't') {
    event.preventDefault();
    window.brome.reopenLastTab();
  }
  else if (modifier && key === 't') {
    event.preventDefault();
    window.brome.newTab();
  }
  else if (modifier && key === 'w') {
    event.preventDefault();
    if (browserState.activeTabId !== null) window.brome.closeTab(browserState.activeTabId);
  } else if (modifier && key === 'tab') {
    event.preventDefault();
    const index = browserState.tabs.findIndex(tab => tab.id === browserState.activeTabId);
    if (index >= 0 && browserState.tabs.length > 1) {
      const direction = event.shiftKey ? -1 : 1;
      const next = (index + direction + browserState.tabs.length) % browserState.tabs.length;
      window.brome.selectTab(browserState.tabs[next].id);
    }
  } else if ((modifier && key === 'r') || key === 'f5') {
    event.preventDefault();
    window.brome.reload();
  } else if (modifier && key === 'd') {
    event.preventDefault();
    elements.bookmark.click();
  } else if (modifier && key === 'h') {
    event.preventDefault();
    showHistory();
  } else if (modifier && key === 'j') {
    event.preventDefault();
    showDownloads();
  } else if (modifier && key === ',') {
    event.preventDefault();
    showSettings();
  } else if (event.altKey && key === 'arrowleft') {
    event.preventDefault();
    window.brome.back();
  } else if (event.altKey && key === 'arrowright') {
    event.preventDefault();
    window.brome.forward();
  }
});

window.brome.onCommand(command => {
  if (command === 'focus-address') {
    elements.address.focus();
    elements.address.select();
  } else if (command === 'history') showHistory();
  else if (command === 'downloads') showDownloads();
  else if (command === 'settings') showSettings();
});

window.brome.onState(renderState);
window.brome.onError(showToast);
window.brome.getState().then(renderState);
