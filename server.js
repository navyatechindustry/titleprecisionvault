const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const { ZipArchive } = require('archiver');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const {
  runFullPropertyPipeline,
  sanitizeAddressFilename,
  TMP_OUTPUTS_DIR
} = require('./scrapers/miamidade');

const historyStore = require('./services/historyStore');
const errorStore = require('./services/errorStore');
const settingsStore = require('./services/settingsStore');
const whatsappService = require('./services/whatsappService');
const db = require('./services/db');
const requireAccess = require('./middleware/requireAccess');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const {
  DOWNLOADS_ROOT,
  ensureVaultRoot,
  resolveVaultAddressDir,
  isAllowedPropertyFolder
} = require('./services/vaultPaths');
const { createPropertyZipFile } = require('./services/zipPackager');
const {
  createMasterMergedPdf,
  getPdfPageCountSafe,
  resolveOrderedSourcePdfs
} = require('./services/pdfMerger');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.resolve(__dirname, 'public');

app.use(express.json({ limit: '1mb' }));
app.get('/activate.html', (_req, res) => res.redirect('/auth.html'));
app.use(express.static(PUBLIC_DIR));

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);

// --- Sequential In-Memory FIFO Queue (RAM Protection: 1 Brave browser at a time) ---
const fifoQueue = [];
let activeJobId = null;
let queueDraining = false;
const inFlightWhatsappJobs = new Set();
const inFlightErrorWhatsappAlerts = new Set();

// --- SSE Connected Dashboard Clients ({ res, sessionTokenHash, accessKeyId, role }) ---
const sseClients = new Set();

