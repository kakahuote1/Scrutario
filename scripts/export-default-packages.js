const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { OcrPackageManager } = require('../out/main/ocr-packages');
const { getSevenZipPath } = require('../out/main/ocr-packages');
const { DocumentConverterManager } = require('../out/main/document-converters');
const { TrainingManager } = require('../out/main/training');
const OCR_CAPABILITIES = require('../out/main/ocr-capabilities.json');

const root = path.resolve(__dirname, '..');
const userDataDir = path.join(root, 'tmp', 'default_package_export_user_data');
const positionalArgs = process.argv.slice(2).filter((arg) => !arg.startsWith('-'));
const outputDir = path.resolve(positionalArgs[0] || path.join(root, 'dist', 'packages'));
const forceExport = process.env.SCRUTARIO_FORCE_PACKAGE_EXPORT === '1' || process.argv.includes('--force');

function logProgress(prefix) {
  return (event = {}) => {
    const percent = Number.isFinite(Number(event.percent)) ? `${Math.round(Number(event.percent))}%` : '';
    const message = event.message || event.stage || '';
    if (percent || message) console.log(`[${prefix}] ${percent} ${message}`.trim());
  };
}

function runSevenZip(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(getSevenZipPath(), args, {
      cwd: options.cwd || root,
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`7z failed (${code}): ${stderr || stdout}`));
    });
  });
}

async function archivePaths(archivePath) {
  const output = await runSevenZip(['l', '-slt', archivePath]);
  const archiveFullPath = path.resolve(archivePath).toLowerCase();
  return output
    .split(/\r?\n/)
    .map((line) => line.match(/^Path = (.+)$/)?.[1])
    .filter(Boolean)
    .filter((item) => path.resolve(item).toLowerCase() !== archiveFullPath);
}

function hasPayloadDir(paths) {
  return paths.some((item) => item === 'p' || item.startsWith('p\\') || item.startsWith('p/'));
}

