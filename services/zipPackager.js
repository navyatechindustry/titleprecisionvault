const fs = require('fs');
const path = require('path');
const { ZipArchive } = require('archiver');

/**
 * Atomically package a list of PDF files into a .zip archive at outputPath.
 *
 * @param {{ outputPath: string, sourceFiles: Array<{ filePath: string, name?: string }> }} params
 * @returns {Promise<{ filename: string, filePath: string, sizeBytes: number }>}
 */
async function createPropertyZipFile({ outputPath, sourceFiles = [] }) {
  if (!outputPath) {
    throw new Error('outputPath is required to build property ZIP archive.');
  }

  const validSources = (sourceFiles || []).filter(
    (item) => item?.filePath && fs.existsSync(item.filePath) && fs.statSync(item.filePath).isFile()
  );
  if (validSources.length === 0) {
    throw new Error('No finalized PDF files found to include in ZIP bundle.');
  }

  const resolvedOutput = path.resolve(outputPath);
  const outDir = path.dirname(resolvedOutput);
  const baseName = path.basename(resolvedOutput);
  const tmpPath = path.join(outDir, `.tmp_${Date.now()}_${baseName}`);

  fs.mkdirSync(outDir, { recursive: true });

  await new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      fs.rm(tmpPath, { force: true }, () => reject(err));
    };

    const output = fs.createWriteStream(tmpPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });

    output.on('close', () => {
      if (settled) return;
      settled = true;
      resolve();
    });
    output.on('error', fail);
    archive.on('error', fail);

    archive.pipe(output);
    const seen = new Set();
    for (const src of validSources) {
      const entryName = path.basename(src.name || src.filePath);
      if (seen.has(entryName)) continue;
      seen.add(entryName);
      archive.file(src.filePath, { name: entryName });
    }
    archive.finalize();
  });

  if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size === 0) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => {});
    throw new Error(`ZIP bundle could not be created: ${baseName}`);
  }

  fs.renameSync(tmpPath, resolvedOutput);
  return {
    filename: baseName,
    filePath: resolvedOutput,
    sizeBytes: fs.statSync(resolvedOutput).size
  };
}

module.exports = {
  createPropertyZipFile
};