function writeSseFrame(res, eventName, payload) {
  if (!res || res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function broadcastSse(eventName, payload) {
  for (const client of sseClients) {
    if (client.res.writableEnded) continue;
    writeSseFrame(client.res, eventName, payload);
  }
}

function closeSseByAccessKey(accessKeyId) {
  if (!accessKeyId) return;
  for (const client of Array.from(sseClients)) {
    if (client.accessKeyId === accessKeyId) {
      sseClients.delete(client);
      try {
        client.res.end();
      } catch {
        // Ignore closed stream errors.
      }
    }
  }
}

function closeSseBySessionToken(rawToken) {
  if (!rawToken) return;
  const crypto = require('crypto');
  const hash = crypto.createHash('sha256').update(String(rawToken), 'utf8').digest('hex');
  for (const client of Array.from(sseClients)) {
    if (client.sessionTokenHash === hash) {
      sseClients.delete(client);
      try {
        client.res.end();
      } catch {
        // Ignore closed stream errors.
      }
    }
  }
}

app.locals.onAccessKeyRevoked = closeSseByAccessKey;
app.locals.onSessionLoggedOut = closeSseBySessionToken;

function broadcastJobsEvent(eventName, extra = {}) {
  broadcastSse(eventName, {
    ...extra,
    ...historyStore.listJobs(),
    errorSummary: errorStore.listErrors().summary
  });
}

function broadcastErrorsEvent(eventName, extra = {}) {
  broadcastSse(eventName, {
    ...extra,
    ...errorStore.listErrors()
  });
}

function enqueueJobId(id) {
  if (!fifoQueue.includes(id) && activeJobId !== id) {
    fifoQueue.push(id);
  }
  drainQueue();
}

async function drainQueue() {
  if (queueDraining) return;
  queueDraining = true;

  try {
    while (fifoQueue.length > 0) {
      const nextId = fifoQueue.shift();
      const job = historyStore.getJob(nextId);
      if (!job || job.status !== 'QUEUED') {
        continue;
      }

      activeJobId = nextId;
      const runningJob = await historyStore.markJobRunning(nextId);
      broadcastJobsEvent('job:started', { job: runningJob });

      let completedJob = null;
      let willAutoSendWhatsapp = false;
      let autoSendMergedTarget = null;

      try {
        const result = await runFullPropertyPipeline(job.address, {
          jobId: nextId,
          onProgress: (step, message) => {
            const progressRes = historyStore.recordJobProgressSync(nextId, step, message);
            if (progressRes?.job) {
              broadcastJobsEvent('job:progress', {
                job: progressRes.job,
                step,
                message
              });
              historyStore.scheduleProgressFlush(nextId, progressRes.stepChanged).catch((err) => {
                console.error(`[queue] Progress DB sync warning for ${nextId}:`, err.message);
              });
            }
          }
        });

        completedJob = await historyStore.completeJob(nextId, result);
        const warnings = Array.isArray(result.warnings) ? result.warnings : [];
        let autoResolvedCount = 0;

        if (warnings.length > 0) {
          for (const warn of warnings) {
            const savedError = await errorStore.addError({
              jobId: nextId,
              address: job.address,
              sanitizedAddress: completedJob.sanitizedAddress,
              failedStep: warn.failedStep || 'Document Image Download',
              errorCategory: warn.errorCategory || 'NETWORK_ERROR',
              message: warn.message,
              stack: warn.stack || '',
              failedUrl: warn.failedUrl || '',
              screenshotFile: warn.screenshotFile || null,
              partialData: warn.partialData || {}
            });
            broadcastErrorsEvent('error:created', { error: savedError });
          }
        } else {
          autoResolvedCount = await errorStore.resolveErrorsByAddress(completedJob.sanitizedAddress);
        }

        autoSendMergedTarget = resolveMasterMergedPdf(completedJob);
        willAutoSendWhatsapp = Boolean(
          completedJob &&
            autoSendMergedTarget &&
            whatsappService.isWhatsAppConfigured() &&
            settingsStore.getWhatsAppAutoSend()
        );

        if (willAutoSendWhatsapp) {
          const recipientDisplay = whatsappService.getFormattedRecipient();
          completedJob =
            (await historyStore.appendJobProgress(
              nextId,
              5,
              `Auto-sending Merged PDF to WhatsApp (${recipientDisplay})...`
            )) || completedJob;
        }

        broadcastJobsEvent('job:completed', {
          job: completedJob,
          whatsappSendingJobId: willAutoSendWhatsapp ? nextId : null
        });

        if (warnings.length === 0 && autoResolvedCount > 0) {
          broadcastErrorsEvent('error:updated');
        }
      } catch (err) {
        console.error(`[queue] Job ${nextId} ("${job.address}") failed:`, err.message);
        const diag = err.diagnostics || {
          jobId: nextId,
          address: job.address,
          sanitizedAddress: job.sanitizedAddress,
          failedStep: 'PA Profile Load',
          message: err.message || 'Automation job failed.',
          stack: err.stack || '',
          failedUrl: '',
          screenshotFile: null,
          partialData: {},
          cleanedUpOnFailure: true
        };
        const savedError = await errorStore.addError({
          ...diag,
          cleanedUpOnFailure: diag.cleanedUpOnFailure !== false
        });
        let failedJob = await historyStore.failJob(nextId, err.message, diag.failedStep);
        broadcastJobsEvent('job:failed', {
          job: failedJob,
          error: savedError
        });
        broadcastErrorsEvent('error:created', { error: savedError });

        // Queue-safe inner try/catch: WhatsApp alert failure never crashes server or blocks next job.
        if (whatsappService.isWhatsAppConfigured() && settingsStore.getWhatsAppAutoSend()) {
          try {
            await deliverErrorAlertOnWhatsapp(savedError, failedJob);
            failedJob =
              (await historyStore.appendJobProgress(
                nextId,
                failedJob?.currentStep || 1,
                'Admin alerted on WhatsApp about this failure.'
              )) || failedJob;
            broadcastJobsEvent('job:updated', { job: failedJob });
          } catch (waErr) {
            await historyStore
              .appendJobProgress(
                nextId,
                failedJob?.currentStep || 1,
                `WhatsApp admin error alert failed: ${waErr.message}`
              )
              .catch(() => {});
            const refreshedFail = historyStore.getJob(nextId) || failedJob;
            broadcastJobsEvent('job:updated', { job: refreshedFail });
          }
        }
      }

      // Scraper pipeline is finished (job is COMPLETED or FAILED on disk); release activeJobId
      // before post-completion WhatsApp delivery so manual endpoints see the accurate job state.
      activeJobId = null;

      // Isolated Rollback-Safe Post-Completion WhatsApp Delivery:
      // Runs ONLY AFTER files are committed and the job is marked COMPLETED.
      try {
        if (completedJob && willAutoSendWhatsapp && autoSendMergedTarget) {
          const recipientDisplay = whatsappService.getFormattedRecipient();
          inFlightWhatsappJobs.add(nextId);
          broadcastJobsEvent('whatsapp:sending', {
            jobId: nextId,
            job: completedJob,
            recipient: recipientDisplay
          });

          try {
            const delivery = await deliverJobMergedPdfOnWhatsapp(completedJob, autoSendMergedTarget);
            await historyStore.appendJobProgress(nextId, 5, 'Merged PDF delivered on WhatsApp');
            const updatedJob = await historyStore.recordJobWhatsappSuccess(nextId, delivery);
            broadcastJobsEvent('whatsapp:sent', {
              jobId: nextId,
              job: updatedJob,
              delivery
            });
          } catch (waErr) {
            console.error(`[whatsapp] Auto-send failed for job ${nextId}:`, waErr.message);
            await historyStore.appendJobProgress(
              nextId,
              5,
              `WhatsApp auto-send failed: ${waErr.message}`
            );
            const updatedJob = await historyStore.recordJobWhatsappFailure(
              nextId,
              waErr.message,
              recipientDisplay
            );
            broadcastJobsEvent('whatsapp:failed', {
              jobId: nextId,
              job: updatedJob,
              error: waErr.message
            });
          } finally {
            inFlightWhatsappJobs.delete(nextId);
          }
        }
      } finally {
        activeJobId = null;
      }
    }
  } finally {
    queueDraining = false;
  }
}

// --- Security Helpers ---
function isValidJobId(rawId) {
  return typeof rawId === 'string' && /^[a-zA-Z0-9_-]{3,80}$/.test(rawId.trim());
}

function findPdfInDirs(dirs, safeName) {
  for (const dir of dirs) {
    const fullPath = path.resolve(dir, safeName);
    const rel = path.relative(dir, fullPath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return fullPath;
    }
  }
  return null;
}

function resolveJobFilePath(job, rawFilename) {
  if (!job || typeof rawFilename !== 'string' || !rawFilename.trim()) {
    return null;
  }

  const trimmed = rawFilename.trim();
  const baseName = path.basename(trimmed);
  if (baseName !== trimmed || !baseName.toLowerCase().endsWith('.pdf')) {
    return null;
  }

  const fullPath = findPdfInDirs(getCandidateJobDirs(job), baseName);
  return fullPath ? { fullPath, baseName } : null;
}

function collectJobPdfFiles(job) {
  const dirs = getCandidateJobDirs(job);
  const seenNames = new Set();
  const files = [];

  for (const dir of dirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.pdf')) continue;
      if (seenNames.has(entry.name)) continue;
      const fullPath = path.resolve(dir, entry.name);
      const rel = path.relative(dir, fullPath);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      seenNames.add(entry.name);
      files.push({ fullPath, baseName: entry.name });
    }
  }

  return files;
}

function resolveExistingPropertyFolder(job) {
  if (!job) return null;
  if (job.folderPath && isAllowedPropertyFolder(job.folderPath)) {
    const resolved = path.resolve(job.folderPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  }
  if (job.sanitizedAddress) {
    const vaultDir = resolveVaultAddressDir(job.sanitizedAddress);
    if (fs.existsSync(vaultDir) && fs.statSync(vaultDir).isDirectory()) {
      return vaultDir;
    }
    const legacyDir = path.join(DOWNLOADS_ROOT, path.basename(String(job.sanitizedAddress).trim()));
    if (isAllowedPropertyFolder(legacyDir) && fs.existsSync(legacyDir) && fs.statSync(legacyDir).isDirectory()) {
      return path.resolve(legacyDir);
    }
  }
  return null;
}

function getCandidateJobDirs(job) {
  const dirs = [];
  const pushIfValidDir = (dirPath) => {
    if (!dirPath) return;
    const resolved = path.resolve(dirPath);
    if (!dirs.includes(resolved) && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      dirs.push(resolved);
    }
  };

  if (job?.folderPath && isAllowedPropertyFolder(job.folderPath)) {
    pushIfValidDir(job.folderPath);
  }
  if (job?.sanitizedAddress) {
    const sanitizedBase = path.basename(String(job.sanitizedAddress).trim());
    if (sanitizedBase) {
      pushIfValidDir(resolveVaultAddressDir(sanitizedBase));
      const legacyDownloadsDir = path.join(DOWNLOADS_ROOT, sanitizedBase);
      if (isAllowedPropertyFolder(legacyDownloadsDir)) {
        pushIfValidDir(legacyDownloadsDir);
      }
    }
  }
  if (job?.id) {
    const tmpJobDir = path.resolve(TMP_OUTPUTS_DIR, job.id);
    const tmpRel = path.relative(TMP_OUTPUTS_DIR, tmpJobDir);
    if (tmpRel && !tmpRel.startsWith('..') && !path.isAbsolute(tmpRel)) {
      pushIfValidDir(tmpJobDir);
    }
  }
  return dirs;
}

function resolveMasterMergedPdf(job) {
  if (!job) return null;

  const mergedFileEntry = (job.files || []).find((f) => f.type === 'master_merged') || null;
  const preferredName = job.masterMerged?.filename || mergedFileEntry?.name || null;
  const pageCount = mergedFileEntry?.pageCount || job.masterMerged?.pageCount || null;
  const dirs = getCandidateJobDirs(job);

  if (preferredName) {
    const safePreferred = path.basename(String(preferredName).trim());
    if (safePreferred === String(preferredName).trim() && safePreferred.toLowerCase().endsWith('.pdf')) {
      const fullPath = findPdfInDirs(dirs, safePreferred);
      if (fullPath) {
        return { fullPath, filename: safePreferred, pageCount };
      }
    }
  }

  for (const dir of dirs) {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /^merged_.*\.pdf$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = findPdfInDirs([dir], entry.name);
      if (fullPath) {
        return { fullPath, filename: entry.name, pageCount };
      }
    }
  }

  return null;
}

async function deliverJobMergedPdfOnWhatsapp(job, resolvedMerged) {
  const pageCount =
    resolvedMerged.pageCount ||
    (await getPdfPageCountSafe(resolvedMerged.fullPath)) ||
    'N/A';
  const verificationStatus =
    job.crossCheck?.summaryLabel || job.crossCheck?.overallStatus || 'COMPLETED';

  return whatsappService.sendMergedPdfToWhatsApp({
    pdfPath: resolvedMerged.fullPath,
    filename: resolvedMerged.filename,
    address: job.address || job.sanitizedAddress || 'Unknown Address',
    ownerName: job.propertyInfo?.ownerName || 'Unknown Owner',
    folio: job.propertyInfo?.folio || 'N/A',
    verificationStatus,
    pageCount
  });
}

async function deliverErrorAlertOnWhatsapp(errEntry, fallbackJob = null) {
  const linkedJob = fallbackJob || (errEntry.jobId ? historyStore.getJob(errEntry.jobId) : null);
  const ownerName = errEntry.partialData?.ownerName || linkedJob?.propertyInfo?.ownerName || null;
  const folio = errEntry.partialData?.folio || linkedJob?.propertyInfo?.folio || null;
  const recipientDisplay = whatsappService.getFormattedRecipient();

  try {
    const delivery = await whatsappService.sendErrorAlertToWhatsApp({
      address: errEntry.address || linkedJob?.address || 'Unknown Address',
      ownerName,
      folio,
      failedStep: errEntry.failedStep,
      errorCategory: errEntry.errorCategory,
      errorMessage: errEntry.message,
      cleanedUpOnFailure: errEntry.cleanedUpOnFailure !== false
    });
    const updatedError = await errorStore.recordErrorWhatsappSuccess(errEntry.id, delivery);
    broadcastErrorsEvent('error:updated', { error: updatedError });
    return { success: true, delivery, errorRecord: updatedError };
  } catch (err) {
    console.error(`[whatsapp] Error alert failed for ${errEntry.id}:`, err.message);
    const updatedError = await errorStore.recordErrorWhatsappFailure(
      errEntry.id,
      err.message,
      recipientDisplay
    );
    broadcastErrorsEvent('error:updated', { error: updatedError });
    err.updatedError = updatedError;
    throw err;
  }
}

// --- API Routes ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, activeJobId, queuedCount: fifoQueue.length });
});

