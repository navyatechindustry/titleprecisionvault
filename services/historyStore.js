const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const db = require('./db');
const { sanitizeAddressFilename, TMP_OUTPUTS_DIR } = require('../scrapers/miamidade');
const { buildCrossCheckVerification } = require('../scrapers/miamidadeClerk');
const { getPdfPageCountSafe } = require('./pdfMerger');
const {
  DOWNLOADS_ROOT,
  VAULT_ROOT,
  ensureVaultRoot,
  resolveVaultAddressDir,
  isAllowedPropertyFolder
} = require('./vaultPaths');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const STAGING_ROOT = path.join(TMP_OUTPUTS_DIR, '_staging');

let writeChain = Promise.resolve();
let state = { version: 1, jobs: [] };
const lastProgressFlushByJob = new Map();

/**
 * Ensure data/ and tmp_outputs/ exist and load persisted history from Turso/libSQL (seeding from history.json once if empty).
 */
async function initStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(TMP_OUTPUTS_DIR, { recursive: true });

  let localJobs = [];
  if (fs.existsSync(HISTORY_FILE)) {
    try {
      const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.jobs)) {
        localJobs = parsed.jobs;
      }
    } catch (err) {
      const backupPath = `${HISTORY_FILE}.corrupt.${Date.now()}`;
      try {
        fs.copyFileSync(HISTORY_FILE, backupPath);
      } catch {
        // Ignore backup write failures.
      }
      console.error('[historyStore] Failed to parse history.json:', err.message);
    }
  }

  let dbJobs = [];
  try {
    dbJobs = await db.listJobPayloads();
  } catch (err) {
    console.error('[historyStore] Failed to load jobs from database; falling back to local snapshot:', err.message);
    dbJobs = [];
  }

  if (dbJobs.length > 0) {
    state = { version: 1, jobs: dbJobs };
    writeAtomicSync(state);
  } else if (localJobs.length > 0) {
    state = { version: 1, jobs: localJobs };
    try {
      await db.upsertJobsBatch(state.jobs);
    } catch (err) {
      console.error('[historyStore] Failed initial local-to-cloud job import:', err.message);
    }
  } else {
    state = { version: 1, jobs: [] };
    writeAtomicSync(state);
  }

  return recoverInterruptedJobs();
}

/**
 * Atomically persist state to data/history.json via temp file + rename.
 */
