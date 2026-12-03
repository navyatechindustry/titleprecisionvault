const fs = require('fs');
const os = require('os');
const path = require('path');

const DOWNLOADS_ROOT = path.join(os.homedir(), 'Downloads');
const VAULT_FOLDER_NAME = 'Title Precision Vault';
const VAULT_ROOT = path.join(DOWNLOADS_ROOT, VAULT_FOLDER_NAME);

/**
 * Ensure <OS Downloads>/Title Precision Vault exists on disk and return its absolute path.
 */
function ensureVaultRoot() {
  fs.mkdirSync(VAULT_ROOT, { recursive: true });
  return VAULT_ROOT;
}

/**
 * Resolve a sanitized property folder path inside <OS Downloads>/Title Precision Vault/.
 */
function resolveVaultAddressDir(sanitizedAddress) {
  const safeFolder = path.basename(String(sanitizedAddress || '').trim()) || 'property-report';
  return path.join(VAULT_ROOT, safeFolder);
}

/**
 * Check whether targetPath is a direct child directory inside <OS Downloads>/Title Precision Vault/.
 */
function isDirectVaultChild(targetPath) {
  if (!targetPath) return false;
  const resolved = path.resolve(targetPath);
  const rel = path.relative(VAULT_ROOT, resolved);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

/**
 * Legacy fallback check: direct child directory inside <OS Downloads>/, explicitly excluding Title Precision Vault itself.
 */
function isDirectLegacyDownloadsChild(targetPath) {
  if (!targetPath) return false;
  const resolved = path.resolve(targetPath);
  const cmp = process.platform === 'win32'
    ? resolved.toLowerCase() === VAULT_ROOT.toLowerCase()
    : resolved === VAULT_ROOT;
  if (cmp) return false;
  const rel = path.relative(DOWNLOADS_ROOT, resolved);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

/**
 * Allow property folders inside Title Precision Vault or legacy direct Downloads children.
 */
function isAllowedPropertyFolder(targetPath) {
  return isDirectVaultChild(targetPath) || isDirectLegacyDownloadsChild(targetPath);
}

module.exports = {
  DOWNLOADS_ROOT,
  VAULT_FOLDER_NAME,
  VAULT_ROOT,
  ensureVaultRoot,
  resolveVaultAddressDir,
  isDirectVaultChild,
  isDirectLegacyDownloadsChild,
  isAllowedPropertyFolder
};
