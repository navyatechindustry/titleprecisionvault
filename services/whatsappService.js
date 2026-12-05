const fs = require('fs');
const path = require('path');

const MAX_WHATSAPP_DOCUMENT_BYTES = 100 * 1024 * 1024;
const META_REQUEST_TIMEOUT_MS = 45000;

/**
 * Read current WhatsApp Cloud API configuration from process.env without mutating .env.
 */
function getWhatsAppEnvConfig() {
  const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const accessToken = String(process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const recipient = String(process.env.WHATSAPP_RECIPIENT || '917451812065').replace(/\D/g, '');
  const apiVersion = String(process.env.WHATSAPP_API_VERSION || 'v22.0').trim() || 'v22.0';
  const enabled = String(process.env.WHATSAPP_ENABLED || '').trim().toLowerCase() === 'true';
  const envAutoSend = String(process.env.WHATSAPP_AUTO_SEND || '').trim().toLowerCase() === 'true';

  return {
    phoneNumberId,
    accessToken,
    recipient,
    formattedRecipient: recipient ? `+${recipient}` : '',
    apiVersion,
    enabled,
    envAutoSend
  };
}

function isWhatsAppEnabled() {
  return getWhatsAppEnvConfig().enabled;
}

function isWhatsAppConfigured() {
  const cfg = getWhatsAppEnvConfig();
  return Boolean(cfg.enabled && cfg.phoneNumberId && cfg.accessToken && cfg.recipient);
}

function getFormattedRecipient() {
  return getWhatsAppEnvConfig().formattedRecipient;
}

/**
 * Return safe public WhatsApp config for API/UI consumption (never exposes access token).
 */
function getPublicWhatsAppConfig(autoSendEnabled) {
  const cfg = getWhatsAppEnvConfig();
  return {
    configured: Boolean(cfg.enabled && cfg.phoneNumberId && cfg.accessToken && cfg.recipient),
    enabled: cfg.enabled,
    autoSendEnabled: Boolean(autoSendEnabled),
    recipient: cfg.formattedRecipient || '+917451812065',
    apiVersion: cfg.apiVersion
  };
}

async function parseJsonResponseSafe(response) {
  const text = await response.text().catch(() => '');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { rawText: text.slice(0, 400) };
  }
}

/**
 * Map Meta Graph API errors into clear, actionable messages for known error codes.
 */
function mapMetaApiError(payload, httpStatus, recipientDisplay) {
  const errObj = payload?.error || {};
  const code = Number(errObj.code);
  const subcode = errObj.error_subcode ? Number(errObj.error_subcode) : null;
  const rawDetail =
    errObj.error_data?.details ||
    errObj.message ||
    payload?.rawText ||
    `HTTP ${httpStatus}`;
  const target = recipientDisplay || '+917451812065';

  let message;
  if (code === 190) {
    message =
      'WhatsApp token expired (Meta error 190) — generate a new token in Meta Developers and update .env.';
  } else if (code === 131030) {
    message = `Recipient ${target} is not added/verified in Meta's test recipient list (Meta error 131030).`;
  } else if (code === 131047) {
    message = `24-hour window closed (Meta error 131047) — send "hi" from ${target} to the WhatsApp test number to reopen it.`;
  } else {
    const codeLabel =
      Number.isFinite(code) && code > 0
        ? `Meta error ${code}${subcode ? `/${subcode}` : ''}`
        : `HTTP ${httpStatus}`;
    message = `WhatsApp Cloud API error (${codeLabel}): ${rawDetail}`;
  }

  const err = new Error(message);
  if (Number.isFinite(code) && code > 0) err.metaCode = code;
  if (subcode) err.metaSubcode = subcode;
  err.statusCode = 502;
  return err;
}

function buildMetaNetworkError(stage, cause) {
  const reason =
    cause?.name === 'TimeoutError'
      ? `request timed out after ${Math.round(META_REQUEST_TIMEOUT_MS / 1000)}s`
      : cause?.cause?.message || cause?.message || 'network failure';
  const err = new Error(`WhatsApp Cloud API ${stage} failed: ${reason}`);
  err.statusCode = 502;
  return err;
}

