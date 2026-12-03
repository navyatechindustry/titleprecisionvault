const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');

/**
 * Sanitize an owner name or address segment for safe Windows/macOS/POSIX filenames.
 * Replaces tabs/newlines with spaces, strips illegal characters, collapses whitespace, and applies max length.
 */
function sanitizeFilePart(str, maxLen = 0) {
  let cleaned = String(str ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim();

  if (maxLen > 0 && cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).replace(/[\s.]+$/g, '').trim();
  }

  return cleaned;
}

/**
 * Normalize owner name for Master Merged PDF filenames, falling back to Unknown Owner when missing.
 */
function sanitizeOwnerForMergedFilename(ownerName) {
  const raw = String(ownerName || '').trim();
  if (!raw || /^synced from (?:downloads|title precision vault)\b/i.test(raw)) {
    return 'Unknown Owner';
  }
  return sanitizeFilePart(raw, 60) || 'Unknown Owner';
}

/**
 * Build the canonical Master Merged PDF filename: merged_<ownerName>_<address>.pdf
 */
function buildMasterMergedFilename(ownerName, address) {
  const safeOwner = sanitizeOwnerForMergedFilename(ownerName);
  const safeAddress = sanitizeFilePart(address, 120) || 'property-report';
  return `merged_${safeOwner}_${safeAddress}.pdf`;
}

/**
 * Exclude standalone raw Deed PDFs (already inside Official Record.pdf) and existing merged_*.pdf files.
 */
function isExcludedSourcePdf(filename) {
  const lower = String(filename || '').toLowerCase();
  if (!lower.endsWith('.pdf')) return true;
  if (/^merged_.*\.pdf$/i.test(lower)) return true;
  if (/ - deed_.*\.pdf$/i.test(lower) || /^deed_.*\.pdf$/i.test(lower)) return true;
  return false;
}

/**
 * Classify merge priority so Detailed Report comes first, Official Record second, then any future process PDFs.
 */
function getSourceMergeRank(filename) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith(' - detailed report.pdf')) return 0;
  if (lower.endsWith(' - official record.pdf')) return 1;
  return 2;
}

/**
 * Resolve finalized source PDFs in exact merge order with zero duplicate paths or duplicate deed pages.
 */
function resolveOrderedSourcePdfs({ sourceDir, orderedPdfPaths = [] }) {
  const seenResolved = new Set();
  const candidates = [];

  const pushIfValid = (filePath, explicitIndex = null) => {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    const baseName = path.basename(resolved);
    if (isExcludedSourcePdf(baseName)) return;
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return;
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seenResolved.has(key)) return;
    seenResolved.add(key);
    candidates.push({
      filePath: resolved,
      filename: baseName,
      rank: getSourceMergeRank(baseName),
      explicitOrder: explicitIndex !== null ? explicitIndex : 9999
    });
  };

  if (Array.isArray(orderedPdfPaths)) {
    orderedPdfPaths.forEach((p, idx) => pushIfValid(p, idx));
  }

  if (sourceDir && fs.existsSync(sourceDir) && fs.statSync(sourceDir).isDirectory()) {
    const dirEntries = fs
      .readdirSync(sourceDir, { withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const name of dirEntries) {
      pushIfValid(path.join(sourceDir, name), null);
    }
  }

  candidates.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.explicitOrder - b.explicitOrder ||
      a.filename.localeCompare(b.filename)
  );

  return candidates;
}

/**
 * Safely count total pages inside an existing PDF using pdf-lib.
 */
async function getPdfPageCountSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const bytes = fs.readFileSync(filePath);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPageCount();
  } catch {
    return null;
  }
}

/**
 * Merge finalized process PDFs in clean order inside stagingDir (or targetDir) without duplicating Deed_*.pdf pages.
 */
async function createMasterMergedPdf({
  stagingDir,
  ownerName,
  address,
  orderedPdfPaths = []
}) {
  if (!stagingDir) {
    throw new Error('stagingDir is required to generate the Master Merged PDF.');
  }

  const resolvedSourceDir = path.resolve(stagingDir);
  const sources = resolveOrderedSourcePdfs({
    sourceDir: resolvedSourceDir,
    orderedPdfPaths
  });

  if (sources.length === 0) {
    throw new Error('No finalized Detailed Report or Official Record PDFs were found to merge.');
  }

  const safeOwner = sanitizeOwnerForMergedFilename(ownerName);
  const safeAddress = sanitizeFilePart(address, 120) || 'property-report';
  const filename = buildMasterMergedFilename(ownerName, address);
  const outputPath = path.join(resolvedSourceDir, filename);
  const tmpWritePath = path.join(resolvedSourceDir, `.tmp_${Date.now()}_${filename}`);

  const masterDoc = await PDFDocument.create();
  masterDoc.setTitle(`Property Package — ${safeAddress} (${safeOwner})`);
  masterDoc.setSubject(`Combined Detailed Report & Official Records for ${safeAddress}`);
  masterDoc.setProducer('Miami-Dade Property Research Dashboard');

  const sourceDetails = [];

  for (const src of sources) {
    const srcBytes = fs.readFileSync(src.filePath);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
    const indices = srcDoc.getPageIndices();
    const copiedPages = await masterDoc.copyPages(srcDoc, indices);
    for (const p of copiedPages) {
      masterDoc.addPage(p);
    }
    sourceDetails.push({
      filename: src.filename,
      pageCount: indices.length
    });
  }

  const savedBytes = await masterDoc.save();
  fs.writeFileSync(tmpWritePath, savedBytes);
  fs.renameSync(tmpWritePath, outputPath);

  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error(`Master Merged PDF could not be saved: ${outputPath}`);
  }

  const verifiedDoc = await PDFDocument.load(fs.readFileSync(outputPath), { ignoreEncryption: true });
  const verifiedPageCount = verifiedDoc.getPageCount();
  if (verifiedPageCount <= 0) {
    throw new Error(`Master Merged PDF generated with 0 pages: ${filename}`);
  }

  return {
    filename,
    filePath: outputPath,
    pageCount: verifiedPageCount,
    sizeBytes: fs.statSync(outputPath).size,
    sourceFiles: sourceDetails
  };
}

module.exports = {
  sanitizeFilePart,
  sanitizeOwnerForMergedFilename,
  buildMasterMergedFilename,
  isExcludedSourcePdf,
  resolveOrderedSourcePdfs,
  getPdfPageCountSafe,
  createMasterMergedPdf
};