app.get('/api/events', requireAccess, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  if (!activeJobId && fifoQueue.length === 0) {
    try {
      await historyStore.syncJobsFromDb();
    } catch (err) {
      console.error('[GET /api/events] Turso sync fallback to memory:', err.message);
    }
  }

  if (res.writableEnded || req.destroyed) return;

  const clientEntry = {
    res,
    sessionTokenHash: req.session.token_hash,
    accessKeyId: req.session.access_key_id || null,
    role: req.session.role
  };
  sseClients.add(clientEntry);

  writeSseFrame(res, 'snapshot', {
    ...historyStore.listJobs(),
    errorSummary: errorStore.listErrors().summary,
    whatsappConfig: whatsappService.getPublicWhatsAppConfig(settingsStore.getWhatsAppAutoSend())
  });

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(clientEntry);
  });
});

app.get('/api/jobs', requireAccess, async (req, res) => {
  try {
    if (!activeJobId && fifoQueue.length === 0) {
      await historyStore.syncJobsFromDb();
    }
  } catch (err) {
    console.error('[GET /api/jobs] Turso read error (serving cached jobs):', err.message);
  }

  const q = typeof req.query?.q === 'string' ? req.query.q : '';
  const status = typeof req.query?.status === 'string' ? req.query.status : '';
  return res.json(historyStore.listJobs({ q, status }));
});

