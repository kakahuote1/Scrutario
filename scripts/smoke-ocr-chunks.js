const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { PythonOcrService, UmiOcrService } = require('../out/main/ocr');

const tempRoot = path.join(process.cwd(), 'tmp', 'ocr-chunk-smoke');

class FakeChunkOcrService extends UmiOcrService {
  constructor(options = {}) {
    super();
    this.failChunks = new Set(options.failChunks || []);
  }

  async ensureRunning() {
    return 1224;
  }

  async ocrSinglePdf(pdfPath, _jobOptions, progress) {
    const chunkNumber = Number((path.basename(pdfPath).match(/^chunk-(\d+)/) || [])[1] || 0);
    if (this.failChunks.has(chunkNumber)) {
      throw new Error(`planned chunk failure ${chunkNumber}`);
    }

    const bytes = await fs.readFile(pdfPath);
    const pdf = await PDFDocument.load(bytes);
    const pageCount = pdf.getPageCount();
    progress?.({ stage: 'ocr_running', processed: pageCount, total: pageCount });
    return Array.from({ length: pageCount }, (_value, index) => {
      return {
        text: `${path.basename(pdfPath)} page ${index + 1}`,
        blocks: [
          {
            index,
            text: `${path.basename(pdfPath)} page ${index + 1}`,
            end: '\n',
            score: 0.99,
            box: [[0, 0], [100, 0], [100, 20], [0, 20]],
            bounds: { x: 0, y: 0, width: 100, height: 20 }
          }
        ]
      };
    });
  }
}

async function createSamplePdf(pdfPath) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    const page = pdf.addPage([320, 240]);
    page.drawText(`chunk smoke page ${index + 1}`, {
      x: 40,
      y: 160,
      size: 18,
      font
    });
  }
  const bytes = await pdf.save();
  await fs.writeFile(pdfPath, Buffer.from(bytes));
}

