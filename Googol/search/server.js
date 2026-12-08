const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Crawler, assertAllowedHost } = require('./crawler');
const { SearchStore, canonicalizeUrl } = require('./store');

try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || (process.env.GOOGOL_EMBEDDED === '1' ? 0 : 8787));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = process.env.GOOGOL_DB_PATH || path.join(__dirname, 'data', 'googol.sqlite');
const ADMIN_TOKEN = process.env.GOOGOL_ADMIN_TOKEN || '';
const localHosts = new Set(['127.0.0.1', '::1', 'localhost']);
const isPublicServer = !localHosts.has(HOST.toLowerCase());

if (isPublicServer && !ADMIN_TOKEN) {
  throw new Error('Set GOOGOL_ADMIN_TOKEN before exposing the Googol server beyond localhost.');
}

function numberSetting(name, fallback, minimum, maximum) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) ? Math.max(minimum, Math.min(maximum, value)) : fallback;
}

const store = new SearchStore(DB_FILE);
const crawler = new Crawler(store, {
  delayMs: numberSetting('GOOGOL_CRAWL_DELAY_MS', 1000, 1000, 60000),
  maxPagesPerRun: numberSetting('GOOGOL_MAX_PAGES_PER_RUN', 100, 1, 10000),
  maxPageBytes: numberSetting('GOOGOL_MAX_PAGE_BYTES', 2_000_000, 65536, 10_000_000),
  maxDepth: numberSetting('GOOGOL_MAX_DEPTH', 5, 0, 20),
  recrawlDays: numberSetting('GOOGOL_RECRAWL_DAYS', 7, 1, 365)
});

function validateSeed(input) {
  const seed = canonicalizeUrl(input);
  if (!seed) throw new Error('Enter a valid HTTP or HTTPS seed URL.');
  assertAllowedHost(new URL(seed));
  return seed;
}

for (const value of (process.env.GOOGOL_SEEDS || '').split(',').map(seed => seed.trim()).filter(Boolean)) {
  try {
    store.addSeed(validateSeed(value));
  } catch (error) {
    console.error(`Ignoring invalid GOOGOL_SEEDS entry: ${error.message}`);
  }
}

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(value));
}

function requireAdmin(request) {
  if (!isPublicServer) return true;
  const supplied = request.headers.authorization || '';
  return supplied === `Bearer ${ADMIN_TOKEN}`;
}

async function readJson(request) {
  const contentLength = Number(request.headers['content-length'] || 0);
  if (contentLength > 16384) throw new Error('Request body is too large.');
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > 16384) throw new Error('Request body is too large.');
    chunks.push(chunk);
  }
  if (!total) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Request body must be valid JSON.');
  }
}

