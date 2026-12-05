const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const db = require('./db');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const ERRORS_FILE = path.join(DATA_DIR, 'errors.json');
const SCREENSHOTS_DIR = path.join(DATA_DIR, 'error_screenshots');

let writeChain = Promise.resolve();
let state = { version: 1, errors: [] };

const ERROR_CATEGORIES = [
  'ADDRESS_NOT_FOUND',
  'CLERK_RECORD_NOT_FOUND',
  'MULTIPLE_SUITES',
  'NO_SALES_DATA',
  'SELECTOR_TIMEOUT',
  'CAPTCHA_OR_BLOCK',
  'DOWNLOAD_FAILED',
  'NETWORK_ERROR',
  'UNKNOWN'
];

const FAILED_STEPS = [
  'PA Profile Load',
  'Detailed Report PDF',
  'Legal Description Extraction',
  'Sales Table / Latest OR Link',
  'Clerk Search Results',
  'CFN Card Open',
  'Document Image Download',
  'PDF Merge'
];

function createDefaultWhatsappAlert() {
  return {
    status: 'NOT_SENT',
    sentAt: null,
    messageId: null,
    recipient: null,
    lastError: null
  };
}

function normalizeWhatsappAlert(raw) {
  const base = createDefaultWhatsappAlert();
  if (!raw || typeof raw !== 'object') return base;
  const allowed = new Set(['SENT', 'FAILED', 'NOT_SENT']);
  const status = allowed.has(raw.status) ? raw.status : raw.sentAt ? 'SENT' : 'NOT_SENT';
  return {
    status,
    sentAt: raw.sentAt || null,
    messageId: raw.messageId || null,
    recipient: raw.recipient || null,
    lastError: raw.lastError || null
  };
}

/**
 * Initialize errors from Turso/libSQL (seeding from /data/errors.json once if empty) and /data/error_screenshots/.
 */
async function initErrorStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

  let localErrors = [];
  if (fs.existsSync(ERRORS_FILE)) {
    try {
      const raw = fs.readFileSync(ERRORS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.errors)) {
        localErrors = parsed.errors.map((err) => ({
          ...err,
          whatsappAlert: normalizeWhatsappAlert(err.whatsappAlert)
        }));
      }
    } catch (err) {
      const backupPath = `${ERRORS_FILE}.corrupt.${Date.now()}`;
      try {
        fs.copyFileSync(ERRORS_FILE, backupPath);
      } catch {
        // Ignore backup write failures.
      }
      console.error('[errorStore] Failed to parse errors.json:', err.message);
    }
  }

  let dbErrors = [];
  try {
    dbErrors = await db.listErrorPayloads();
  } catch (err) {
    console.error('[errorStore] Failed to load errors from database; falling back to local snapshot:', err.message);
    dbErrors = [];
  }

  if (dbErrors.length > 0) {
    state = {
      version: 1,
      errors: dbErrors.map((err) => ({
        ...err,
        whatsappAlert: normalizeWhatsappAlert(err.whatsappAlert)
      }))
    };
    writeAtomicSync(state);
  } else if (localErrors.length > 0) {
    state = { version: 1, errors: localErrors };
    writeAtomicSync(state);
    try {
      await db.upsertErrorsBatch(state.errors);
    } catch (err) {
      console.error('[errorStore] Failed initial local-to-cloud error import:', err.message);
    }
  } else {
    state = { version: 1, errors: [] };
    writeAtomicSync(state);
  }
}

