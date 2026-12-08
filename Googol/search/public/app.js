const homeView = document.getElementById('home-view');
const resultsView = document.getElementById('results-view');
const homeQuery = document.getElementById('query');
const resultsQuery = document.getElementById('results-query');
const resultsNode = document.getElementById('results');
const resultCount = document.getElementById('result-count');
const pagination = document.getElementById('pagination');
const suggestions = document.getElementById('suggestions');
const indexStatus = document.getElementById('index-status');
const footerCount = document.getElementById('footer-count');
const searchTabs = [...document.querySelectorAll('.search-tab')];
const searchHistoryKey = 'googol.search-history.v1';

let activeType = 'web';
let currentPage = 1;
let debounce;

function readHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(searchHistoryKey) || '[]');
    return Array.isArray(saved) ? saved.filter(item => typeof item === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

function writeHistory(query) {
  const updated = [query, ...readHistory().filter(item => item !== query)].slice(0, 12);
  localStorage.setItem(searchHistoryKey, JSON.stringify(updated));
}

function showHome() {
  homeView.hidden = false;
  resultsView.hidden = true;
  homeQuery.focus();
}

function showResults() {
  homeView.hidden = true;
  resultsView.hidden = false;
}

function setQueryOnUrl(query, type, page) {
  const url = new URL(window.location.href);
  url.searchParams.set('q', query);
  if (type === 'web') url.searchParams.delete('type');
  else url.searchParams.set('type', type);
  if (page > 1) url.searchParams.set('page', String(page));
  else url.searchParams.delete('page');
  window.history.pushState({ query, type, page }, '', url);
}

function makeElement(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

function createResultCard(item) {
  const card = makeElement('article', `result-card${activeType === 'images' ? ' image-result' : ''}`);
  const source = makeElement('div', 'result-source');
  source.append(makeElement('span', 'source-dot', 'G'));
  let hostname = item.url;
  try {
    hostname = new URL(item.url).hostname;
  } catch {
    // Keep the indexed URL visible if it can no longer be parsed.
  }
  source.append(makeElement('span', '', hostname));

  if (activeType === 'images' && item.imageUrl) {
    const imageLink = document.createElement('a');
    imageLink.href = item.url;
    imageLink.target = '_blank';
    imageLink.rel = 'noopener noreferrer';
    const image = document.createElement('img');
    image.src = item.imageUrl;
    image.alt = item.title;
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    imageLink.append(image);
    card.append(imageLink);
  }

  const title = document.createElement('a');
  title.className = 'result-title';
  title.href = item.url;
  title.target = '_blank';
  title.rel = 'noopener noreferrer';
  title.textContent = item.title;
  card.append(source, title);
  if (item.description) card.append(makeElement('p', 'result-description', item.description));
  if (activeType === 'videos' && item.videoUrl) {
    card.append(makeElement('span', 'video-badge', 'Video indexed by Googol'));
  }
  if (activeType === 'news' && item.publishedAt) {
    card.append(makeElement('p', 'result-meta', new Date(item.publishedAt).toLocaleDateString()));
  }
  return card;
}

function renderPagination(total, page, pageSize) {
  pagination.replaceChildren();
  const pages = Math.ceil(total / pageSize);
  if (pages <= 1) return;
  const start = Math.max(1, page - 3);
  const end = Math.min(pages, page + 3);
  if (page > 1) pagination.append(pageButton('Previous', page - 1));
  for (let number = start; number <= end; number++) {
    const button = pageButton(String(number), number);
    if (number === page) button.classList.add('current');
    pagination.append(button);
  }
  if (page < pages) pagination.append(pageButton('Next', page + 1));
}

function pageButton(label, page) {
  const button = makeElement('button', 'page-button', label);
  button.addEventListener('click', () => runSearch(resultsQuery.value.trim(), activeType, page));
  return button;
}

async function updateIndexStatus() {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) throw new Error(`Status request failed (${response.status}).`);
    const status = await response.json();
    indexStatus.textContent = `${status.indexed.toLocaleString()} pages indexed by Googol`;
    footerCount.textContent = `${status.indexed.toLocaleString()} pages indexed`;
  } catch (error) {
    indexStatus.textContent = `Googol's index is unavailable: ${error.message}`;
    footerCount.textContent = 'Index status unavailable';
  }
}

