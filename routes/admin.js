const express = require('express');
const db = require('../services/db');
const requireAccess = require('../middleware/requireAccess');
const requireStrictAdmin = require('../middleware/requireStrictAdmin');
const rateLimiter = require('../services/rateLimiter');
const whatsappService = require('../services/whatsappService');

const router = express.Router();

// Admin 2nd-Step Gate: verify ADMIN_DASHBOARD_KEY to unlock session for 30 minutes
router.post('/unlock', requireAccess, async (req, res) => {
  const adminCfg = db.getFixedAdminConfig();
  if (req.session.role !== 'admin' || !adminCfg.email) {
    return res.status(403).json({
      success: false,
      error: 'ADMIN_REQUIRED',
      message: 'Administrator privileges required.'
    });
  }

  const clientIp = rateLimiter.extractClientIp(req);
  const limit = rateLimiter.checkLimit('admin_unlock', clientIp);
  if (limit.blocked) {
    res.setHeader('Retry-After', String(Math.ceil(limit.retryAfterMs / 1000)));
    return res.status(429).json({
      success: false,
      error: 'TOO_MANY_ATTEMPTS',
      message: 'Too many failed attempts. Try again in 15 minutes.'
    });
  }

  if (!adminCfg.dashboardKey) {
    return res.status(503).json({
      success: false,
      error: 'ADMIN_KEY_NOT_CONFIGURED',
      message: 'Admin Dashboard Key is not configured on the server.'
    });
  }

  const providedKey = String(req.body?.adminKey ?? '');
  if (!db.verifyTimingSafeSecret(providedKey, adminCfg.dashboardKey)) {
    const failureState = rateLimiter.recordFailure('admin_unlock', clientIp, {
      alertThreshold: 3
    });

    if (failureState.shouldSendAlert) {
      const alertPayload = {
        ip: clientIp,
        email: adminCfg.email,
        timestamp: new Date().toISOString()
      };
      req.app.locals.onSecurityAlert?.({ ...alertPayload, attempts: failureState.count });
      if (whatsappService.isWhatsAppConfigured()) {
        whatsappService.sendSecurityAlertToWhatsApp(alertPayload).catch((err) => {
          console.error('[security-alert] WhatsApp notification failed:', err.message);
        });
      }
    }

    return res.status(403).json({
      success: false,
      error: 'INVALID_ADMIN_KEY',
      message: 'Invalid Admin Dashboard Key.'
    });
  }

  try {
    rateLimiter.resetLimit('admin_unlock', clientIp);
    const expiresAt = await db.setSessionAdminUnlocked(req.sessionToken);

    return res.json({
      success: true,
      unlocked: true,
      expiresAt
    });
  } catch (err) {
    console.error('[POST /api/admin/unlock]', err);
    return res.status(500).json({
      success: false,
      error: 'ADMIN_UNLOCK_FAILED',
      message: 'Failed to persist admin unlock state.'
    });
  }
});

// Admin Lock Endpoint: immediately clears 2nd-step unlock on the current session
router.post('/lock', requireAccess, requireStrictAdmin, async (req, res) => {
  try {
    await db.clearSessionAdminUnlocked(req.sessionToken);
    return res.json({
      success: true,
      locked: true
    });
  } catch (err) {
    console.error('[POST /api/admin/lock]', err);
    return res.status(500).json({
      success: false,
      error: 'ADMIN_LOCK_FAILED',
      message: 'Failed to lock admin session.'
    });
  }
});

// Admin Endpoint: generate an access key for flexible durations (7/30/60/90/custom days)
router.post('/keys/generate', requireAccess, requireStrictAdmin, async (req, res) => {
  const durationDays = req.body?.durationDays ?? 30;
  const clientNote = req.body?.clientNote ?? '';
  const recipientPhone = typeof req.body?.recipientPhone === 'string' ? req.body.recipientPhone.trim() : '';
  const sendWhatsApp = req.body?.sendWhatsApp !== false;

  let created;
  try {
    created = await db.generateAccessKey({
      durationDays,
      clientNote
    });
  } catch (err) {
    console.error('[POST /api/admin/keys/generate]', err);
    return res.status(500).json({
      success: false,
      error: 'KEY_GENERATE_FAILED',
      message: err.message || 'Failed to generate access key.'
    });
  }

  let whatsappNotification = {
    sent: false,
    recipient: recipientPhone || whatsappService.getFormattedRecipient() || null,
    error: null
  };

  if (sendWhatsApp && whatsappService.isWhatsAppEnabled()) {
    try {
      const waResult = await whatsappService.sendAccessKeyToWhatsApp({
        keyCode: created.key_code,
        durationDays: created.duration_days,
        clientNote: created.client_note || '',
        recipientPhone
      });
      whatsappNotification = {
        sent: Boolean(waResult?.success),
        recipient: waResult?.recipient || whatsappNotification.recipient,
        error: waResult?.success ? null : waResult?.error || 'WhatsApp delivery failed.'
      };
    } catch (waErr) {
      whatsappNotification = {
        sent: false,
        recipient: whatsappNotification.recipient,
        error: waErr?.message || 'WhatsApp delivery failed.'
      };
    }
  } else if (sendWhatsApp && !whatsappService.isWhatsAppEnabled()) {
    whatsappNotification.error = 'WhatsApp delivery is disabled (WHATSAPP_ENABLED is not true in .env).';
  }

  return res.status(201).json({
    success: true,
    key: {
      id: created.id,
      keyCode: created.key_code,
      durationDays: Number(created.duration_days),
      status: created.status,
      clientNote: created.client_note || '',
      createdAt: created.created_at
    },
    whatsappNotification
  });
});

