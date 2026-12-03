const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const { runOfficialRecordsProcess, extractLegalTokens } = require('./miamidadeClerk');
const { createMasterMergedPdf } = require('../services/pdfMerger');
const { ensureVaultRoot, resolveVaultAddressDir } = require('../services/vaultPaths');
const { createPropertyZipFile } = require('../services/zipPackager');
const {
  classifyErrorCategory,
  initErrorStore,
  addError,
  SCREENSHOTS_DIR
} = require('../services/errorStore');

const DEFAULT_BRAVE_PATH = 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe';
const TMP_OUTPUTS_DIR = path.resolve(__dirname, '..', 'tmp_outputs');
const STAGING_ROOT = path.join(TMP_OUTPUTS_DIR, '_staging');

/**
 * Remove a file or directory with Windows-safe retries after browser locks are released.
 */
async function removePathWithRetries(targetPath) {
  if (!targetPath) return;
  try {
    await fs.promises.rm(targetPath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200
    });
  } catch {
    // Ignore already-deleted paths during cleanup.
  }
}

/**
 * Clean up all staged/temporary files created during a failed run without touching Title Precision Vault or pre-existing folders.
 */
async function cleanupFailedRun({
  stagingDir,
  jobTmpDir,
  addressDir,
  addressDirExistedBeforeRun = true,
  createdFiles = [],
  committedFiles = []
}) {
  await removePathWithRetries(stagingDir);
  await removePathWithRetries(jobTmpDir);

  for (const filePath of [...createdFiles, ...committedFiles]) {
    if (!filePath) continue;
    const resolved = path.resolve(filePath);
    const inStaging = stagingDir && resolved.startsWith(path.resolve(stagingDir));
    const inJobTmp = jobTmpDir && resolved.startsWith(path.resolve(jobTmpDir));
    const inAddressDir = addressDir && resolved.startsWith(path.resolve(addressDir));
    if (inStaging || inJobTmp || (inAddressDir && !addressDirExistedBeforeRun)) {
      await removePathWithRetries(resolved);
    }
  }

  // Only remove Title Precision Vault/<sanitizedAddress> if this failed run created it and it is now empty.
  if (!addressDirExistedBeforeRun && addressDir && fs.existsSync(addressDir)) {
    try {
      const remaining = fs.readdirSync(addressDir);
      if (remaining.length === 0) {
        await removePathWithRetries(addressDir);
      }
    } catch {
      // Ignore cleanup stat errors.
    }
  }
}

/**
 * Copy finalized PDFs & ZIP from stagingDir into Downloads/Title Precision Vault/<sanitizedAddress>/ and tmp_outputs/<jobId>/ on full success.
 */
async function commitStagedOutputs({
  stagingDir,
  addressDir,
  jobTmpDir,
  stagedFilenames,
  committedFiles
}) {
  const uniqueNames = Array.from(new Set(stagedFilenames.filter(Boolean)));
  for (const name of uniqueNames) {
    const srcPath = path.join(stagingDir, name);
    if (!fs.existsSync(srcPath) || fs.statSync(srcPath).size === 0) {
      throw new Error(`Expected staged output is missing or empty before commit: ${name}`);
    }
  }

  ensureVaultRoot();
  fs.mkdirSync(addressDir, { recursive: true });
  fs.mkdirSync(jobTmpDir, { recursive: true });

  for (const name of uniqueNames) {
    const srcPath = path.join(stagingDir, name);
    const dlDest = path.join(addressDir, name);
    const tmpDest = path.join(jobTmpDir, name);

    committedFiles.push(tmpDest);
    fs.copyFileSync(srcPath, tmpDest);

    committedFiles.push(dlDest);
    fs.copyFileSync(srcPath, dlDest);
  }

  await removePathWithRetries(stagingDir);
}

/**
 * Sanitize a property address into a safe Windows/POSIX folder & PDF base name.
 */
