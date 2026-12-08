const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const cheerio = require('cheerio');
const { parseRobots } = require('./robots');
const { canonicalizeUrl } = require('./store');

const USER_AGENT = 'GoogolBot/0.1 (+https://github.com/techwizard17755/tweedle-preview)';
const MAX_REDIRECTS = 5;
const MAX_QUEUE = 50000;

const blockedIpv4 = new net.BlockList();
const blockedIpv6 = new net.BlockList();
for (const [subnet, prefix, family] of [
  ['0.0.0.0', 8, 'ipv4'], ['10.0.0.0', 8, 'ipv4'], ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'], ['169.254.0.0', 16, 'ipv4'], ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'], ['192.0.2.0', 24, 'ipv4'], ['192.88.99.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'], ['198.18.0.0', 15, 'ipv4'], ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'], ['224.0.0.0', 4, 'ipv4'], ['240.0.0.0', 4, 'ipv4'],
  ['::', 128, 'ipv6'], ['::1', 128, 'ipv6'], ['::ffff:0:0', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'], ['100::', 64, 'ipv6'], ['2001:db8::', 32, 'ipv6'],
  ['2001:20::', 28, 'ipv6'], ['fc00::', 7, 'ipv6'], ['fe80::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6']
]) {
  (family === 'ipv4' ? blockedIpv4 : blockedIpv6).addSubnet(subnet, prefix, family);
}

function assertAllowedHost(url) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Only public HTTP and HTTPS URLs are crawlable.');
  }
  const hostname = url.hostname.toLowerCase();
  if (net.isIP(hostname) || !hostname.includes('.') ||
      /\.(localhost|local|internal|test|invalid)$/i.test(hostname)) {
    throw new Error('The crawler only visits public internet hostnames.');
  }
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blockedIpv4.check(address, 'ipv4');
  if (family === 6) return !blockedIpv6.check(address, 'ipv6');
  return false;
}

async function lookupPublicAddresses(hostname) {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => !isPublicAddress(record.address))) {
    throw new Error(`DNS for ${hostname} includes a non-public address.`);
  }
  return records;
}