async function addManifestToArchive(archivePath, manifest) {
  const tempDir = path.join(root, 'tmp', `package-manifest-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    await fs.writeFile(path.join(tempDir, 'm.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await runSevenZip(['a', '-t7z', '-mx=0', '-mmt=1', '-bso0', '-bse1', '-y', archivePath, 'm.json'], {
      cwd: tempDir
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function ensureStructuredOcrPackage(packageId, packagePath) {
  const exists = await fs.stat(packagePath).then((stat) => stat.isFile() && stat.size > 0).catch(() => false);
  if (!exists) return false;
  const paths = await archivePaths(packagePath);
  if (paths.includes('m.json') && hasPayloadDir(paths)) return true;
  if (!hasPayloadDir(paths)) return false;
  const capability = OCR_CAPABILITIES.find((item) => item.id === packageId) || {};
  await addManifestToArchive(packagePath, {
    format: 'scrutario.ocr',
    version: 1,
    packageId,
    packageName: capability.name || packageId,
    packageVersion: capability.version || '0.1.0',
    engine: capability.engine || '',
    pythonEngine: capability.pythonEngine || '',
    exportedAt: new Date().toISOString(),
    app: 'Scrutario',
    capability: {
      id: packageId,
      name: capability.name || packageId,
      version: capability.version || '0.1.0',
      engine: capability.engine || '',
      runtimeLabel: capability.runtimeLabel || '',
      profileCount: Array.isArray(capability.profiles) ? capability.profiles.length : 0
    },
    installed: {
      executable: '',
      canActivate: true
    }
  });
  return true;
}

async function ensureStructuredConverterPackage(packagePath) {
  const exists = await fs.stat(packagePath).then((stat) => stat.isFile() && stat.size > 0).catch(() => false);
  if (!exists) return false;
  const paths = await archivePaths(packagePath);
  if (paths.includes('m.json') && hasPayloadDir(paths)) return true;
  if (!hasPayloadDir(paths)) return false;
  await addManifestToArchive(packagePath, {
    format: 'scrutario.conv',
    version: 1,
    packageId: 'document-layout-suite',
    packageName: 'Document Layout Suite',
    packageVersion: '0.1.0',
    capabilityVersion: 'libreoffice-25.8.4-pandoc-3.9.0.2',
    exportedAt: new Date().toISOString(),
    app: 'Scrutario',
    builtin: false,
    installed: {
      sofficePath: 'LibreOffice/program/soffice.exe',
      pandocPath: 'Pandoc/pandoc.exe'
    }
  });
  return true;
}

async function structuredPackageExists(packageId, packagePath, kind) {
  if (kind === 'ocr') return ensureStructuredOcrPackage(packageId, packagePath);
  if (kind === 'converter') return ensureStructuredConverterPackage(packagePath);
  return fs.stat(packagePath).then((stat) => stat.isFile() && stat.size > 0).catch(() => false);
}

async function main() {
  if (forceExport && process.env.SCRUTARIO_REUSE_PACKAGE_EXPORT_CACHE !== '1') {
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
  await fs.mkdir(outputDir, { recursive: true });

  const exportedOcrPackages = [];
  const defaultOcrPackageIds = ['paddle-ppocrv5', 'kraken-htr', 'cnocr-doc', 'tesseract5'];
  const requestedOcrPackageIds = process.env.SCRUTARIO_EXPORT_OCR_PACKAGE_IDS === undefined
    ? defaultOcrPackageIds
    : String(process.env.SCRUTARIO_EXPORT_OCR_PACKAGE_IDS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const ocrPackageTargets = requestedOcrPackageIds.map((packageId) => ({
    packageId,
    outputPath: path.join(outputDir, `${packageId.replace(/-/g, '_')}.socr`)
  }));
  const missingOcrTargets = [];
  for (const target of ocrPackageTargets) {
    const exists = await structuredPackageExists(target.packageId, target.outputPath, 'ocr');
    if (!forceExport && exists) {
      console.log(`[ocr:${target.packageId}] skip existing ${target.outputPath}`);
      exportedOcrPackages.push(target.outputPath);
    } else {
      missingOcrTargets.push(target);
    }
  }
  if (missingOcrTargets.length > 0) {
    const ocr = new OcrPackageManager(userDataDir);
    await ocr.init();
    for (const { packageId, outputPath } of missingOcrTargets) {
      await ocr.install(packageId, logProgress(`ocr-install:${packageId}`));
      await ocr.exportOfflinePackage(packageId, outputPath, logProgress(`ocr:${packageId}`));
      exportedOcrPackages.push(outputPath);
    }
  }

  const converterPackagePath = path.join(outputDir, 'doc_converter.sconv');
  const converterExists = await structuredPackageExists('document-layout-suite', converterPackagePath, 'converter');
  if (!forceExport && converterExists) {
    console.log(`[conv] skip existing ${converterPackagePath}`);
  } else {
    const converter = new DocumentConverterManager(userDataDir);
    await converter.init();
    await converter.install(logProgress('conv-install'));
    await converter.exportOfflinePackage(converterPackagePath, logProgress('conv'));
  }

  const trainingPackagePath = path.join(outputDir, 'ocr_train.strain');
  const trainingExists = await fs.stat(trainingPackagePath).then((stat) => stat.isFile() && stat.size > 0).catch(() => false);
  if (!forceExport && trainingExists) {
    console.log(`[train] skip existing ${trainingPackagePath}`);
  } else {
    const training = new TrainingManager(userDataDir, {
      bundledPackageDir: path.join(root, 'assets', 'default-training-package'),
      installBundledPackage: true
    });
    await training.init();
    await training.exportTrainingPackage(trainingPackagePath, logProgress('train'));
  }

  console.log(JSON.stringify({
    ok: true,
    outputDir,
    packages: [
      ...exportedOcrPackages,
      converterPackagePath,
      trainingPackagePath
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
