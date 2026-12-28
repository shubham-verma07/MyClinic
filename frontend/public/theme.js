// Runs before the first paint, so that a dark screen never flashes white. The rest is in src/lib/theme.ts.
(function () {
  var choice = null
  try { choice = localStorage.getItem('theme') } catch { /* storage blocked: stay light */ }
  document.documentElement.classList.toggle('dark', choice === 'dark')
})()