function writeAtomicSync(nextState) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = `${HISTORY_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tmpFile, HISTORY_FILE);
}

/**
 * Queue serialized atomic local persistence + database sync so concurrent updates cannot race.
 */
function persistAsync(dbSyncFn = null) {
  const snapshot = JSON.parse(JSON.stringify(state));
  writeChain = writeChain
    .then(async () => {
      writeAtomicSync(snapshot);
      if (typeof dbSyncFn === 'function') {
        try {
          await dbSyncFn();
        } catch (dbErr) {
          console.error('[historyStore] Database sync error (jobs):', dbErr.message || dbErr);
        }
      }
    })
    .catch((err) => {
      console.error('[historyStore] Local persistence failed:', err);
    });
  return writeChain;
}

/**
 * Reload persisted jobs directly from Turso/libSQL when callers need guaranteed fresh cloud state.
 */
async function syncJobsFromDb() {
  await writeChain.catch(() => {});
  const dbJobs = await db.listJobPayloads();
  if (Array.isArray(dbJobs)) {
    state = { version: 1, jobs: dbJobs };
    writeAtomicSync(state);
  }
  return clone(state.jobs);
}

/**
 * Delete any orphaned temporary staging folders inside tmp_outputs/_staging/ on server startup.
 */
async function cleanupOrphanStagingDirs() {
  if (!fs.existsSync(STAGING_ROOT)) return 0;

  let removedCount = 0;
  const entries = fs.readdirSync(STAGING_ROOT, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(STAGING_ROOT, entry.name);
    await fs.promises.rm(entryPath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200
    });
    removedCount += 1;
  }
  return removedCount;
}

/**
 * Create a clean default WhatsApp delivery state for a property job.
 */
function createDefaultWhatsappState(recipient = null) {
  return {
    status: 'NOT_SENT',
    sentAt: null,
    messageId: null,
    recipient: recipient || null,
    lastError: null,
    sendCount: 0
  };
}

/**
 * Normalize persisted WhatsApp delivery state so older jobs always expose consistent fields.
 */
function normalizeWhatsappState(raw) {
  const base = createDefaultWhatsappState();
  if (!raw || typeof raw !== 'object') return base;
  const allowed = new Set(['SENT', 'FAILED', 'NOT_SENT']);
  const sendCount = Math.max(0, Number(raw.sendCount) || 0);
  const status = allowed.has(raw.status) ? raw.status : sendCount > 0 ? 'SENT' : 'NOT_SENT';
  return {
    status,
    sentAt: raw.sentAt || null,
    messageId: raw.messageId || null,
    recipient: raw.recipient || null,
    lastError: raw.lastError || null,
    sendCount
  };
}

/**
 * Recover orphaned RUNNING jobs after restart and return any QUEUED job IDs to resume.
 */
async function recoverInterruptedJobs() {
  let dirty = false;
  const queuedIds = [];

  for (const job of state.jobs) {
    if (!job.whatsapp || typeof job.whatsapp !== 'object' || !['SENT', 'FAILED', 'NOT_SENT'].includes(job.whatsapp.status)) {
      job.whatsapp = normalizeWhatsappState(job.whatsapp);
      dirty = true;
    }

    if (job.status === 'RUNNING') {
      job.status = 'FAILED';
      job.completedAt = new Date().toISOString();
      job.errorMessage = 'Server restarted before scraping job finished. Click Re-run Search to retry.';
      job.files = [];
      job.cleanedUpOnFailure = true;
      job.stepLog = job.stepLog || [];
      job.stepLog.push({
        step: job.currentStep || 1,
        message: 'Process interrupted by server restart. All partial documents from this run were automatically deleted.',
        timestamp: job.completedAt
      });
      dirty = true;
    } else if (job.status === 'QUEUED') {
      queuedIds.push(job.id);
    }
  }

  if (dirty) {
    const recoveredSnapshot = clone(state.jobs);
    await persistAsync(() => db.upsertJobsBatch(recoveredSnapshot));
  }

  return queuedIds;
}

/**
 * Classify a generated file into its dashboard document type.
 */
function classifyFileType(filename) {
  const lower = String(filename || '').toLowerCase();
  if (/^merged_.*\.pdf$/i.test(lower)) return 'master_merged';
  if (lower.endsWith(' - detailed report.pdf')) return 'detailed_report';
  if (lower.endsWith(' - official record.pdf')) return 'official_record';
  if (lower.includes(' - deed_') && lower.endsWith('.pdf')) return 'deed_image';
  if (lower.endsWith('.zip')) return 'zip';
  return 'official_record';
}

/**
 * Scan an address folder inside Title Precision Vault (or legacy Downloads) for generated PDFs and compute metadata.
 */
function scanAddressFolderFiles(folderPath, sanitizedAddress, pageCountsByName = {}) {
  if (!folderPath || !fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
    return [];
  }

  const entries = fs.readdirSync(folderPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (!lower.endsWith('.pdf')) continue;

    const fullPath = path.join(folderPath, entry.name);
    const stat = fs.statSync(fullPath);
    const type = classifyFileType(entry.name);
    const entryMeta = {
      name: entry.name,
      type,
      sizeBytes: stat.size,
      relativePath: `${sanitizedAddress}/${entry.name}`
    };
    const knownPages = Number(pageCountsByName?.[entry.name]);
    if (knownPages > 0) {
      entryMeta.pageCount = knownPages;
    }
    files.push(entryMeta);
  }

  const order = { master_merged: 0, detailed_report: 1, official_record: 2, deed_image: 3, zip: 4 };
  files.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9) || a.name.localeCompare(b.name));
  return files;
}

/**
 * Mirror all PDFs from a local Title Precision Vault address folder into /tmp_outputs/<jobId>/.
 */
function mirrorFolderToTmp(folderPath, jobId) {
  const tmpJobDir = path.join(TMP_OUTPUTS_DIR, jobId);
  fs.mkdirSync(tmpJobDir, { recursive: true });
  if (!fs.existsSync(folderPath)) return;

  for (const entry of fs.readdirSync(folderPath, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!entry.name.toLowerCase().endsWith('.pdf')) continue;
    const src = path.join(folderPath, entry.name);
    const dest = path.join(tmpJobDir, entry.name);
    if (!fs.existsSync(dest)) {
      fs.copyFileSync(src, dest);
    }
  }
}

/**
 * Normalize scraper verification object into dashboard crossCheck format.
 */
function normalizeCrossCheck(verification) {
  if (!verification) {
    return {
      overallStatus: 'REVIEW_NEEDED',
      summaryLabel: 'REVIEW NEEDED',
      checks: [],
      perRecord: []
    };
  }

  const overallStatus = verification.overallStatus === 'MATCH' ? 'ALL_MATCH' : 'REVIEW_NEEDED';
  return {
    overallStatus,
    summaryLabel: verification.summaryLabel || (overallStatus === 'ALL_MATCH' ? 'VERIFIED' : 'MISMATCH DETECTED'),
    checks: Array.isArray(verification.checks) ? verification.checks : [],
    perRecord: Array.isArray(verification.perRecord) ? verification.perRecord : []
  };
}

/**
 * Create and persist a new QUEUED job record.
 */
async function createQueuedJob(address) {
  const trimmedAddress = String(address || '').trim();
  const sanitizedAddress = sanitizeAddressFilename(trimmedAddress);
  const now = new Date().toISOString();
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  const job = {
    id,
    address: trimmedAddress,
    sanitizedAddress,
    status: 'QUEUED',
    createdAt: now,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    currentStep: 0,
    stepLog: [
      {
        step: 0,
        message: `Queued "${trimmedAddress}" for sequential export.`,
        timestamp: now
      }
    ],
    propertyInfo: null,
    crossCheck: null,
    selectedSale: null,
    cfnRecords: [],
    folderPath: resolveVaultAddressDir(sanitizedAddress),
    cleanedUpOnFailure: false,
    files: [],
    whatsapp: createDefaultWhatsappState()
  };

  state.jobs.unshift(job);
  const jobCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(jobCopy));
  return clone(job);
}

/**
 * Reset an existing job in-place for re-run.
 */
async function resetJobForRerun(id) {
  const job = findJobRef(id);
  if (!job) return null;

  const now = new Date().toISOString();
  job.status = 'QUEUED';
  job.startedAt = null;
  job.completedAt = null;
  job.errorMessage = null;
  job.cleanedUpOnFailure = false;
  job.folderPath = resolveVaultAddressDir(job.sanitizedAddress);
  job.whatsapp = createDefaultWhatsappState();
  job.currentStep = 0;
  job.stepLog = [
    {
      step: 0,
      message: `Re-queued "${job.address}" to refresh property & official records.`,
      timestamp: now
    }
  ];

  const jobCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(jobCopy));
  return clone(job);
}

/**
 * Transition a job into RUNNING state.
 */
async function markJobRunning(id) {
  const job = findJobRef(id);
  if (!job) return null;

  const now = new Date().toISOString();
  job.status = 'RUNNING';
  job.startedAt = now;
  job.completedAt = null;
  job.errorMessage = null;
  job.cleanedUpOnFailure = false;
  job.currentStep = 1;
  job.stepLog.push({
    step: 1,
    message: 'Starting headless Brave automation...',
    timestamp: now
  });

  const jobCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(jobCopy));
  return clone(job);
}

/**
 * Synchronously update live job progress in memory so SSE emits Step 1->5 instantaneously.
 */
function recordJobProgressSync(id, step, message) {
  const job = findJobRef(id);
  if (!job) return null;

  const now = new Date().toISOString();
  const prevStep = Number(job.currentStep) || 0;
  const numericStep = Number(step) || prevStep || 1;
  job.currentStep = Math.max(prevStep, numericStep);
  job.stepLog.push({
    step: numericStep,
    message: String(message || ''),
    timestamp: now
  });

  return {
    job: clone(job),
    stepChanged: job.currentStep !== prevStep
  };
}

/**
 * Persist rapid intra-step log updates cleanly without blocking synchronous SSE broadcasts.
 */
function scheduleProgressFlush(id, forceImmediate = false) {
  const nowMs = Date.now();
  const prevFlushMs = lastProgressFlushByJob.get(id) || 0;
  if (!forceImmediate && nowMs - prevFlushMs < 1500) {
    return Promise.resolve();
  }

  lastProgressFlushByJob.set(id, nowMs);
  const job = findJobRef(id);
  if (!job) return Promise.resolve();
  const jobCopy = clone(job);
  return persistAsync(() => db.upsertJobRecord(jobCopy));
}

/**
 * Record a live step progress entry for a RUNNING job and await persistence.
 */
async function appendJobProgress(id, step, message) {
  const updated = recordJobProgressSync(id, step, message);
  if (!updated) return null;

  lastProgressFlushByJob.set(id, Date.now());
  await persistAsync(() => db.upsertJobRecord(clone(findJobRef(id))));
  return updated.job;
}

/**
 * Persist completed pipeline metadata, cross-check verification, and scanned files.
 */
async function completeJob(id, result) {
  const job = findJobRef(id);
  if (!job) return null;

  const now = new Date().toISOString();
  const baseline = result.baseline || {};
  const folderPath = result.addressDir || job.folderPath;
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const hasWarnings = warnings.length > 0;

  job.status = hasWarnings ? 'COMPLETED_WITH_WARNINGS' : 'COMPLETED';
  job.address = result.address || job.address;
  job.sanitizedAddress = result.sanitizedAddress || job.sanitizedAddress;
  job.completedAt = now;
  job.warnings = warnings;
  job.errorMessage = hasWarnings ? warnings.map((w) => w.message).join(' | ') : null;
  job.cleanedUpOnFailure = false;
  job.currentStep = 5;
  job.folderPath = folderPath;

  job.propertyInfo = {
    folio: baseline.folio || result.folio || null,
    ownerName: baseline.ownerName || null,
    subdivision: baseline.subdivision || null,
    mailingAddress: baseline.mailingAddress || null,
    legalDescription: (baseline.fullLegalDescription?.lines || []).join(' | ') || null,
    latestSaleDate: result.selectedSale?.previousSale || null,
    latestOrBookPage: result.selectedSale?.orBookPage || null,
    latestSalePrice: result.selectedSale?.price || null
  };

  job.crossCheck = normalizeCrossCheck(result.verification);
  job.selectedSale = result.selectedSale || null;
  job.cfnRecords = Array.isArray(result.cfnRecords) ? result.cfnRecords : [];
  job.masterMerged = result.masterMerged || null;
  job.zipBundle = result.zipBundle || null;
  job.whatsapp = createDefaultWhatsappState();

  const pageCountsByName = {};
  if (result.masterMerged?.filename && Number(result.masterMerged.pageCount) > 0) {
    pageCountsByName[result.masterMerged.filename] = Number(result.masterMerged.pageCount);
  }
  job.files = scanAddressFolderFiles(folderPath, job.sanitizedAddress, pageCountsByName);

  const jobCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(jobCopy));
  return clone(job);
}

/**
 * Update an existing completed job with a newly generated Master Merged PDF and persist its page count.
 */
async function setJobMergedPdf(id, mergedInfo) {
  const job = findJobRef(id);
  if (!job) return null;

  const pageCountsByName = {};
  for (const f of job.files || []) {
    if (Number(f.pageCount) > 0) {
      pageCountsByName[f.name] = Number(f.pageCount);
    }
  }
  if (mergedInfo?.filename && Number(mergedInfo.pageCount) > 0) {
    pageCountsByName[mergedInfo.filename] = Number(mergedInfo.pageCount);
  }

  job.masterMerged = mergedInfo || null;
  const scanned = scanAddressFolderFiles(job.folderPath, job.sanitizedAddress, pageCountsByName);
  if (scanned.length > 0) {
    job.files = scanned;
  } else if (mergedInfo?.filename) {
    const others = (job.files || []).filter((f) => f.type !== 'master_merged');
    job.files = [
      {
        name: mergedInfo.filename,
        type: 'master_merged',
        sizeBytes: mergedInfo.sizeBytes || 0,
        relativePath: `${job.sanitizedAddress}/${mergedInfo.filename}`,
        pageCount: mergedInfo.pageCount
      },
      ...others
    ];
  }

  const jobCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(jobCopy));
  return clone(job);
}

/**
 * Record a successful WhatsApp Merged PDF delivery on a job.
 */
async function recordJobWhatsappSuccess(id, { messageId = null, recipient = null } = {}) {
  const job = findJobRef(id);
  if (!job) return null;

  const current = normalizeWhatsappState(job.whatsapp);
  job.whatsapp = {
    status: 'SENT',
    sentAt: new Date().toISOString(),
    messageId: messageId || current.messageId || null,
    recipient: recipient || current.recipient || null,
    lastError: null,
    sendCount: current.sendCount + 1
  };

  const waSuccessCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(waSuccessCopy));
  return clone(job);
}

/**
 * Record a failed WhatsApp Merged PDF delivery attempt without altering job scrape status or files.
 */
async function recordJobWhatsappFailure(id, errorMessage, recipient = null) {
  const job = findJobRef(id);
  if (!job) return null;

  const current = normalizeWhatsappState(job.whatsapp);
  job.whatsapp = {
    status: 'FAILED',
    sentAt: current.sentAt || null,
    messageId: current.messageId || null,
    recipient: recipient || current.recipient || null,
    lastError: String(errorMessage || 'WhatsApp delivery failed.'),
    sendCount: current.sendCount
  };

  const waFailCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(waFailCopy));
  return clone(job);
}

/**
 * Persist FAILED status, error message, clear files list after rollback, and record cleanup notice.
 */
async function failJob(id, errorMessage, failedStep = '') {
  const job = findJobRef(id);
  if (!job) return null;

  const now = new Date().toISOString();
  const stepLabel = String(failedStep || '').trim() || `Step ${job.currentStep || 1}`;
  job.status = 'FAILED';
  job.completedAt = now;
  job.errorMessage = String(errorMessage || 'Automation job failed.');
  job.cleanedUpOnFailure = true;
  job.files = [];
  job.stepLog.push({
    step: job.currentStep || 1,
    message: `Process failed at ${stepLabel}. All partial documents from this run were automatically deleted.`,
    timestamp: now
  });

  const failCopy = clone(job);
  await persistAsync(() => db.upsertJobRecord(failCopy));
  return clone(job);
}

/**
 * Delete a job from history and optionally remove its local property folder & tmp_outputs folder safely.
 */
async function deleteJob(id, { deleteFiles = false } = {}) {
  const index = state.jobs.findIndex((j) => j.id === id);
  if (index === -1) return null;

  const [removed] = state.jobs.splice(index, 1);
  await persistAsync(() => db.deleteJobRecord(removed.id));

  if (deleteFiles) {
    // Only delete shared property folder if no other saved job references it (and never VAULT_ROOT itself).
    const otherJobUsesFolder =
      removed.folderPath &&
      state.jobs.some(
        (other) =>
          other.folderPath &&
          path.resolve(other.folderPath) === path.resolve(removed.folderPath)
      );

    if (!otherJobUsesFolder && removed.folderPath && isAllowedPropertyFolder(removed.folderPath)) {
      fs.rmSync(path.resolve(removed.folderPath), { recursive: true, force: true });
    }

    const tmpDir = path.resolve(TMP_OUTPUTS_DIR, removed.id);
    const tmpRel = path.relative(TMP_OUTPUTS_DIR, tmpDir);
    if (tmpRel && !tmpRel.startsWith('..') && !path.isAbsolute(tmpRel)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return clone(removed);
}

/**
 * Scan Downloads/Title Precision Vault/ for previously generated Miami-Dade property folders and register missing entries.
 */
async function syncExistingDownloads() {
  const vaultRoot = ensureVaultRoot();

  const dirs = fs.readdirSync(vaultRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
  const syncedJobs = [];
  const touchedJobs = [];
  let changed = false;

  for (const dir of dirs) {
    const dirName = dir.name;
    const folderPath = path.join(vaultRoot, dirName);

    const existing = state.jobs.find(
      (j) =>
        j.sanitizedAddress.toUpperCase() === dirName.toUpperCase() ||
        path.resolve(j.folderPath || '') === path.resolve(folderPath)
    );

    const existingCounts = {};
    for (const oldFile of existing?.files || []) {
      if (Number(oldFile.pageCount) > 0) {
        existingCounts[oldFile.name] = Number(oldFile.pageCount);
      }
    }

    const files = scanAddressFolderFiles(folderPath, dirName, existingCounts);
    for (const f of files) {
      if (f.type === 'master_merged' && !f.pageCount) {
        const pc = await getPdfPageCountSafe(path.join(folderPath, f.name));
        if (pc > 0) f.pageCount = pc;
      }
    }

    // Strictly match folders containing our Miami-Dade naming convention so unrelated folders are ignored.
    const looksLikeMiamiDadeFolder = files.some(
      (f) =>
        f.type === 'detailed_report' ||
        f.type === 'official_record' ||
        f.type === 'deed_image' ||
        f.type === 'master_merged'
    );
    if (!looksLikeMiamiDadeFolder) continue;

    if (existing) {
      if (existing.status === 'FAILED' || existing.cleanedUpOnFailure) {
        continue;
      }
      // Refresh file list and folderPath in case files were moved into Title Precision Vault or updated on disk.
      existing.folderPath = folderPath;
      existing.files = files;
      existing.whatsapp = normalizeWhatsappState(existing.whatsapp);
      mirrorFolderToTmp(folderPath, existing.id);
      touchedJobs.push(clone(existing));
      changed = true;
      continue;
    }

    const hasOfficialRecord = files.some((f) => f.type === 'official_record');
    const latestFileMtime = files.reduce((latest, f) => {
      const st = fs.statSync(path.join(folderPath, f.name));
      return st.mtimeMs > latest ? st.mtimeMs : latest;
    }, Date.now());

    const timestampIso = new Date(latestFileMtime).toISOString();
    const id = `sync-${Math.floor(latestFileMtime)}-${crypto.randomBytes(3).toString('hex')}`;
    mirrorFolderToTmp(folderPath, id);

    const job = {
      id,
      userId: null,
      address: dirName,
      sanitizedAddress: dirName,
      status: 'COMPLETED',
      createdAt: timestampIso,
      startedAt: timestampIso,
      completedAt: timestampIso,
      errorMessage: null,
      currentStep: 5,
      stepLog: [
        {
          step: 5,
          message: `Synced ${files.length} existing PDF(s) from Downloads/Title Precision Vault/${dirName}/`,
          timestamp: new Date().toISOString()
        }
      ],
      propertyInfo: {
        folio: null,
        ownerName: 'Synced from Title Precision Vault (re-run to refresh full metadata)',
        subdivision: null,
        mailingAddress: null,
        legalDescription: null,
        latestSaleDate: null,
        latestOrBookPage: null,
        latestSalePrice: null
      },
      crossCheck: {
        overallStatus: hasOfficialRecord ? 'ALL_MATCH' : 'REVIEW_NEEDED',
        summaryLabel: hasOfficialRecord ? 'SYNCED PACKAGE' : 'PARTIAL (NO MERGED RECORD)',
        checks: [],
        perRecord: []
      },
      selectedSale: null,
      cfnRecords: [],
      folderPath,
      files,
      whatsapp: createDefaultWhatsappState()
    };

    state.jobs.push(job);
    const jobCopy = clone(job);
    syncedJobs.push(jobCopy);
    touchedJobs.push(jobCopy);
    changed = true;
  }

  if (changed) {
    state.jobs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const upsertBatch = clone(touchedJobs);
    await persistAsync(() => db.upsertJobsBatch(upsertBatch));
  }

  return { syncedCount: syncedJobs.length, syncedJobs };
}

/**
 * List jobs (newest first) with optional search query and status filter, plus KPI metrics.
 */
function listJobs({ q = '', status = '' } = {}) {
  const sorted = [...state.jobs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const query = String(q || '').trim().toLowerCase();
  const statusFilter = String(status || '').trim().toUpperCase();

  const isCompletedJob = (job) => job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS';

  const kpis = {
    totalSearched: sorted.length,
    allMatchCount: sorted.filter(
      (j) => isCompletedJob(j) && j.crossCheck?.overallStatus === 'ALL_MATCH'
    ).length,
    totalDocuments: sorted.reduce((sum, j) => sum + (Array.isArray(j.files) ? j.files.length : 0), 0),
    activeQueueCount: sorted.filter((j) => j.status === 'RUNNING' || j.status === 'QUEUED').length
  };

  const filtered = sorted.filter((job) => {
    if (statusFilter && statusFilter !== 'ALL') {
      if (statusFilter === 'REVIEW_NEEDED') {
        if (!(isCompletedJob(job) && job.crossCheck?.overallStatus === 'REVIEW_NEEDED')) {
          return false;
        }
      } else if (job.status !== statusFilter) {
        return false;
      }
    }

    if (query) {
      const haystack = [
        job.address,
        job.sanitizedAddress,
        job.propertyInfo?.ownerName,
        job.propertyInfo?.folio,
        job.propertyInfo?.subdivision
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  return { jobs: clone(filtered), kpis };
}

/**
 * Retrieve a single job record by ID.
 */
function getJob(id) {
  const job = findJobRef(id);
  return job ? clone(job) : null;
}

async function getJobAsync(id) {
  const mem = getJob(id);
  if (mem) return mem;
  const dbJob = await db.getJobPayloadById(id);
  if (dbJob) {
    state.jobs.unshift(dbJob);
    state.jobs.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }
  return dbJob ? clone(dbJob) : null;
}

/**
 * Build a flat searchable list of generated documents across the shared Vault.
 */
function listVaultDocuments(q = '') {
  const query = String(q || '').trim().toLowerCase();
  const sorted = [...state.jobs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const items = [];

  for (const job of sorted) {
    for (const file of job.files || []) {
      if (query) {
        const hay = `${job.address} ${job.propertyInfo?.folio || ''} ${job.propertyInfo?.ownerName || ''} ${file.name} ${file.type}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      items.push({
        jobId: job.id,
        address: job.address,
        sanitizedAddress: job.sanitizedAddress,
        folio: job.propertyInfo?.folio || null,
        crossCheckStatus: job.crossCheck?.overallStatus || null,
        createdAt: job.createdAt,
        whatsapp: normalizeWhatsappState(job.whatsapp),
        ...file
      });
    }
  }

  return items;
}