function writeAtomicSync(nextState) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = `${ERRORS_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tmpFile, ERRORS_FILE);
}

function persistAsync(dbSyncFn = null) {
  const snapshot = JSON.parse(JSON.stringify(state));
  writeChain = writeChain
    .then(async () => {
      writeAtomicSync(snapshot);
      if (typeof dbSyncFn === 'function') {
        await dbSyncFn();
      }
    })
    .catch((err) => {
      console.error('[errorStore] Persistence sync failed:', err);
    });
  return writeChain;
}

/**
 * Auto-classify a failure message and step into a standardized error category.
 */
function classifyErrorCategory(message, failedStep = '') {
  const text = `${message || ''} ${failedStep || ''}`;

  if (/captcha|verification challenge|verify you are human|bot detection|unusual traffic|access denied|turnstile|HTTP 403/i.test(text)) {
    return 'CAPTCHA_OR_BLOCK';
  }
  if (/returned 0 records for OR Book-Page|verified via both PA link and Standard Search|clerk_record_not_found/i.test(text)) {
    return 'CLERK_RECORD_NOT_FOUND';
  }
  if (/no matching property records|no matching records|0 possible match|no records found|0 results returned|no official records were returned|no clerk official records matched/i.test(text)) {
    return 'ADDRESS_NOT_FOUND';
  }
  if (/multiple results|suite/i.test(text)) {
    return 'MULTIPLE_SUITES';
  }
  if (/no sales information|no recorded sales|or book-page link/i.test(text)) {
    return 'NO_SALES_DATA';
  }
  if (/ERR_NAME_NOT_RESOLVED|ERR_CONNECTION|ERR_INTERNET_DISCONNECTED|ENOTFOUND|ECONNREFUSED|ECONNRESET|net::ERR_|HTTP 5\d{2}|500 internal server error|503 service unavailable|session timed out|session has expired/i.test(text)) {
    return 'NETWORK_ERROR';
  }
  if (/document image|proxypdf|downloadable pdf|download/i.test(text)) {
    return 'DOWNLOAD_FAILED';
  }
  if (/Timeout \d+ms exceeded|TimeoutError|waiting for (?:locator|selector|function|event)/i.test(text)) {
    return 'SELECTOR_TIMEOUT';
  }
  return 'UNKNOWN';
}

/**
 * Write a plain-text ERROR_LOG.txt file inside the address Downloads folder.
 */
function writeErrorLogTxt({
  addressDir,
  address,
  jobId,
  failedStep,
  errorCategory,
  failedUrl,
  message,
  stack,
  partialData,
  screenshotPath,
  timestamp
}) {
  if (!addressDir) return null;
  fs.mkdirSync(addressDir, { recursive: true });
  const logPath = path.join(addressDir, 'ERROR_LOG.txt');

  const lines = [
    '============================================================',
    'MIAMI-DADE PROPERTY RESEARCH — ERROR DIAGNOSTIC LOG',
    '============================================================',
    `Timestamp:       ${timestamp || new Date().toISOString()}`,
    `Job ID:          ${jobId || 'N/A'}`,
    `Address:         ${address || 'N/A'}`,
    `Failed Step:     ${failedStep || 'Unknown'}`,
    `Error Category:  ${errorCategory || classifyErrorCategory(message, failedStep)}`,
    `Failed URL:      ${failedUrl || 'N/A'}`,
    `Screenshot:      ${screenshotPath || 'Not captured'}`,
    '',
    '--- Error Message ---',
    message || 'Unknown error',
    '',
    '--- Partial Data Scraped Before Failure ---',
    partialData ? JSON.stringify(partialData, null, 2) : '{}',
    '',
    '--- Full Stack Trace ---',
    stack || '(no stack trace)',
    ''
  ];

  fs.writeFileSync(logPath, lines.join('\n'), 'utf8');
  return logPath;
}

/**
 * Persist a new error diagnostic entry in /data/errors.json.
 */
async function addError({
  jobId = null,
  address,
  sanitizedAddress,
  failedStep = 'Unknown',
  errorCategory = null,
  message,
  stack = '',
  failedUrl = '',
  screenshotFile = null,
  partialData = {},
  cleanedUpOnFailure = true,
  timestamp = new Date().toISOString()
}) {
  const resolvedCategory =
    errorCategory && ERROR_CATEGORIES.includes(errorCategory)
      ? errorCategory
      : classifyErrorCategory(message, failedStep);

  const entry = {
    id: `err-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    jobId,
    address: String(address || '').trim(),
    sanitizedAddress: String(sanitizedAddress || address || '').trim(),
    timestamp,
    failedStep: String(failedStep || 'Unknown'),
    errorCategory: resolvedCategory,
    message: String(message || 'Unknown automation failure.'),
    stack: String(stack || ''),
    failedUrl: String(failedUrl || ''),
    screenshotFile: screenshotFile ? path.basename(screenshotFile) : null,
    partialData: partialData && typeof partialData === 'object' ? partialData : {},
    cleanedUpOnFailure: Boolean(cleanedUpOnFailure),
    resolved: false,
    resolvedAt: null,
    whatsappAlert: createDefaultWhatsappAlert()
  };

  state.errors.unshift(entry);
  const entryCopy = clone(entry);
  await persistAsync(() => db.upsertErrorRecord(entryCopy));
  return clone(entry);
}

