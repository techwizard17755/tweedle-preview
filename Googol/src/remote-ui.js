const REMOTE_UI_URL = 'https://techwizard17755.github.io/tweedle-preview/';
const REMOTE_UI_ORIGIN = new URL(REMOTE_UI_URL).origin;
const REMOTE_UI_PATH = new URL(REMOTE_UI_URL).pathname;

function isTrustedUiUrl(value, localUiUrl) {
  try {
    const url = new URL(value);
    if (url.origin === REMOTE_UI_ORIGIN && url.pathname.startsWith(REMOTE_UI_PATH)) return true;
    return Boolean(localUiUrl && url.href === localUiUrl);
  } catch {
    return false;
  }
}

module.exports = { REMOTE_UI_URL, isTrustedUiUrl };