async function runSearch(query, type = activeType, page = 1, updateUrl = true) {
  const cleanQuery = String(query || '').trim().slice(0, 200);
  if (!cleanQuery) {
    showHome();
    return;
  }
  activeType = type;
  currentPage = page;
  homeQuery.value = cleanQuery;
  resultsQuery.value = cleanQuery;
  showResults();
  searchTabs.forEach(tab => tab.classList.toggle('active', tab.dataset.type === type));
  resultsNode.classList.toggle('images', type === 'images');
  resultCount.textContent = 'Searching Googol’s own index…';
  resultsNode.replaceChildren();
  pagination.replaceChildren();
  if (updateUrl) setQueryOnUrl(cleanQuery, type, page);
  writeHistory(cleanQuery);

  try {
    const url = new URL('/api/search', window.location.origin);
    url.searchParams.set('q', cleanQuery);
    url.searchParams.set('type', type);
    url.searchParams.set('page', String(page));
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Search request failed (${response.status}).`);

    if (data.results.length) {
      resultCount.textContent = `${data.total.toLocaleString()} indexed ${data.total === 1 ? 'page' : 'pages'} · page ${data.page}`;
      resultsNode.append(...data.results.map(createResultCard));
      renderPagination(data.total, data.page, data.pageSize);
    } else {
      resultCount.textContent = '0 indexed results';
      const empty = makeElement('p', 'empty-results');
      if (data.total === 0) {
        empty.textContent = 'No matching pages are in Googol’s index yet. Add seed websites in the admin dashboard and start the crawler. Googol does not fall back to another search engine.';
      } else {
        empty.textContent = 'No indexed pages match this category. Try All results or another search.';
      }
      resultsNode.append(empty);
    }
  } catch (error) {
    resultCount.textContent = 'Search could not be completed.';
    resultsNode.append(makeElement('p', 'empty-results', error.message));
  }
}

function renderSuggestions(items) {
  suggestions.replaceChildren();
  for (const label of [...new Set(items)].slice(0, 6)) {
    const button = makeElement('button', 'suggestion', label);
    button.type = 'button';
    button.setAttribute('role', 'option');
    button.addEventListener('click', () => {
      suggestions.hidden = true;
      runSearch(label);
    });
    suggestions.append(button);
  }
  suggestions.hidden = suggestions.childElementCount === 0;
}

async function suggest(query) {
  const local = readHistory().filter(item => item.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  if (!query) {
    renderSuggestions(readHistory());
    return;
  }
  try {
    const url = new URL('/api/suggest', window.location.origin);
    url.searchParams.set('q', query);
    const response = await fetch(url);
    const data = await response.json();
    renderSuggestions([...local, ...(data.suggestions || []).map(item => item.title)]);
  } catch {
    renderSuggestions(local);
  }
}

document.getElementById('search-form').addEventListener('submit', event => {
  event.preventDefault();
  suggestions.hidden = true;
  runSearch(homeQuery.value);
});
document.getElementById('results-form').addEventListener('submit', event => {
  event.preventDefault();
  runSearch(resultsQuery.value);
});
homeQuery.addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => suggest(homeQuery.value.trim()), 160);
});
homeQuery.addEventListener('focus', () => suggest(homeQuery.value.trim()));
homeQuery.addEventListener('keydown', event => {
  if (event.key === 'Escape') suggestions.hidden = true;
});
document.addEventListener('click', event => {
  if (!event.target.closest('.search-form')) suggestions.hidden = true;
});
searchTabs.forEach(tab => tab.addEventListener('click', () => {
  if (resultsQuery.value.trim()) runSearch(resultsQuery.value.trim(), tab.dataset.type, 1);
}));
window.addEventListener('popstate', () => {
  const url = new URL(window.location.href);
  const query = url.searchParams.get('q') || '';
  if (!query) showHome();
  else runSearch(query, url.searchParams.get('type') || 'web', Number(url.searchParams.get('page')) || 1, false);
});

const initialUrl = new URL(window.location.href);
const initialQuery = initialUrl.searchParams.get('q') || '';
updateIndexStatus();
if (initialQuery) {
  runSearch(initialQuery, initialUrl.searchParams.get('type') || 'web', Number(initialUrl.searchParams.get('page')) || 1, false);
} else {
  showHome();
}