function sanitizeAddressFilename(address) {
  const cleaned = String(address || '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim();

  return cleaned || 'property-report';
}

/**
 * Normalize an address string for resilient comparison against search result cards.
 */
function normalizeAddressText(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Parse a MM/DD/YYYY date string into a comparable YYYYMMDD integer (or null if invalid).
 */
function parseUsDateToSortKey(dateStr) {
  const match = String(dateStr || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900) {
    return null;
  }
  return year * 10000 + month * 100 + day;
}

/**
 * Select the sales row with the latest Previous Sale date and a clickable OR Book-Page link.
 * Prefers a qualified sale when multiple rows share the latest date.
 */
function selectLatestSaleRow(salesRows) {
  const candidates = [];

  for (const row of salesRows || []) {
    const sortKey = parseUsDateToSortKey(row.previousSale);
    if (!sortKey || !row.orBookPage || !row.hasLink) continue;

    const qual = String(row.qualification || '');
    const isQualified = /\bqualified\b/i.test(qual) && !/\bdisqualified\b/i.test(qual);
    candidates.push({ ...row, sortKey, isQualified });
  }

  if (candidates.length === 0) return null;

  const maxSortKey = Math.max(...candidates.map((c) => c.sortKey));
  const latestRows = candidates.filter((c) => c.sortKey === maxSortKey);
  const preferred = latestRows.find((r) => r.isQualified) || latestRows[0];
  return preferred;
}

/**
 * Scrape baseline Property Information, Full Legal Description, and Sales Information on the PA profile page.
 */
async function scrapePropertyAppraiserBaseline(page) {
  await page.waitForFunction(
    () => {
      const text = document.body ? document.body.innerText : '';
      return /PROPERTY INFORMATION/i.test(text) && /FULL LEGAL DESCRIPTION/i.test(text);
    },
    null,
    { timeout: 30000 }
  );

  const raw = await page.evaluate(() => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const tables = Array.from(document.querySelectorAll('table'));

    // 1. Property Information table
    const propInfo = {
      folio: '',
      subdivision: '',
      propertyAddress: '',
      ownerName: '',
      mailingAddress: ''
    };
    const infoTable = tables.find((t) => /Property Information/i.test(t.innerText));
    if (infoTable) {
      const rows = Array.from(infoTable.querySelectorAll('tr'));
      for (const row of rows) {
        const text = (row.innerText || '').trim();
        if (/^Folio\s*:/i.test(text)) {
          const m = text.match(/Folio\s*:\s*([0-9-]+)/i);
          if (m) propInfo.folio = clean(m[1]);
        } else if (/^Sub-?Division\s*:/i.test(text)) {
          propInfo.subdivision = clean(text.replace(/^Sub-?Division\s*:/i, ''));
        } else if (/^Property Address\b/i.test(text)) {
          const lines = text
            .split(/\r?\n/)
            .map(clean)
            .filter(Boolean)
            .filter((l) => !/^Property Address:?$/i.test(l));
          propInfo.propertyAddress = lines[0] || clean(text.replace(/^Property Address:?/i, ''));
        } else if (/^Owner\b/i.test(text)) {
          const lines = text
            .split(/\r?\n/)
            .map(clean)
            .filter(Boolean)
            .filter((l) => !/^Owner:?$/i.test(l));
          propInfo.ownerName = lines.join(' / ');
        } else if (/^Mailing Address\b/i.test(text)) {
          const lines = text
            .split(/\r?\n/)
            .map(clean)
            .filter(Boolean)
            .filter((l) => !/^Mailing Address:?$/i.test(l));
          propInfo.mailingAddress = lines.join(', ');
        }
      }
    }

    // 2. Full Legal Description table
    const legalLines = [];
    const legalTable = tables.find((t) => /Full Legal Description/i.test(t.innerText));
    if (legalTable) {
      const cells = Array.from(legalTable.querySelectorAll('td.description-block, td'));
      for (const cell of cells) {
        const line = clean(cell.innerText);
        if (line && !/^Full Legal Description$/i.test(line)) {
          legalLines.push(line);
        }
      }
    }

    // 3. Sales Information table
    const salesRows = [];
    const salesTable = tables.find((t) => /Sales Information/i.test(t.innerText));
    if (salesTable) {
      const trs = Array.from(salesTable.querySelectorAll('tr'));
      trs.forEach((tr, rowIndex) => {
        const tds = Array.from(tr.querySelectorAll('td'));
        if (tds.length < 3) return;
        const previousSale = clean(tds[0]?.innerText);
        const price = clean(tds[1]?.innerText);
        const link = tds[2]?.querySelector('a');
        const orBookPage = clean(link ? link.innerText : tds[2]?.innerText);
        const qualification = clean(tds[3]?.innerText);
        salesRows.push({
          rowIndex,
          previousSale,
          price,
          orBookPage,
          qualification,
          hasLink: Boolean(link && /\d+-\d+/.test(orBookPage)),
          href: link ? link.getAttribute('href') : null
        });
      });
    }

    return { propInfo, legalLines, salesRows };
  });

  const tokens = extractLegalTokens(raw.legalLines);

  const baseline = {
    propertyAddress: raw.propInfo.propertyAddress,
    ownerName: raw.propInfo.ownerName,
    folio: raw.propInfo.folio,
    subdivision: raw.propInfo.subdivision,
    mailingAddress: raw.propInfo.mailingAddress,
    fullLegalDescription: {
      lines: raw.legalLines,
      tokens,
      fullText: raw.legalLines.join(' ')
    }
  };

  return {
    baseline,
    salesRows: raw.salesRows,
    selectedSale: selectLatestSaleRow(raw.salesRows)
  };
}

/**
 * Wait until the Property Search SPA renders the property profile, a multi-result list, or an empty state.
 */
async function waitForSearchLanding(page, timeoutMs = 45000) {
  const handle = await page.waitForFunction(
    () => {
      const bodyText = document.body ? document.body.innerText : '';
      const hasPrintIcon = Boolean(
        document.querySelector('a[aria-label*="Print" i], [tooltip="Print"], [title*="Print" i]')
      );
      const hasProfileHeading = /PROPERTY INFORMATION/i.test(bodyText);
      if (hasProfileHeading && hasPrintIcon) {
        return 'profile';
      }

      const resultRecords = document.querySelectorAll('.results_record');
      if (resultRecords.length > 0 && /Click on the Folio number to view property details/i.test(bodyText)) {
        return 'results';
      }

      if (/No properties found|No matching records|0 possible match|No records found|Invalid search/i.test(bodyText)) {
        return 'empty';
      }

      return null;
    },
    null,
    { timeout: timeoutMs }
  );

  return handle.jsonValue();
}

/**
 * Select the exact matching address (or first result) from a multi-result search list.
 */
async function openMatchingResultFromList(page, requestedAddress) {
  const normalizedTarget = normalizeAddressText(requestedAddress);

  const selectedIndex = await page.evaluate((target) => {
    const norm = (str) =>
      String(str || '')
        .toUpperCase()
        .replace(/[.,#]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const cards = Array.from(document.querySelectorAll('.results_record'));
    if (cards.length === 0) return -1;

    let bestIndex = -1;
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      const addrNode = card.querySelector('.record_addr, [class*="addr"]');
      const rawText = addrNode ? addrNode.innerText : card.innerText;
      const cleaned = norm(rawText.replace(/PROP\.?\s*ADDR\s*:?/i, ''));

      const firstLine = norm(
        (rawText.replace(/.*PROP\.?\s*ADDR\s*:?\s*/is, '').split(/\n/)[0] || '').replace(/\bUNIT\b.*$/i, '')
      );

      if (firstLine === target || cleaned === target) {
        bestIndex = i;
        break;
      }
      if (bestIndex === -1 && (cleaned.includes(target) || firstLine.includes(target))) {
        bestIndex = i;
      }
    }

    const targetIndex = bestIndex >= 0 ? bestIndex : 0;
    const link = cards[targetIndex].querySelector('.record_folio a, a');
    if (!link) return -1;
    link.click();
    return targetIndex;
  }, normalizedTarget);

  if (selectedIndex < 0) {
    throw new Error(`Multiple results appeared for "${requestedAddress}", but no clickable Folio link was found.`);
  }

  await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
  await page.waitForFunction(
    () => {
      const text = document.body ? document.body.innerText : '';
      const hasPrintIcon = Boolean(
        document.querySelector('a[aria-label*="Print" i], [tooltip="Print"], [title*="Print" i]')
      );
      return /PROPERTY INFORMATION/i.test(text) && hasPrintIcon;
    },
    null,
    { timeout: 35000 }
  );
}

/**
 * Wait for all report images and the Esri aerial map canvas to finish rendering, then settle.
 */
async function waitForDetailedReportAssets(popup) {
  await popup.waitForURL(/#\/report\/detailed/i, { timeout: 30000 }).catch(() => {});
  await popup.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
  await popup.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {});

  await popup.waitForFunction(
    () => {
      const bodyText = document.body ? document.body.innerText : '';
      return /Detailed Report/i.test(bodyText) && /Property Information/i.test(bodyText);
    },
    null,
    { timeout: 30000 }
  );

  await popup.waitForFunction(
    () => {
      const imagesReady = Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0);
      const mapRoot = document.getElementById('mapToImage');
      const mapCanvas = mapRoot ? mapRoot.querySelector('canvas') : document.querySelector('canvas');
      const mapReady = mapRoot ? Boolean(mapCanvas && mapCanvas.width > 0 && mapCanvas.height > 0) : true;
      const mapUpdating = Boolean(document.querySelector('.esri-view--updating'));
      return imagesReady && mapReady && !mapUpdating;
    },
    null,
    { timeout: 30000 }
  );

  await popup.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  await popup.waitForTimeout(1500);
}

/**
 * Run Process #1 (Property Appraiser Detailed Report PDF) + Process #2 (Official Records & Merged PDF).
 *
 * @param {string} address
 * @param {{ jobId?: string, onStatus?: (stage: string, detail: string) => void, onProgress?: (step: number, message: string) => void }} [options]
 */
async function runFullPropertyPipeline(address, options = {}) {
  const trimmedAddress = String(address || '').trim();
  if (!trimmedAddress) {
    throw new Error('Property address is required.');
  }

  const bravePath = process.env.BRAVE_PATH || DEFAULT_BRAVE_PATH;
  if (!fs.existsSync(bravePath)) {
    throw new Error(`Brave browser executable was not found at BRAVE_PATH: ${bravePath}`);
  }

  const notify = typeof options.onStatus === 'function' ? options.onStatus : () => {};
  const progress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
  const emitStep = (step, stage, message) => {
    notify(stage, message);
    progress(step, message);
  };

  const sanitizedAddress = sanitizeAddressFilename(trimmedAddress);
  const jobId =
    typeof options.jobId === 'string' && options.jobId.trim()
      ? options.jobId.trim()
      : `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

  ensureVaultRoot();
  const addressDir = resolveVaultAddressDir(sanitizedAddress);
  const addressDirExistedBeforeRun = fs.existsSync(addressDir);
  const tmpJobDir = path.join(TMP_OUTPUTS_DIR, jobId);
  const stagingDir = path.join(STAGING_ROOT, jobId);
  const createdFiles = [];
  const committedFiles = [];

  const detailedReportFilename = `${sanitizedAddress} - Detailed Report.pdf`;
  const stagedDetailedReportPath = path.join(stagingDir, detailedReportFilename);
  const detailedReportPath = path.join(addressDir, detailedReportFilename);

  fs.mkdirSync(stagingDir, { recursive: true });

  const diagState = {
    failedStep: 'PA Profile Load',
    activePage: null,
    partialData: {
      address: trimmedAddress,
      sanitizedAddress
    }
  };

  let browser;
  try {
    emitStep(1, 'launching', 'Launching headless Brave browser...');
    browser = await chromium.launch({
      executablePath: bravePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true
    });
    const page = await context.newPage();
    diagState.activePage = page;
    diagState.failedStep = 'PA Profile Load';

    const targetUrl = `https://apps.miamidadepa.gov/PropertySearch/#/?address=${encodeURIComponent(trimmedAddress)}`;
    emitStep(1, 'pa-profile', `Searching Miami-Dade Property Appraiser for "${trimmedAddress}"...`);
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForLoadState('networkidle', { timeout: 25000 }).catch(() => {});

    const landingState = await waitForSearchLanding(page, 45000);
    if (landingState === 'empty') {
      throw new Error(`No matching property records were found for "${trimmedAddress}".`);
    }

    if (landingState === 'results') {
      emitStep(1, 'pa-profile', 'Multiple matches found; opening matching property profile...');
      await openMatchingResultFromList(page, trimmedAddress);
    }

    // --- Process #1: Detailed Report PDF ---
    diagState.failedStep = 'Detailed Report PDF';
    emitStep(1, 'pa-detailed-report', 'Opening Detailed Report & rendering aerial photography...');
    const printIconBtn = page
      .locator('a[aria-label*="Print" i], [tooltip="Print"], [title*="Print" i]')
      .first();
    await printIconBtn.waitFor({ state: 'visible', timeout: 20000 });
    await printIconBtn.click();

    const modal = page
      .locator('.k-dialog, [role="dialog"]')
      .filter({ hasText: /PRINT REPORT/i })
      .first();
    await modal.waitFor({ state: 'visible', timeout: 15000 });

    const detailedReportLink = modal
      .locator('button:has-text("Detailed Report"), a:has-text("Detailed Report")')
      .first();
    await detailedReportLink.waitFor({ state: 'visible', timeout: 15000 });

    const [popup] = await Promise.all([
      page.waitForEvent('popup', { timeout: 30000 }),
      detailedReportLink.click()
    ]);
    diagState.activePage = popup;

    await waitForDetailedReportAssets(popup);

    await popup.addStyleTag({
      content: `
        @media print {
          .print-button,
          .print-align,
          button[aria-label="Print"] {
            display: none !important;
            visibility: hidden !important;
          }
        }
      `
    });
    await popup.emulateMedia({ media: 'print' });

    await popup.pdf({
      path: stagedDetailedReportPath,
      format: 'Letter',
      printBackground: true,
      margin: {
        top: '0.35in',
        right: '0.35in',
        bottom: '0.35in',
        left: '0.35in'
      }
    });
    createdFiles.push(stagedDetailedReportPath);
    await popup.close().catch(() => {});
    diagState.activePage = page;

    // Close the Print Report modal so the PA profile page is unobstructed.
    const modalCloseBtn = modal.locator('button[aria-label="Close"], .k-dialog-close').first();
    if ((await modalCloseBtn.count()) > 0 && (await modalCloseBtn.isVisible().catch(() => false))) {
      await modalCloseBtn.click().catch(() => {});
    } else {
      await page.keyboard.press('Escape').catch(() => {});
    }

    // --- Process #2 Step 1: Scrape PA Baseline Data before closing page ---
    diagState.failedStep = 'Legal Description Extraction';
    emitStep(2, 'pa-baseline', 'Extracting PA Property Information, Full Legal Description & Sales History...');
    const { baseline, salesRows, selectedSale } = await scrapePropertyAppraiserBaseline(page);

    if (!baseline.propertyAddress) {
      baseline.propertyAddress = trimmedAddress;
    }

    diagState.partialData = {
      ...diagState.partialData,
      folio: baseline.folio || null,
      ownerName: baseline.ownerName || null,
      subdivision: baseline.subdivision || null,
      legalDescription: baseline.fullLegalDescription?.lines || [],
      salesRowCount: salesRows.length,
      latestSaleDate: selectedSale?.previousSale || null,
      latestOrBookPage: selectedSale?.orBookPage || null
    };

    if (!selectedSale || !selectedSale.orBookPage) {
      diagState.failedStep = 'Sales Table / Latest OR Link';
    }

    // --- Process #2 Steps 2-7: Official Records Lookup, CFN Extraction, Deed Download, Cross-Check & PDF Merge ---
    const clerkResult = await runOfficialRecordsProcess({
      context,
      paPage: page,
      baseline,
      selectedSale,
      stagingDir,
      createdFiles,
      sanitizedAddress,
      jobId,
      onStatus: notify,
      onProgress: progress,
      diagState
    });

    diagState.failedStep = 'PDF Merge';
    emitStep(5, 'master-merge', 'Generating Master Merged PDF package...');
    const masterMerged = await createMasterMergedPdf({
      stagingDir,
      ownerName: baseline.ownerName,
      address: sanitizedAddress,
      orderedPdfPaths: [stagedDetailedReportPath, clerkResult.officialRecordPath]
    });
    createdFiles.push(masterMerged.filePath);

    const pdfFilenames = Array.from(
      new Set(
        [
          masterMerged.filename,
          detailedReportFilename,
          ...(clerkResult.cfnRecords || []).map((r) => r.deedFilename),
          clerkResult.officialRecordFilename
        ].filter(Boolean)
      )
    );

    const zipFilename = `${sanitizedAddress}.zip`;
    const stagedZipPath = path.join(stagingDir, zipFilename);
    const zipBundle = await createPropertyZipFile({
      outputPath: stagedZipPath,
      sourceFiles: pdfFilenames.map((name) => ({
        filePath: path.join(stagingDir, name),
        name
      }))
    });
    createdFiles.push(stagedZipPath);

    const stagedFilenames = [...pdfFilenames, zipFilename];

    await commitStagedOutputs({
      stagingDir,
      addressDir,
      jobTmpDir: tmpJobDir,
      stagedFilenames,
      committedFiles
    });

    const committedCfnRecords = (clerkResult.cfnRecords || []).map((r) => ({
      ...r,
      deedPath: r.deedFilename ? path.join(addressDir, r.deedFilename) : null
    }));

    const finalMasterMerged = {
      filename: masterMerged.filename,
      filePath: path.join(addressDir, masterMerged.filename),
      pageCount: masterMerged.pageCount,
      sizeBytes: masterMerged.sizeBytes,
      sourceFiles: masterMerged.sourceFiles
    };

    const finalZipBundle = {
      filename: zipFilename,
      filePath: path.join(addressDir, zipFilename),
      sizeBytes: zipBundle.sizeBytes
    };

    emitStep(5, 'complete', `Saved Master Merged, Detailed Report, Official Record PDFs & ZIP in ${addressDir}`);

    return {
      success: true,
      status: 'COMPLETED',
      jobId,
      sanitizedAddress,
      addressDir,
      folio: baseline.folio || null,
      address: baseline.propertyAddress || trimmedAddress,
      filePath: detailedReportPath,
      filename: detailedReportFilename,
      detailedReport: {
        filename: detailedReportFilename,
        filePath: detailedReportPath
      },
      officialRecord: {
        filename: clerkResult.officialRecordFilename,
        filePath: path.join(addressDir, clerkResult.officialRecordFilename),
        pageCount: clerkResult.mergedPageCount
      },
      masterMerged: finalMasterMerged,
      zipBundle: finalZipBundle,
      baseline,
      selectedSale,
      salesRowCount: salesRows.length,
      matchedCardCount: clerkResult.matchedCardCount,
      uniqueCfnCount: clerkResult.uniqueCfnCount,
      verification: clerkResult.verification,
      cfnRecords: committedCfnRecords,
      warnings: []
    };
  } catch (err) {
    let failedUrl = '';
    let screenshotFile = null;
    let screenshotPath = null;

    try {
      let targetPage = diagState.activePage;
      if (!targetPage || targetPage.isClosed()) {
        const openPages = browser
          ? browser.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed())
          : [];
        targetPage = openPages[openPages.length - 1] || null;
      }

      if (targetPage) {
        failedUrl = targetPage.url() || '';
        fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
        const safeSlug = sanitizedAddress.replace(/\s+/g, '_').slice(0, 60) || 'error';
        const shotName = `${safeSlug}_${Date.now()}.png`;
        const shotPath = path.join(SCREENSHOTS_DIR, shotName);
        await targetPage.screenshot({ path: shotPath, fullPage: false });
        screenshotFile = shotName;
        screenshotPath = shotPath;
      }
    } catch {
      // Never let screenshot capture mask the root error.
    }

    // Release Brave file/PDF handles on Windows before cleaning up staged or temporary files.
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }

    await cleanupFailedRun({
      stagingDir,
      jobTmpDir: tmpJobDir,
      addressDir,
      addressDirExistedBeforeRun,
      createdFiles,
      committedFiles
    });

    const errorCategory = err.errorCategory || classifyErrorCategory(err.message, diagState.failedStep);
    const diagnostics = {
      jobId,
      address: trimmedAddress,
      sanitizedAddress,
      failedStep: diagState.failedStep,
      errorCategory,
      message: err.message || String(err),
      stack: err.stack || '',
      failedUrl,
      screenshotFile,
      screenshotPath,
      partialData: diagState.partialData,
      cleanedUpOnFailure: true,
      timestamp: new Date().toISOString()
    };

    err.diagnostics = diagnostics;
    throw err;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}

module.exports = {
  runFullPropertyPipeline,
  exportDetailedReportPdf: runFullPropertyPipeline,
  sanitizeAddressFilename,
  selectLatestSaleRow,
  cleanupFailedRun,
  TMP_OUTPUTS_DIR,
  STAGING_ROOT
};

if (require.main === module) {
  const cliAddress = process.argv.slice(2).join(' ').trim();
  if (!cliAddress) {
    console.error('Usage: node scrapers/miamidade.js "<property address>"');
    process.exit(1);
  }

  runFullPropertyPipeline(cliAddress, {
    onStatus: (stage, detail) => console.log(`[${stage}] ${detail}`)
  })
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch(async (err) => {
      if (err.diagnostics) {
        try {
          initErrorStore();
          await addError(err.diagnostics);
        } catch {
          // Ignore error store write failures during CLI fallback.
        }
      }
      console.error('Pipeline failed:', err.message);
      process.exit(1);
    });
}
