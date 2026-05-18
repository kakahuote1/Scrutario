const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const {
  mapPreparedPagesToOriginal,
  effectiveRulesForPage,
  normalizeScanRules,
  orderRegionsForReading,
  pageMatchesRules,
  parsePageRanges,
  preparePdfForScanRules,
  rulesNeedPreparedPdf
} = require('../out/main/scan-rules');

const root = path.join(process.cwd(), 'tmp', 'scan-rules-smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function createSamplePdf(filePath) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    const page = pdf.addPage([300, 420]);
    page.drawText(`page ${index + 1}`, { x: 40, y: 360, size: 22, font });
    page.drawText(`body ${index + 1}`, { x: 60, y: 220, size: 22, font });
  }
  await fs.writeFile(filePath, Buffer.from(await pdf.save()));
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const pdfPath = path.join(root, 'sample.pdf');
  await createSamplePdf(pdfPath);

  const ranges = parsePageRanges('2-3,10', 3);
  assert(ranges.has(2) && ranges.has(3) && !ranges.has(1), 'page range parsing failed');

  const rules = normalizeScanRules({
    enabled: true,
    scope: 'range',
    ranges: '2-3',
    regions: [
      { type: 'include', order: 2, x: 0.1, y: 0.45, width: 0.8, height: 0.25 },
      { type: 'include', order: 1, x: 0.1, y: 0.1, width: 0.8, height: 0.2 }
    ]
  });
  assert(pageMatchesRules(2, rules, 3), 'page rule did not match page 2');
  assert(!pageMatchesRules(1, rules, 3), 'page rule matched page 1 unexpectedly');
  assert(rules.regions[0].order === 1, 'region ordering failed');
  const periodicRules = normalizeScanRules({ enabled: true, scope: 'periodic', periodStart: 2, periodStep: 3 });
  assert(pageMatchesRules(2, periodicRules, 10) && pageMatchesRules(5, periodicRules, 10), 'periodic rule did not match expected pages');
  assert(!pageMatchesRules(4, periodicRules, 10), 'periodic rule matched unexpected page');
  const directionOnlyRules = normalizeScanRules({ enabled: true, direction: 'vertical-rtl' });
  assert(!rulesNeedPreparedPdf(directionOnlyRules, 10000), 'direction-only rules should not rewrite large PDFs');
  const limitedRules = normalizeScanRules({ enabled: true, limitRanges: '2-3', scope: 'all' });
  assert(effectiveRulesForPage(1, limitedRules, 3) === null, 'limit range did not exclude page 1');
  assert(effectiveRulesForPage(2, limitedRules, 3) !== null, 'limit range did not include page 2');
  assert(rulesNeedPreparedPdf(limitedRules, 3), 'limited rules should prepare a subset PDF');
  const verticalOrder = orderRegionsForReading([
    { id: 'left', x: 0.1, y: 0.1, width: 0.2, height: 0.8, order: 1 },
    { id: 'right', x: 0.7, y: 0.1, width: 0.2, height: 0.8, order: 2 }
  ], { direction: 'vertical-rtl', autoOrder: true });
  assert(verticalOrder.map((region) => region.id).join(',') === 'right,left', 'vertical rtl region order failed');
  const manualOrder = orderRegionsForReading(verticalOrder, { direction: 'vertical-ltr', autoOrder: false });
  assert(manualOrder.map((region) => region.id).join(',') === 'right,left', 'manual region order was not preserved');
  const groupedRules = normalizeScanRules({
    enabled: true,
    profiles: [
      { name: '全书', scope: 'all', regions: [{ type: 'include', x: 0, y: 0, width: 1, height: 1 }] },
      { name: '跳过第2页', action: 'skip', scope: 'range', ranges: '2' },
      { name: '第3页覆盖', scope: 'range', ranges: '3', regions: [{ type: 'include', x: 0.1, y: 0.1, width: 0.5, height: 0.5 }] }
    ]
  });
  assert(effectiveRulesForPage(1, groupedRules, 3)?.regions.length === 1, 'base rule did not match page 1');
  assert(effectiveRulesForPage(2, groupedRules, 3) === null, 'skip override did not exclude page 2');
  assert(effectiveRulesForPage(3, groupedRules, 3)?.regions[0].width === 0.5, 'range override did not win page 3');
  const mergedRules = normalizeScanRules({
    enabled: true,
    profiles: [
      { name: '全书去页眉', scope: 'all', regions: [{ type: 'exclude', x: 0, y: 0, width: 1, height: 0.08 }] },
      {
        name: '第三页双栏',
        scope: 'range',
        ranges: '3',
        direction: 'vertical-rtl',
        regions: [
          { id: 'right-column', type: 'include', x: 0.55, y: 0.12, width: 0.35, height: 0.82 },
          { id: 'left-column', type: 'include', x: 0.1, y: 0.12, width: 0.35, height: 0.82 }
        ]
      }
    ]
  });
  const mergedPageRules = effectiveRulesForPage(3, mergedRules, 3);
  assert(mergedPageRules.regions.length === 3, 'merged rules did not combine include and exclude regions');
  assert(mergedPageRules.regions.filter((region) => region.type === 'include').map((region) => region.id).join(',') === 'right-column,left-column', 'merged vertical reading order failed');
  assert(mergedPageRules.regions.some((region) => region.type === 'exclude'), 'global exclude rule was not retained');

  const prepared = await preparePdfForScanRules(pdfPath, rules, { tempRoot: root });
  const preparedBytes = await fs.readFile(prepared.pdfPath);
  assert(!preparedBytes.toString('latin1').includes('NaN'), 'prepared PDF contains invalid NaN operators');
  const preparedPdf = await PDFDocument.load(preparedBytes);
  assert(preparedPdf.getPageCount() === 2, 'prepared PDF page count mismatch');
  assert(prepared.pageMap.join(',') === '2,3', 'page map mismatch');
  assert(Array.isArray(prepared.pageTransforms) && prepared.pageTransforms.length === 2, 'page coordinate transforms missing');
  const firstSegments = prepared.pageTransforms[0].segments;
  assert(firstSegments.length === 2, 'prepared region segments missing');
  assert(Math.abs(firstSegments[0].sourceX - 30) < 0.001 && Math.abs(firstSegments[0].sourceY - 42) < 0.001, 'first include region source origin changed');
  assert(Math.abs(firstSegments[0].sourceWidth - 240) < 0.001 && Math.abs(firstSegments[0].sourceHeight - 84) < 0.001, 'first include region source size changed');
  assert(Math.abs(firstSegments[1].sourceX - 30) < 0.001 && Math.abs(firstSegments[1].sourceY - 189) < 0.001, 'second include region source origin changed');
  assert(Math.abs(firstSegments[1].sourceWidth - 240) < 0.001 && Math.abs(firstSegments[1].sourceHeight - 105) < 0.001, 'second include region source size changed');

  const mapped = mapPreparedPagesToOriginal([
    {
      text: '二',
      blocks: [{
        index: 0,
        text: '二',
        bounds: { x: 12, y: 100, width: 20, height: 18 },
        pageWidth: 240,
        pageHeight: 189
      }]
    },
    { text: '三' }
  ], prepared.pageMap, prepared.totalPages, prepared.pageTransforms);
  assert(mapped.length === 3 && mapped[0].text === '' && mapped[1].text === '二' && mapped[2].text === '三', 'page mapping failed');
  assert(mapped.pageMap.join(',') === '2,3', 'mapped page metadata was not retained');
  assert(mapped[1].blocks[0].pageWidth === 300 && mapped[1].blocks[0].pageHeight === 420, 'mapped block page size did not return to original page');
  assert(mapped[1].blocks[0].bounds.y > 180, 'mapped block did not return to original include-region coordinates');

  await prepared.cleanup();

  const groupedPrepared = await preparePdfForScanRules(pdfPath, groupedRules, { tempRoot: root });
  assert(groupedPrepared.pageMap.join(',') === '1,3', 'rule profiles did not skip/override expected pages');
  await groupedPrepared.cleanup();

  const noOpPrepared = await preparePdfForScanRules(pdfPath, directionOnlyRules, { tempRoot: root });
  assert(noOpPrepared.pdfPath === pdfPath && noOpPrepared.pageMap === null, 'direction-only rules should use original PDF');
  await noOpPrepared.cleanup();

  const combinedPrepared = await preparePdfForScanRules(pdfPath, normalizeScanRules({
    enabled: true,
    regions: [
      { type: 'include', x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
      { type: 'exclude', x: 0.3, y: 0.3, width: 0.2, height: 0.2 }
    ]
  }), { tempRoot: root });
  const combinedBytes = await fs.readFile(combinedPrepared.pdfPath);
  const combinedPdf = await PDFDocument.load(combinedBytes);
  assert(combinedPdf.getPageCount() === 3, 'include/exclude combined rules did not preserve page count');
  await combinedPrepared.cleanup();

  console.log(JSON.stringify({ ok: true }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