function resolveStatusEmoji(verificationStatus) {
  const normalized = String(verificationStatus || '').trim().toUpperCase();
  if (/MISMATCH|REVIEW[\s_]*NEEDED|WARN/.test(normalized)) {
    return '⚠️';
  }
  if (/VERIFIED|ALL[\s_]*MATCH|\bMATCH\b/.test(normalized)) {
    return '✅';
  }
  return 'ℹ️';
}

function buildWhatsappDocumentCaption({
  address,
  ownerName,
  folio,
  verificationStatus,
  pageCount
}) {
  const safeAddress = String(address || '').trim() || 'N/A';
  const safeOwner = String(ownerName || '').trim() || 'N/A';
  const safeFolio = (String(folio || '').trim() || 'N/A').replace(/`/g, '');
  const safeStatus = String(verificationStatus || '').trim() || 'N/A';
  const safePages =
    pageCount !== null && pageCount !== undefined && String(pageCount).trim() !== ''
      ? String(pageCount).trim()
      : 'N/A';
  const statusEmoji = resolveStatusEmoji(safeStatus);

  let caption = [
    '🏛️ *Title Precision Vault* _by Navya Tech Industry_',
    '━━━━━━━━━━━━━━━━━━━━',
    'Hello! Your complete property report package is ready for review. ✨',
    '',
    `📍 *Address:* ${safeAddress}`,
    `👤 *Owner:* ${safeOwner}`,
    `🪪 *Folio:* \`${safeFolio}\``,
    `${statusEmoji} *Status:* ${safeStatus}`,
    `📄 *Pages:* ${safePages}`,
    '',
    '_Prepared automatically via Title Precision Vault — ready to view or forward._'
  ].join('\n');

  if (caption.length > 1024) {
    caption = `${caption.slice(0, 1021)}...`;
  }

  return caption;
}

function requireConfiguredWhatsApp() {
  const cfg = getWhatsAppEnvConfig();

  if (!cfg.enabled) {
    const err = new Error('WhatsApp delivery is disabled (WHATSAPP_ENABLED is not true in .env).');
    err.statusCode = 400;
    throw err;
  }
  if (!cfg.phoneNumberId) {
    const err = new Error('Missing WHATSAPP_PHONE_NUMBER_ID in .env.');
    err.statusCode = 400;
    throw err;
  }
  if (!cfg.accessToken) {
    const err = new Error('Missing WHATSAPP_ACCESS_TOKEN in .env.');
    err.statusCode = 400;
    throw err;
  }
  if (!cfg.recipient) {
    const err = new Error('Missing WHATSAPP_RECIPIENT in .env.');
    err.statusCode = 400;
    throw err;
  }

  return cfg;
}

async function postMetaMessage(cfg, payload, stage = 'message delivery') {
  const baseUrl = `https://graph.facebook.com/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}`;
  let sendRes;
  try {
    sendRes = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(META_REQUEST_TIMEOUT_MS)
    });
  } catch (networkErr) {
    throw buildMetaNetworkError(stage, networkErr);
  }

  const sendData = await parseJsonResponseSafe(sendRes);
  const messageId = sendData?.messages?.[0]?.id || null;
  if (!sendRes.ok || !messageId) {
    throw mapMetaApiError(sendData, sendRes.status, cfg.formattedRecipient);
  }

  return { messageId, sendData };
}

/**
 * Diagnose a concise, plain-English possible reason from an automation error category, step, and message.
 */
