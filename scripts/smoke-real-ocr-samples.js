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
const ocrMode = process.env.SCRUTARIO_OCR_MODE || 'balanced';
const writingDirection = process.env.SCRUTARIO_OCR_DIRECTION || '';
const enableFallback = process.env.SCRUTARIO_OCR_ENABLE_FALLBACK === '1';
const fallbackPackageId = process.env.SCRUTARIO_OCR_FALLBACK_PACKAGE_ID || 'paddle-ppocrv5';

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

function compactText(value) {
  return String(value || '').replace(/\s+/g, '');
}

function cjkCount(value) {
  const matches = String(value || '').match(/[\u3400-\u9fff\uf900-\ufaff]/g);
  return matches ? matches.length : 0;
}

function inferExpectCjk(fileName) {
  if (process.env.SCRUTARIO_OCR_EXPECT_CJK !== undefined) {
    return process.env.SCRUTARIO_OCR_EXPECT_CJK !== '0';
  }
  return cjkCount(fileName) > 0;
}

function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
}

function defaultQualityThresholds(id) {
  if (id === 'tesseract5') {
    return { minConfidence: 0.35, minCjkChars: 10, minCjkRatio: 0.35 };
  }
  if (id === 'cnocr-doc') {
    return { minConfidence: 0.35, minCjkChars: 6, minCjkRatio: 0.18 };
  }
  if (id === 'kraken-htr') {
    return { minConfidence: 0.05, minCjkChars: 6, minCjkRatio: 0.18 };
  }
  return { minConfidence: 0.05, minCjkChars: 6, minCjkRatio: 0.12 };
}

function qualityResult(fileName, text, blocks, packageId) {
  const compact = compactText(text);
  const confidence = averageScore(blocks);
  const expectCjk = inferExpectCjk(fileName);
  const defaults = defaultQualityThresholds(packageId);
  const minConfidence = numberEnv('SCRUTARIO_OCR_MIN_CONFIDENCE', defaults.minConfidence);
  const minCjkChars = numberEnv('SCRUTARIO_OCR_MIN_CJK_CHARS', defaults.minCjkChars);
  const minCjkRatio = numberEnv('SCRUTARIO_OCR_MIN_CJK_RATIO', defaults.minCjkRatio);
  const cjk = cjkCount(compact);
  const cjkRatio = compact.length ? Math.round((cjk / compact.length) * 1000) / 1000 : 0;
  const issues = [];
  if (!compact) issues.push('empty_text');
  if (!Array.isArray(blocks) || !blocks.length) issues.push('empty_blocks');
  if (confidence !== null && confidence <= minConfidence) issues.push('low_confidence');
  if (expectCjk && cjk < minCjkChars) issues.push('too_few_cjk');
  if (expectCjk && cjkRatio < minCjkRatio) issues.push('low_cjk_ratio');
  return {
    ok: issues.length === 0,
    issues,
    chars: compact.length,
    cjk,
    cjkRatio,
    confidence
  };
}

function qualityPolicyForPackage(id, fileName) {
  const defaults = defaultQualityThresholds(id);
  return {
    expectCjk: inferExpectCjk(fileName),
    minScore: numberEnv('SCRUTARIO_OCR_MIN_CONFIDENCE', defaults.minConfidence),
    minCjkChars: numberEnv('SCRUTARIO_OCR_MIN_CJK_CHARS', defaults.minCjkChars),
    minCjkRatio: numberEnv('SCRUTARIO_OCR_MIN_CJK_RATIO', defaults.minCjkRatio)
  };
}

function fallbackOptions(manager, id, fileName) {
  if (!manager || !enableFallback || !id || id === fallbackPackageId) return {};
  const fallbackProfileOptions = manager.resolveProfileOptions(
    fallbackPackageId,
    '',
    process.env.SCRUTARIO_OCR_FALLBACK_MODE || ocrMode
  );
  return {
    qualityPolicy: qualityPolicyForPackage(id, fileName),
    fallbackQuality: qualityPolicyForPackage(fallbackPackageId, fileName),
    fallbackPackageId,
    fallbackProfile: fallbackProfileOptions.profile || {},
    fallbackDpi: fallbackProfileOptions.dpi || 260,
    fallbackWritingDirection: writingDirection || fallbackProfileOptions.writingDirection || 'horizontal-ltr'
  };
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
            ...(manager ? manager.resolveProfileOptions(packageId, '', ocrMode) : {}),
            ...fallbackOptions(manager, packageId, fileName),
            extractionMode: 'fullPage',
            parser: 'multi_para',
            angle: true,
            maxSideLen: 1600,
            forceChunk: true,
            chunkMaxPages: 1,
            packageId,
            writingDirection: writingDirection || undefined,
            tempRoot,
            scanRules: {
              enabled: true,
              scope: 'range',
              ranges: String(pageNumber),
              direction: writingDirection || undefined
            }
          });
          const page = pages[pageNumber - 1] || {};
          const text = pageText(page);
          const blocks = Array.isArray(page.blocks) ? page.blocks : [];
          const quality = qualityResult(fileName, text, blocks, packageId);
          results.push({
            fileName,
            pageNumber,
            totalPages,
            ok: quality.ok,
            textOk: text.trim().length > 0,
            qualityIssues: quality.issues,
            ms: Date.now() - startedAt,
            chars: quality.chars,
            cjk: quality.cjk,
            cjkRatio: quality.cjkRatio,
            blocks: blocks.length,
            confidence: quality.confidence,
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
      textOk: result.textOk || false,
      qualityIssues: result.qualityIssues || [],
      ms: result.ms,
      chars: result.chars || 0,
      cjk: result.cjk || 0,
      cjkRatio: result.cjkRatio || 0,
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
