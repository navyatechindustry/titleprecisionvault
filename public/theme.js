(() => {
  const THEME_STORAGE_KEY = 'vault_theme';
  const PROFILE_STORAGE_KEY = 'vault_profile';

  const THEME_COLORS = {
    dark: '#09070A',
    light: '#F7F8FC'
  };

  const DEFAULT_PROFILE = {
    name: 'Client Workspace',
    email: 'Shared Vault Session',
    role: 'client',
    clientNote: '',
    daysRemaining: null,
    expiresAt: null
  };

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or private browsing errors cleanly.
    }
  }

  function safeStorageRemove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage removal errors cleanly.
    }
  }

  function resolveSystemTheme() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
    } catch {
      return 'dark';
    }
  }

  function normalizeTheme(value) {
    return value === 'light' || value === 'dark' ? value : null;
  }

  function getStoredTheme() {
    return normalizeTheme(safeStorageGet(THEME_STORAGE_KEY));
  }

  function getTheme() {
    const attrTheme = normalizeTheme(document.documentElement.getAttribute('data-theme'));
    if (attrTheme) return attrTheme;
    return getStoredTheme() || resolveSystemTheme();
  }

  function syncThemeMetaAndButtons(mode) {
    const isLight = mode === 'light';
    const metaColorScheme = document.querySelector('meta[name="color-scheme"]');
    if (metaColorScheme) {
      metaColorScheme.setAttribute('content', mode);
    }
    const metaThemeColor = document.querySelector('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.setAttribute('content', THEME_COLORS[mode] || THEME_COLORS.dark);
    }

    const nextLabel = isLight ? 'Switch to dark theme' : 'Switch to light theme';
    for (const btn of Array.from(document.querySelectorAll('[data-theme-toggle]'))) {
      btn.setAttribute('aria-pressed', String(isLight));
      btn.setAttribute('aria-label', nextLabel);
      btn.title = nextLabel;
      const labelEl = btn.querySelector('[data-theme-toggle-text]');
      if (labelEl) {
        labelEl.textContent = isLight ? 'Light' : 'Dark';
      }
    }
  }

  function applyTheme(mode, { persist = false } = {}) {
    const resolved = normalizeTheme(mode) || resolveSystemTheme();
    document.documentElement.setAttribute('data-theme', resolved);
    if (persist) {
      safeStorageSet(THEME_STORAGE_KEY, resolved);
    }
    syncThemeMetaAndButtons(resolved);
    window.dispatchEvent(new CustomEvent('vault:themechange', { detail: { theme: resolved } }));
    return resolved;
  }

  function toggleTheme() {
    const next = getTheme() === 'light' ? 'dark' : 'light';
    return applyTheme(next, { persist: true });
  }

  function getProfile() {
    const raw = safeStorageGet(PROFILE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PROFILE };
      return {
        name: String(parsed.name || '').trim() || DEFAULT_PROFILE.name,
        email: String(parsed.email || '').trim() || DEFAULT_PROFILE.email,
        role: parsed.role === 'admin' ? 'admin' : 'client',
        clientNote: String(parsed.clientNote || '').trim(),
        daysRemaining: typeof parsed.daysRemaining === 'number' ? parsed.daysRemaining : null,
        expiresAt: parsed.expiresAt || null
      };
    } catch {
      return { ...DEFAULT_PROFILE };
    }
  }

  function getInitials(name) {
    const cleaned = String(name || '')
      .trim()
      .replace(/[^a-zA-Z0-9\s]/g, ' ');
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'TP';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }

  function syncProfileDOM(overrideProfile = null) {
    const profile = overrideProfile || getProfile();
    const initials = getInitials(profile.name);
    for (const el of Array.from(document.querySelectorAll('[data-user-name]'))) {
      el.textContent = profile.name;
    }
    for (const el of Array.from(document.querySelectorAll('[data-user-email]'))) {
      el.textContent = profile.email;
    }
    for (const el of Array.from(document.querySelectorAll('[data-user-initials]'))) {
      el.textContent = initials;
    }
  }

  function syncFromServer(authPayload) {
    if (!authPayload || typeof authPayload !== 'object') return getProfile();
    const isAdmin = authPayload.role === 'admin';
    const note = String(authPayload.clientNote || '').trim();
    const days = typeof authPayload.daysRemaining === 'number' ? authPayload.daysRemaining : null;

    const nextProfile = {
      name: isAdmin
        ? 'Admin Mode'
        : note && note !== 'Authorized Client'
          ? note
          : 'Client Workspace',
      email: isAdmin
        ? note || 'System Administrator'
        : days !== null
          ? `Access Active • ${days} day${days === 1 ? '' : 's'} left`
          : 'Shared Vault Session',
      role: isAdmin ? 'admin' : 'client',
      clientNote: note,
      daysRemaining: days,
      expiresAt: authPayload.expiresAt || null
    };

    safeStorageSet(PROFILE_STORAGE_KEY, JSON.stringify(nextProfile));
    syncProfileDOM(nextProfile);
    return nextProfile;
  }

  async function signOut({ redirect = true } = {}) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin'
      });
    } catch {
      // Proceed with client logout cleanup even if network call fails.
    }
    safeStorageRemove(PROFILE_STORAGE_KEY);
    if (redirect) {
      window.location.replace('/auth.html');
    }
  }

  async function fetchCurrentSession() {
    const res = await fetch('/api/auth/me', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  }

  function handleApiAuthError(res, payload = null) {
    if (!res) return false;
    if (
      res.status === 402 ||
      payload?.error === 'ACCESS_EXPIRED' ||
      payload?.reason === 'expired'
    ) {
      safeStorageRemove(PROFILE_STORAGE_KEY);
      window.location.replace('/auth.html?reason=expired');
      return true;
    }
    if (res.status === 401) {
      safeStorageRemove(PROFILE_STORAGE_KEY);
      window.location.replace('/auth.html');
      return true;
    }
    return false;
  }

  async function requireSession({ requireAdmin = false } = {}) {
    try {
      const { ok, status, data } = await fetchCurrentSession();
      if (!ok || status === 401 || !data?.authenticated) {
        safeStorageRemove(PROFILE_STORAGE_KEY);
        const expired = data?.reason === 'expired' || data?.error === 'ACCESS_EXPIRED';
        window.location.replace(expired ? '/auth.html?reason=expired' : '/auth.html');
        return null;
      }

      syncFromServer(data);

      if (requireAdmin && data.role !== 'admin') {
        window.location.replace('/');
        return null;
      }

      return data;
    } catch {
      return null;
    }
  }

  function init() {
    applyTheme(getTheme(), { persist: false });
    syncProfileDOM();

    for (const btn of Array.from(document.querySelectorAll('[data-theme-toggle]'))) {
      if (btn.dataset.themeBound === 'true') continue;
      btn.dataset.themeBound = 'true';
      btn.addEventListener('click', toggleTheme);
    }

    for (const btn of Array.from(document.querySelectorAll('[data-logout-btn]'))) {
      if (btn.dataset.logoutBound === 'true') continue;
      btn.dataset.logoutBound = 'true';
      btn.addEventListener('click', () => signOut({ redirect: true }));
    }
  }

  window.addEventListener('storage', (evt) => {
    if (evt.key === THEME_STORAGE_KEY) {
      applyTheme(normalizeTheme(evt.newValue) || resolveSystemTheme(), { persist: false });
    } else if (evt.key === PROFILE_STORAGE_KEY) {
      syncProfileDOM();
    }
  });

  if (window.matchMedia) {
    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const handleOsChange = () => {
      if (!getStoredTheme()) {
        applyTheme(resolveSystemTheme(), { persist: false });
      }
    };
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleOsChange);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(handleOsChange);
    }
  }

  window.VaultTheme = {
    getTheme,
    setTheme: (mode) => applyTheme(mode, { persist: true }),
    toggleTheme,
    syncThemeMetaAndButtons
  };

  window.VaultProfile = {
    getProfile,
    getInitials,
    signIn: syncFromServer,
    syncFromServer,
    signOut,
    syncProfileDOM
  };

  window.VaultSession = {
    fetchCurrentSession,
    requireSession,
    handleApiAuthError
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
