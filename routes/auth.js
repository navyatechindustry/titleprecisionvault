const express = require('express');
const db = require('../services/db');
const captcha = require('../services/captcha');
const rateLimiter = require('../services/rateLimiter');
const requireAccess = require('../middleware/requireAccess');

const router = express.Router();

function setSessionCookie(req, res, token, maxAgeMs) {
  const opts = {
    httpOnly: true,
    sameSite: 'lax',
    secure: requireAccess.isSecureRequest(req),
    maxAge: maxAgeMs,
    path: '/'
  };
  res.cookie(db.SESSION_COOKIE_NAME, token, opts);
  res.clearCookie('tpv_session', {
    httpOnly: true,
    sameSite: 'lax',
    secure: requireAccess.isSecureRequest(req),
    path: '/'
  });
}

router.get('/captcha', (_req, res) => {
  return res.json(captcha.issueCaptcha());
});

router.post('/key-login', async (req, res) => {
  const clientIp = rateLimiter.extractClientIp(req);
  const limit = rateLimiter.checkLimit('key_login', clientIp);
  if (limit.blocked) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    return res.status(429).json({
      success: false,
      error: 'TOO_MANY_ATTEMPTS',
      message: 'Too many failed attempts. Try again in 15 minutes.'
    });
  }

  const capResult = await captcha.verifyCaptcha({
    captchaId: req.body?.captchaId,
    captchaAnswer: req.body?.captchaAnswer,
    turnstileToken: req.body?.turnstileToken,
    remoteIp: clientIp
  });

  if (!capResult.ok) {
    rateLimiter.recordFailure('key_login', clientIp);
    return res.status(400).json({
      success: false,
      error: capResult.error,
      message: capResult.message
    });
  }

  try {
    const rawKey = req.body?.keyCode ?? req.body?.key ?? '';
    const { key, daysRemaining } = await db.activateOrValidateAccessKey(rawKey);
    rateLimiter.resetLimit('key_login', clientIp);

    const expMs = Date.parse(key.expires_at);
    const maxAgeMs = Math.max(60000, expMs - Date.now());
    const session = await db.createSession({
      role: 'client',
      accessKeyId: key.id,
      expiresAt: key.expires_at,
      userAgent: req.headers['user-agent'] || '',
      ipAddress: clientIp
    });

    setSessionCookie(req, res, session.token, maxAgeMs);

    return res.json({
      success: true,
      authenticated: true,
      role: 'client',
      clientNote: key.client_note || 'Authorized Client',
      expiresAt: key.expires_at,
      daysRemaining
    });
  } catch (err) {
    if (err.statusCode && err.statusCode < 500) {
      rateLimiter.recordFailure('key_login', clientIp);
    } else {
      console.error('[POST /api/auth/key-login]', err);
    }
    const statusCode = Number(err.statusCode) || 500;
    return res.status(statusCode).json({
      success: false,
      error: err.code || 'KEY_LOGIN_FAILED',
      message: err.message || 'Unable to verify access key.'
    });
  }
});

router.post('/admin-login', async (req, res) => {
  const clientIp = rateLimiter.extractClientIp(req);
  const limit = rateLimiter.checkLimit('admin_login', clientIp);
  if (limit.blocked) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    return res.status(429).json({
      success: false,
      error: 'TOO_MANY_ATTEMPTS',
      message: 'Too many failed attempts. Try again in 15 minutes.'
    });
  }

  const capResult = await captcha.verifyCaptcha({
    captchaId: req.body?.captchaId,
    captchaAnswer: req.body?.captchaAnswer,
    turnstileToken: req.body?.turnstileToken,
    remoteIp: clientIp
  });

  if (!capResult.ok) {
    rateLimiter.recordFailure('admin_login', clientIp);
    return res.status(400).json({
      success: false,
      error: capResult.error,
      message: capResult.message
    });
  }

  const email = db.normalizeEmail(req.body?.email || '');
  const password = String(req.body?.password ?? '');
  if (!email || !password) {
    return res.status(400).json({
      success: false,
      error: 'MISSING_CREDENTIALS',
      message: 'Admin email and password are required.'
    });
  }

  if (!db.verifyAdminCredentials(email, password)) {
    rateLimiter.recordFailure('admin_login', clientIp);
    return res.status(401).json({
      success: false,
      error: 'INVALID_CREDENTIALS',
      message: 'Invalid admin email or password.'
    });
  }

  try {
    rateLimiter.resetLimit('admin_login', clientIp);
    const session = await db.createSession({
      role: 'admin',
      userAgent: req.headers['user-agent'] || '',
      ipAddress: clientIp
    });

    setSessionCookie(req, res, session.token, db.ADMIN_SESSION_TTL_MS);

    return res.json({
      success: true,
      authenticated: true,
      role: 'admin',
      clientNote: db.getFixedAdminConfig().email,
      expiresAt: session.expiresAt,
      daysRemaining: null,
      adminUnlocked: false
    });
  } catch (err) {
    console.error('[POST /api/auth/admin-login]', err);
    return res.status(500).json({
      success: false,
      error: 'SESSION_CREATE_FAILED',
      message: 'Unable to create admin session.'
    });
  }
});

router.get('/me', async (req, res) => {
  const token = requireAccess.getSessionTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({
      authenticated: false,
      error: 'AUTH_REQUIRED',
      reason: 'unauthenticated'
    });
  }

  try {
    const result = await db.getValidSession(token);
    if (!result.valid) {
      requireAccess.clearSessionCookies(req, res);
      return res.status(401).json({
        authenticated: false,
        error: result.reason === 'expired' ? 'ACCESS_EXPIRED' : 'AUTH_REQUIRED',
        reason: result.reason
      });
    }

    return res.json(result.auth);
  } catch (err) {
    console.error('[GET /api/auth/me]', err);
    return res.status(500).json({
      authenticated: false,
      error: 'SESSION_CHECK_FAILED',
      message: 'Unable to validate current session.'
    });
  }
});

router.post('/logout', async (req, res) => {
  const token = requireAccess.getSessionTokenFromRequest(req);
  try {
    if (token) {
      await db.deleteSessionByToken(token);
      req.app.locals.onSessionLoggedOut?.(token);
    }
  } catch (err) {
    console.error('[POST /api/auth/logout]', err);
  }
  requireAccess.clearSessionCookies(req, res);
  return res.json({ success: true });
});

module.exports = router;
