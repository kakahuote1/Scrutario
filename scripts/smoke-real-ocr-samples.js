const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
const { OcrRouterService, UmiOcrService } = require('../out/main/ocr');
const { OcrPackageManager } = require('../out/main/ocr-packages');

const tempRoot = path.join(process.cwd(), 'tmp', 'real-ocr-samples');
const reportPath = path.join(tempRoot, 'report.json');
const enginePath = process.env.SCRUTARIO_OCR_ENGINE_PATH || '';
const packageId = process.env.SCRUTARIO_OCR_PACKAGE_ID || '';
const packageRoot = process.env.SCRUTARIO_OCR_PACKAGE_ROOT || path.join(process.cwd(), 'tmp', 'ocr-verify', 'data');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function cleanSample(text) {
  return String(text || '').replace(/\s+/g, '').slice(0, 80);
}

function pageText(page) {
  return page && typeof page === 'object' ? String(page.text || page.ocr_text || '') : String(page || '');
}

function averageScore(blocks = []) {
  const scores = (Array.isArray(blocks) ? blocks : [])
    .map((block) => Number(block?.score))
    .filter((score) => Number.isFinite(score));
  if (!scores.length) return null;
  return Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 1000) / 1000;
}

async function pdfPageCount(pdfPath) {
  const bytes = await fs.readFile(pdfPath);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  return pdf.getPageCount();
}

async function resolvePdfDir() {
  for (const dirName of ['pdf', 'test']) {
    const dirPath = path.join(process.cwd(), dirName);
    try {
      const stat = await fs.stat(dirPath);
      if (stat.isDirectory()) return dirPath;
    } catch {
      // Try the next conventional sample directory.
    }
  }
  throw new Error('找不到 PDF 样本目录：需要 pdf 或 test 目录');
}

function samplePages(totalPages) {
  const requested = String(process.env.SCRUTARIO_OCR_SAMPLE_PAGES || '').trim();
  if (requested) {
    return requested.split(',')
      .map((item) => Number(item.trim()))
      .filter((page) => Number.isInteger(page) && page >= 1 && page <= totalPages);
  }
  const firstContentPage = Math.min(totalPages, Math.max(1, 5));
  const middlePage = Math.max(1, Math.min(totalPages, Math.round(totalPages / 2)));
  return [...new Set([firstContentPage, middlePage])];
}

function filterSampleFiles(files) {
  const requested = String(process.env.SCRUTARIO_OCR_SAMPLE_FILES || '').trim();
  if (!requested) return files;
  const needles = requested
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (!needles.length) return files;
  return files.filter((fileName) => {
    const lower = fileName.toLowerCase();
    return needles.some((needle) => lower.includes(needle));
  });
}

async function main() {
  assert(enginePath || packageId, 'SCRUTARIO_OCR_ENGINE_PATH or SCRUTARIO_OCR_PACKAGE_ID is required.');
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  let manager = null;
  let service = null;
  if (packageId) {
    manager = new OcrPackageManager(packageRoot);
    await manager.init();
    service = new OcrRouterService(manager);
  } else {
    service = new UmiOcrService(null);
  }
  const pdfDir = await resolvePdfDir();
  const files = filterSampleFiles((await fs.readdir(pdfDir))
    .filter((name) => name.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')));
  const results = [];

  try {
    for (const fileName of files) {
      const pdfPath = path.join(pdfDir, fileName);
      const totalPages = await pdfPageCount(pdfPath);
      const pagesToCheck = samplePages(totalPages);
      for (const pageNumber of pagesToCheck) {
        const startedAt = Date.now();
        process.stdout.write(`ocr ${fileName} page ${pageNumber}\n`);
        try {
          const pages = await service.ocrPdf(pdfPath, {
            extractionMode: 'fullPage',
            parser: 'multi_para',
            angle: true,
            maxSideLen: 1600,
            forceChunk: true,
            chunkMaxPages: 1,
            packageId,
            tempRoot,
            scanRules: {
              enabled: true,
              scope: 'range',
              ranges: String(pageNumber)
            }
          });
          const page = pages[pageNumber - 1] || {};
          const text = pageText(page);
          results.push({
            fileName,
            pageNumber,
            totalPages,
            ok: text.trim().length > 0,
            ms: Date.now() - startedAt,
            chars: text.replace(/\s+/g, '').length,
            blocks: Array.isArray(page.blocks) ? page.blocks.length : 0,
            confidence: averageScore(page.blocks),
            sample: cleanSample(text)
          });
        } catch (error) {
          results.push({
            fileName,
            pageNumber,
            totalPages,
            ok: false,
            ms: Date.now() - startedAt,
            error: error.message
          });
        }
      }
    }
  } finally {
    await service.shutdown().catch(() => {});
  }

  const report = {
    ok: results.every((result) => result.ok),
    enginePath,
    packageId,
    packageRoot: packageId ? packageRoot : '',
    generatedAt: new Date().toISOString(),
    results
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: report.ok,
    reportPath,
    results: results.map((result) => ({
      fileName: result.fileName,
      pageNumber: result.pageNumber,
      ok: result.ok,
      ms: result.ms,
      chars: result.chars || 0,
      blocks: result.blocks || 0,
      confidence: result.confidence,
      error: result.error || ''
    }))
  }));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