app.get('/api/jobs/:id', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  try {
    const job = await historyStore.getJobAsync(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Search job not found.' });
    }
    return res.json({ job });
  } catch (err) {
    console.error('[GET /api/jobs/:id] Database lookup failed:', err.message);
    return res.status(500).json({ error: 'Failed to retrieve job record from database.' });
  }
});

async function handleEnqueueJobs(req, res) {
  let rawAddresses = [];

  if (Array.isArray(req.body?.addresses)) {
    rawAddresses = req.body.addresses;
  } else if (typeof req.body?.address === 'string') {
    rawAddresses = [req.body.address];
  }

  const cleanedAddresses = rawAddresses
    .map((a) => String(a || '').trim())
    .filter((a) => a.length > 0);

  if (cleanedAddresses.length === 0) {
    return res.status(400).json({
      success: false,
      error: 'Please enter at least one valid Miami-Dade property address.'
    });
  }

  if (cleanedAddresses.length > 50) {
    return res.status(400).json({
      success: false,
      error: 'Batch submissions are limited to 50 addresses at a time.'
    });
  }

  const invalid = cleanedAddresses.find((a) => a.length < 4 || a.length > 200);
  if (invalid) {
    return res.status(400).json({
      success: false,
      error: `Invalid address "${invalid}": must be between 4 and 200 characters.`
    });
  }

  try {
    const createdJobs = [];
    for (const addr of cleanedAddresses) {
      const job = await historyStore.createQueuedJob(addr);
      createdJobs.push(job);
      enqueueJobId(job.id);
    }

    if (createdJobs[0]) {
      broadcastJobsEvent('job:queued', { jobs: createdJobs });
    }

    return res.status(202).json({
      success: true,
      jobId: createdJobs[0].id,
      job: createdJobs[0],
      jobs: createdJobs
    });
  } catch (err) {
    console.error('[POST /api/jobs]', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to enqueue property search job.'
    });
  }
}

app.post('/api/jobs', requireAccess, handleEnqueueJobs);
app.post('/api/search', requireAccess, handleEnqueueJobs);