function getPossibleReason({ errorCategory = '', failedStep = '', errorMessage = '' } = {}) {
  const category = String(errorCategory || '').trim().toUpperCase();
  const step = String(failedStep || '').trim();
  const combined = `${errorMessage || ''} ${step}`.trim();

  if (
    category === 'LEGAL_MISMATCH' ||
    category === 'LOT_MISMATCH' ||
    /no clerk official records matched|exact lot|lot\/unit|target parcel|lot.*mismatch/i.test(combined)
  ) {
    return "None of the Clerk Official Records cards matched the property's exact LOT/UNIT number.";
  }

  if (
    category === 'ADDRESS_NOT_FOUND' ||
    /no matching property records|no properties found|0 possible match/i.test(combined)
  ) {
    return 'Address could not be found on Miami-Dade Property Appraiser. Check spelling, street direction (NE/NW/SW/SE), or unit number.';
  }

  if (category === 'MULTIPLE_SUITES' || /multiple (?:results|suites|units)/i.test(combined)) {
    return 'Multiple units/suites matched this address on Property Appraiser and need a specific suite number.';
  }

  if (
    category === 'NO_QUALIFIED_SALE' ||
    category === 'NO_SALES_DATA' ||
    /sales which are qualified|no sales information|no recorded sales|or book-page link/i.test(combined)
  ) {
    return "Property Appraiser has no 'Sales which are qualified' row with a clickable OR Book-Page link.";
  }

  if (
    category === 'CLERK_RECORD_NOT_FOUND' ||
    /returned 0 records for or book-page|verified via both pa link and standard search/i.test(combined)
  ) {
    return 'Miami-Dade Clerk returned 0 records for this OR Book-Page (may be newly recorded/unindexed, redacted, or have a PA typo).';
  }

  if (
    category === 'CAPTCHA_OR_BLOCK' ||
    /captcha|verify you are human|bot detection|turnstile|http 403/i.test(combined)
  ) {
    return 'County portal triggered a CAPTCHA or bot-verification challenge.';
  }

  if (
    category === 'NETWORK_ERROR' ||
    /\b(?:http\s*)?50[023]\b|internal server error|service unavailable|bad gateway|err_connection|err_name_not_resolved|etimedout/i.test(
      combined
    )
  ) {
    return "Miami-Dade Clerk's imaging server returned a temporary server error or timed out while loading the deed.";
  }

  if (category === 'DOWNLOAD_FAILED' || /proxypdf|document image|downloadable pdf/i.test(combined)) {
    return 'The scanned deed PDF could not be captured from the Clerk document viewer.';
  }

  if (
    category === 'SELECTOR_TIMEOUT' ||
    /timeout \d+ms exceeded|timeouterror|waiting for (?:locator|selector)/i.test(combined)
  ) {
    return 'A county website page or button took too long to load, or the site layout changed.';
  }

  const stepLabel = step || 'automation';
  return `Unexpected browser or runtime error during \`${stepLabel}\`. Open the Error Monitor to inspect the failure screenshot.`;
}

function truncateErrorMessage(msg, maxLen = 300) {
  const cleaned = String(msg || 'Unknown automation error.').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function buildErrorAlertMessageBody({
  address,
  ownerName,
  folio,
  failedStep,
  errorCategory,
  errorMessage,
  cleanedUpOnFailure
}) {
  const safeAddress = String(address || '').trim() || 'N/A';
  const safeOwner = String(ownerName || '').trim() || 'Not fetched yet';
  const safeFolio = (String(folio || '').trim() || 'Not fetched yet').replace(/`/g, '');
  const trimmedError = truncateErrorMessage(errorMessage, 300);
  const possibleReason = getPossibleReason({ errorCategory, failedStep, errorMessage });
  const cleanupLine = cleanedUpOnFailure
    ? '🧹 _Auto-cleanup: all partial files from this failed run were deleted._'
    : 'ℹ️ _Cleanup check: staging and existing output paths were verified._';

  return [
    '*⚠️ System Found Errors — Title Precision Vault*',
    '━━━━━━━━━━━━━━━━━━━━',
    `📍 *Address:* ${safeAddress}`,
    `👤 *Owner:* ${safeOwner}`,
    `🪪 *Folio:* \`${safeFolio}\``,
    `❌ *Error that occurred:* ${trimmedError}`,
    `💡 *Possible reason:* ${possibleReason}`,
    '',
    cleanupLine
  ].join('\n');
}

function buildSecurityAlertMessageBody({ ip, email, timestamp } = {}) {
  const safeIp = String(ip || '').trim() || 'Unknown IP';
  const safeEmail = String(email || '').trim() || 'Unknown account';
  const safeTime = String(timestamp || new Date().toISOString()).trim();

  return [
    '🚨 *Security Alert — Title Precision Vault*',
    'Failed Admin Key attempts detected.',
    `IP: ${safeIp}`,
    `Account: ${safeEmail}`,
    `Time: ${safeTime}`
  ].join('\n');
}

/**
 * Send a WhatsApp security intrusion alert after repeated failed Admin Key attempts.
 */
async function sendSecurityAlertToWhatsApp({ ip, email, timestamp } = {}) {
  const cfg = requireConfiguredWhatsApp();
  const messageBody = buildSecurityAlertMessageBody({ ip, email, timestamp });

  const { messageId } = await postMetaMessage(
    cfg,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cfg.recipient,
      type: 'text',
      text: {
        preview_url: false,
        body: messageBody
      }
    },
    'security alert delivery'
  );

  return {
    success: true,
    messageId,
    sentAt: new Date().toISOString(),
    recipient: cfg.formattedRecipient
  };
}