/**
 * Compute summary metrics across stored error logs.
 */
function buildSummary(allSorted) {
  const unresolved = allSorted.filter((e) => !e.resolved);
  const uniqueAddresses = new Set(
    allSorted.map((e) => String(e.sanitizedAddress || e.address || '').toUpperCase()).filter(Boolean)
  );
  const uniqueUnresolvedAddresses = new Set(
    unresolved.map((e) => String(e.sanitizedAddress || e.address || '').toUpperCase()).filter(Boolean)
  );

  const stepCounts = new Map();
  const sourceForMode = unresolved.length > 0 ? unresolved : allSorted;
  for (const e of sourceForMode) {
    const step = e.failedStep || 'Unknown';
    stepCounts.set(step, (stepCounts.get(step) || 0) + 1);
  }

  let mostCommonFailureStep = '—';
  let bestCount = 0;
  for (const [step, count] of stepCounts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      mostCommonFailureStep = step;
    }
  }

  return {
    totalErrors: allSorted.length,
    totalUnresolved: unresolved.length,
    totalResolved: allSorted.length - unresolved.length,
    uniqueFailedAddresses: uniqueAddresses.size,
    uniqueUnresolvedAddresses: uniqueUnresolvedAddresses.size,
    mostCommonFailureStep
  };
}

/**
 * Return filtered errors (newest first) plus summary metrics.
 */
function listErrors({
  address = '',
  category = '',
  step = '',
  resolved = ''
} = {}) {
  const sorted = [...state.errors].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  const summary = buildSummary(sorted);

  const addrQuery = String(address || '').trim().toLowerCase();
  const catFilter = String(category || '').trim().toUpperCase();
  const stepFilter = String(step || '').trim().toLowerCase();
  const resolvedParam = String(resolved || '').trim().toLowerCase();

  const filtered = sorted.filter((err) => {
    if (resolvedParam === 'false' && err.resolved) return false;
    if (resolvedParam === 'true' && !err.resolved) return false;
    if (catFilter && catFilter !== 'ALL' && err.errorCategory !== catFilter) return false;
    if (stepFilter && stepFilter !== 'all' && String(err.failedStep || '').toLowerCase() !== stepFilter) {
      return false;
    }
    if (addrQuery) {
      const hay = `${err.address} ${err.sanitizedAddress} ${err.message} ${err.failedStep}`.toLowerCase();
      if (!hay.includes(addrQuery)) return false;
    }
    return true;
  });

  return { errors: clone(filtered), summary };
}

/**
 * Group filtered error logs by address (newest failure group first).
 */
function getGroupedErrors(filters = {}) {
  const { errors, summary } = listErrors(filters);
  const groupMap = new Map();

  for (const err of errors) {
    const key = String(err.sanitizedAddress || err.address || 'UNKNOWN').toUpperCase();
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        address: err.address,
        sanitizedAddress: err.sanitizedAddress,
        totalFailures: 0,
        unresolvedCount: 0,
        latestTimestamp: err.timestamp,
        latestFailedStep: err.failedStep,
        latestCategory: err.errorCategory,
        errors: []
      });
    }
    const group = groupMap.get(key);
    group.totalFailures += 1;
    if (!err.resolved) group.unresolvedCount += 1;
    group.errors.push(err);
  }

  const groups = Array.from(groupMap.values()).sort(
    (a, b) => new Date(b.latestTimestamp) - new Date(a.latestTimestamp)
  );

  return { groups, summary };
}

/**
 * Retrieve a single error log entry by ID.
 */
function getError(id) {
  const target = state.errors.find((e) => e.id === id);
  return target ? clone(target) : null;
}

/**
 * Record a successful WhatsApp admin alert delivery on an error log entry.
 */
async function recordErrorWhatsappSuccess(id, { messageId = null, sentAt = null, recipient = null } = {}) {
  const target = state.errors.find((e) => e.id === id);
  if (!target) return null;

  const current = normalizeWhatsappAlert(target.whatsappAlert);
  target.whatsappAlert = {
    status: 'SENT',
    sentAt: sentAt || new Date().toISOString(),
    messageId: messageId || current.messageId || null,
    recipient: recipient || current.recipient || null,
    lastError: null
  };

  const targetCopy = clone(target);
  await persistAsync(() => db.upsertErrorRecord(targetCopy));
  return clone(target);
}