function performRequest(url, addresses, maxBytes, setAbort) {
  const requestModule = url.protocol === 'https:' ? https : http;
  const agentOptions = {
    keepAlive: false,
    lookup(_hostname, options, callback) {
      if (options && options.all) {
        callback(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    }
  };
  const agent = url.protocol === 'https:'
    ? new https.Agent(agentOptions)
    : new http.Agent(agentOptions);

  return new Promise((resolve, reject) => {
    const request = requestModule.get(url, {
      agent,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.1',
        'Accept-Language': 'en,*;q=0.5',
        Connection: 'close'
      },
      timeout: 15000
    }, response => {
      const chunks = [];
      let size = 0;
      if (Number(response.headers['content-length']) > maxBytes) {
        response.destroy();
        reject(new Error('Response exceeded the configured page-size limit.'));
        return;
      }
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          response.destroy(new Error('Response exceeded the configured page-size limit.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => resolve({
        status: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
      response.on('error', reject);
    });
    setAbort(() => request.destroy(new Error('Crawl stopped by administrator.')));
    request.on('timeout', () => request.destroy(new Error('Request timed out.')));
    request.on('error', reject);
  });
}

async function fetchPublic(input, { maxBytes = 2_000_000, beforeRequest, setAbort } = {}) {
  let url = new URL(input);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
    assertAllowedHost(url);
    const addresses = await lookupPublicAddresses(url.hostname);
    if (beforeRequest) await beforeRequest(url);
    const response = await performRequest(url, addresses, maxBytes, setAbort || (() => {}));
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      return { ...response, url: url.href };
    }
    const location = response.headers.location;
    if (!location) return { ...response, url: url.href };
    if (redirect === MAX_REDIRECTS) throw new Error('The page exceeded the redirect limit.');
    url = new URL(location, url);
  }
  throw new Error('The page exceeded the redirect limit.');
}

function text(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function absoluteHttpUrl(value, base) {
  try {
    const url = new URL(value, base);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function extractPage(html, pageUrl) {
  const $ = cheerio.load(html);
  $('script,style,noscript,svg,template,nav,footer,header,aside,form').remove();

  const title = text($('title').first().text() || $('h1').first().text()).slice(0, 1000);
  const description = text(
    $('meta[name="description"]').attr('content') ||
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="twitter:description"]').attr('content')
  ).slice(0, 3000);
  const headings = $('h1,h2,h3').map((_index, element) => text($(element).text())).get()
    .filter(Boolean).join(' ').slice(0, 10000);
  const body = text($('body').text()).slice(0, 200000);
  const language = text($('html').attr('lang') || '').toLowerCase().slice(0, 64);
  const keywords = text($('meta[name="keywords"]').attr('content') || '').slice(0, 3000);
  const canonicalUrl = absoluteHttpUrl($('link[rel="canonical"]').attr('href') || pageUrl, pageUrl);
  const imageUrl = absoluteHttpUrl(
    $('meta[property="og:image"]').attr('content') ||
    $('meta[name="twitter:image"]').attr('content') ||
    $('img').first().attr('src') || '',
    pageUrl
  );
  const videoUrl = absoluteHttpUrl(
    $('meta[property="og:video:url"]').attr('content') ||
    $('meta[property="og:video"]').attr('content') ||
    $('video source').first().attr('src') ||
    $('video').first().attr('src') || '',
    pageUrl
  );
  const publishedRaw = $('meta[property="article:published_time"]').attr('content') ||
    $('meta[name="datePublished"]').attr('content') || $('time[datetime]').first().attr('datetime');
  const publishedAt = publishedRaw && !Number.isNaN(Date.parse(publishedRaw))
    ? new Date(publishedRaw).toISOString()
    : null;
  const pageType = /article|news/i.test(
    `${$('meta[property="og:type"]').attr('content') || ''} ${$('meta[property="article:section"]').attr('content') || ''}`
  ) ? 'article' : 'web';
  const links = [...new Set($('a[href]').map((_index, element) =>
    absoluteHttpUrl($(element).attr('href'), pageUrl)
  ).get().filter(Boolean))].slice(0, 1000);
  const contentHash = crypto.createHash('sha256')
    .update(body.toLocaleLowerCase().replace(/\s+/g, ' ').trim())
    .digest('hex');
  const words = body.split(/\s+/).filter(Boolean).length;
  const quality = Math.min(10, Math.log10(words + 1) * 2) +
    (title ? 1 : 0) + (description ? 1 : 0) + (headings ? 1 : 0);

  return {
    url: pageUrl,
    canonicalUrl,
    title,
    description,
    headings,
    body,
    language,
    keywords,
    publishedAt,
    imageUrl,
    videoUrl,
    pageType,
    contentHash,
    quality,
    links
  };
}

class Crawler {
  constructor(store, {
    delayMs = 1000,
    maxPagesPerRun = 100,
    maxPageBytes = 2_000_000,
    maxDepth = 5,
    recrawlDays = 7
  } = {}) {
    this.store = store;
    this.options = { delayMs, maxPagesPerRun, maxPageBytes, maxDepth, recrawlDays };
    this.state = 'idle';
    this.currentUrl = null;
    this.pauseRequested = false;
    this.stopRequested = false;
    this.running = null;
    this.abortCurrent = null;
    this.lastRequestAt = new Map();
    this.robotsCache = new Map();
    this.sitemapChecked = new Set();
  }

  snapshot() {
    return {
      state: this.state,
      currentUrl: this.currentUrl,
      paused: this.pauseRequested,
      ...this.store.stats()
    };
  }

  start() {
    if (this.running) {
      this.pauseRequested = false;
      if (this.state === 'paused') this.state = 'running';
      return;
    }
    if (!this.store.stats().pending) {
      for (const seed of this.store.getSeeds()) this.store.requeue(seed.url);
    }
    if (!this.store.stats().pending) throw new Error('Add at least one seed website before starting a crawl.');
    this.pauseRequested = false;
    this.stopRequested = false;
    this.running = this.runLoop().catch(error => {
      this.state = 'error';
      console.error('Googol crawler stopped unexpectedly:', error);
    }).finally(() => {
      this.running = null;
    });
  }

  pause() {
    if (this.running) {
      this.pauseRequested = true;
      this.state = 'paused';
    }
  }

  resume() {
    if (this.running) {
      this.pauseRequested = false;
      this.state = 'running';
    } else {
      this.start();
    }
  }

  stop() {
    this.stopRequested = true;
    this.pauseRequested = false;
    if (this.abortCurrent) this.abortCurrent();
    if (!this.running) {
      this.state = 'idle';
      this.currentUrl = null;
    }
  }

  async runLoop() {
    this.state = 'running';
    let processed = 0;
    try {
      while (!this.stopRequested && processed < this.options.maxPagesPerRun) {
        while (this.pauseRequested && !this.stopRequested) {
          this.state = 'paused';
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        if (this.stopRequested) break;
        this.state = 'running';
        const row = this.store.nextQueued();
        if (!row) break;
        this.currentUrl = row.url;
        await this.crawlOne(row);
        processed++;
      }
    } finally {
      this.currentUrl = null;
      this.state = 'idle';
      this.stopRequested = false;
      this.pauseRequested = false;
    }
  }

  async waitForOrigin(url, policyDelay = 0) {
    const origin = url.origin;
    const nextAllowed = (this.lastRequestAt.get(origin) || 0) +
      Math.max(this.options.delayMs, policyDelay);
    const wait = nextAllowed - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    this.lastRequestAt.set(origin, Date.now());
  }

  async getRobots(url) {
    const origin = url.origin;
    const cached = this.robotsCache.get(origin);
    if (cached && cached.expiresAt > Date.now()) return cached.policy;
    const robotsUrl = `${origin}/robots.txt`;
    const response = await fetchPublic(robotsUrl, {
      maxBytes: 512_000,
      beforeRequest: requestUrl => this.waitForOrigin(requestUrl),
      setAbort: abort => { this.abortCurrent = abort; }
    });
    let policy;
    if (response.status >= 500) {
      policy = {
        crawlDelay: 0,
        sitemaps: [],
        allows: () => false
      };
    } else {
      policy = parseRobots(response.status >= 400 ? '' : response.body, USER_AGENT);
    }
    this.robotsCache.set(origin, { policy, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
    await this.discoverSitemaps(origin, policy);
    return policy;
  }

  async discoverSitemaps(origin, policy) {
    if (this.sitemapChecked.has(origin)) return;
    this.sitemapChecked.add(origin);
    const pending = policy.sitemaps
      .map(value => absoluteHttpUrl(value, `${origin}/`))
      .filter(value => value && new URL(value).origin === origin)
      .slice(0, 5);
    const visited = new Set();
    while (pending.length && visited.size < 10) {
      const sitemapUrl = pending.shift();
      if (visited.has(sitemapUrl)) continue;
      visited.add(sitemapUrl);
      try {
        const response = await fetchPublic(sitemapUrl, {
          maxBytes: 2_000_000,
          beforeRequest: requestUrl => this.waitForOrigin(requestUrl, policy.crawlDelay),
          setAbort: abort => { this.abortCurrent = abort; }
        });
        if (response.status < 200 || response.status >= 300) continue;
        const $ = cheerio.load(response.body, { xmlMode: true });
        for (const value of $('url > loc').map((_index, element) => text($(element).text())).get()) {
          this.store.enqueue(value, null, 0);
        }
        for (const value of $('sitemap > loc').map((_index, element) => text($(element).text())).get()) {
          const nested = absoluteHttpUrl(value, origin);
          if (nested && new URL(nested).origin === origin && !visited.has(nested)) pending.push(nested);
        }
      } catch (error) {
        console.warn(`Googol could not read sitemap ${sitemapUrl}: ${error.message}`);
      }
    }
  }

  async crawlOne(row) {
    try {
      const pageUrl = new URL(row.url);
      const policy = await this.getRobots(pageUrl);
      const result = await fetchPublic(row.url, {
        maxBytes: this.options.maxPageBytes,
        beforeRequest: async requestUrl => {
          const currentPolicy = requestUrl.origin === pageUrl.origin ? policy : await this.getRobots(requestUrl);
          if (!currentPolicy.allows(`${requestUrl.pathname}${requestUrl.search}`)) {
            throw new Error('Blocked by the site robots.txt policy.');
          }
          await this.waitForOrigin(requestUrl, currentPolicy.crawlDelay);
        },
        setAbort: abort => { this.abortCurrent = abort; }
      });

      if (result.status === 404 || result.status === 410) {
        this.store.setQueueState(row.url, 'skipped', `HTTP ${result.status}`);
        return;
      }
      if (result.status < 200 || result.status >= 300) {
        throw new Error(`HTTP ${result.status}`);
      }
      const contentType = String(result.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        this.store.setQueueState(row.url, 'skipped', `Not an HTML page (${contentType || 'unknown content type'}).`);
        return;
      }
      const finalUrl = canonicalizeUrl(result.url);
      if (!finalUrl) throw new Error('The final response URL was invalid.');
      const page = extractPage(result.body, finalUrl);
      if (!page.body || !page.title) {
        this.store.setQueueState(row.url, 'skipped', 'Page did not contain indexable title and text.');
        return;
      }

      const indexed = this.store.indexPage(page);
      if (row.depth < this.options.maxDepth) {
        let discovered = this.store.stats().discovered;
        if (page.canonicalUrl && page.canonicalUrl !== finalUrl && this.store.enqueue(page.canonicalUrl, finalUrl, row.depth + 1)) {
          discovered++;
        }
        for (const link of page.links) {
          if (discovered >= MAX_QUEUE) break;
          if (this.store.enqueue(link, finalUrl, row.depth + 1)) discovered++;
        }
      }
      this.store.setQueueState(row.url, 'crawled');
      if (finalUrl !== row.url) this.store.setQueueState(finalUrl, 'crawled');
      if (indexed.duplicate) {
        console.info(`Googol found duplicate content at ${finalUrl}.`);
      }
    } catch (error) {
      if (this.stopRequested) {
        this.store.setQueueState(row.url, 'queued');
      } else if (error.message === 'Blocked by the site robots.txt policy.') {
        this.store.setQueueState(row.url, 'skipped', error.message);
      } else {
        console.warn(`Googol crawler failed for ${row.url}: ${error.message}`);
        this.store.setQueueState(row.url, 'failed', error.message);
      }
    } finally {
      this.abortCurrent = null;
    }
  }

  scheduleRecrawl() {
    const stale = this.store.stalePages(this.options.recrawlDays);
    for (const url of stale) this.store.requeue(url);
    if (stale.length && !this.running) this.start();
    return stale.length;
  }
}

module.exports = { Crawler, USER_AGENT, fetchPublic, extractPage, assertAllowedHost, isPublicAddress };
