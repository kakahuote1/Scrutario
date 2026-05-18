const fs = require('node:fs/promises');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { UmiOcrService } = require('../out/main/ocr');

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
    onChunkDone: async (chunk) => mappedCheckpoints.push(chunk.pageNumbers.join(','))
  });
  if (mappedPages.length !== 3 || mappedPages.pageMap.join(',') !== '2,3') {
    throw new Error(`Unexpected mapped OCR pages: ${JSON.stringify({ length: mappedPages.length, pageMap: mappedPages.pageMap })}`);
  }
  if (mappedCheckpoints.join('|') !== '2|3') {
    throw new Error(`Scan-rule checkpoints were not mapped to original pages: ${mappedCheckpoints.join('|')}`);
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
    mappedCheckpoints: mappedCheckpoints.length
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
