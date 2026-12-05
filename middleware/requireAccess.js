const db = require('../services/db');

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function getSessionTokenFromRequest(req) {
  const cookies = parseCookies(req.headers?.cookie);
  return cookies[db.SESSION_COOKIE_NAME] || null;
}

function isSecureRequest(req) {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function clearSessionCookies(req, res) {
  const opts = {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureRequest(req),
    path: '/'
  };
  res.clearCookie(db.SESSION_COOKIE_NAME, opts);
  res.clearCookie('tpv_session', opts);
}

async function requireAccess(req, res, next) {
  const token = getSessionTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({
      authenticated: false,
      error: 'AUTH_REQUIRED',
      message: 'Authentication required.'
    });
  }

  try {
    const result = await db.getValidSession(token);
    if (!result.valid) {
      clearSessionCookies(req, res);
      if (result.reason === 'expired') {
        return res.status(402).json({
          authenticated: false,
          error: 'ACCESS_EXPIRED',
          message: 'This access key has expired or was revoked. Contact admin for a renewal key.'
        });
      }
      return res.status(401).json({
        authenticated: false,
        error: 'AUTH_REQUIRED',
        message: 'Session expired or signed out. Please unlock the vault again.'
      });
    }

    req.sessionToken = token;
    req.session = result.session;
    req.auth = result.auth;
    return next();
  } catch (err) {
    console.error('[requireAccess] Session lookup error:', err.message);
    return res.status(500).json({
      authenticated: false,
      error: 'SESSION_VALIDATION_ERROR',
      message: 'Unable to verify session with database.'
    });
  }
}

module.exports = requireAccess;
module.exports.parseCookies = parseCookies;
module.exports.getSessionTokenFromRequest = getSessionTokenFromRequest;
module.exports.isSecureRequest = isSecureRequest;
module.exports.clearSessionCookies = clearSessionCookies;