app.post('/api/jobs/:id/rerun', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const existing = historyStore.getJob(req.params.id);
  if (!existing) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  if (existing.status === 'RUNNING' || existing.status === 'QUEUED') {
    return res.status(409).json({ error: 'This job is already queued or running.' });
  }

  const staleStagingDir = path.join(TMP_OUTPUTS_DIR, '_staging', existing.id);
  await fs.promises
    .rm(staleStagingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    .catch(() => {});

  const updated = await historyStore.resetJobForRerun(existing.id);
  enqueueJobId(updated.id);
  broadcastJobsEvent('job:queued', { jobs: [updated] });

  return res.status(202).json({ success: true, job: updated });
});

app.post('/api/jobs/:id/build-merged-pdf', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const job = historyStore.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  if (job.status === 'RUNNING' || job.status === 'QUEUED' || activeJobId === job.id) {
    return res.status(409).json({ error: 'Cannot generate merged PDF while job is queued or running.' });
  }
  if (job.status === 'FAILED') {
    return res.status(400).json({ error: 'Cannot build a merged PDF for a failed run. Re-run the search instead.' });
  }

  const addressDir =
    job.folderPath && isAllowedPropertyFolder(job.folderPath)
      ? path.resolve(job.folderPath)
      : resolveVaultAddressDir(job.sanitizedAddress || job.address);
  const tmpJobDir = path.resolve(TMP_OUTPUTS_DIR, job.id);

  const candidateDirs = getCandidateJobDirs(job);
  if (candidateDirs.length === 0) {
    return res.status(404).json({ error: 'No generated PDF directory exists on disk for this search.' });
  }

  let orderedSourcePaths = [];
  for (const dir of candidateDirs) {
    const found = resolveOrderedSourcePdfs({ sourceDir: dir });
    if (found.length > 0) {
      orderedSourcePaths = found.map((f) => f.filePath);
      break;
    }
  }

  if (orderedSourcePaths.length === 0) {
    return res.status(400).json({ error: 'No finalized Detailed Report or Official Record PDFs found to merge.' });
  }

  const mergeStagingDir = path.join(TMP_OUTPUTS_DIR, '_staging', `merge-${job.id}-${Date.now()}`);
  fs.mkdirSync(mergeStagingDir, { recursive: true });

  try {
    const mergedResult = await createMasterMergedPdf({
      stagingDir: mergeStagingDir,
      ownerName: job.propertyInfo?.ownerName || '',
      address: job.sanitizedAddress || job.address,
      orderedPdfPaths: orderedSourcePaths
    });

    ensureVaultRoot();
    fs.mkdirSync(addressDir, { recursive: true });
    fs.copyFileSync(mergedResult.filePath, path.join(addressDir, mergedResult.filename));
    fs.mkdirSync(tmpJobDir, { recursive: true });
    fs.copyFileSync(mergedResult.filePath, path.join(tmpJobDir, mergedResult.filename));

    // Keep the property folder .zip bundle up to date on disk.
    const zipFilename = `${sanitizeAddressFilename(job.sanitizedAddress || job.address)}.zip`;
    const pdfsForZip = collectJobPdfFiles({ ...job, folderPath: addressDir });
    if (pdfsForZip.length > 0) {
      const stagedZipPath = path.join(mergeStagingDir, zipFilename);
      await createPropertyZipFile({
        outputPath: stagedZipPath,
        sourceFiles: pdfsForZip.map((f) => ({ filePath: f.fullPath, name: f.baseName }))
      });
      fs.copyFileSync(stagedZipPath, path.join(addressDir, zipFilename));
      fs.copyFileSync(stagedZipPath, path.join(tmpJobDir, zipFilename));
    }

    const committedMeta = {
      filename: mergedResult.filename,
      filePath: addressDir
        ? path.join(addressDir, mergedResult.filename)
        : path.join(tmpJobDir, mergedResult.filename),
      pageCount: mergedResult.pageCount,
      sizeBytes: mergedResult.sizeBytes,
      sourceFiles: mergedResult.sourceFiles
    };

    const updatedJob = await historyStore.setJobMergedPdf(job.id, committedMeta);
    broadcastForJob('job:updated', updatedJob || job, { job: updatedJob });

    return res.json({
      success: true,
      job: updatedJob,
      mergedFile: committedMeta
    });
  } catch (err) {
    console.error(`[POST /api/jobs/${job.id}/build-merged-pdf]`, err);
    return res.status(500).json({ error: err.message || 'Failed to build Master Merged PDF.' });
  } finally {
    await fs.promises
      .rm(mergeStagingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      .catch(() => {});
  }
});

// --- WhatsApp Cloud API Routes ---
app.get('/api/whatsapp/config', requireAccess, (_req, res) => {
  res.json(whatsappService.getPublicWhatsAppConfig(settingsStore.getWhatsAppAutoSend()));
});

app.patch('/api/whatsapp/config', requireAccess, async (req, res) => {
  try {
    const current = settingsStore.getWhatsAppAutoSend();
    let nextValue;
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'autoSendEnabled')) {
      if (typeof req.body.autoSendEnabled !== 'boolean') {
        return res.status(400).json({ success: false, error: 'autoSendEnabled must be a boolean.' });
      }
      nextValue = req.body.autoSendEnabled;
    } else {
      nextValue = !current;
    }

    await settingsStore.setWhatsAppAutoSend(nextValue);
    const configPayload = whatsappService.getPublicWhatsAppConfig(nextValue);
    broadcastSse('whatsapp:config', { whatsappConfig: configPayload });
    return res.json({ success: true, ...configPayload });
  } catch (err) {
    console.error('[PATCH /api/whatsapp/config]', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to update WhatsApp config.' });
  }
});

