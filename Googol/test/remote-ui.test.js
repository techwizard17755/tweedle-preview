const test = require('node:test');
const assert = require('node:assert/strict');
const { REMOTE_UI_URL, isTrustedUiUrl } = require('../src/remote-ui');

test('trusts only the Brome Pages interface and the exact packaged fallback page', () => {
  const localUi = 'file:///C:/Program%20Files/Brome/resources/app.asar/src/renderer/index.html';
  assert.equal(isTrustedUiUrl(REMOTE_UI_URL, localUi), true);
  assert.equal(isTrustedUiUrl(`${REMOTE_UI_URL}?launch=1`, localUi), true);
  assert.equal(isTrustedUiUrl(localUi, localUi), true);
  assert.equal(isTrustedUiUrl('https://techwizard17755.github.io.evil.example/tweedle-preview/', localUi), false);
  assert.equal(isTrustedUiUrl('https://techwizard17755.github.io/other-project/', localUi), false);
  assert.equal(isTrustedUiUrl('file:///C:/private.html', localUi), false);
  assert.equal(isTrustedUiUrl('javascript:alert(1)', localUi), false);
});