function serveStatic(request, response, pathname) {
  let relative = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (pathname === '/admin' || pathname === '/admin/') relative = 'admin.html';
  let decoded;
  try {
    decoded = decodeURIComponent(relative);
  } catch {
    sendJson(response, 400, { error: 'Invalid URL path.' });
    return;
  }
  const filename = path.resolve(PUBLIC_DIR, decoded);
  if (!filename.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(response, 403, { error: 'Path is outside the website.' });
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { error: 'Method not allowed.' });
    return;
  }
  if (!fs.existsSync(filename) || !fs.statSync(filename).isFile()) {
    sendJson(response, 404, { error: 'Not found.' });
    return;
  }
  response.writeHead(200, {
    'Content-Type': mimeTypes[path.extname(filename)] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' https:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  });
  if (request.method === 'HEAD') response.end();
  else fs.createReadStream(filename).pipe(response);
}

async function handleAdmin(request, response, url) {
  if (!requireAdmin(request)) {
    sendJson(response, 401, { error: 'Administrator token required.' });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/admin/status') {
    sendJson(response, 200, {
      crawler: crawler.snapshot(),
      seeds: store.getSeeds(),
      errors: store.errors(),
      queries: store.queries(),
      growth: store.growth()
    });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/admin/seeds') {
    const body = await readJson(request);
    let seed;
    try {
      seed = validateSeed(body.url);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    store.addSeed(seed);
    sendJson(response, 201, { seed });
    return;
  }

  if (request.method === 'DELETE' && url.pathname === '/api/admin/seeds') {
    const body = await readJson(request);
    let seed;
    try {
      seed = validateSeed(body.url);
    } catch (error) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    sendJson(response, 200, { removed: store.removeSeed(seed) });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/admin/crawler') {
    const body = await readJson(request);
    try {
      if (body.action === 'start') crawler.start();
      else if (body.action === 'pause') crawler.pause();
      else if (body.action === 'resume') crawler.resume();
      else if (body.action === 'stop') crawler.stop();
      else {
        sendJson(response, 400, { error: 'Action must be start, pause, resume, or stop.' });
        return;
      }
    } catch (error) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    sendJson(response, 200, { crawler: crawler.snapshot() });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/admin/rebuild') {
    sendJson(response, 200, { indexed: store.rebuildIndex() });
    return;
  }

  sendJson(response, 404, { error: 'Not found.' });
}

async function handleRequest(request, response) {
  let url;
  try {
    url = new URL(request.url, 'http://localhost');
  } catch {
    sendJson(response, 400, { error: 'Invalid request URL.' });
    return;
  }

  if (url.pathname.startsWith('/api/admin/')) {
    await handleAdmin(request, response, url);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/health') {
    sendJson(response, 200, { ok: true, service: 'Googol', index: store.stats().indexed });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/status') {
    sendJson(response, 200, { ...store.stats(), crawler: crawler.snapshot().state });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/suggest') {
    sendJson(response, 200, { suggestions: store.suggest(url.searchParams.get('q') || '') });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/search') {
    const query = (url.searchParams.get('q') || '').trim().slice(0, 200);
    const type = url.searchParams.get('type') || 'web';
    if (!['web', 'images', 'news', 'videos'].includes(type)) {
      sendJson(response, 400, { error: 'Unknown search type.' });
      return;
    }
    if (!query) {
      sendJson(response, 200, { query: '', results: [], total: 0, page: 1, pageSize: 10 });
      return;
    }
    const result = await store.search(query, {
      page: Number(url.searchParams.get('page') || 1),
      pageSize: 10,
      type
    });
    sendJson(response, 200, { query, type, ...result });
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(response, 404, { error: 'API route not found.' });
    return;
  }

  serveStatic(request, response, url.pathname);
}

const server = http.createServer((request, response) => {
  handleRequest(request, response).catch(error => {
    console.error('Googol request failed:', error);
    if (!response.headersSent) {
      const status = /Request body|valid HTTP|Unknown search/.test(error.message) ? 400 : 500;
      sendJson(response, status, { error: error.message || 'Internal server error.' });
    } else {
      response.destroy(error);
    }
  });
});

const scheduler = setInterval(() => {
  try {
    const queued = crawler.scheduleRecrawl();
    if (queued) console.info(`Googol scheduled ${queued} pages for recrawling.`);
  } catch (error) {
    console.error('Googol recrawl scheduler failed:', error);
  }
}, 24 * 60 * 60 * 1000);
scheduler.unref();

const ready = new Promise((resolve, reject) => {
  const onError = error => reject(error);
  server.once('error', onError);
  server.listen(PORT, HOST, () => {
    server.removeListener('error', onError);
    const address = server.address();
    console.log(`Googol website: http://${HOST}:${address.port}`);
    console.log(`Googol administration: http://${HOST}:${address.port}/admin`);
    console.log(`Index database: ${DB_FILE}`);
    resolve(address);
  });
});

async function close() {
  clearInterval(scheduler);
  const crawl = crawler.running;
  crawler.stop();
  if (crawl) await crawl;
  if (server.listening) {
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
  store.close();
}

if (require.main === module) {
  ready.catch(error => {
    console.error('Unable to start Googol website:', error);
    process.exitCode = 1;
  });
  const shutdown = () => {
    close().catch(error => {
      console.error('Unable to stop Googol cleanly:', error);
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { ready, close };