// Admin Endpoint: manually send or resend an active/unused Access Key over WhatsApp
router.post('/keys/:id/whatsapp', requireAccess, requireStrictAdmin, async (req, res) => {
  const rawId = String(req.params?.id || '').trim();
  if (!rawId) {
    return res.status(400).json({ success: false, error: 'INVALID_KEY_ID', message: 'Key ID is required.' });
  }

  let keyRow;
  try {
    keyRow = await db.getAccessKeyById(rawId);
  } catch (err) {
    console.error('[POST /api/admin/keys/:id/whatsapp]', err);
    return res.status(500).json({ success: false, error: 'KEY_LOOKUP_FAILED', message: 'Failed to look up access key.' });
  }

  if (!keyRow) {
    return res.status(404).json({ success: false, error: 'KEY_NOT_FOUND', message: 'Access key not found.' });
  }

  if (keyRow.status === 'REVOKED' || keyRow.status === 'EXPIRED') {
    return res.status(409).json({
      success: false,
      error: 'KEY_INACTIVE',
      message: `Cannot send WhatsApp message for ${keyRow.status.toLowerCase()} key.`
    });
  }

  const recipientPhone = typeof req.body?.recipientPhone === 'string' ? req.body.recipientPhone.trim() : '';
  const waResult = await whatsappService.sendAccessKeyToWhatsApp({
    keyCode: keyRow.key_code,
    durationDays: keyRow.duration_days,
    clientNote: keyRow.client_note || '',
    recipientPhone
  });

  if (!waResult.success) {
    const statusCode = Number(waResult.statusCode) || 502;
    return res.status(statusCode).json({
      success: false,
      keyId: keyRow.id,
      recipient: waResult.recipient || null,
      error: waResult.error || 'Failed to send access key on WhatsApp.'
    });
  }

  return res.json({
    success: true,
    keyId: keyRow.id,
    messageId: waResult.messageId,
    recipient: waResult.recipient
  });
});

// Admin Endpoint: list all access keys with status, duration, and active device count
router.get('/keys', requireAccess, requireStrictAdmin, async (_req, res) => {
  try {
    const listing = await db.listAllAccessKeys();
    return res.json({
      success: true,
      ...listing
    });
  } catch (err) {
    console.error('[GET /api/admin/keys]', err);
    return res.status(500).json({
      success: false,
      error: 'KEYS_LIST_FAILED',
      message: 'Failed to load access keys.'
    });
  }
});

// Admin Endpoint: revoke key and immediately delete ALL active sessions bound to that key
router.post('/keys/:id/revoke', requireAccess, requireStrictAdmin, async (req, res) => {
  const rawId = String(req.params?.id || '').trim();
  if (!rawId) {
    return res.status(400).json({ success: false, error: 'INVALID_KEY_ID', message: 'Key ID is required.' });
  }

  try {
    const result = await db.revokeAccessKey(rawId);
    if (!result) {
      return res.status(404).json({ success: false, error: 'KEY_NOT_FOUND', message: 'Access key not found.' });
    }

    req.app.locals.onAccessKeyRevoked?.(rawId);

    return res.json({
      success: true,
      revokedKeyId: result.key.id,
      deletedSessions: result.deletedSessions,
      ...(await db.listAllAccessKeys())
    });
  } catch (err) {
    console.error('[POST /api/admin/keys/:id/revoke]', err);
    return res.status(500).json({
      success: false,
      error: 'KEY_REVOKE_FAILED',
      message: 'Failed to revoke access key.'
    });
  }
});

module.exports = router;
