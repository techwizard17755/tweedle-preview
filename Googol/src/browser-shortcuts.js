function resolveBrowserShortcut(input) {
  if (!input || input.type !== 'keyDown') return null;
  const key = String(input.key || '').toLowerCase();
  const modifier = Boolean(input.control || input.meta);
  if (modifier && input.shift && key === 't') return 'reopen-tab';
  if (modifier && key === 'l') return 'focus-address';
  if (modifier && key === 't') return 'new-tab';
  if (modifier && key === 'w') return 'close-tab';
  if (modifier && key === 'tab') return input.shift ? 'previous-tab' : 'next-tab';
  if (modifier && key === 'r') return 'reload';
  if (key === 'f5') return 'reload';
  if (modifier && key === 'd') return 'bookmark';
  if (modifier && key === 'h') return 'history';
  if (modifier && key === 'j') return 'downloads';
  if (modifier && key === ',') return 'settings';
  if (!modifier && input.alt && key === 'arrowleft') return 'back';
  if (!modifier && input.alt && key === 'arrowright') return 'forward';
  return null;
}

module.exports = { resolveBrowserShortcut };
