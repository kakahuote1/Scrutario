const fs = require('node:fs/promises');
const path = require('node:path');
const { OcrPackageManager } = require('../out/main/ocr-packages');
const { DocumentConverterManager } = require('../out/main/document-converters');
const { TrainingManager } = require('../out/main/training');
const { prepareImportedDocument } = require('../out/main/document-importer');

const root = path.resolve(__dirname, '..');
const packageDir = path.join(root, 'dist', 'packages');
const userDataDir = path.join(root, 'tmp', 'default_package_import_smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

function progressCollector(events) {
  return (event = {}) => {
    if (event.stage) {
      events.push(event.stage);
      const percent = Number.isFinite(Number(event.percent)) ? ` ${Math.round(Number(event.percent))}%` : '';
      const message = event.message ? ` ${event.message}` : '';
      console.log(`[${event.stage}]${percent}${message}`);
    }
  };
}

async function main() {
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});

  const ocrPackagePaths = [
    ['paddle-ppocrv5', path.join(packageDir, 'paddle_ppocrv5.socr')],
    ['kraken-htr', path.join(packageDir, 'kraken_htr.socr')],
    ['cnocr-doc', path.join(packageDir, 'cnocr_doc.socr')],
    ['tesseract5', path.join(packageDir, 'tesseract5.socr')]
  ];
  const converterPackagePath = path.join(packageDir, 'doc_converter.sconv');
  const trainingPackagePath = path.join(packageDir, 'ocr_train.strain');
  for (const [, packagePath] of ocrPackagePaths) {
    assert(await exists(packagePath), `${path.basename(packagePath)} is missing`);
  }
  assert(await exists(converterPackagePath), 'doc_converter.sconv is missing');
  assert(await exists(trainingPackagePath), 'ocr_train.strain is missing');

  const ocrEvents = [];
  const ocr = new OcrPackageManager(path.join(userDataDir, 'ocr'));
  await ocr.init();
  let ocrList = await ocr.list();
  for (const [packageId, packagePath] of ocrPackagePaths) {
    console.log(`[smoke] importing ${packageId}`);
    ocrList = await ocr.importOfflinePackage(packagePath, progressCollector(ocrEvents));
    assert(ocrList.some((item) => item.id === packageId && item.installed && item.active), `imported ${packageId} package is not installed and active`);
    console.log(`[smoke] imported ${packageId}`);
  }
  assert(ocrEvents.includes('ocr_package_import') && ocrEvents.includes('ocr_package_verify'), 'OCR package import progress missing');

  const converterEvents = [];
  const converter = new DocumentConverterManager(path.join(userDataDir, 'conv'));
  await converter.init();
  console.log('[smoke] importing document converter');
  const converterList = await converter.importOfflinePackage(converterPackagePath, progressCollector(converterEvents));
  assert(converterList.some((item) => item.installed && !item.builtin && item.exportable), 'imported document converter package is not full managed/exportable');
  assert(converterEvents.includes('converter_import') && converterEvents.includes('converter_import_done'), 'document converter import progress missing');
  const converterTools = await converter.getToolPaths();
  assert(converterTools.sofficePath && await exists(converterTools.sofficePath), 'imported converter is missing LibreOffice');
  const epubFixture = path.join(root, 'test', 'epub测试.epub');
  if (await exists(epubFixture)) {
    const prepared = await prepareImportedDocument(epubFixture, {
      tempRoot: path.join(userDataDir, 'conv-layout-smoke'),
      importMode: 'layout-pdf',
      converterTools
    });
    assert(prepared.kind === 'layout-pdf' && prepared.pages.join('').trim().length > 0, 'imported converter failed EPUB layout import');
    await prepared.cleanup();
  }

  const trainingEvents = [];
  const training = new TrainingManager(path.join(userDataDir, 'train'));
  await training.init();
  console.log('[smoke] importing training package');
  await training.importTrainingPackage(trainingPackagePath, progressCollector(trainingEvents));
  const trainingList = await training.listTrainingPackages();
  assert(trainingList.some((item) => item.installed && item.supportsTraining), 'imported training package is not usable');
  assert(trainingEvents.includes('training_package_import') && trainingEvents.includes('training_package_import_done'), 'training package import progress missing');

  console.log(JSON.stringify({ ok: true, ocrEvents, converterEvents, trainingEvents }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  });
