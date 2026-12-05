const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 5;

/**
 * Resolve client IP from the direct network socket (stripped of IPv4-mapped IPv6 prefix)
 * so spoofed X-Forwarded-For headers cannot bypass brute-force limits.
 */
function extractClientIp(req) {
  const raw = String(req?.socket?.remoteAddress || req?.ip || 'unknown').trim();
  if (!raw) return 'unknown';
  return raw.replace(/^::ffff:/i, '');
}

function createRateLimiter({
  windowMs = DEFAULT_WINDOW_MS,
  maxFailures = DEFAULT_MAX_FAILURES
} = {}) {
  const buckets = new Map();

  function getBucketKey(scope, key) {
    return `${String(scope || 'default')}:${String(key || 'unknown')}`;
  }

  function pruneEntry(bucketKey, nowMs) {
    const entry = buckets.get(bucketKey);
    if (!entry) return null;

    const cutoff = nowMs - windowMs;
    entry.timestamps = entry.timestamps.filter((ts) => ts > cutoff);

    if (entry.timestamps.length === 0) {
      buckets.delete(bucketKey);
      return null;
    }

    return entry;
  }

  function checkLimit(scope, key, nowMs = Date.now()) {
    const bucketKey = getBucketKey(scope, key);
    const entry = pruneEntry(bucketKey, nowMs);
    if (!entry || entry.timestamps.length < maxFailures) {
      return {
        blocked: false,
        count: entry ? entry.timestamps.length : 0,
        retryAfterMs: 0
      };
    }

    const oldest = entry.timestamps[0];
    const retryAfterMs = Math.max(1000, oldest + windowMs - nowMs);
    return {
      blocked: true,
      count: entry.timestamps.length,
      retryAfterMs
    };
  }

  function recordFailure(scope, key, { alertThreshold = null, nowMs = Date.now() } = {}) {
    const bucketKey = getBucketKey(scope, key);
    let entry = pruneEntry(bucketKey, nowMs);
    if (!entry) {
      entry = { timestamps: [], alertSent: false };
      buckets.set(bucketKey, entry);
    }

    entry.timestamps.push(nowMs);
    const count = entry.timestamps.length;
    const blocked = count >= maxFailures;

    let shouldSendAlert = false;
    if (
      Number.isFinite(alertThreshold) &&
      alertThreshold > 0 &&
      count >= alertThreshold &&
      !entry.alertSent
    ) {
      entry.alertSent = true;
      shouldSendAlert = true;
    }

    const oldest = entry.timestamps[0];
    const retryAfterMs = blocked ? Math.max(1000, oldest + windowMs - nowMs) : 0;

    return {
      count,
      blocked,
      shouldSendAlert,
      retryAfterMs
    };
  }

  function resetLimit(scope, key) {
    buckets.delete(getBucketKey(scope, key));
  }

  function clearAll() {
    buckets.clear();
  }

  return {
    windowMs,
    maxFailures,
    checkLimit,
    recordFailure,
    resetLimit,
    clearAll
  };
}

const defaultLimiter = createRateLimiter();

module.exports = {
  DEFAULT_WINDOW_MS,
  DEFAULT_MAX_FAILURES,
  extractClientIp,
  createRateLimiter,
  checkLimit: defaultLimiter.checkLimit,
  recordFailure: defaultLimiter.recordFailure,
  resetLimit: defaultLimiter.resetLimit,
  clearAll: defaultLimiter.clearAll
};
