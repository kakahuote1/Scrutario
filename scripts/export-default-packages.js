const fs = require('node:fs/promises');
const path = require('node:path');
const { OcrPackageManager } = require('../src/main/ocr-packages');
const { DocumentConverterManager } = require('../src/main/document-converters');
const { TrainingManager } = require('../src/main/training');

const root = path.resolve(__dirname, '..');
const userDataDir = path.join(root, 'tmp', 'default_package_export_user_data');
const outputDir = path.resolve(process.argv[2] || path.join(root, 'dist', 'packages'));

function logProgress(prefix) {
  return (event = {}) => {
    const percent = Number.isFinite(Number(event.percent)) ? `${Math.round(Number(event.percent))}%` : '';
    const message = event.message || event.stage || '';
    if (percent || message) console.log(`[${prefix}] ${percent} ${message}`.trim());
  };
}

async function main() {
  if (process.env.SCRUTARIO_REUSE_PACKAGE_EXPORT_CACHE !== '1') {
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
  await fs.mkdir(outputDir, { recursive: true });

  const ocr = new OcrPackageManager(userDataDir);
  await ocr.init();
  const exportedOcrPackages = [];
  const defaultOcrPackageIds = ['paddle-ppocrv5', 'kraken-htr', 'cnocr-doc', 'tesseract5'];
  const requestedOcrPackageIds = process.env.SCRUTARIO_EXPORT_OCR_PACKAGE_IDS === undefined
    ? defaultOcrPackageIds
    : String(process.env.SCRUTARIO_EXPORT_OCR_PACKAGE_IDS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  for (const packageId of requestedOcrPackageIds) {
    await ocr.install(packageId, logProgress(`ocr-install:${packageId}`));
    const outputPath = path.join(outputDir, `${packageId.replace(/-/g, '_')}.socr`);
    await ocr.exportOfflinePackage(packageId, outputPath, logProgress(`ocr:${packageId}`));
    exportedOcrPackages.push(outputPath);
  }

  const converter = new DocumentConverterManager(userDataDir);
  await converter.init();
  await converter.install(logProgress('conv-install'));
  await converter.exportOfflinePackage(path.join(outputDir, 'doc_converter.sconv'), logProgress('conv'));

  const training = new TrainingManager(userDataDir, {
    bundledPackageDir: path.join(root, 'assets', 'default-training-package'),
    installBundledPackage: true
  });
  await training.init();
  const trainingPackagePath = path.join(outputDir, 'ocr_train.strain');
  await training.exportTrainingPackage(trainingPackagePath, logProgress('train'));

  console.log(JSON.stringify({
    ok: true,
    outputDir,
    packages: [
      ...exportedOcrPackages,
      path.join(outputDir, 'doc_converter.sconv'),
      trainingPackagePath
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
