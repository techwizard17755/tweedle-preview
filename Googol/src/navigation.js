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

module.exports = { normalizeNavigation };