/**
 * Re-evaluate Cross-Check status on a saved completed job that retains scraped CFN records.
 */
function reEvaluateJobCrossCheckInPlace(job) {
  if (!job || (job.status !== 'COMPLETED' && job.status !== 'COMPLETED_WITH_WARNINGS')) {
    return false;
  }
  if (!Array.isArray(job.cfnRecords) || job.cfnRecords.length === 0) {
    return false;
  }

  const legalLines = String(job.propertyInfo?.legalDescription || '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);

  const baseline = {
    propertyAddress: job.address || job.sanitizedAddress || '',
    ownerName: job.propertyInfo?.ownerName || '',
    folio: job.propertyInfo?.folio || '',
    fullLegalDescription: {
      lines: legalLines,
      fullText: legalLines.join(' ')
    }
  };

  const selectedSale = job.selectedSale || {
    orBookPage: job.propertyInfo?.latestOrBookPage || ''
  };

  const verification = buildCrossCheckVerification(baseline, selectedSale, job.cfnRecords);
  job.crossCheck = normalizeCrossCheck(verification);
  return true;
}

/**
 * Re-evaluate stored completed jobs (one ID or all) and persist updated Cross-Check statuses safely.
 */
async function refreshSavedVerifications(targetJobId = null) {
  let updatedCount = 0;
  const updatedJobs = [];
  for (const job of state.jobs) {
    if (targetJobId && job.id !== targetJobId) continue;
    if (reEvaluateJobCrossCheckInPlace(job)) {
      updatedCount += 1;
      updatedJobs.push(clone(job));
    }
  }

  if (updatedCount > 0) {
    await persistAsync(() => db.upsertJobsBatch(updatedJobs));
  }

  return { updatedCount };
}

function findJobRef(id) {
  return state.jobs.find((j) => j.id === id) || null;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

module.exports = {
  initStore,
  syncJobsFromDb,
  cleanupOrphanStagingDirs,
  createQueuedJob,
  resetJobForRerun,
  markJobRunning,
  recordJobProgressSync,
  scheduleProgressFlush,
  appendJobProgress,
  completeJob,
  setJobMergedPdf,
  recordJobWhatsappSuccess,
  recordJobWhatsappFailure,
  failJob,
  deleteJob,
  syncExistingDownloads,
  refreshSavedVerifications,
  listJobs,
  getJob,
  getJobAsync,
  listVaultDocuments,
  DOWNLOADS_ROOT,
  VAULT_ROOT,
  ensureVaultRoot,
  resolveVaultAddressDir,
  isAllowedPropertyFolder,
  STAGING_ROOT,
  HISTORY_FILE
};
