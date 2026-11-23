const fs = require('node:fs/promises');
const path = require('node:path');
const { OcrPackageManager } = require('../out/main/ocr-packages');
const { OcrRouterService } = require('../out/main/ocr');

async function main() {
  const root = process.cwd();
  const userDataDir = path.join(root, 'tmp', `ocr-real-repro-userData-${Date.now()}`);
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(userDataDir, { recursive: true });
  const packageId = process.argv[2] || 'tesseract5';
  const packageMap = {
    tesseract5: 'tesseract5.socr',
    'kraken-htr': 'kraken_htr.socr',
    'paddle-ppocrv5': 'paddle_ppocrv5.socr',
    'cnocr-doc': 'cnocr_doc.socr'
  };
  const pdfPath = process.argv[3] || path.join(root, 'test', '千页_竖排_不清晰_带图.pdf');
  const pageRange = process.argv[4] || '1';
  const manager = new OcrPackageManager(userDataDir);
  await manager.init();
  const packagePath = path.join(root, 'dist', 'packages', packageMap[packageId]);
  await manager.importOfflinePackage(packagePath, () => {});
  await manager.activate(packageId);
  const profileOptions = manager.resolveProfileOptions(packageId, '', 'precision');
  const router = new OcrRouterService(manager);
  const progress = [];
  const pages = await router.ocrPdf(pdfPath, {
    packageId,
    ...profileOptions,
    scanRules: {
      enabled: true,
      limitRanges: pageRange,
      profiles: []
    },
    forceChunk: true,
    chunkMaxPages: 1,
    chunkConcurrency: 1,
    writingDirection: 'vertical-ttb-rtl'
  }, (event) => {
    if (event && !event.internal) progress.push({
      stage: event.stage,
      processed: event.processed,
      total: event.total,
      startPage: event.startPage,
      endPage: event.endPage,
      pageNumbers: event.pageNumbers
    });
  });
  const summary = pages
    .map((page, index) => ({ page, pageNumber: index + 1 }))
    .filter((item) => String(item.page.text || '').length || item.pageNumber <= 3)
    .slice(0, 8)
    .map((item) => ({
    page: item.pageNumber,
    textLength: String(item.page.text || '').length,
    blocks: Array.isArray(item.page.blocks) ? item.page.blocks.length : 0,
    sample: String(item.page.text || '').slice(0, 80)
  }));
  console.log(JSON.stringify({ packageId, summary, progress }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
