const dashboard = document.getElementById('dashboard');
const authNotice = document.getElementById('auth-notice');
const notice = document.getElementById('notice');
const tokenStorageKey = 'googol.admin-token.v1';
let adminToken = sessionStorage.getItem(tokenStorageKey) || '';
let noticeTimer;

function showNotice(message) {
  notice.textContent = message;
  notice.classList.add('visible');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove('visible'), 4500);
}

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (adminToken) headers.Authorization = `Bearer ${adminToken}`;
  if (options.body) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { ...options, headers });
  const body = await response.json();
  if (!response.ok) {
    const error = new Error(body.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return body;
}

function showAuthentication() {
  dashboard.hidden = true;
  authNotice.hidden = false;
  document.getElementById('admin-token').focus();
}

function showDashboard() {
  authNotice.hidden = true;
  dashboard.hidden = false;
}

function renderSeeds(seeds) {
  const list = document.getElementById('seed-list');
  list.replaceChildren();
  if (!seeds.length) {
    list.append(element('p', 'table-empty', 'No seeds yet. Add a public website to begin discovery.'));
    return;
  }
  for (const seed of seeds) {
    const row = element('div', 'seed-row');
    const link = element('a', '', seed.url);
    link.href = seed.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const remove = element('button', '', 'Remove');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      try {
        await api('/api/admin/seeds', { method: 'DELETE', body: JSON.stringify({ url: seed.url }) });
        await refresh();
      } catch (error) {
        showNotice(error.message);
      }
    });
    row.append(link, remove);
    list.append(row);
  }
}

function renderGrowth(days) {
  const chart = document.getElementById('growth-chart');
  chart.replaceChildren();
  if (!days.length) {
    chart.append(element('p', 'table-empty', 'Indexed pages will appear here after the first crawl.'));
    return;
  }
  const max = Math.max(1, ...days.map(item => item.indexed));
  for (const item of days.slice(-21)) {
    const column = element('div', 'growth-item');
    column.title = `${item.day}: ${item.indexed} pages`;
    const bar = element('div', 'growth-bar');
    bar.style.height = `${Math.max(4, item.indexed / max * 82)}px`;
    const label = element('span', 'growth-label', item.day.slice(5));
    column.append(bar, label);
    chart.append(column);
  }
}

function renderList(containerId, values, emptyText, getPrimary, getSecondary) {
  const container = document.getElementById(containerId);
  container.replaceChildren();
  if (!values.length) {
    container.append(element('p', 'table-empty', emptyText));
    return;
  }
  for (const value of values) {
    const row = element('div', 'table-row');
    row.append(element('span', 'primary-text', getPrimary(value)));
    row.append(element('span', 'secondary-text', getSecondary(value)));
    container.append(row);
  }
}

function setMetrics(crawler) {
  const fields = {
    'metric-discovered': crawler.discovered,
    'metric-crawled': crawler.crawled,
    'metric-indexed': crawler.indexed,
    'metric-failed': crawler.failed,
    'metric-duplicates': crawler.duplicates,
    'metric-pending': crawler.pending
  };
  for (const [id, value] of Object.entries(fields)) {
    document.getElementById(id).textContent = Number(value || 0).toLocaleString();
  }
  const state = document.getElementById('crawler-state');
  state.textContent = crawler.state;
  state.className = `state-pill ${crawler.state}`;
  document.getElementById('current-activity').textContent = crawler.currentUrl
    ? `Currently visiting ${crawler.currentUrl}`
    : crawler.pending ? `${crawler.pending} URLs waiting in the crawl queue.` : 'No crawl activity.';
  document.getElementById('last-crawl').textContent = crawler.lastCrawl
    ? `Last indexed ${new Date(crawler.lastCrawl).toLocaleString()}`
    : 'No pages indexed yet';
}

async function refresh() {
  try {
    const data = await api('/api/admin/status');
    showDashboard();
    setMetrics(data.crawler);
    renderSeeds(data.seeds);
    renderGrowth(data.growth);
    renderList('query-list', data.queries, 'No searches have been made yet.',
      item => item.query, item => `${item.count} searches`);
    renderList('error-list', data.errors, 'No crawl errors.',
      item => item.url, item => item.error);
  } catch (error) {
    if (error.status === 401) showAuthentication();
    else showNotice(error.message);
  }
}

async function sendAction(action) {
  try {
    await api('/api/admin/crawler', { method: 'POST', body: JSON.stringify({ action }) });
    showNotice(`Crawler ${action} request sent.`);
    await refresh();
  } catch (error) {
    showNotice(error.message);
  }
}

document.getElementById('token-form').addEventListener('submit', async event => {
  event.preventDefault();
  adminToken = document.getElementById('admin-token').value;
  sessionStorage.setItem(tokenStorageKey, adminToken);
  await refresh();
});
document.getElementById('seed-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = document.getElementById('seed-url');
  try {
    await api('/api/admin/seeds', { method: 'POST', body: JSON.stringify({ url: input.value }) });
    input.value = '';
    showNotice('Seed added. Start crawling when ready.');
    await refresh();
  } catch (error) {
    showNotice(error.message);
  }
});
document.getElementById('start-crawl').addEventListener('click', () => sendAction('start'));
document.getElementById('pause-crawl').addEventListener('click', () => sendAction('pause'));
document.getElementById('resume-crawl').addEventListener('click', () => sendAction('resume'));
document.getElementById('stop-crawl').addEventListener('click', () => sendAction('stop'));
document.getElementById('rebuild-index').addEventListener('click', async () => {
  if (!window.confirm('Rebuild Googol’s full-text index from the crawled pages?')) return;
  try {
    const result = await api('/api/admin/rebuild', { method: 'POST', body: '{}' });
    showNotice(`Search index rebuilt from ${result.indexed} pages.`);
    await refresh();
  } catch (error) {
    showNotice(error.message);
  }
});

refresh();
setInterval(refresh, 5000);