app.post('/api/jobs/:id/whatsapp', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ success: false, error: 'Invalid job ID format.' });
  }

  const job = historyStore.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ success: false, error: 'Search job not found.' });
  }

  if (job.status === 'RUNNING' || job.status === 'QUEUED' || activeJobId === job.id) {
    return res.status(409).json({
      success: false,
      error: 'Cannot send via WhatsApp while this job is still queued or running.'
    });
  }

  if (inFlightWhatsappJobs.has(job.id)) {
    return res.status(409).json({
      success: false,
      error: 'A WhatsApp delivery is already in progress for this property.'
    });
  }

  const resolvedMerged = resolveMasterMergedPdf(job);
  if (!resolvedMerged) {
    return res.status(404).json({
      success: false,
      error: 'Master Merged PDF not found in Title Precision Vault or tmp_outputs. Generate Merged PDF first.'
    });
  }

  const recipientDisplay = whatsappService.getFormattedRecipient();
  inFlightWhatsappJobs.add(job.id);
  try {
    const delivery = await deliverJobMergedPdfOnWhatsapp(job, resolvedMerged);
    const updatedJob = await historyStore.recordJobWhatsappSuccess(job.id, delivery);
    broadcastJobsEvent('whatsapp:sent', {
      jobId: job.id,
      job: updatedJob,
      delivery
    });

    return res.json({
      success: true,
      job: updatedJob,
      whatsapp: updatedJob.whatsapp,
      messageId: delivery.messageId,
      mediaId: delivery.mediaId,
      filename: delivery.filename,
      recipient: delivery.recipient
    });
  } catch (err) {
    console.error(`[POST /api/jobs/${job.id}/whatsapp]`, err.message);
    const updatedJob = await historyStore.recordJobWhatsappFailure(
      job.id,
      err.message,
      recipientDisplay
    );
    broadcastJobsEvent('whatsapp:failed', {
      jobId: job.id,
      job: updatedJob,
      error: err.message
    });

    const statusCode = Number(err.statusCode) || 502;
    return res.status(statusCode).json({
      success: false,
      error: err.message || 'Failed to send Merged PDF on WhatsApp.',
      code: err.metaCode || null,
      job: updatedJob,
      whatsapp: updatedJob?.whatsapp || null
    });
  } finally {
    inFlightWhatsappJobs.delete(job.id);
  }
});

app.delete('/api/jobs/:id', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const existing = historyStore.getJob(req.params.id);
  if (!existing) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  if (existing.status === 'RUNNING' || activeJobId === existing.id) {
    return res.status(409).json({ error: 'Cannot delete a currently running job.' });
  }

  const qIdx = fifoQueue.indexOf(existing.id);
  if (qIdx !== -1) {
    fifoQueue.splice(qIdx, 1);
  }

  const deleteFiles = req.query?.deleteFiles === '1' || req.body?.deleteFiles === true;
  const removed = await historyStore.deleteJob(existing.id, { deleteFiles });
  broadcastJobsEvent('job:deleted', { id: existing.id });

  return res.json({ success: true, deleted: removed });
});

function handleJobFileDownload(req, res) {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const job = historyStore.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  const resolved = resolveJobFilePath(job, req.params.filename);
  if (!resolved) {
    return res.status(404).json({ error: 'Requested PDF file not found.' });
  }

  const dispositionType = req.query?.download === '1' ? 'attachment' : 'inline';
  const safeHeaderName = resolved.baseName.replace(/["\r\n]/g, '');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${dispositionType}; filename="${safeHeaderName}"`);
  return res.sendFile(resolved.fullPath);
}

app.get('/api/jobs/:id/files/:filename', requireAccess, handleJobFileDownload);
app.get('/api/files/:id/:filename', requireAccess, handleJobFileDownload);

app.get('/api/jobs/:id/zip', requireAccess, (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const job = historyStore.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  const files = collectJobPdfFiles(job);
  if (files.length === 0) {
    return res.status(404).json({ error: 'No generated PDF documents exist for this job.' });
  }

  const zipName = `${sanitizeAddressFilename(job.sanitizedAddress || job.address)}.zip`.replace(/["\r\n]/g, '');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

  const maxPdfMtimeMs = files.reduce((latest, f) => {
    try {
      const mtime = fs.statSync(f.fullPath).mtimeMs;
      return mtime > latest ? mtime : latest;
    } catch {
      return latest;
    }
  }, 0);

  for (const dir of getCandidateJobDirs(job)) {
    const prebuiltZip = path.resolve(dir, zipName);
    const rel = path.relative(dir, prebuiltZip);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && fs.existsSync(prebuiltZip)) {
      const st = fs.statSync(prebuiltZip);
      if (st.isFile() && st.size > 0 && st.mtimeMs >= maxPdfMtimeMs) {
        return res.sendFile(prebuiltZip);
      }
    }
  }

  const archive = new ZipArchive({ zlib: { level: 9 } });
  archive.on('error', (err) => {
    console.error('[GET /api/jobs/:id/zip]', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to build ZIP archive.' });
    } else {
      res.destroy(err);
    }
  });

  archive.pipe(res);
  for (const file of files) {
    archive.file(file.fullPath, { name: file.baseName });
  }
  archive.finalize();
});

app.post('/api/jobs/:id/open-folder', requireAccess, (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid job ID format.' });
  }

  const job = historyStore.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: 'Search job not found.' });
  }

  const resolvedFolder = resolveExistingPropertyFolder(job);
  if (!resolvedFolder) {
    return res.status(404).json({
      error: 'Property folder in Downloads/Title Precision Vault does not exist on disk yet.'
    });
  }

  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('explorer.exe', [resolvedFolder], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [resolvedFolder], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [resolvedFolder], { detached: true, stdio: 'ignore' });
    }
    child.unref();
    return res.json({ success: true, folderPath: resolvedFolder });
  } catch (err) {
    return res.status(500).json({ error: `Unable to open local folder: ${err.message}` });
  }
});

