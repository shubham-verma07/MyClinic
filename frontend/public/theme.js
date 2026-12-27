// Runs before the first paint, so that a dark screen never flashes white. The rest is in src/lib/theme.ts.
(function () {
  var choice = null
  try { choice = localStorage.getItem('theme') } catch { /* storage blocked: follow the system */ }
  var dark = choice ? choice === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  document.documentElement.classList.toggle('dark', dark)
})()
