const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { UmiOcrService } = require('../src/main/ocr');

const pdfDir = path.join(process.cwd(), 'test');
const tempRoot = path.join(process.cwd(), 'tmp', 'ocr-concurrency-smoke');
const enginePath = process.env.SCRUTARIO_OCR_ENGINE_PATH || '';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function pdfPageCount(pdfPath) {
  const bytes = await fs.readFile(pdfPath);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPageCount();
}

async function runSample(service, fileName) {
  const pdfPath = path.join(pdfDir, fileName);
  const totalPages = await pdfPageCount(pdfPath);
  const pageNumber = Math.min(5, totalPages);
  const startedAt = Date.now();
  const pages = await service.ocrPdf(pdfPath, {
    extractionMode: 'fullPage',
    parser: 'multi_para',
    angle: true,
    maxSideLen: 1600,
    tempRoot,
    scanRules: {
      enabled: true,
      scope: 'range',
      ranges: String(pageNumber)
    }
  });
  const page = pages[pageNumber - 1] || {};
  const text = String(page.text || '').replace(/\s+/g, '');
  return {
    fileName,
    pageNumber,
    ms: Date.now() - startedAt,
    chars: text.length,
    blocks: Array.isArray(page.blocks) ? page.blocks.length : 0
  };
}

async function main() {
  assert(enginePath, 'SCRUTARIO_OCR_ENGINE_PATH is required.');
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const service = new UmiOcrService(null);
  const tasks = [
    '百页_简单高质量横排.pdf',
    '百页_高质量横排_页面不稳飘逸.pdf'
  ];
  const sampleTasks = [
    '百页_简单高质量横排.pdf',
    '百页_高质量横排_页面不稳飘逸.pdf'
  ];
  const startedAt = Date.now();
  try {
    const results = await Promise.all(sampleTasks.map((fileName) => runSample(service, fileName)));
    for (const result of results) {
      assert(result.chars > 0, `${result.fileName} produced no OCR text`);
    }
    console.log(JSON.stringify({
      ok: true,
      ms: Date.now() - startedAt,
      results
    }));
  } finally {
    await service.shutdown().catch(() => {});
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
