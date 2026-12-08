const test = require('node:test');
const assert = require('node:assert/strict');
const { serializeTabUrl, restoreTabUrl, restoreSession } = require('../src/session-state');
const { resolveBrowserShortcut } = require('../src/browser-shortcuts');

test('restores Googol tabs against the current embedded server address', () => {
  const oldUrl = 'http://127.0.0.1:41234/?q=local+search#results';
  const saved = serializeTabUrl(oldUrl, 'http://127.0.0.1:41234/');
  assert.equal(saved, 'brome://googol/?q=local+search#results');
  assert.equal(
    restoreTabUrl(saved, 'http://127.0.0.1:52345/'),
    'http://127.0.0.1:52345/?q=local+search#results'
  );
});

test('restores safe web tabs and discards local files and unsupported schemes', () => {
  assert.equal(serializeTabUrl('https://example.com/path', 'http://127.0.0.1:4000/'), 'https://example.com/path');
  assert.equal(serializeTabUrl('file:///C:/private.txt', 'http://127.0.0.1:4000/'), null);
  assert.equal(restoreTabUrl('javascript:alert(1)', 'http://127.0.0.1:4000/'), null);
});

test('restores a valid active tab and falls back to Googol for invalid sessions', () => {
  const restored = restoreSession([
    'https://example.com/',
    'file:///C:/private.txt',
    'brome://googol/?q=restored'
  ], 2, 'http://127.0.0.1:51000/');
  assert.deepEqual(restored, {
    tabs: ['https://example.com/', 'http://127.0.0.1:51000/?q=restored'],
    activeTabIndex: 1
  });
  assert.deepEqual(restoreSession(['javascript:alert(1)'], 0, 'http://127.0.0.1:51000/'), {
    tabs: ['http://127.0.0.1:51000/'],
    activeTabIndex: 0
  });
});

test('maps common browser shortcuts without intercepting unrelated keystrokes', () => {
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 't', control: true }), 'new-tab');
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 't', control: true, shift: true }), 'reopen-tab');
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 'Tab', control: true, shift: true }), 'previous-tab');
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 'ArrowLeft', alt: true }), 'back');
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 'f5' }), 'reload');
  assert.equal(resolveBrowserShortcut({ type: 'keyDown', key: 'x' }), null);
  assert.equal(resolveBrowserShortcut({ type: 'char', key: 't', control: true }), null);
});
