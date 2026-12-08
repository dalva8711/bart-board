// Classic (non-module) script in <head>: applies the last resolved theme before first paint so a
// reload in the light theme never flashes dark. board.js writes { theme, night, until } after
// every change and resolves the real theme on its first run. Anything unexpected leaves the
// dark default.
(function () {
  try {
    var raw = window.localStorage.getItem('bartBoard.theme.last');
    if (!raw) return;
    var last = JSON.parse(raw);
    if (!last || (last.theme !== 'light' && last.theme !== 'dark')) return;
    var theme = last.theme;
    var night = theme === 'dark' && last.night === true;
    // `until` (sun/schedule only) is when that theme flips. Past it, the opposite theme is
    // right, unless more than 12 h have passed (a full cycle may have gone by): then guess nothing.
    var until = last.until ? Date.parse(last.until) : NaN;
    if (!isNaN(until) && Date.now() >= until) {
      if (Date.now() >= until + 12 * 3600 * 1000) return;
      theme = theme === 'dark' ? 'light' : 'dark';
      night = false;
    }
    var root = document.documentElement;
    root.setAttribute('data-theme', theme);
    if (night) root.setAttribute('data-night', '');
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', theme);
  } catch (e) {
    // Storage disabled or corrupt: keep the default.
  }
})();
