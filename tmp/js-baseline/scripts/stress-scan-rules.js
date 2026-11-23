const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const {
  effectiveRulesForPage,
  normalizeScanRules,
  preparePdfForScanRules
} = require('../src/main/scan-rules');

const root = path.join(process.cwd(), 'tmp', 'stress-scan-rules');
const logicalPages = Number(process.env.SCRUTARIO_STRESS_RULE_LOGICAL_PAGES || 10000);
const pdfPages = Number(process.env.SCRUTARIO_STRESS_RULE_PDF_PAGES || 1000);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function createPdf(filePath, pageCount) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = pdf.addPage([300, 420]);
    page.drawText(`stress page ${pageNumber}`, { x: 34, y: 360, size: 12, font });
    page.drawText('left column text', { x: 52, y: 230, size: 10, font });
    page.drawText('right column text', { x: 170, y: 230, size: 10, font });
  }
  await fs.writeFile(filePath, Buffer.from(await pdf.save()));
}

function buildLogicalRules() {
  return normalizeScanRules({
    enabled: true,
    profiles: [
      {
        name: '全书竖排主规则',
        scope: 'all',
        direction: 'vertical-rtl',
        regions: [
          { type: 'exclude', x: 0, y: 0, width: 1, height: 0.08 },
          { type: 'exclude', x: 0, y: 0.94, width: 1, height: 0.06 }
        ]
      },
      { name: '每十页图版跳过', action: 'skip', scope: 'periodic', periodStart: 10, periodStep: 10 },
      {
        name: '100-199 页双栏横排',
        scope: 'range',
        ranges: '100-199',
        direction: 'horizontal-ltr',
        regions: [
          { id: 'left', type: 'include', x: 0.08, y: 0.12, width: 0.38, height: 0.78 },
          { id: 'right', type: 'include', x: 0.54, y: 0.12, width: 0.38, height: 0.78 }
        ]
      },
      {
        name: '777 页单页特例',
        scope: 'current',
        currentPage: 777,
        direction: 'vertical-ltr',
        regions: [
          { id: 'special', type: 'include', x: 0.18, y: 0.18, width: 0.66, height: 0.68 }
        ]
      }
    ]
  });
}

function buildPrepareRules() {
  return normalizeScanRules({
    enabled: true,
    profiles: [
      { name: '默认不扫', action: 'skip', scope: 'all' },
      {
        name: '前 250 页双栏',
        scope: 'range',
        ranges: '1-250',
        direction: 'vertical-rtl',
        regions: [
          { id: 'right', type: 'include', x: 0.54, y: 0.12, width: 0.38, height: 0.78 },
          { id: 'left', type: 'include', x: 0.08, y: 0.12, width: 0.38, height: 0.78 },
          { type: 'exclude', x: 0, y: 0, width: 1, height: 0.08 }
        ]
      },
      { name: '指定跳过页', action: 'skip', scope: 'range', ranges: '50,100,150,200,250' },
      {
        name: '777 页单页插扫',
        scope: 'current',
        currentPage: 777,
        direction: 'vertical-ltr',
        regions: [{ id: 'single', type: 'include', x: 0.2, y: 0.2, width: 0.6, height: 0.65 }]
      }
    ]
  });
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const logicalRules = buildLogicalRules();
  const logicStart = performance.now();
  let skipped = 0;
  let rangeOverrides = 0;
  for (let pageNumber = 1; pageNumber <= logicalPages; pageNumber += 1) {
    const rules = effectiveRulesForPage(pageNumber, logicalRules, logicalPages);
    if (!rules) {
      skipped += 1;
      continue;
    }
    if (pageNumber >= 100 && pageNumber <= 199) {
      if (rules.direction === 'horizontal-ltr-ttb' && rules.regions.filter((region) => region.type === 'include').length === 2) {
        rangeOverrides += 1;
      }
    }
  }
  const logicMs = Math.round(performance.now() - logicStart);
  assert(skipped > 0, 'periodic skip rules did not apply');
  assert(rangeOverrides === 100, `range override count mismatch: ${rangeOverrides}`);
  assert(effectiveRulesForPage(777, logicalRules, logicalPages)?.direction === 'vertical-btt-rtl', 'single-page direction override failed');

  const pdfPath = path.join(root, 'rules-stress.pdf');
  await createPdf(pdfPath, pdfPages);
  const prepareStart = performance.now();
  const prepared = await preparePdfForScanRules(pdfPath, buildPrepareRules(), { tempRoot: root });
  const prepareMs = Math.round(performance.now() - prepareStart);
  const expectedPreparedPages = 246;
  assert(prepared.pageMap.length === expectedPreparedPages, `prepared page count mismatch: ${prepared.pageMap.length}`);
  assert(prepared.pageMap[0] === 1 && prepared.pageMap.includes(777), 'prepared page map missed expected pages');
  await prepared.cleanup();

  console.log(JSON.stringify({
    ok: true,
    logicalPages,
    pdfPages,
    skipped,
    rangeOverrides,
    logicMs,
    preparedPages: prepared.pageMap.length,
    prepareMs
  }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });
