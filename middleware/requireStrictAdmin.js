const db = require('../services/db');

function requireStrictAdmin(req, res, next) {
  if (!req.session) {
    return res.status(401).json({
      success: false,
      error: 'AUTH_REQUIRED',
      message: 'Authentication required.'
    });
  }

  if (req.session.role !== 'admin' || !db.getFixedAdminConfig().email) {
    return res.status(403).json({
      success: false,
      error: 'ADMIN_REQUIRED',
      message: 'Administrator privileges required.'
    });
  }

  if (!db.isSessionAdminUnlocked(req.session)) {
    return res.status(403).json({
      success: false,
      error: 'ADMIN_KEY_REQUIRED',
      message: 'Admin Dashboard Key verification required.'
    });
  }

  return next();
}

module.exports = requireStrictAdmin;
