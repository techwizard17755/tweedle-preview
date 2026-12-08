function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

function serializeTabUrl(value, googolUrl) {
  if (value === 'brome://home') return 'brome://googol/';
  try {
    const url = new URL(value);
    const googol = new URL(googolUrl);
    if (url.origin === googol.origin) return `brome://googol${url.pathname}${url.search}${url.hash}`;
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return null;
  }
  return null;
}

function restoreTabUrl(value, googolUrl) {
  if (value === 'brome://home') return new URL(googolUrl).href;
  if (typeof value !== 'string') return null;
  if (value.startsWith('brome://googol')) {
    try {
      const saved = new URL(value.slice('brome://googol'.length) || '/', 'https://restore.invalid');
      const googol = new URL(googolUrl);
      googol.pathname = saved.pathname;
      googol.search = saved.search;
      googol.hash = saved.hash;
      return googol.href;
    } catch {
      return null;
    }
  }
  if (!isHttpUrl(value)) return null;
  return new URL(value).href;
}

function restoreSession(savedTabs, activeTabIndex, googolUrl) {
  const tabs = Array.isArray(savedTabs)
    ? savedTabs.map(url => restoreTabUrl(url, googolUrl)).filter(Boolean)
    : [];
  if (!tabs.length) tabs.push(new URL(googolUrl).href);
  const index = Number.isInteger(activeTabIndex) ? activeTabIndex : 0;
  return { tabs, activeTabIndex: Math.max(0, Math.min(index, tabs.length - 1)) };
}

module.exports = { serializeTabUrl, restoreTabUrl, restoreSession };
