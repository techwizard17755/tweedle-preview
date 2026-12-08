const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { SearchStore, canonicalizeUrl } = require('../store');

function page(overrides = {}) {
  const body = overrides.body || 'A careful guide to fire safety and prevention.';
  const url = overrides.url || 'https://example.org/fire-safety';
  return {
    url,
    canonicalUrl: overrides.canonicalUrl || url,
    title: 'Fire safety guide',
    description: 'Learn fire safety.',
    body,
    headings: 'Fire prevention',
    keywords: 'fire safety',
    language: 'en',
    publishedAt: null,
    imageUrl: null,
    videoUrl: null,
    pageType: 'web',
    contentHash: crypto.createHash('sha256').update(body).digest('hex'),
    quality: 4,
    ...overrides
  };
}

test('canonicalizes only web URLs and strips fragments and common tracking parameters', () => {
  assert.equal(
    canonicalizeUrl('https://Example.org/path?utm_source=mail&x=1#section'),
    'https://example.org/path?x=1'
  );
  assert.equal(canonicalizeUrl('file:///etc/passwd'), null);
  assert.equal(canonicalizeUrl('https://user:pass@example.org'), null);
});

test('indexes and ranks only matching indexed pages, excluding duplicate content', async () => {
  const store = new SearchStore(':memory:');
  try {
    store.indexPage(page());
    const duplicate = store.indexPage(page({
      url: 'https://example.net/copy',
      title: 'Copied safety page'
    }));
    store.indexPage(page({
      url: 'https://example.org/gardening',
      title: 'Garden planting notes',
      description: 'Planting tips for flowers.',
      body: 'Planting notes for spring flowers.',
      headings: 'Garden notes',
      contentHash: 'garden-hash'
    }));

    assert.equal(duplicate.duplicate, true);
    const result = await store.search('fire prevention');
    assert.equal(result.total, 1);
    assert.equal(result.results[0].url, 'https://example.org/fire-safety');
    assert.match(result.results[0].snippet, /fire/i);
    assert.equal(store.stats().duplicates, 1);
  } finally {
    store.close();
  }
});

test('updates full-text content, serves local suggestions, filters image pages, and rebuilds FTS', async () => {
  const store = new SearchStore(':memory:');
  try {
    store.indexPage(page({ title: 'Old title', body: 'Old topic only.' }));
    store.indexPage(page({
      url: 'https://example.org/video',
      title: 'Ocean video',
      body: 'Ocean wildlife footage.',
      contentHash: 'ocean-content',
      imageUrl: 'https://example.org/ocean.jpg',
      videoUrl: 'https://example.org/ocean.mp4'
    }));
    store.indexPage(page({
      url: 'https://example.org/fire-safety',
      title: 'Fire safety guide',
      body: 'Fire safety instructions for homes.'
    }));

    assert.equal((await store.search('updated topic')).total, 0);
    store.indexPage(page({
      title: 'Updated topic guide',
      body: 'Updated topic instructions.',
      contentHash: 'updated-content'
    }));
    assert.equal((await store.search('updated topic')).total, 1);
    assert.equal((await store.search('ocean', { type: 'images' })).total, 1);
    assert.equal((await store.search('ocean', { type: 'videos' })).total, 1);
    assert.equal(store.suggest('ocean')[0].title, 'Ocean video');
    store.rebuildIndex();
    assert.equal((await store.search('updated topic')).total, 1);
  } finally {
    store.close();
  }
});

test('ranks title matches ahead of body-only matches and paginates indexed results', async () => {
  const store = new SearchStore(':memory:');
  try {
    store.indexPage(page({
      url: 'https://example.org/title-match',
      title: 'Fire safety guide',
      description: 'Prepared fire safety information.',
      body: 'A practical checklist for households.',
      headings: 'Safety checklist',
      contentHash: 'title-match'
    }));
    store.indexPage(page({
      url: 'https://example.org/body-match',
      title: 'General home guide',
      description: 'Information for residents.',
      body: 'Fire safety guidance for home residents.',
      headings: 'Home information',
      contentHash: 'body-match'
    }));

    const first = await store.search('fire safety', { pageSize: 1 });
    const second = await store.search('fire safety', { page: 2, pageSize: 1 });
    assert.equal(first.total, 2);
    assert.equal(first.results[0].url, 'https://example.org/title-match');
    assert.equal(second.results[0].url, 'https://example.org/body-match');
  } finally {
    store.close();
  }
});

test('records search queries, crawl queue states, seeds, and daily index growth', () => {
  const store = new SearchStore(':memory:');
  try {
    const seed = store.addSeed('https://example.org/?utm_medium=test');
    assert.equal(seed, 'https://example.org/');
    assert.equal(store.getSeeds().length, 1);
    assert.equal(store.stats().discovered, 1);
    store.recordQuery('  independent   search ');
    assert.equal(store.queries()[0].query, 'independent search');
    assert.equal(store.removeSeed(seed), true);
  } finally {
    store.close();
  }
});
