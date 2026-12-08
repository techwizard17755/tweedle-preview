function parseRobots(text, userAgent = 'GoogolBot') {
  const groups = [];
  let group = { agents: [], rules: [], crawlDelay: 0 };
  let hasDirectives = false;
  const sitemaps = [];

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0].trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (hasDirectives) {
        groups.push(group);
        group = { agents: [], rules: [], crawlDelay: 0 };
        hasDirectives = false;
      }
      group.agents.push(value.toLowerCase());
      continue;
    }

    if (key === 'sitemap') {
      if (value) sitemaps.push(value);
      continue;
    }

    if (key === 'allow' || key === 'disallow') {
      if (!group.agents.length) continue;
      hasDirectives = true;
      if (value) group.rules.push({ allow: key === 'allow', path: value });
    } else if (key === 'crawl-delay' && group.agents.length) {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) {
        group.crawlDelay = Math.max(group.crawlDelay, Math.min(delay * 1000, 31 * 86400000));
      }
      hasDirectives = true;
    }
  }
  if (group.agents.length) groups.push(group);

  const agent = userAgent.toLowerCase();
  const specific = groups.filter(candidate =>
    candidate.agents.some(name => name !== '*' && agent.includes(name))
  );
  const selected = specific.length
    ? specific
    : groups.filter(candidate => candidate.agents.includes('*'));
  const rules = selected.flatMap(candidate => candidate.rules);
  const crawlDelay = selected.reduce((longest, candidate) => Math.max(longest, candidate.crawlDelay), 0);

  return {
    sitemaps: [...new Set(sitemaps)],
    crawlDelay,
    allows(pathname) {
      let winner = null;
      for (const rule of rules) {
        const anchored = rule.path.endsWith('$');
        const rulePath = anchored ? rule.path.slice(0, -1) : rule.path;
        const expression = rulePath
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*');
        const pattern = new RegExp(`^${expression}${anchored ? '$' : '.*'}`);
        if (!pattern.test(pathname)) continue;
        const specificity = rule.path.replace(/[*$]/g, '').length;
        if (!winner || specificity > winner.specificity ||
            (specificity === winner.specificity && rule.allow)) {
          winner = { allow: rule.allow, specificity };
        }
      }
      return winner ? winner.allow : true;
    }
  };
}

module.exports = { parseRobots };
