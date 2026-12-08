function normalizeNavigation(input) {
  const value = String(input || '').trim();
  if (!value) return { kind: 'home' };

  if (/^(https?|file):\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (['http:', 'https:', 'file:'].includes(parsed.protocol)) {
        return { kind: 'url', url: parsed.href };
      }
    } catch {
      return { kind: 'search', query: value };
    }
  }

  if (/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/.*)?$/i.test(value)) {
    return { kind: 'url', url: `https://${value}` };
  }

  return { kind: 'search', query: value };
}

function buildGoogolUrl(baseUrl, query) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error('GOOGOL_URL must be an absolute HTTP or HTTPS URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('GOOGOL_URL must be an absolute HTTP or HTTPS URL without credentials.');
  }
  url.search = '';
  url.hash = '';
  if (query !== undefined) url.searchParams.set('q', query);
  return url.href;
}

module.exports = { normalizeNavigation, buildGoogolUrl };
