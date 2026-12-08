const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeNavigation } = require('../src/navigation');

test('normalizes web addresses without changing their protocol', () => {
  assert.deepEqual(normalizeNavigation('https://example.com/a'), {
    kind: 'url',
    url: 'https://example.com/a'
  });
  assert.deepEqual(normalizeNavigation('example.com'), {
    kind: 'url',
    url: 'https://example.com'
  });
  assert.deepEqual(normalizeNavigation('localhost:8080'), {
    kind: 'url',
    url: 'https://localhost:8080'
  });
});

test('routes non-address text to Googol rather than an external search engine', () => {
  assert.deepEqual(normalizeNavigation('independent search'), {
    kind: 'search',
    query: 'independent search'
  });
  assert.deepEqual(normalizeNavigation(''), { kind: 'home' });
});

test('does not navigate to unsupported or malformed schemes', () => {
  assert.deepEqual(normalizeNavigation('javascript:alert(1)'), {
    kind: 'search',
    query: 'javascript:alert(1)'
  });
  assert.deepEqual(normalizeNavigation('https://'), {
    kind: 'search',
    query: 'https://'
  });
});
