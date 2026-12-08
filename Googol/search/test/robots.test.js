const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRobots } = require('../robots');
const { assertAllowedHost, extractPage, isPublicAddress } = require('../crawler');

test('honors crawler-specific robots rules, allow precedence, and crawl delay', () => {
  const policy = parseRobots(`
    User-agent: *
    Disallow: /private
    Allow: /private/public
    User-agent: GoogolBot
    Disallow: /internal
    Allow: /internal/open$
    Crawl-delay: 2
    Sitemap: https://example.org/sitemap.xml
  `);
  assert.equal(policy.allows('/internal/page'), false);
  assert.equal(policy.allows('/internal/open'), true);
  assert.equal(policy.allows('/private'), true);
  assert.equal(policy.crawlDelay, 2000);
  assert.deepEqual(policy.sitemaps, ['https://example.org/sitemap.xml']);
});

test('uses wildcard and longest matching robots rules', () => {
  const policy = parseRobots(`
    User-agent: *
    Disallow: /*?session=
    Disallow: /account
    Allow: /account/public
  `);
  assert.equal(policy.allows('/search?session=secret'), false);
  assert.equal(policy.allows('/account/settings'), false);
  assert.equal(policy.allows('/account/public/about'), true);
  assert.equal(policy.allows('/articles'), true);
});

test('rejects local hosts and extracts page metadata without scripts or navigation text', () => {
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('127.0.0.1'), false);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  assert.equal(isPublicAddress('fd00::1'), false);
  assert.throws(() => assertAllowedHost(new URL('http://127.0.0.1/private')), /public internet/);
  assert.throws(() => assertAllowedHost(new URL('file:///etc/passwd')), /HTTP and HTTPS/);

  const result = extractPage(`
    <html lang="en"><head>
      <title>Independent fire safety</title>
      <meta name="description" content="A useful overview">
      <meta property="og:image" content="/images/fire.jpg">
      <meta property="article:published_time" content="2025-01-02T03:04:05Z">
      <link rel="canonical" href="/safety">
    </head><body>
      <nav>Navigation words should not be indexed</nav>
      <h1>Fire safety</h1><p>Clear practical guidance for home safety.</p>
      <a href="/guide">More guidance</a>
      <script>secret script content</script>
    </body></html>
  `, 'https://example.org/original');

  assert.equal(result.title, 'Independent fire safety');
  assert.equal(result.canonicalUrl, 'https://example.org/safety');
  assert.equal(result.imageUrl, 'https://example.org/images/fire.jpg');
  assert.equal(result.publishedAt, '2025-01-02T03:04:05.000Z');
  assert.deepEqual(result.links, ['https://example.org/guide']);
  assert.doesNotMatch(result.body, /Navigation|script content/);
});