/**
 * Record a failed WhatsApp admin alert attempt on an error log entry.
 */
async function recordErrorWhatsappFailure(id, errorMessage, recipient = null) {
  const target = state.errors.find((e) => e.id === id);
  if (!target) return null;

  const current = normalizeWhatsappAlert(target.whatsappAlert);
  target.whatsappAlert = {
    status: 'FAILED',
    sentAt: current.sentAt || null,
    messageId: current.messageId || null,
    recipient: recipient || current.recipient || null,
    lastError: String(errorMessage || 'WhatsApp alert delivery failed.')
  };

  const failTargetCopy = clone(target);
  await persistAsync(() => db.upsertErrorRecord(failTargetCopy));
  return clone(target);
}

/**
 * Toggle or explicitly set resolved status on a single error record.
 */
async function setErrorResolved(id, explicitResolved) {
  const target = state.errors.find((e) => e.id === id);
  if (!target) return null;

  target.resolved = typeof explicitResolved === 'boolean' ? explicitResolved : !target.resolved;
  target.resolvedAt = target.resolved ? new Date().toISOString() : null;
  const resolvedCopy = clone(target);
  await persistAsync(() => db.upsertErrorRecord(resolvedCopy));
  return clone(target);
}

/**
 * Auto-mark older unresolved errors for an address as resolved when a rerun succeeds.
 */
async function resolveErrorsByAddress(sanitizedAddress) {
  const key = String(sanitizedAddress || '').trim().toUpperCase();
  if (!key) return 0;

  const now = new Date().toISOString();
  let count = 0;
  const updatedEntries = [];

  for (const err of state.errors) {
    if (!err.resolved && String(err.sanitizedAddress || err.address || '').toUpperCase() === key) {
      err.resolved = true;
      err.resolvedAt = now;
      count += 1;
      updatedEntries.push(clone(err));
    }
  }

  if (count > 0) {
    await persistAsync(() => db.upsertErrorsBatch(updatedEntries));
  }
  return count;
}

/**
 * Unlink a screenshot file safely inside SCREENSHOTS_DIR.
 */
function removeScreenshotSafe(screenshotFile) {
  if (!screenshotFile) return;
  const baseName = path.basename(String(screenshotFile));
  const fullPath = path.resolve(SCREENSHOTS_DIR, baseName);
  const rel = path.relative(SCREENSHOTS_DIR, fullPath);
  if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }
}

/**
 * Delete a single error entry and its screenshot.
 */
async function deleteError(id) {
  const idx = state.errors.findIndex((e) => e.id === id);
  if (idx === -1) return null;

  const [removed] = state.errors.splice(idx, 1);
  await persistAsync(() => db.deleteErrorRecord(removed.id));
  removeScreenshotSafe(removed.screenshotFile);
  return clone(removed);
}

/**
 * Delete all resolved error entries and unlink unreferenced screenshots.
 */
async function deleteResolvedErrors() {
  const toRemove = state.errors.filter((e) => e.resolved);
  if (toRemove.length === 0) return 0;

  state.errors = state.errors.filter((e) => !e.resolved);
  await persistAsync(() => db.deleteResolvedErrorRecords());

  for (const item of toRemove) {
    if (!item.screenshotFile) continue;
    const stillReferenced = state.errors.some((e) => e.screenshotFile === item.screenshotFile);
    if (!stillReferenced) {
      removeScreenshotSafe(item.screenshotFile);
    }
  }
  return toRemove.length;
}

/**
 * Check whether a screenshot file belongs to a logged error entry.
 */
function hasScreenshotFile(baseFilename) {
  if (!baseFilename) return false;
  return state.errors.some((err) => err.screenshotFile === baseFilename);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

module.exports = {
  initErrorStore,
  classifyErrorCategory,
  writeErrorLogTxt,
  addError,
  getError,
  hasScreenshotFile,
  listErrors,
  getGroupedErrors,
  recordErrorWhatsappSuccess,
  recordErrorWhatsappFailure,
  setErrorResolved,
  resolveErrorsByAddress,
  deleteError,
  deleteResolvedErrors,
  SCREENSHOTS_DIR,
  ERRORS_FILE,
  ERROR_CATEGORIES,
  FAILED_STEPS
};