function buildAccessKeyMessageBody({ keyCode, durationDays, clientNote } = {}) {
  const safeKey = String(keyCode || '').trim() || 'N/A';
  const parsedDays = Math.round(Number(durationDays));
  const safeDays = Number.isFinite(parsedDays) && parsedDays > 0 ? parsedDays : 30;
  const safeClient = String(clientNote || '').trim() || 'Standard Client';

  return [
    '🔑 Access Key Generated — Title Precision Vault',
    '━━━━━━━━━━━━━━━━━━━━',
    'A new access key has been generated for Title Precision Vault by Navya Tech Industry.',
    '',
    `🎟️ New Key: ${safeKey}`,
    `⏳ Validity: ${safeDays} Days (starts on first login)`,
    `🏷️ Client: ${safeClient}`,
    '',
    'Enter this key on the Title Precision Vault login screen to unlock access.'
  ].join('\n');
}

/**
 * Send a newly generated or existing Access Key via Meta WhatsApp Cloud API (non-throwing).
 */
async function sendAccessKeyToWhatsApp({
  keyCode,
  durationDays,
  clientNote = '',
  recipientPhone = ''
} = {}) {
  const rawOverride = String(recipientPhone || '').trim();
  const overrideDigits = rawOverride.replace(/\D/g, '');
  let targetRecipient = null;

  try {
    if (rawOverride && (overrideDigits.length < 8 || overrideDigits.length > 15)) {
      const err = new Error(
        'Invalid recipient WhatsApp number. Enter country code + digits (e.g., 917451812065).'
      );
      err.statusCode = 400;
      throw err;
    }

    const baseCfg = requireConfiguredWhatsApp();
    targetRecipient = overrideDigits || baseCfg.recipient;
    const formattedRecipient = `+${targetRecipient}`;
    const targetCfg = {
      ...baseCfg,
      recipient: targetRecipient,
      formattedRecipient
    };

    const messageBody = buildAccessKeyMessageBody({
      keyCode,
      durationDays,
      clientNote
    });

    const { messageId } = await postMetaMessage(
      targetCfg,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: targetCfg.recipient,
        type: 'text',
        text: {
          preview_url: false,
          body: messageBody
        }
      },
      'access key delivery'
    );

    return {
      success: true,
      messageId,
      recipient: formattedRecipient
    };
  } catch (err) {
    return {
      success: false,
      recipient: targetRecipient
        ? `+${targetRecipient}`
        : rawOverride || getFormattedRecipient() || null,
      error: err.message || 'Failed to send access key on WhatsApp.',
      statusCode: Number(err.statusCode) || 502
    };
  }
}

/**
 * Send a formatted admin failure alert text message via Meta's official WhatsApp Cloud API.
 */
