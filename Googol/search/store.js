const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function canonicalizeUrl(value) {
  try {
    const url = new URL(String(value));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    const result = url.href;
    return result.length <= 2048 ? result : null;
  } catch {
    return null;
  }
}

function tokenize(query) {
  return String(query || '').toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
}

function countOccurrences(text, term) {
  if (!text || !term) return 0;
  return text.toLocaleLowerCase().split(term).length - 1;
}

function makeSnippet(text, terms) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLocaleLowerCase();
  const firstHit = terms.map(term => lower.indexOf(term)).filter(index => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, firstHit - 80);
  const end = Math.min(clean.length, start + 240);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

class SearchStore {
  constructor(filename) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
    this.initialize();
  }

  initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pages (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        canonical_url TEXT,
        title TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        headings TEXT NOT NULL DEFAULT '',
        keywords TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT '',
        published_at TEXT,
        image_url TEXT,
        video_url TEXT,
        page_type TEXT NOT NULL DEFAULT 'web',
        content_hash TEXT NOT NULL,
        quality REAL NOT NULL DEFAULT 0,
        inlinks INTEGER NOT NULL DEFAULT 0,
        crawled_at TEXT NOT NULL,
        duplicate_of INTEGER REFERENCES pages(id)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
        title, description, headings, body, tokenize='unicode61 remove_diacritics 2'
      );

      CREATE TABLE IF NOT EXISTS seeds (
        url TEXT PRIMARY KEY,
        added_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS crawl_queue (
        id INTEGER PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        source_url TEXT,
        depth INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0,
        discovered_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        error TEXT
      );

      CREATE INDEX IF NOT EXISTS crawl_queue_state_depth ON crawl_queue(state, depth, id);
      CREATE INDEX IF NOT EXISTS pages_content_hash ON pages(content_hash);
      CREATE INDEX IF NOT EXISTS pages_crawled_at ON pages(crawled_at);

      CREATE TABLE IF NOT EXISTS page_links (
        source_url TEXT NOT NULL,
        target_url TEXT NOT NULL,
        discovered_at TEXT NOT NULL,
        PRIMARY KEY (source_url, target_url)
      );
      CREATE INDEX IF NOT EXISTS page_links_target ON page_links(target_url);

      CREATE TABLE IF NOT EXISTS search_queries (
        query TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        last_seen TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS search_suggest USING fts5(title, url UNINDEXED);

      CREATE TRIGGER IF NOT EXISTS pages_insert_fts AFTER INSERT ON pages BEGIN
        INSERT INTO pages_fts(rowid, title, description, headings, body)
        VALUES (new.id, new.title, new.description, new.headings, new.body);
        INSERT INTO search_suggest(rowid, title, url) VALUES (new.id, new.title, new.url);
      END;

      CREATE TRIGGER IF NOT EXISTS pages_delete_fts AFTER DELETE ON pages BEGIN
        DELETE FROM pages_fts WHERE rowid = old.id;
        DELETE FROM search_suggest WHERE rowid = old.id;
      END;

      CREATE TRIGGER IF NOT EXISTS pages_update_fts AFTER UPDATE ON pages BEGIN
        DELETE FROM pages_fts WHERE rowid = old.id;
        INSERT INTO pages_fts(rowid, title, description, headings, body)
        VALUES (new.id, new.title, new.description, new.headings, new.body);
        DELETE FROM search_suggest WHERE rowid = old.id;
        INSERT INTO search_suggest(rowid, title, url) VALUES (new.id, new.title, new.url);
      END;
    `);
    this.db.prepare("UPDATE crawl_queue SET state = 'queued' WHERE state = 'crawling'").run();
  }

  close() {
    this.db.close();
  }

  addSeed(input) {
    const url = canonicalizeUrl(input);
    if (!url) throw new Error('Seed must be an HTTP or HTTPS URL without credentials.');
    const now = new Date().toISOString();
    this.db.prepare('INSERT OR IGNORE INTO seeds(url, added_at) VALUES (?, ?)').run(url, now);
    this.enqueue(url, null, 0);
    return url;
  }

  removeSeed(input) {
    const url = canonicalizeUrl(input);
    if (!url) return false;
    return this.db.prepare('DELETE FROM seeds WHERE url = ?').run(url).changes > 0;
  }

  getSeeds() {
    return this.db.prepare('SELECT url, added_at AS addedAt FROM seeds ORDER BY added_at').all();
  }

  enqueue(input, sourceUrl, depth) {
    const url = canonicalizeUrl(input);
    if (!url) return false;
    const now = new Date().toISOString();
    const queued = this.db.prepare(`
      INSERT OR IGNORE INTO crawl_queue(url, source_url, depth, state, discovered_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?)
    `).run(url, sourceUrl, depth, now, now);
    if (sourceUrl) {
      this.db.prepare(`
        INSERT OR IGNORE INTO page_links(source_url, target_url, discovered_at) VALUES (?, ?, ?)
      `).run(sourceUrl, url, now);
    }
      return queued.changes > 0;
  }

  requeue(input) {
    const url = canonicalizeUrl(input);
    if (!url) return;
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO crawl_queue(url, depth, state, discovered_at, updated_at)
      VALUES (?, 0, 'queued', ?, ?)
      ON CONFLICT(url) DO UPDATE SET state = 'queued', error = NULL, updated_at = excluded.updated_at
    `).run(url, now, now);
  }

  nextQueued() {
    const row = this.db.prepare(`
      SELECT id, url, depth FROM crawl_queue WHERE state = 'queued' ORDER BY depth, id LIMIT 1
    `).get();
    if (!row) return null;
    const now = new Date().toISOString();
    this.db.prepare(`
      UPDATE crawl_queue SET state = 'crawling', attempts = attempts + 1, updated_at = ?, error = NULL
      WHERE id = ?
    `).run(now, row.id);
    return row;
  }

  setQueueState(url, state, error = null) {
    this.db.prepare(`
      UPDATE crawl_queue SET state = ?, error = ?, updated_at = ? WHERE url = ?
    `).run(state, error ? String(error).slice(0, 1000) : null, new Date().toISOString(), url);
  }

  indexPage(page) {
    const url = canonicalizeUrl(page.url);
    if (!url) throw new Error('Cannot index an invalid page URL.');
    const canonicalUrl = canonicalizeUrl(page.canonicalUrl || url) || url;
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT id FROM pages WHERE url = ?').get(url);
    const duplicate = this.db.prepare(`
      SELECT id FROM pages
      WHERE (content_hash = ? OR canonical_url = ?) AND duplicate_of IS NULL AND url != ?
      LIMIT 1
    `).get(page.contentHash, canonicalUrl, url);
    const duplicateOf = duplicate ? duplicate.id : null;
    const record = {
      url,
      canonicalUrl,
      title: String(page.title || '').slice(0, 1000),
      description: String(page.description || '').slice(0, 3000),
      body: String(page.body || '').slice(0, 200000),
      headings: String(page.headings || '').slice(0, 10000),
      keywords: String(page.keywords || '').slice(0, 3000),
      language: String(page.language || '').slice(0, 64),
      publishedAt: page.publishedAt || null,
      imageUrl: page.imageUrl || null,
      videoUrl: page.videoUrl || null,
      pageType: page.pageType || 'web',
      contentHash: page.contentHash,
      quality: page.quality || 0,
      crawledAt: now,
      duplicateOf
    };

    if (existing) {
      this.db.prepare(`
        UPDATE pages SET canonical_url = ?, title = ?, description = ?, body = ?, headings = ?,
          keywords = ?, language = ?, published_at = ?, image_url = ?, video_url = ?, page_type = ?,
          content_hash = ?, quality = ?, crawled_at = ?, duplicate_of = ?
        WHERE id = ?
      `).run(
        record.canonicalUrl, record.title, record.description, record.body, record.headings,
        record.keywords, record.language, record.publishedAt, record.imageUrl, record.videoUrl,
        record.pageType, record.contentHash, record.quality, record.crawledAt, record.duplicateOf,
        existing.id
      );
    } else {
      this.db.prepare(`
        INSERT INTO pages(url, canonical_url, title, description, body, headings, keywords, language,
          published_at, image_url, video_url, page_type, content_hash, quality, crawled_at, duplicate_of)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.url, record.canonicalUrl, record.title, record.description, record.body, record.headings,
        record.keywords, record.language, record.publishedAt, record.imageUrl, record.videoUrl,
        record.pageType, record.contentHash, record.quality, record.crawledAt, record.duplicateOf
      );
    }

    this.db.prepare(`
      UPDATE pages SET inlinks = (
        SELECT COUNT(*) FROM page_links WHERE target_url = pages.url
      ) WHERE inlinks != (
        SELECT COUNT(*) FROM page_links WHERE target_url = pages.url
      )
    `).run();
    return { duplicate: Boolean(duplicateOf), duplicateOf };
  }

  async search(query, { page = 1, pageSize = 10, type = 'web' } = {}) {
    const terms = [...new Set(tokenize(query))].slice(0, 12);
    if (!terms.length) return { results: [], total: 0, page: 1, pageSize };
    const match = terms.map(term => `"${term.replace(/"/g, '""')}"*`).join(' OR ');
    const filter = type === 'images'
      ? 'AND p.image_url IS NOT NULL'
      : type === 'news'
        ? "AND (p.published_at IS NOT NULL OR p.page_type = 'article')"
        : type === 'videos'
          ? 'AND p.video_url IS NOT NULL'
          : '';
    const count = this.db.prepare(`
      SELECT COUNT(*) AS total FROM pages_fts
      JOIN pages p ON p.id = pages_fts.rowid
      WHERE pages_fts MATCH ? AND p.duplicate_of IS NULL ${filter}
    `).get(match);
    const matches = this.db.prepare(`
      SELECT p.*, bm25(pages_fts, 6.0, 2.0, 4.0, 1.0) AS relevance
      FROM pages_fts JOIN pages p ON p.id = pages_fts.rowid
      WHERE pages_fts MATCH ? AND p.duplicate_of IS NULL ${filter}
      LIMIT 2000
    `).all(match);
    const normalizedQuery = String(query).trim().toLocaleLowerCase();
    const ranked = matches.map(row => {
      const title = row.title.toLocaleLowerCase();
      const headings = row.headings.toLocaleLowerCase();
      const body = row.body.toLocaleLowerCase();
      const titleHits = terms.reduce((sum, term) => sum + Math.min(3, countOccurrences(title, term)), 0);
      const headingHits = terms.reduce((sum, term) => sum + Math.min(3, countOccurrences(headings, term)), 0);
      const bodyHits = terms.reduce((sum, term) => sum + Math.min(8, countOccurrences(body, term)), 0);
      const freshnessDays = Math.max(0, (Date.now() - Date.parse(row.crawled_at)) / 86400000);
      const freshness = 5 / (1 + freshnessDays / 30);
      const score =
        Math.max(0, -row.relevance) * 100 +
        (title.includes(normalizedQuery) ? 35 : 0) +
        titleHits * 10 +
        headingHits * 5 +
        Math.min(bodyHits, 20) +
        Math.log1p(row.inlinks) * 4 +
        row.quality * 3 +
        freshness;
      return {
        url: row.canonical_url || row.url,
        title: row.title || row.canonical_url || row.url,
        description: row.description || makeSnippet(row.body, terms),
        snippet: makeSnippet(row.body, terms),
        language: row.language,
        publishedAt: row.published_at,
        imageUrl: row.image_url,
        videoUrl: row.video_url,
        score
      };
    }).sort((a, b) => b.score - a.score);

    const currentPage = Math.max(1, Math.min(10000, Math.floor(Number(page) || 1)));
    const size = Math.max(1, Math.min(50, Number(pageSize) || 10));
    this.recordQuery(query);
    return {
      results: ranked.slice((currentPage - 1) * size, currentPage * size),
      total: count.total,
      page: currentPage,
      pageSize: size
    };
  }

  recordQuery(query) {
    const clean = String(query || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    if (!clean) return;
    this.db.prepare(`
      INSERT INTO search_queries(query, count, last_seen) VALUES (?, 1, ?)
      ON CONFLICT(query) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen
    `).run(clean, new Date().toISOString());
  }

  suggest(query) {
    const term = String(query || '').trim().slice(0, 80);
    if (!term) return [];
    const terms = tokenize(term).slice(0, 4);
    if (!terms.length) return [];
    return this.db.prepare(`
      SELECT title, url FROM search_suggest
      WHERE search_suggest MATCH ?
      LIMIT 6
    `).all(terms.map(word => `"${word}"*`).join(' OR '));
  }

  rebuildIndex() {
    this.db.exec(`
      DELETE FROM pages_fts;
      DELETE FROM search_suggest;
      INSERT INTO pages_fts(rowid, title, description, headings, body)
        SELECT id, title, description, headings, body FROM pages;
      INSERT INTO search_suggest(rowid, title, url)
        SELECT id, title, url FROM pages;
    `);
    return this.stats().indexed;
  }

  errors(limit = 100) {
    return this.db.prepare(`
      SELECT url, error, updated_at AS updatedAt
      FROM crawl_queue WHERE state = 'failed'
      ORDER BY updated_at DESC LIMIT ?
    `).all(Math.max(1, Math.min(500, limit)));
  }

  queries(limit = 20) {
    return this.db.prepare(`
      SELECT query, count, last_seen AS lastSeen FROM search_queries
      ORDER BY count DESC, last_seen DESC LIMIT ?
    `).all(Math.max(1, Math.min(100, limit)));
  }

  growth(days = 30) {
    return this.db.prepare(`
      SELECT substr(crawled_at, 1, 10) AS day, COUNT(*) AS indexed
      FROM pages WHERE crawled_at >= datetime('now', ?)
      GROUP BY day ORDER BY day
    `).all(`-${Math.max(1, Math.min(365, days))} days`);
  }

  stalePages(days) {
    return this.db.prepare(`
      SELECT url FROM pages
      WHERE crawled_at < datetime('now', ?)
      ORDER BY crawled_at ASC LIMIT 100
    `).all(`-${Math.max(1, days)} days`).map(row => row.url);
  }

  stats() {
    const getCount = sql => this.db.prepare(sql).get().count;
    const queue = this.db.prepare(`
      SELECT
        SUM(CASE WHEN state = 'queued' OR state = 'crawling' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN state = 'failed' THEN 1 ELSE 0 END) AS failed
      FROM crawl_queue
    `).get();
    const lastCrawl = this.db.prepare('SELECT MAX(crawled_at) AS value FROM pages').get().value;
    return {
      discovered: getCount('SELECT COUNT(*) AS count FROM crawl_queue'),
      crawled: getCount("SELECT COUNT(*) AS count FROM crawl_queue WHERE state = 'crawled'"),
      indexed: getCount('SELECT COUNT(*) AS count FROM pages WHERE duplicate_of IS NULL'),
      failed: queue.failed || 0,
      duplicates: getCount('SELECT COUNT(*) AS count FROM pages WHERE duplicate_of IS NOT NULL'),
      pending: queue.pending || 0,
      lastCrawl
    };
  }
}

module.exports = { SearchStore, canonicalizeUrl, tokenize, makeSnippet };
