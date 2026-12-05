const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createClient } = require('@libsql/client');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'vault.db');
const SESSION_COOKIE_NAME = 'vault_session';
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const ADMIN_UNLOCK_TTL_MS = 30 * 60 * 1000;
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars (unbiased byte & 31)

let client = null;
let initPromise = null;
let connectionMeta = { mode: 'uninitialized', target: '' };
let txChain = Promise.resolve();

function isRemoteUrl(urlStr) {
  const lower = String(urlStr || '').trim().toLowerCase();
  return (
    lower.startsWith('libsql://') ||
    lower.startsWith('https://') ||
    lower.startsWith('http://') ||
    lower.startsWith('ws://') ||
    lower.startsWith('wss://')
  );
}

function resolveClientConfig(customTarget = null) {
  if (customTarget && typeof customTarget === 'string') {
    const trimmed = customTarget.trim();
    if (isRemoteUrl(trimmed)) {
      const authToken = String(process.env.TURSO_AUTH_TOKEN || '').trim() || undefined;
      return {
        config: { url: trimmed, ...(authToken ? { authToken } : {}) },
        isRemote: true,
        label: `Turso Cloud (${safeHostname(trimmed)})`
      };
    }
    if (trimmed.startsWith('file:')) {
      return {
        config: { url: trimmed },
        isRemote: false,
        label: `Local SQLite Fallback (${trimmed})`
      };
    }
    const resolvedPath = path.resolve(trimmed);
    fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    return {
      config: { url: pathToFileURL(resolvedPath).href },
      isRemote: false,
      label: `Local SQLite Fallback (${resolvedPath})`
    };
  }

  const tursoUrl = String(process.env.TURSO_DATABASE_URL || '').trim();
  const tursoToken = String(process.env.TURSO_AUTH_TOKEN || '').trim();

  if (tursoUrl) {
    return {
      config: {
        url: tursoUrl,
        ...(tursoToken ? { authToken: tursoToken } : {})
      },
      isRemote: isRemoteUrl(tursoUrl),
      label: isRemoteUrl(tursoUrl)
        ? `Turso Cloud (${safeHostname(tursoUrl)})`
        : `Local SQLite (${tursoUrl})`
    };
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const localUrl =
    path.resolve('data', 'vault.db') === DB_PATH
      ? 'file:data/vault.db'
      : pathToFileURL(DB_PATH).href;

  return {
    config: { url: localUrl },
    isRemote: false,
    label: 'Local SQLite Fallback (file:data/vault.db)'
  };
}

function safeHostname(rawUrl) {
  try {
    return new URL(rawUrl).hostname || 'cloud';
  } catch {
    return 'cloud';
  }
}

function rowToPlainObject(columns, row) {
  if (!row) return null;
  const cols =
    Array.isArray(columns) && columns.length > 0
      ? columns
      : Object.keys(row).filter((k) => !/^\d+$/.test(k));

  const out = {};
  for (const col of cols) {
    const val = row[col];
    out[col] = typeof val === 'bigint' ? Number(val) : val;
  }
  return out;
}

async function ensureClient() {
  if (client && !initPromise) return client;
  if (initPromise) return initPromise;
  await initDb();
  return client;
}

function sanitizeSqlArgs(args) {
  if (!Array.isArray(args)) return [];
  return args.map((val) => {
    if (val === undefined || val === null) return null;
    if (typeof val === 'number' || typeof val === 'string' || typeof val === 'bigint') return val;
    if (typeof val === 'boolean') return val ? 1 : 0;
    if (val instanceof Uint8Array || Buffer.isBuffer(val)) return val;
    return JSON.stringify(val);
  });
}

async function executeSql(sql, args = [], executor = null) {
  const exec = executor || (await ensureClient());
  const normalizedArgs = sanitizeSqlArgs(args);
  try {
    return await exec.execute({ sql, args: normalizedArgs });
  } catch (err) {
    console.error(`[db] SQL execution failed (${String(sql).trim().slice(0, 100)}):`, err.message);
    throw err;
  }
}

async function dbGet(sql, args = [], executor = null) {
  const rs = await executeSql(sql, args, executor);
  if (!rs.rows || rs.rows.length === 0) return null;
  return rowToPlainObject(rs.columns, rs.rows[0]);
}

async function dbAll(sql, args = [], executor = null) {
  const rs = await executeSql(sql, args, executor);
  return (rs.rows || []).map((row) => rowToPlainObject(rs.columns, row));
}

async function dbRun(sql, args = [], executor = null) {
  const rs = await executeSql(sql, args, executor);
  return {
    changes: Number(rs.rowsAffected || 0),
    lastInsertRowid:
      rs.lastInsertRowid !== undefined && rs.lastInsertRowid !== null
        ? Number(rs.lastInsertRowid)
        : null
  };
}

function dbTransaction(fn) {
  const runTx = async () => {
    const conn = await ensureClient();
    const tx = await conn.transaction('write');
    const scoped = {
      tx,
      get: (sql, args = []) => dbGet(sql, args, tx),
      all: (sql, args = []) => dbAll(sql, args, tx),
      run: (sql, args = []) => dbRun(sql, args, tx),
      executeMultiple: (sql) => tx.executeMultiple(sql)
    };

    try {
      const result = await fn(scoped);
      await tx.commit();
      return result;
    } catch (err) {
      try {
        await tx.rollback();
      } catch {
        // Ignore secondary rollback failures.
      }
      throw err;
    } finally {
      try {
        tx.close?.();
      } catch {
        // Ignore tx cleanup errors.
      }
    }
  };

  const next = txChain.then(runTx, runTx);
  txChain = next.catch(() => {});
  return next;
}

async function tableExists(conn, tableName) {
  const row = await dbGet(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
    [tableName],
    conn
  );
  return Boolean(row);
}

async function migrateLegacyTables(conn, isRemote) {
  if (await tableExists(conn, 'sessions')) {
    const colRows = await dbAll('PRAGMA table_info(sessions)', [], conn);
    const cols = new Set(colRows.map((row) => row.name));
    if (!cols.has('role') || !cols.has('access_key_id')) {
      await conn.execute('DROP TABLE sessions;');
    }
  }

  await conn.executeMultiple(`
    CREATE TABLE IF NOT EXISTS access_keys (
      id TEXT PRIMARY KEY,
      key_code TEXT UNIQUE NOT NULL,
      duration_days INTEGER NOT NULL DEFAULT 30,
      status TEXT NOT NULL DEFAULT 'UNUSED',
      client_note TEXT NULL,
      created_at TEXT NOT NULL,
      activated_at TEXT NULL,
      expires_at TEXT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      access_key_id TEXT NULL,
      admin_unlocked_until TEXT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (access_key_id) REFERENCES access_keys(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      sanitized_address TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NULL,
      step_log_json TEXT NULL,
      property_info_json TEXT NULL,
      cross_check_json TEXT NULL,
      files_json TEXT NULL,
      whatsapp_json TEXT NULL,
      created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS errors (
      id TEXT PRIMARY KEY,
      job_id TEXT NULL,
      sanitized_address TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      timestamp TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_access_keys_code ON access_keys(key_code);
    CREATE INDEX IF NOT EXISTS idx_access_keys_status ON access_keys(status);
    CREATE INDEX IF NOT EXISTS idx_sessions_access_key_id ON sessions(access_key_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
    CREATE INDEX IF NOT EXISTS idx_errors_timestamp ON errors(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_errors_resolved ON errors(resolved);
  `);

  const jobCols = new Set((await dbAll('PRAGMA table_info(jobs)', [], conn)).map((r) => r.name));
  const missingJobCols = [
    ['current_step', 'INTEGER NOT NULL DEFAULT 0'],
    ['updated_at', 'TEXT NULL'],
    ['step_log_json', 'TEXT NULL'],
    ['property_info_json', 'TEXT NULL'],
    ['cross_check_json', 'TEXT NULL'],
    ['files_json', 'TEXT NULL'],
    ['whatsapp_json', 'TEXT NULL']
  ];
  for (const [colName, colDef] of missingJobCols) {
    if (!jobCols.has(colName)) {
      await conn.execute(`ALTER TABLE jobs ADD COLUMN ${colName} ${colDef};`);
    }
  }

  if (await tableExists(conn, 'license_keys')) {
    const countRow = await dbGet('SELECT COUNT(*) AS cnt FROM access_keys', [], conn);
    if (Number(countRow?.cnt || 0) === 0) {
      await conn.execute(`
        INSERT OR IGNORE INTO access_keys (
          id, key_code, duration_days, status, client_note, created_at, activated_at, expires_at
        )
        SELECT id, key_code, duration_days, status, client_note, created_at, activated_at, expires_at
        FROM license_keys;
      `);
    }
    await conn.execute('DROP TABLE license_keys;');
  }

  if (await tableExists(conn, 'users')) {
    await conn.execute('DROP TABLE users;');
  }

  if (!isRemote) {
    try {
      await conn.execute('PRAGMA journal_mode = WAL;');
      await conn.execute('PRAGMA busy_timeout = 5000;');
    } catch {
      // Ignore pragma restrictions safely.
    }
  }
  try {
    await conn.execute('PRAGMA foreign_keys = ON;');
  } catch {
    // Ignore foreign_keys pragma errors on restricted hosts.
  }
}

async function initDb(customTarget = null) {
  if (client && !initPromise) return client;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const resolved = resolveClientConfig(customTarget);
    const createdClient = createClient(resolved.config);

    try {
      await migrateLegacyTables(createdClient, resolved.isRemote);
      client = createdClient;
      connectionMeta = {
        mode: resolved.isRemote ? 'turso' : 'local',
        target: resolved.label
      };
      console.log(`[db] Connected to ${resolved.label}`);

      const { email: adminEmail, password: adminPassword, dashboardKey } = getFixedAdminConfig();
      if (!adminEmail || !adminPassword || !dashboardKey) {
        console.warn(
          '[auth] Warning: ADMIN_EMAIL, ADMIN_PASSWORD, or ADMIN_DASHBOARD_KEY missing in process.env — admin login/unlock disabled until configured.'
        );
      }

      return client;
    } catch (err) {
      try {
        createdClient.close?.();
      } catch {
        // Ignore close cleanup failure.
      }
      client = null;
      throw err;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

async function closeDatabase() {
  await txChain.catch(() => {});
  if (initPromise) {
    await initPromise.catch(() => {});
  }
  if (!client) return;
  try {
    client.close?.();
  } finally {
    client = null;
    initPromise = null;
    connectionMeta = { mode: 'uninitialized', target: '' };
  }
}

function getConnectionMeta() {
  return { ...connectionMeta };
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function verifyTimingSafeSecret(providedValue, expectedValue) {
  const provided = String(providedValue ?? '');
  const expected = String(expectedValue ?? '');
  if (!provided || !expected) return false;
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

function getFixedAdminConfig() {
  return {
    email: normalizeEmail(process.env.ADMIN_EMAIL || ''),
    password: String(process.env.ADMIN_PASSWORD || ''),
    dashboardKey: String(process.env.ADMIN_DASHBOARD_KEY || '')
  };
}

function verifyAdminCredentials(email, password) {
  const { email: adminEmail, password: adminPassword } = getFixedAdminConfig();
  if (!adminEmail || !adminPassword) return false;

  const emailMatches = verifyTimingSafeSecret(normalizeEmail(email), adminEmail);
  const passwordMatches = verifyTimingSafeSecret(String(password ?? ''), adminPassword);
  return emailMatches && passwordMatches;
}

function hashSessionToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || ''), 'utf8').digest('hex');
}

function generateKeyCode() {
  const randomBytes = crypto.randomBytes(12);
  const segments = ['', '', ''];
  for (let i = 0; i < 12; i += 1) {
    segments[Math.floor(i / 4)] += KEY_ALPHABET[randomBytes[i] & 31];
  }
  return `TPV-${segments[0]}-${segments[1]}-${segments[2]}`;
}

async function reconcileExpiredKeys(nowIso = new Date().toISOString(), executor = null) {
  await dbRun(
    `UPDATE access_keys
     SET status = 'EXPIRED'
     WHERE status = 'ACTIVE' AND expires_at IS NOT NULL AND expires_at <= ?`,
    [nowIso],
    executor
  );
}

function computeDaysRemaining(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return 0;
  const expMs = Date.parse(expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) return 0;
  return Math.max(1, Math.ceil((expMs - nowMs) / 86400000));
}

async function generateAccessKey({ durationDays = 30, clientNote = '' } = {}) {
  const parsedDays = Math.round(Number(durationDays));
  const days = Number.isFinite(parsedDays) ? Math.max(1, Math.min(3650, parsedDays)) : 30;
  const note = String(clientNote || '').trim().slice(0, 160) || null;

  return dbTransaction(async (tx) => {
    let keyCode = generateKeyCode();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const clash = await tx.get('SELECT id FROM access_keys WHERE key_code = ?', [keyCode]);
      if (!clash) break;
      keyCode = generateKeyCode();
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    await tx.run(
      `INSERT INTO access_keys (id, key_code, duration_days, status, client_note, created_at)
       VALUES (?, ?, ?, 'UNUSED', ?, ?)`,
      [id, keyCode, days, note, createdAt]
    );

    return tx.get('SELECT * FROM access_keys WHERE id = ?', [id]);
  });
}

async function activateOrValidateAccessKey(rawKeyCode) {
  const keyCode = String(rawKeyCode || '').trim().toUpperCase();
  if (!keyCode) {
    const err = new Error('Please enter your access key (TPV-XXXX-XXXX-XXXX).');
    err.statusCode = 400;
    err.code = 'KEY_REQUIRED';
    throw err;
  }

  return dbTransaction(async (tx) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    await reconcileExpiredKeys(nowIso, tx.tx);

    const keyRow = await tx.get('SELECT * FROM access_keys WHERE key_code = ?', [keyCode]);
    if (!keyRow || keyRow.status === 'REVOKED') {
      const err = new Error('Invalid or revoked access key.');
      err.statusCode = 403;
      err.code = 'INVALID_ACCESS_KEY';
      throw err;
    }

    if (keyRow.status === 'UNUSED') {
      const durationDays = Math.max(1, Number(keyRow.duration_days) || 30);
      const expiresIso = new Date(nowMs + durationDays * 86400000).toISOString();
      await tx.run(
        `UPDATE access_keys
         SET status = 'ACTIVE',
             activated_at = ?,
             expires_at = ?
         WHERE id = ?`,
        [nowIso, expiresIso, keyRow.id]
      );

      const updated = await tx.get('SELECT * FROM access_keys WHERE id = ?', [keyRow.id]);
      return {
        key: updated,
        daysRemaining: computeDaysRemaining(updated.expires_at, nowMs)
      };
    }

    const expMs = keyRow.expires_at ? Date.parse(keyRow.expires_at) : 0;
    if (keyRow.status === 'EXPIRED' || !Number.isFinite(expMs) || expMs <= nowMs) {
      if (keyRow.status === 'ACTIVE') {
        await tx.run(`UPDATE access_keys SET status = 'EXPIRED' WHERE id = ?`, [keyRow.id]);
      }
      const err = new Error('This access key has expired. Contact admin for a renewal key.');
      err.statusCode = 402;
      err.code = 'ACCESS_EXPIRED';
      throw err;
    }

    return {
      key: keyRow,
      daysRemaining: computeDaysRemaining(keyRow.expires_at, nowMs)
    };
  });
}

async function listAllAccessKeys() {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  await reconcileExpiredKeys(nowIso);

  const rows = await dbAll(
    `SELECT k.*,
            (
              SELECT COUNT(*)
              FROM sessions s
              WHERE s.access_key_id = k.id AND s.expires_at > ?
            ) AS active_sessions
     FROM access_keys k
     ORDER BY k.created_at DESC`,
    [nowIso]
  );

  const keys = rows.map((row) => {
    let daysRemaining = null;
    if (row.status === 'ACTIVE' && row.expires_at) {
      daysRemaining = computeDaysRemaining(row.expires_at, nowMs);
    } else if (row.status === 'EXPIRED' || row.status === 'REVOKED') {
      daysRemaining = 0;
    }

    return {
      id: row.id,
      keyCode: row.key_code,
      durationDays: Number(row.duration_days),
      status: row.status,
      clientNote: row.client_note || '',
      createdAt: row.created_at,
      activatedAt: row.activated_at || null,
      expiresAt: row.expires_at || null,
      daysRemaining,
      activeSessions: Number(row.active_sessions || 0)
    };
  });

  const summary = {
    total: keys.length,
    unused: keys.filter((k) => k.status === 'UNUSED').length,
    active: keys.filter((k) => k.status === 'ACTIVE').length,
    expired: keys.filter((k) => k.status === 'EXPIRED').length,
    revoked: keys.filter((k) => k.status === 'REVOKED').length
  };

  return { keys, summary };
}

async function revokeAccessKey(keyId) {
  return dbTransaction(async (tx) => {
    const keyRow = await tx.get('SELECT * FROM access_keys WHERE id = ?', [keyId]);
    if (!keyRow) return null;

    await tx.run(`UPDATE access_keys SET status = 'REVOKED' WHERE id = ?`, [keyId]);
    const delResult = await tx.run('DELETE FROM sessions WHERE access_key_id = ?', [keyId]);

    return {
      key: await tx.get('SELECT * FROM access_keys WHERE id = ?', [keyId]),
      deletedSessions: Number(delResult?.changes || 0)
    };
  });
}

async function getAccessKeyById(keyId) {
  if (!keyId) return null;
  await reconcileExpiredKeys(new Date().toISOString());
  return dbGet('SELECT * FROM access_keys WHERE id = ?', [keyId]);
}

async function createSession({
  role,
  accessKeyId = null,
  expiresAt = null,
  userAgent = '',
  ipAddress = ''
}) {
  const normalizedRole = role === 'admin' ? 'admin' : 'client';
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const resolvedExpiresAt =
    expiresAt ||
    new Date(
      nowMs + (normalizedRole === 'admin' ? ADMIN_SESSION_TTL_MS : 30 * 86400000)
    ).toISOString();

  await dbRun(
    `INSERT INTO sessions (
       token_hash, role, access_key_id, admin_unlocked_until, user_agent, ip_address, expires_at, created_at
     ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
    [
      tokenHash,
      normalizedRole,
      accessKeyId || null,
      String(userAgent || '').slice(0, 512),
      String(ipAddress || '').slice(0, 128),
      resolvedExpiresAt,
      createdAt
    ]
  );

  return {
    token: rawToken,
    tokenHash,
    role: normalizedRole,
    accessKeyId: accessKeyId || null,
    expiresAt: resolvedExpiresAt
  };
}

function isSessionAdminUnlocked(sessionRow, nowMs = Date.now()) {
  if (!sessionRow || sessionRow.role !== 'admin') return false;
  if (!getFixedAdminConfig().email) return false;
  if (!sessionRow.admin_unlocked_until) return false;
  const untilMs = Date.parse(sessionRow.admin_unlocked_until);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

async function getValidSession(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') {
    return { valid: false, reason: 'unauthenticated' };
  }

  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const row = await dbGet(
    `SELECT s.*,
            k.status AS key_status,
            k.client_note AS key_client_note,
            k.expires_at AS key_expires_at,
            k.duration_days AS key_duration_days
     FROM sessions s
     LEFT JOIN access_keys k ON k.id = s.access_key_id
     WHERE s.token_hash = ?`,
    [tokenHash]
  );

  if (!row) {
    return { valid: false, reason: 'unauthenticated' };
  }

  const sessionExpMs = Date.parse(row.expires_at);
  if (!Number.isFinite(sessionExpMs) || sessionExpMs <= nowMs) {
    await dbRun('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return { valid: false, reason: row.role === 'client' ? 'expired' : 'unauthenticated' };
  }

  if (row.role === 'admin') {
    const { email: adminEmail } = getFixedAdminConfig();
    if (!adminEmail) {
      await dbRun('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
      return { valid: false, reason: 'unauthenticated' };
    }

    const unlocked = isSessionAdminUnlocked(row, nowMs);
    return {
      valid: true,
      session: row,
      auth: {
        authenticated: true,
        role: 'admin',
        clientNote: adminEmail,
        expiresAt: row.expires_at,
        daysRemaining: null,
        adminUnlocked: unlocked,
        adminUnlockedUntil: unlocked ? row.admin_unlocked_until : null
      }
    };
  }

  const keyExpMs = row.key_expires_at ? Date.parse(row.key_expires_at) : 0;
  const isKeyValid =
    row.access_key_id &&
    row.key_status === 'ACTIVE' &&
    Number.isFinite(keyExpMs) &&
    keyExpMs > nowMs;

  if (!isKeyValid) {
    if (row.access_key_id && row.key_status === 'ACTIVE' && Number.isFinite(keyExpMs) && keyExpMs <= nowMs) {
      await reconcileExpiredKeys(nowIso);
    }
    await dbRun('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
    return { valid: false, reason: 'expired' };
  }

  return {
    valid: true,
    session: row,
    auth: {
      authenticated: true,
      role: 'client',
      clientNote: row.key_client_note || 'Authorized Client',
      expiresAt: row.key_expires_at,
      daysRemaining: computeDaysRemaining(row.key_expires_at, nowMs),
      adminUnlocked: false,
      adminUnlockedUntil: null
    }
  };
}

async function setSessionAdminUnlocked(rawToken, ttlMs = ADMIN_UNLOCK_TTL_MS) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await dbRun('UPDATE sessions SET admin_unlocked_until = ? WHERE token_hash = ?', [
    expiresAt,
    tokenHash
  ]);
  return expiresAt;
}

async function clearSessionAdminUnlocked(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return;
  const tokenHash = hashSessionToken(rawToken);
  await dbRun('UPDATE sessions SET admin_unlocked_until = NULL WHERE token_hash = ?', [tokenHash]);
}

async function deleteSessionByToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return;
  await dbRun('DELETE FROM sessions WHERE token_hash = ?', [hashSessionToken(rawToken)]);
}

// --- Vault Jobs & Errors Cloud Persistence Helpers ---
function safeJsonParse(raw, fallback = null) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function hydrateJobRow(row) {
  if (!row) return null;
  const parsed = safeJsonParse(row.payload_json, null);
  if (parsed && parsed.id) {
    return parsed;
  }
  if (!row.id) return null;
  return {
    id: row.id,
    address: row.address || '',
    sanitizedAddress: row.sanitized_address || row.address || '',
    status: row.status || 'QUEUED',
    currentStep: Number(row.current_step) || 0,
    createdAt: row.created_at || new Date().toISOString(),
    stepLog: safeJsonParse(row.step_log_json, []),
    propertyInfo: safeJsonParse(row.property_info_json, null),
    crossCheck: safeJsonParse(row.cross_check_json, null),
    files: safeJsonParse(row.files_json, []),
    whatsapp: safeJsonParse(row.whatsapp_json, null)
  };
}

function buildJobUpsertStatement(job) {
  const nowIso = new Date().toISOString();
  const payload = JSON.stringify(job);
  return {
    sql: `INSERT INTO jobs (
            id, address, sanitized_address, status, current_step, updated_at,
            step_log_json, property_info_json, cross_check_json, files_json, whatsapp_json,
            created_at, payload_json
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            address = excluded.address,
            sanitized_address = excluded.sanitized_address,
            status = excluded.status,
            current_step = excluded.current_step,
            updated_at = excluded.updated_at,
            step_log_json = excluded.step_log_json,
            property_info_json = excluded.property_info_json,
            cross_check_json = excluded.cross_check_json,
            files_json = excluded.files_json,
            whatsapp_json = excluded.whatsapp_json,
            created_at = excluded.created_at,
            payload_json = excluded.payload_json`,
    args: sanitizeSqlArgs([
      String(job.id),
      String(job.address || ''),
      String(job.sanitizedAddress || job.address || ''),
      String(job.status || 'QUEUED'),
      Number(job.currentStep) || 0,
      String(job.completedAt || job.startedAt || job.createdAt || nowIso),
      JSON.stringify(Array.isArray(job.stepLog) ? job.stepLog : []),
      job.propertyInfo ? JSON.stringify(job.propertyInfo) : null,
      job.crossCheck ? JSON.stringify(job.crossCheck) : null,
      JSON.stringify(Array.isArray(job.files) ? job.files : []),
      job.whatsapp ? JSON.stringify(job.whatsapp) : null,
      String(job.createdAt || nowIso),
      payload
    ])
  };
}

async function listJobPayloads() {
  const rows = await dbAll('SELECT * FROM jobs ORDER BY created_at DESC');
  const jobs = [];
  for (const row of rows) {
    const hydrated = hydrateJobRow(row);
    if (hydrated) jobs.push(hydrated);
  }
  return jobs;
}

async function getJobPayloadById(jobId) {
  if (!jobId) return null;
  const row = await dbGet('SELECT * FROM jobs WHERE id = ?', [String(jobId)]);
  return hydrateJobRow(row);
}

async function upsertJobRecord(job) {
  if (!job || !job.id) return;
  const stmt = buildJobUpsertStatement(job);
  await dbRun(stmt.sql, stmt.args);
}

async function upsertJobsBatch(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) return;
  const conn = await ensureClient();
  const stmts = jobs.filter((job) => job && job.id).map(buildJobUpsertStatement);
  if (stmts.length > 0) {
    try {
      await conn.batch(stmts, 'write');
    } catch (err) {
      console.error(`[db] batch upsert jobs failed (${stmts.length} rows):`, err.message);
      throw err;
    }
  }
}

async function deleteJobRecord(jobId) {
  if (!jobId) return;
  await dbRun('DELETE FROM jobs WHERE id = ?', [String(jobId)]);
}

async function listErrorPayloads() {
  const rows = await dbAll('SELECT payload_json FROM errors ORDER BY timestamp DESC');
  const errors = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.payload_json);
      if (parsed && parsed.id) errors.push(parsed);
    } catch {
      // Ignore malformed JSON row cleanly.
    }
  }
  return errors;
}

async function upsertErrorRecord(errEntry) {
  if (!errEntry || !errEntry.id) return;
  await dbRun(
    `INSERT INTO errors (id, job_id, sanitized_address, resolved, timestamp, payload_json)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       job_id = excluded.job_id,
       sanitized_address = excluded.sanitized_address,
       resolved = excluded.resolved,
       timestamp = excluded.timestamp,
       payload_json = excluded.payload_json`,
    [
      String(errEntry.id),
      errEntry.jobId ? String(errEntry.jobId) : null,
      String(errEntry.sanitizedAddress || errEntry.address || ''),
      errEntry.resolved ? 1 : 0,
      String(errEntry.timestamp || new Date().toISOString()),
      JSON.stringify(errEntry)
    ]
  );
}

async function upsertErrorsBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const conn = await ensureClient();
  const stmts = entries
    .filter((entry) => entry && entry.id)
    .map((entry) => ({
      sql: `INSERT INTO errors (id, job_id, sanitized_address, resolved, timestamp, payload_json)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              job_id = excluded.job_id,
              sanitized_address = excluded.sanitized_address,
              resolved = excluded.resolved,
              timestamp = excluded.timestamp,
              payload_json = excluded.payload_json`,
      args: [
        String(entry.id),
        entry.jobId ? String(entry.jobId) : null,
        String(entry.sanitizedAddress || entry.address || ''),
        entry.resolved ? 1 : 0,
        String(entry.timestamp || new Date().toISOString()),
        JSON.stringify(entry)
      ]
    }));
  if (stmts.length > 0) {
    await conn.batch(stmts, 'write');
  }
}

async function deleteErrorRecord(errorId) {
  if (!errorId) return;
  await dbRun('DELETE FROM errors WHERE id = ?', [String(errorId)]);
}

async function deleteResolvedErrorRecords() {
  await dbRun('DELETE FROM errors WHERE resolved = 1');
}

module.exports = {
  DB_PATH,
  SESSION_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  ADMIN_UNLOCK_TTL_MS,
  initDb,
  initDatabase: initDb,
  closeDatabase,
  getConnectionMeta,
  dbGet,
  dbAll,
  dbRun,
  dbTransaction,
  normalizeEmail,
  verifyTimingSafeSecret,
  getFixedAdminConfig,
  verifyAdminCredentials,
  generateAccessKey,
  getAccessKeyById,
  activateOrValidateAccessKey,
  listAllAccessKeys,
  revokeAccessKey,
  createSession,
  getValidSession,
  isSessionAdminUnlocked,
  setSessionAdminUnlocked,
  clearSessionAdminUnlocked,
  deleteSessionByToken,
  listJobPayloads,
  getJobPayloadById,
  upsertJobRecord,
  upsertJobsBatch,
  deleteJobRecord,
  listErrorPayloads,
  upsertErrorRecord,
  upsertErrorsBatch,
  deleteErrorRecord,
  deleteResolvedErrorRecords
};
