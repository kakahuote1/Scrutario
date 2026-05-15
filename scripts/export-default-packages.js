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
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(outputDir, { recursive: true });

  const ocr = new OcrPackageManager(userDataDir, {
    bundledPackagesDir: path.join(root, 'vendor', 'umi-ocr'),
    installBundledPackages: true
  });
  await ocr.init();
  await ocr.exportOfflinePackage('umi-paddle', path.join(outputDir, 'umi_paddle.socr'), logProgress('ocr'));

  const converter = new DocumentConverterManager(userDataDir);
  await converter.init();
  await converter.install(logProgress('conv-install'));
  await converter.exportOfflinePackage(path.join(outputDir, 'doc_converter.sconv'), logProgress('conv'));

  const training = new TrainingManager(userDataDir, {
    bundledPackageDir: path.join(root, 'assets', 'default-training-package'),
    installBundledPackage: true
  });
  await training.init();
  await training.exportTrainingPackage(path.join(outputDir, 'paddleocr_train.strain'), logProgress('train'));

  console.log(JSON.stringify({
    ok: true,
    outputDir,
    packages: [
      path.join(outputDir, 'umi_paddle.socr'),
      path.join(outputDir, 'doc_converter.sconv'),
      path.join(outputDir, 'paddleocr_train.strain')
    ]
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
