/** Display preferences only. Browsers that block storage simply forget them. */
export const stored = {
  get: (key: string) => { try { return localStorage.getItem(key) } catch { return null } },
  set: (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* forgotten on reload */ } },
}