app.post('/api/sync-downloads', requireAccess, async (_req, res) => {
  try {
    const syncResult = await historyStore.syncExistingDownloads();
    const listData = historyStore.listJobs();
    broadcastJobsEvent('history:synced', syncResult);
    return res.json({ success: true, ...syncResult, ...listData });
  } catch (err) {
    console.error('[POST /api/sync-downloads]', err);
    return res.status(500).json({ error: err.message || 'Failed to sync Downloads folder.' });
  }
});

app.post('/api/jobs/refresh-verification', requireAccess, async (req, res) => {
  try {
    const targetJobId =
      typeof req.body?.jobId === 'string' && isValidJobId(req.body.jobId) ? req.body.jobId.trim() : null;
    const result = await historyStore.refreshSavedVerifications(targetJobId);
    const listData = historyStore.listJobs();
    broadcastJobsEvent('history:synced', result);
    return res.json({ success: true, ...result, ...listData });
  } catch (err) {
    console.error('[POST /api/jobs/refresh-verification]', err);
    return res.status(500).json({ error: err.message || 'Failed to refresh cross-check verifications.' });
  }
});

app.get('/api/vault', requireAccess, async (req, res) => {
  try {
    if (!activeJobId && fifoQueue.length === 0) {
      await historyStore.syncJobsFromDb();
    }
  } catch (err) {
    console.error('[GET /api/vault] Turso read error (serving cached vault):', err.message);
  }
  const q = typeof req.query?.q === 'string' ? req.query.q : '';
  return res.json({
    documents: historyStore.listVaultDocuments(q)
  });
});

// --- Error Diagnostics Routes ---
app.get('/api/errors', requireAccess, (req, res) => {
  const address = typeof req.query?.address === 'string' ? req.query.address : '';
  const category = typeof req.query?.category === 'string' ? req.query.category : '';
  const step = typeof req.query?.step === 'string' ? req.query.step : '';
  const resolved = typeof req.query?.resolved === 'string' ? req.query.resolved : '';
  res.json(
    errorStore.listErrors({
      address,
      category,
      step,
      resolved
    })
  );
});

app.get('/api/errors/grouped', requireAccess, (req, res) => {
  const address = typeof req.query?.address === 'string' ? req.query.address : '';
  const category = typeof req.query?.category === 'string' ? req.query.category : '';
  const step = typeof req.query?.step === 'string' ? req.query.step : '';
  const resolved = typeof req.query?.resolved === 'string' ? req.query.resolved : '';
  res.json(
    errorStore.getGroupedErrors({
      address,
      category,
      step,
      resolved
    })
  );
});

app.get('/api/errors/screenshots/:filename', requireAccess, (req, res) => {
  const rawName = typeof req.params?.filename === 'string' ? req.params.filename.trim() : '';
  const baseName = path.basename(rawName);
  if (!baseName || baseName !== rawName || !baseName.toLowerCase().endsWith('.png')) {
    return res.status(400).json({ error: 'Invalid screenshot filename.' });
  }

  if (!errorStore.hasScreenshotFile(baseName)) {
    return res.status(404).json({ error: 'Failure screenshot not found.' });
  }

  const fullPath = path.resolve(errorStore.SCREENSHOTS_DIR, baseName);
  const rel = path.relative(errorStore.SCREENSHOTS_DIR, fullPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return res.status(400).json({ error: 'Invalid screenshot path.' });
  }

  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return res.status(404).json({ error: 'Failure screenshot not found.' });
  }

  res.setHeader('Content-Type', 'image/png');
  return res.sendFile(fullPath);
});

app.patch('/api/errors/:id/resolve', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid error ID format.' });
  }

  const existing = errorStore.getError(req.params.id);
  if (!existing) {
    return res.status(404).json({ error: 'Error log entry not found.' });
  }

  const explicitResolved = typeof req.body?.resolved === 'boolean' ? req.body.resolved : undefined;
  const updated = await errorStore.setErrorResolved(req.params.id, explicitResolved);
  if (!updated) {
    return res.status(404).json({ error: 'Error log entry not found.' });
  }

  const scopedList = errorStore.listErrors();
  broadcastErrorsEvent('error:updated', { error: updated });
  return res.json({ success: true, error: updated, summary: scopedList.summary });
});

