(() => {
  const form = document.getElementById('auth-form');
  const heading = document.getElementById('auth-heading');
  const subtitle = document.getElementById('auth-subtitle');
  const modePillText = document.getElementById('auth-mode-pill-text');
  const expiredBanner = document.getElementById('auth-expired-banner');
  const activeBanner = document.getElementById('auth-active-session-banner');
  const currentSessionEl = document.getElementById('auth-current-session');
  const continueLink = document.getElementById('auth-continue-link');

  const clientKeyFields = document.getElementById('client-key-fields');
  const accessKeyInput = document.getElementById('access-key-input');

  const adminLoginFields = document.getElementById('admin-login-fields');
  const adminEmailInput = document.getElementById('admin-email-input');
  const adminPasswordInput = document.getElementById('admin-password-input');

  const captchaRefreshBtn = document.getElementById('captcha-refresh-btn');
  const svgCaptchaBox = document.getElementById('svg-captcha-box');
  const captchaSvgImg = document.getElementById('captcha-svg-img');
  const captchaAnswerInput = document.getElementById('captcha-answer-input');
  const turnstileBox = document.getElementById('turnstile-box');

  const errorBox = document.getElementById('auth-form-error');
  const submitBtn = document.getElementById('auth-submit-btn');
  const submitLabel = document.getElementById('auth-submit-label');
  const footerHint = document.getElementById('auth-footer-hint');
  const toggleAdminModeBtn = document.getElementById('toggle-admin-mode-btn');

  let mode = 'client'; // 'client' | 'admin'
  let captchaState = {
    mode: 'svg',
    captchaId: '',
    siteKey: '',
    turnstileWidgetId: null,
    turnstileToken: ''
  };
  let turnstileLoader = null;

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function showError(msg) {
    if (!errorBox) return;
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }

  function clearError() {
    if (!errorBox) return;
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  function setMode(nextMode) {
    mode = nextMode === 'admin' ? 'admin' : 'client';
    const isAdmin = mode === 'admin';

    if (clientKeyFields) clientKeyFields.hidden = isAdmin;
    if (adminLoginFields) adminLoginFields.hidden = !isAdmin;

    if (modePillText) {
      modePillText.textContent = isAdmin
        ? 'Protected Administrator Portal'
        : 'Shared Vault · Multi-Device Access Key';
    }
    if (heading) {
      heading.textContent = isAdmin ? 'Admin Login' : 'Enter Access Key';
    }
    if (subtitle) {
      subtitle.textContent = isAdmin
        ? 'Sign in with configured server admin credentials to manage client access keys.'
        : 'Enter the access key provided by your administrator to unlock the shared Vault.';
    }
    if (submitLabel) {
      submitLabel.textContent = isAdmin ? 'Sign In as Admin' : 'Unlock Vault';
    }
    if (footerHint) {
      footerHint.textContent = isAdmin
        ? '2nd-step Dashboard Key required for key management'
        : 'Keys work across all your authorized devices';
    }
    if (toggleAdminModeBtn) {
      toggleAdminModeBtn.textContent = isAdmin ? 'Use Client Access Key' : 'Admin Login';
    }

    clearError();
    if (isAdmin) {
      adminEmailInput?.focus();
    } else {
      accessKeyInput?.focus();
    }
  }

  function loadTurnstileScript() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (turnstileLoader) return turnstileLoader;
    turnstileLoader = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(window.turnstile);
      script.onerror = () => reject(new Error('Failed to load Turnstile script.'));
      document.head.append(script);
    });
    return turnstileLoader;
  }

  async function loadCaptchaChallenge() {
    captchaState.turnstileToken = '';
    if (captchaAnswerInput) captchaAnswerInput.value = '';

    try {
      const res = await fetch('/api/auth/captcha', {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      const data = await res.json();

      if (data.mode === 'turnstile' && data.siteKey) {
        captchaState.mode = 'turnstile';
        captchaState.siteKey = data.siteKey;
        if (svgCaptchaBox) svgCaptchaBox.hidden = true;
        if (turnstileBox) turnstileBox.hidden = false;

        const turnstile = await loadTurnstileScript();
        if (turnstile && turnstileBox) {
          if (captchaState.turnstileWidgetId !== null) {
            turnstile.reset(captchaState.turnstileWidgetId);
          } else {
            captchaState.turnstileWidgetId = turnstile.render(turnstileBox, {
              sitekey: data.siteKey,
              theme: window.VaultTheme?.getTheme?.() === 'light' ? 'light' : 'dark',
              callback: (token) => {
                captchaState.turnstileToken = token;
              },
              'expired-callback': () => {
                captchaState.turnstileToken = '';
              }
            });
          }
        }
        return;
      }

      captchaState.mode = 'svg';
      captchaState.captchaId = data.captchaId || '';
      if (svgCaptchaBox) svgCaptchaBox.hidden = false;
      if (turnstileBox) turnstileBox.hidden = true;
      if (captchaSvgImg && data.imageDataUrl) {
        captchaSvgImg.src = data.imageDataUrl;
      }
    } catch {
      showError('Unable to load security verification challenge. Please refresh.');
    }
  }

  async function checkExistingSession() {
    try {
      const result = await window.VaultSession?.fetchCurrentSession();
      if (result?.ok && result?.data?.authenticated) {
        window.VaultProfile?.syncFromServer(result.data);
        if (activeBanner && currentSessionEl) {
          if (result.data.role === 'admin') {
            currentSessionEl.textContent = `Admin (${result.data.clientNote || 'System'})`;
            if (continueLink) continueLink.href = '/admin.html';
          } else {
            const days = result.data.daysRemaining ?? 0;
            currentSessionEl.textContent = `${result.data.clientNote || 'Client'} · ${days}d left`;
            if (continueLink) continueLink.href = '/';
          }
          activeBanner.hidden = false;
        }
      }
    } catch {
      // Ignore network errors on initial check.
    }
  }

  if (accessKeyInput) {
    accessKeyInput.addEventListener('input', () => {
      accessKeyInput.value = accessKeyInput.value.toUpperCase().replace(/[^A-Z0-9-]/g, '');
      clearError();
    });
  }

  if (captchaAnswerInput) {
    captchaAnswerInput.addEventListener('input', () => {
      captchaAnswerInput.value = captchaAnswerInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      clearError();
    });
  }

  if (captchaRefreshBtn) {
    captchaRefreshBtn.addEventListener('click', () => {
      clearError();
      loadCaptchaChallenge();
    });
  }

  if (toggleAdminModeBtn) {
    toggleAdminModeBtn.addEventListener('click', () => {
      setMode(mode === 'admin' ? 'client' : 'admin');
    });
  }

  if (form) {
    form.addEventListener('submit', async (evt) => {
      evt.preventDefault();
      clearError();

      const captchaPayload =
        captchaState.mode === 'turnstile'
          ? { turnstileToken: captchaState.turnstileToken }
          : {
              captchaId: captchaState.captchaId,
              captchaAnswer: String(captchaAnswerInput?.value || '').trim().toUpperCase()
            };

      if (captchaState.mode === 'svg' && !captchaPayload.captchaAnswer) {
        showError('Please enter the security verification code.');
        captchaAnswerInput?.focus();
        return;
      }

      if (captchaState.mode === 'turnstile' && !captchaPayload.turnstileToken) {
        showError('Please complete the CAPTCHA verification.');
        return;
      }

      let endpoint = '/api/auth/key-login';
      let payload = null;

      if (mode === 'admin') {
        const email = String(adminEmailInput?.value || '').trim();
        const password = String(adminPasswordInput?.value || '');
        if (!email || !email.includes('@')) {
          showError('Please enter the configured Admin Email.');
          adminEmailInput?.focus();
          return;
        }
        if (!password) {
          showError('Please enter the Admin Password.');
          adminPasswordInput?.focus();
          return;
        }
        endpoint = '/api/auth/admin-login';
        payload = { email, password, ...captchaPayload };
      } else {
        const keyCode = String(accessKeyInput?.value || '').trim().toUpperCase();
        if (!keyCode) {
          showError('Please enter your access key (TPV-XXXX-XXXX-XXXX).');
          accessKeyInput?.focus();
          return;
        }
        payload = { keyCode, ...captchaPayload };
      }

      if (submitBtn) submitBtn.disabled = true;
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify(payload)
        });
        const data = await res.json().catch(() => ({}));

        if (!res.ok || !data.success) {
          await loadCaptchaChallenge();
          throw new Error(data.message || data.error || 'Authentication failed.');
        }

        window.VaultProfile?.syncFromServer(data);
        window.location.replace(data.role === 'admin' ? '/admin.html' : '/');
      } catch (err) {
        showError(err.message || 'Authentication failed.');
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });
  }

  const params = new URLSearchParams(window.location.search);
  if (expiredBanner && params.get('reason') === 'expired') {
    expiredBanner.hidden = false;
  }

  setMode(params.get('mode') === 'admin' ? 'admin' : 'client');
  refreshIcons();
  loadCaptchaChallenge();
  checkExistingSession();
})();