async function sendErrorAlertToWhatsApp({
  address,
  ownerName,
  folio,
  failedStep,
  errorCategory,
  errorMessage,
  cleanedUpOnFailure
}) {
  const cfg = requireConfiguredWhatsApp();
  const messageBody = buildErrorAlertMessageBody({
    address,
    ownerName,
    folio,
    failedStep,
    errorCategory,
    errorMessage,
    cleanedUpOnFailure
  });

  const { messageId } = await postMetaMessage(
    cfg,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cfg.recipient,
      type: 'text',
      text: {
        preview_url: false,
        body: messageBody
      }
    },
    'error alert delivery'
  );

  return {
    success: true,
    messageId,
    sentAt: new Date().toISOString(),
    recipient: cfg.formattedRecipient
  };
}

/**
 * Upload a Master Merged PDF to Meta's WhatsApp Media API and deliver it as a document message.
 */
async function sendMergedPdfToWhatsApp({
  pdfPath,
  filename,
  address,
  ownerName,
  folio,
  verificationStatus,
  pageCount
}) {
  const cfg = requireConfiguredWhatsApp();

  if (!pdfPath || !fs.existsSync(pdfPath) || !fs.statSync(pdfPath).isFile()) {
    const err = new Error('Master Merged PDF file does not exist on disk.');
    err.statusCode = 404;
    throw err;
  }

  const stat = fs.statSync(pdfPath);
  if (stat.size <= 0) {
    const err = new Error('Master Merged PDF file is empty (0 bytes).');
    err.statusCode = 400;
    throw err;
  }
  if (stat.size > MAX_WHATSAPP_DOCUMENT_BYTES) {
    const err = new Error('Master Merged PDF exceeds WhatsApp Cloud API 100 MB document limit.');
    err.statusCode = 400;
    throw err;
  }

  const safeFilename = path.basename(filename || pdfPath);
  const buffer = await fs.promises.readFile(pdfPath);
  const baseUrl = `https://graph.facebook.com/${encodeURIComponent(cfg.apiVersion)}/${encodeURIComponent(cfg.phoneNumberId)}`;

  // 1. Upload PDF to Meta Media API
  const formData = new FormData();
  formData.append('messaging_product', 'whatsapp');
  formData.append('type', 'application/pdf');
  formData.append('file', new Blob([buffer], { type: 'application/pdf' }), safeFilename);

  let uploadRes;
  try {
    uploadRes = await fetch(`${baseUrl}/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`
      },
      body: formData,
      signal: AbortSignal.timeout(META_REQUEST_TIMEOUT_MS)
    });
  } catch (networkErr) {
    throw buildMetaNetworkError('media upload', networkErr);
  }

  const uploadData = await parseJsonResponseSafe(uploadRes);
  if (!uploadRes.ok || !uploadData?.id) {
    throw mapMetaApiError(uploadData, uploadRes.status, cfg.formattedRecipient);
  }

  const mediaId = String(uploadData.id);

  // 2. Send PDF Document to recipient
  const caption = buildWhatsappDocumentCaption({
    address,
    ownerName,
    folio,
    verificationStatus,
    pageCount
  });

  const { messageId } = await postMetaMessage(
    cfg,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cfg.recipient,
      type: 'document',
      document: {
        id: mediaId,
        filename: safeFilename,
        caption
      }
    },
    'message delivery'
  );

  return {
    success: true,
    messageId,
    mediaId,
    recipient: cfg.formattedRecipient,
    filename: safeFilename
  };
}

module.exports = {
  getWhatsAppEnvConfig,
  isWhatsAppEnabled,
  isWhatsAppConfigured,
  getFormattedRecipient,
  getPublicWhatsAppConfig,
  resolveStatusEmoji,
  buildWhatsappDocumentCaption,
  getPossibleReason,
  buildErrorAlertMessageBody,
  buildSecurityAlertMessageBody,
  buildAccessKeyMessageBody,
  sendErrorAlertToWhatsApp,
  sendSecurityAlertToWhatsApp,
  sendAccessKeyToWhatsApp,
  sendMergedPdfToWhatsApp
};