app.post('/api/errors/:id/whatsapp', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ success: false, error: 'Invalid error ID format.' });
  }

  const errEntry = errorStore.getError(req.params.id);
  if (!errEntry) {
    return res.status(404).json({ success: false, error: 'Error log entry not found.' });
  }

  if (inFlightErrorWhatsappAlerts.has(errEntry.id)) {
    return res.status(409).json({
      success: false,
      error: 'A WhatsApp alert is already being sent for this error.'
    });
  }

  inFlightErrorWhatsappAlerts.add(errEntry.id);
  try {
    const result = await deliverErrorAlertOnWhatsapp(errEntry);
    const scopedSummary = errorStore.listErrors().summary;
    return res.json({
      success: true,
      error: result.errorRecord,
      delivery: result.delivery,
      summary: scopedSummary
    });
  } catch (err) {
    const statusCode = Number(err.statusCode) || 502;
    const scopedSummary = errorStore.listErrors().summary;
    return res.status(statusCode).json({
      success: false,
      error: err.message || 'Failed to send WhatsApp error alert.',
      code: err.metaCode || null,
      errorRecord: err.updatedError || errorStore.getError(errEntry.id),
      summary: scopedSummary
    });
  } finally {
    inFlightErrorWhatsappAlerts.delete(errEntry.id);
  }
});

app.delete('/api/errors/:id', requireAccess, async (req, res) => {
  if (!isValidJobId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid error ID format.' });
  }

  const existing = errorStore.getError(req.params.id);
  if (!existing) {
    return res.status(404).json({ error: 'Error log entry not found.' });
  }

  const deleted = await errorStore.deleteError(req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Error log entry not found.' });
  }

  const scopedSummary = errorStore.listErrors().summary;
  broadcastErrorsEvent('error:deleted', { id: existing.id });
  return res.json({ success: true, deleted, summary: scopedSummary });
});

app.delete('/api/errors', requireAccess, async (req, res) => {
  if (req.query?.resolved !== 'true') {
    return res.status(400).json({ error: 'Specify ?resolved=true to clear resolved error logs.' });
  }

  const removedCount = await errorStore.deleteResolvedErrors();
  const scopedList = errorStore.listErrors();
  broadcastErrorsEvent('error:deleted');
  return res.json({ success: true, removedCount, summary: scopedList.summary });
});

// --- Server Initialization ---
async function startServer() {
  await db.initDb();
  ensureVaultRoot();
  const pendingQueuedIds = await historyStore.initStore();
  await errorStore.initErrorStore();
  settingsStore.initSettingsStore();
  const orphansCleaned = await historyStore.cleanupOrphanStagingDirs();
  if (orphansCleaned > 0) {
    console.log(`[startup] Cleaned ${orphansCleaned} orphaned staging folder(s) in tmp_outputs/_staging.`);
  }
  await historyStore.syncExistingDownloads();
  await historyStore.refreshSavedVerifications();

  for (const id of pendingQueuedIds) {
    enqueueJobId(id);
  }

  function getLanIpv4Addresses() {
    const nets = os.networkInterfaces();
    const candidates = [];
    for (const [ifaceName, entries] of Object.entries(nets)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || entry.internal) continue;
        const isV4 = entry.family === 'IPv4' || entry.family === 4;
        if (!isV4 || !entry.address) continue;
        if (entry.address.startsWith('169.254.')) continue;
        const isPrivateLan =
          entry.address.startsWith('192.168.') ||
          entry.address.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(entry.address);
        const isWifiOrLan = /wi-fi|wifi|wlan|wireless/i.test(ifaceName);
        const isVirtualAdapter =
          /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker|Loopback|Tailscale|ZeroTier/i.test(ifaceName) ||
          entry.address.startsWith('192.168.56.');
        candidates.push({
          ifaceName,
          address: entry.address,
          score: (isPrivateLan ? 10 : 0) + (isWifiOrLan ? 6 : 0) - (isVirtualAdapter ? 12 : 0)
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates;
  }

  app.listen(PORT, '0.0.0.0', () => {
    const lanList = getLanIpv4Addresses();
    const primaryLan = lanList[0]?.address;
    console.log('');
    console.log('Title Precision Vault ready:');
    console.log(`  Local:   http://localhost:${PORT}`);
    if (primaryLan) {
      console.log(`  Mobile:  http://${primaryLan}:${PORT}  (open on phone on same Wi-Fi)`);
    } else {
      console.log(`  Mobile:  Connect to same Wi-Fi and open http://<your-pc-ip>:${PORT}`);
    }
    if (lanList.length > 1) {
      console.log(
        `  Other adapters: ${lanList
          .slice(1)
          .map((item) => `${item.ifaceName}: http://${item.address}:${PORT}`)
          .join(' | ')}`
      );
    }
    console.log('');
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { app, startServer };