async function main() {
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const pdfPath = path.join(tempRoot, 'sample.pdf');
  await createSamplePdf(pdfPath);

  const progressEvents = [];
  const checkpoints = [];
  const service = new FakeChunkOcrService();
  const pages = await service.ocrPdf(pdfPath, {
    forceChunk: true,
    chunkMaxPages: 1,
    tempRoot,
    onChunkDone: async (chunk) => checkpoints.push({
      startPage: chunk.startPage,
      pageCount: chunk.pageCount,
      pages: chunk.pages.length
    })
  }, (event) => progressEvents.push(event));

  if (pages.length !== 3) {
    throw new Error(`Expected 3 OCR pages, got ${pages.length}.`);
  }
  if (!pages.every((page) => page.text.includes('chunk-') && page.blocks.length === 1)) {
    throw new Error(`Unexpected OCR merge result: ${JSON.stringify(pages)}`);
  }
  if (!progressEvents.some((event) => event.stage === 'ocr_split_done')) {
    throw new Error('Missing split completion progress event.');
  }
  if (checkpoints.length !== 3 || !checkpoints.every((checkpoint) => checkpoint.pageCount === 1 && checkpoint.pages === 1)) {
    throw new Error(`Unexpected checkpoint callbacks: ${JSON.stringify(checkpoints)}`);
  }

  const failedProgressEvents = [];
  const failedCheckpoints = [];
  const failedChunks = [];
  const failureService = new FakeChunkOcrService({ failChunks: [2] });
  const partialPages = await failureService.ocrPdf(pdfPath, {
    forceChunk: true,
    chunkMaxPages: 1,
    tempRoot,
    onChunkDone: async (chunk) => failedCheckpoints.push(chunk.startPage),
    onChunkError: async (chunk) => failedChunks.push(chunk.startPage)
  }, (event) => failedProgressEvents.push(event));

  if (partialPages.length !== 3 || partialPages[1].text !== '' || partialPages[1].blocks.length !== 0) {
    throw new Error(`Unexpected partial OCR result: ${JSON.stringify(partialPages)}`);
  }
  if (partialPages.ocrErrors?.length !== 1 || partialPages.ocrErrors[0].startPage !== 2) {
    throw new Error(`Missing failed chunk metadata: ${JSON.stringify(partialPages.ocrErrors)}`);
  }
  if (!failedProgressEvents.some((event) => event.stage === 'ocr_chunk_failed')) {
    throw new Error('Missing failed chunk progress event.');
  }
  if (failedCheckpoints.join(',') !== '1,3' || failedChunks.join(',') !== '2') {
    throw new Error(`Unexpected failure callbacks: checkpoints=${failedCheckpoints}; errors=${failedChunks}`);
  }

  let cancelChecks = 0;
  const cancelService = new FakeChunkOcrService();
  try {
    await cancelService.ocrPdf(pdfPath, {
      forceChunk: true,
      chunkMaxPages: 1,
      tempRoot,
      shouldCancel: () => {
        cancelChecks += 1;
        return cancelChecks > 1;
      }
    });
    throw new Error('Expected OCR cancellation to throw.');
  } catch (error) {
    if (!error.message.includes('取消')) {
      throw error;
    }
  }

  const mappedCheckpoints = [];
  const mappedProgressEvents = [];
  const mappedService = new FakeChunkOcrService();
  const mappedPages = await mappedService.ocrPdf(pdfPath, {
    forceChunk: true,
    chunkMaxPages: 1,
    tempRoot,
    scanRules: {
      enabled: true,
      scope: 'range',
      ranges: '2-3'
    },
    onChunkDone: async (chunk) => mappedCheckpoints.push({
      pageNumbers: chunk.pageNumbers.join(','),
      processedSelected: chunk.processedSelected,
      selectedTotal: chunk.selectedTotal
    })
  }, (event) => mappedProgressEvents.push(event));
  if (mappedPages.length !== 3 || mappedPages.pageMap.join(',') !== '2,3') {
    throw new Error(`Unexpected mapped OCR pages: ${JSON.stringify({ length: mappedPages.length, pageMap: mappedPages.pageMap })}`);
  }
  if (mappedCheckpoints.map((checkpoint) => checkpoint.pageNumbers).join('|') !== '2|3') {
    throw new Error(`Scan-rule checkpoints were not mapped to original pages: ${JSON.stringify(mappedCheckpoints)}`);
  }
  if (mappedCheckpoints.some((checkpoint, index) => checkpoint.processedSelected !== index + 1 || checkpoint.selectedTotal !== 2)) {
    throw new Error(`Scan-rule selected-page progress metadata is wrong: ${JSON.stringify(mappedCheckpoints)}`);
  }
  const appliedProgress = mappedProgressEvents.find((event) => event.stage === 'ocr_rules_applied');
  if (!appliedProgress || appliedProgress.processed !== 0 || appliedProgress.total !== 2 || appliedProgress.originalTotal !== 3) {
    throw new Error(`Scan-rule applied progress should use selected totals: ${JSON.stringify(appliedProgress)}`);
  }

  const fakeRunnerPath = path.join(tempRoot, 'fake-python-runner.js');
  await fs.writeFile(fakeRunnerPath, `
const pagesArg = process.argv[process.argv.indexOf('--pages') + 1] || '';
const pages = pagesArg.split(',').filter(Boolean).map(Number);
function block(page) {
  return { index: 0, text: 'live page ' + page, score: 0.98, bounds: { x: 1, y: 2, width: 30, height: 10 }, box: [[1,2],[31,2],[31,12],[1,12]] };
}
for (const page of pages) {
  console.log(JSON.stringify({ event: 'page_done', page, durationMs: page * 10, text: 'live page ' + page, blocks: [block(page)] }));
}
console.log(JSON.stringify({ ok: true, pages: pages.map((page) => ({ page, text: 'final page ' + page, blocks: [block(page)] })) }));
`, 'utf8');
  const pythonService = new PythonOcrService(null);
  const livePageCallbacks = [];
  const liveProgress = [];
  const pythonChunk = await pythonService.runPythonChunk({
    pythonPath: process.execPath,
    runnerPath: fakeRunnerPath,
    packageDir: tempRoot,
    packageName: 'Fake Python OCR',
    pythonEngine: 'fake',
    env: process.env
  }, pdfPath, [1, 2, 3], {
    totalPages: 3,
    profile: {},
    onPageDone: async (page) => livePageCallbacks.push({
      pageNumbers: page.pageNumbers.join(','),
      text: page.pages[0].text,
      durationMs: page.durationMs
    })
  }, (event) => liveProgress.push(event));
  if (livePageCallbacks.map((item) => item.pageNumbers).join('|') !== '1|2|3') {
    throw new Error(`Python page streaming callbacks are wrong: ${JSON.stringify(livePageCallbacks)}`);
  }
  if (!liveProgress.some((event) => event.stage === 'ocr_running' && event.startPage === 2 && event.endPage === 2)) {
    throw new Error(`Python page streaming progress missing: ${JSON.stringify(liveProgress)}`);
  }
  if (pythonChunk.pages.length !== 3 || !pythonChunk.pages.every((page) => page.text.startsWith('final page'))) {
    throw new Error(`Python chunk did not prefer final explicit page text: ${JSON.stringify(pythonChunk.pages)}`);
  }

  const emptyFinalRunnerPath = path.join(tempRoot, 'fake-empty-final-runner.js');
  await fs.writeFile(emptyFinalRunnerPath, `
const pagesArg = process.argv[process.argv.indexOf('--pages') + 1] || '';
const pages = pagesArg.split(',').filter(Boolean).map(Number);
for (const page of pages) {
  console.log(JSON.stringify({
    event: 'page_done',
    page,
    durationMs: page * 10,
    text: 'streamed page ' + page,
    blocks: [{ index: 0, text: 'streamed page ' + page, score: 0.88, bounds: { x: 1, y: 2, width: 30, height: 10 } }]
  }));
}
console.log(JSON.stringify({ ok: true, pages: pages.map((page) => ({ page, text: '', blocks: [] })) }));
`, 'utf8');
  const emptyFinalChunk = await pythonService.runPythonChunk({
    pythonPath: process.execPath,
    runnerPath: emptyFinalRunnerPath,
    packageDir: tempRoot,
    packageName: 'Fake Empty Final OCR',
    pythonEngine: 'fake',
    env: process.env
  }, pdfPath, [1, 2, 3], {
    totalPages: 3,
    profile: {}
  });
  if (emptyFinalChunk.pages.length !== 3 || !emptyFinalChunk.pages.every((page) => page.text.startsWith('streamed page') && page.blocks.length === 1)) {
    throw new Error(`Python empty final payload overwrote streamed pages: ${JSON.stringify(emptyFinalChunk.pages)}`);
  }

  const poorPrimaryRunnerPath = path.join(tempRoot, 'fake-poor-primary-runner.js');
  await fs.writeFile(poorPrimaryRunnerPath, `
const pagesArg = process.argv[process.argv.indexOf('--pages') + 1] || '';
const pages = pagesArg.split(',').filter(Boolean).map(Number);
for (const page of pages) {
  console.log(JSON.stringify({
    event: 'page_done',
    page,
    durationMs: 7,
    text: 'latin gibberish page ' + page,
    blocks: [{ index: 0, text: 'latin gibberish page ' + page, score: null, bounds: { x: 1, y: 2, width: 30, height: 10 } }]
  }));
}
console.log(JSON.stringify({ ok: true, pages: pages.map((page) => ({ page, text: 'latin gibberish page ' + page, blocks: [{ text: 'latin gibberish page ' + page, score: null }] })) }));
`, 'utf8');
  const cjkFallbackRunnerPath = path.join(tempRoot, 'fake-cjk-fallback-runner.js');
  await fs.writeFile(cjkFallbackRunnerPath, `
const pagesArg = process.argv[process.argv.indexOf('--pages') + 1] || '';
const pages = pagesArg.split(',').filter(Boolean).map(Number);
for (const page of pages) {
  const text = '天地玄黄宇宙洪荒第' + page + '页';
  console.log(JSON.stringify({
    event: 'page_done',
    page,
    durationMs: 11,
    text,
    blocks: [{ index: 0, text, score: 0.91, bounds: { x: 1, y: 2, width: 30, height: 10 } }]
  }));
}
console.log(JSON.stringify({ ok: true, pages: pages.map((page) => {
  const text = '天地玄黄宇宙洪荒第' + page + '页';
  return { page, text, blocks: [{ text, score: 0.91 }] };
}) }));
`, 'utf8');
  const fallbackService = new PythonOcrService({
    getEngineDescriptor: async (packageId) => {
      if (packageId !== 'fallback-cjk') throw new Error(`Unexpected fallback package ${packageId}`);
      return {
        type: 'python',
        packageId: 'fallback-cjk',
        packageName: 'Fallback CJK OCR',
        pythonPath: process.execPath,
        runnerPath: cjkFallbackRunnerPath,
        packageDir: tempRoot,
        pythonEngine: 'fake',
        env: process.env
      };
    }
  });
  const fallbackCallbacks = [];
  const fallbackProgress = [];
  const fallbackChunk = await fallbackService.runPythonChunk({
    type: 'python',
    packageId: 'poor-primary',
    packageName: 'Poor Primary OCR',
    pythonPath: process.execPath,
    runnerPath: poorPrimaryRunnerPath,
    packageDir: tempRoot,
    pythonEngine: 'fake',
    env: process.env
  }, pdfPath, [1, 2], {
    totalPages: 2,
    profile: {},
    fallbackPackageId: 'fallback-cjk',
    fallbackProfile: {},
    qualityPolicy: { expectCjk: true, minCjkChars: 3, minCjkRatio: 0.2 },
    fallbackQuality: { expectCjk: true, minCjkChars: 3, minCjkRatio: 0.2 },
    onPageDone: async (page) => fallbackCallbacks.push({
      pageNumbers: page.pageNumbers.join(','),
      text: page.pages[0].text
    })
  }, (event) => fallbackProgress.push(event));
  if (fallbackChunk.pages.length !== 2 || !fallbackChunk.pages.every((page) => page.text.includes('天地玄黄') && page.blocks[0].score > 0.8)) {
    throw new Error(`Python quality fallback did not replace low-quality pages: ${JSON.stringify(fallbackChunk.pages)}`);
  }
  if (!fallbackProgress.some((event) => event.stage === 'ocr_quality_retry') || !fallbackProgress.some((event) => event.stage === 'ocr_quality_retry_done')) {
    throw new Error(`Python quality fallback progress is missing: ${JSON.stringify(fallbackProgress)}`);
  }
  if (fallbackCallbacks.filter((item) => item.text.includes('天地玄黄')).length !== 2) {
    throw new Error(`Python quality fallback did not stream corrected checkpoints: ${JSON.stringify(fallbackCallbacks)}`);
  }

  const abortService = new PythonOcrService(null);
  abortService.getDescriptor = async () => ({
    type: 'python',
    packageId: 'poor-primary',
    packageName: 'Poor Primary OCR',
    pythonPath: process.execPath,
    runnerPath: poorPrimaryRunnerPath,
    packageDir: tempRoot,
    pythonEngine: 'fake',
    profile: {},
    env: process.env
  });
  const lowQualityCallbacks = [];
  let lowQualityAbort = null;
  try {
    await abortService.ocrPdf(pdfPath, {
      packageId: 'poor-primary',
      forceChunk: true,
      chunkMaxPages: 1,
      tempRoot,
      qualityPolicy: {
        expectCjk: true,
        minCjkChars: 3,
        minCjkRatio: 0.2,
        maxConsecutiveLowQualityPages: 2,
        abortMessage: '测试模型连续低质量'
      },
      onPageDone: async (page) => lowQualityCallbacks.push({
        pageNumbers: page.pageNumbers.join(','),
        status: page.pages[0].status,
        error: page.pages[0].error
      })
    });
  } catch (error) {
    lowQualityAbort = error;
  }
  if (!lowQualityAbort || !/连续低质量|可用中文结果/.test(lowQualityAbort.message)) {
    throw new Error(`Python low-quality guard did not abort: ${lowQualityAbort?.message || ''}`);
  }
  if (lowQualityCallbacks.length !== 2 || lowQualityCallbacks.some((item) => item.status !== 'low_quality')) {
    throw new Error(`Python low-quality guard did not mark low-quality pages: ${JSON.stringify(lowQualityCallbacks)}`);
  }

  const pythonMappedService = new PythonOcrService(null);
  pythonMappedService.getDescriptor = async () => ({
    type: 'python',
    pythonPath: process.execPath,
    runnerPath: fakeRunnerPath,
    packageDir: tempRoot,
    packageName: 'Fake Python OCR',
    pythonEngine: 'fake',
    profile: {},
    env: process.env
  });
  const pythonMappedProgress = [];
  const pythonMappedCallbacks = [];
  const pythonMappedPages = await pythonMappedService.ocrPdf(pdfPath, {
    packageId: 'fake',
    forceChunk: true,
    chunkMaxPages: 1,
    tempRoot,
    scanRules: {
      enabled: true,
      scope: 'range',
      ranges: '2-3'
    },
    onPageDone: async (page) => pythonMappedCallbacks.push({
      pageNumbers: page.pageNumbers.join(','),
      processedSelected: page.processedSelected,
      selectedTotal: page.selectedTotal
    })
  }, (event) => pythonMappedProgress.push(event));
  if (pythonMappedPages.length !== 3 || pythonMappedPages.pageMap.join(',') !== '2,3') {
    throw new Error(`Python scan-rule mapped pages are wrong: ${JSON.stringify({ length: pythonMappedPages.length, pageMap: pythonMappedPages.pageMap })}`);
  }
  if (pythonMappedCallbacks.map((item) => item.pageNumbers).join('|') !== '2|3') {
    throw new Error(`Python scan-rule callbacks were not mapped: ${JSON.stringify(pythonMappedCallbacks)}`);
  }
  const mappedPageEvents = pythonMappedProgress.filter((event) => Array.isArray(event.pageNumbers) && event.pageNumbers.length);
  if (mappedPageEvents.map((event) => event.pageNumbers.join(',')).join('|') !== '2|3') {
    throw new Error(`Python scan-rule progress events were not mapped: ${JSON.stringify(mappedPageEvents)}`);
  }

  const pythonRegionMappedService = new PythonOcrService(null);
  pythonRegionMappedService.getDescriptor = async () => ({
    type: 'python',
    pythonPath: process.execPath,
    runnerPath: fakeRunnerPath,
    packageDir: tempRoot,
    packageName: 'Fake Python OCR',
    pythonEngine: 'fake',
    profile: {},
    env: process.env
  });
  const regionMappedCallbacks = [];
  const regionMappedPages = await pythonRegionMappedService.ocrPdf(pdfPath, {
    packageId: 'fake',
    forceChunk: true,
    chunkMaxPages: 1,
    tempRoot,
    scanRules: {
      enabled: true,
      scope: 'range',
      ranges: '2',
      regions: [
        { type: 'include', x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
      ]
    },
    onPageDone: async (page) => regionMappedCallbacks.push({
      pageNumbers: page.pageNumbers.join(','),
      page: page.pages[0]
    })
  });
  const mappedRegionPage = regionMappedPages[1];
  const callbackRegionPage = regionMappedCallbacks[0]?.page;
  if (!mappedRegionPage?.blocks?.length || !callbackRegionPage?.blocks?.length) {
    throw new Error(`Python scan-rule region mapping did not return blocks: ${JSON.stringify({ mappedRegionPage, regionMappedCallbacks })}`);
  }
  for (const [label, block] of [['final', mappedRegionPage.blocks[0]], ['callback', callbackRegionPage.blocks[0]]]) {
    if (block.pageWidth !== 320 || block.pageHeight !== 240) {
      throw new Error(`Prepared OCR ${label} block was not mapped back to original PDF dimensions: ${JSON.stringify(block)}`);
    }
    if (block.bounds.x < 80 || block.bounds.x > 240 || block.bounds.y < 60 || block.bounds.y > 180) {
      throw new Error(`Prepared OCR ${label} block was not mapped back into the selected original region: ${JSON.stringify(block)}`);
    }
  }
  if (regionMappedCallbacks.map((item) => item.pageNumbers).join('|') !== '2') {
    throw new Error(`Python scan-rule region callback page numbers were not mapped: ${JSON.stringify(regionMappedCallbacks)}`);
  }

  const leftovers = await fs.readdir(tempRoot);
  if (leftovers.some((name) => name.startsWith('pdf-chunks-'))) {
    throw new Error(`Temporary chunk directory was not cleaned: ${leftovers.join(', ')}`);
  }

  console.log(JSON.stringify({
    ok: true,
    pages: pages.length,
    progressEvents: progressEvents.length,
    checkpoints: checkpoints.length,
    failedChunks: failedChunks.length,
    cancelChecks,
    mappedCheckpoints: mappedCheckpoints.length,
    livePageCallbacks: livePageCallbacks.length,
    emptyFinalPages: emptyFinalChunk.pages.length,
    fallbackPages: fallbackChunk.pages.length,
    lowQualityAbort: Boolean(lowQualityAbort),
    pythonMappedCallbacks: pythonMappedCallbacks.length,
    regionMappedCallbacks: regionMappedCallbacks.length
  }));
}

main()
  .catch(async (error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });
