const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { UmiOcrService } = require('../out/main/ocr');

const tempRoot = path.join(process.cwd(), 'tmp', 'stress-ocr-chunks');
const pageCount = Number(process.env.SCRUTARIO_STRESS_OCR_PAGES || 1000);
const chunkMaxPages = Number(process.env.SCRUTARIO_STRESS_OCR_CHUNK_PAGES || 25);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

class FakeChunkOcrService extends UmiOcrService {
  async ensureRunning() {
    return 1224;
  }

  async ocrSinglePdf(pdfPath, _jobOptions, progress) {
    const bytes = await fs.readFile(pdfPath);
    const pdf = await PDFDocument.load(bytes);
    const pages = pdf.getPageCount();
    progress?.({ stage: 'ocr_running', processed: pages, total: pages });
    return Array.from({ length: pages }, (_value, index) => ({
      text: `chunk ${path.basename(pdfPath)} page ${index + 1}`,
      blocks: [{
        index,
        text: `chunk ${path.basename(pdfPath)} page ${index + 1}`,
        end: '\n',
        score: 0.98,
        box: [[0, 0], [100, 0], [100, 20], [0, 20]],
        bounds: { x: 0, y: 0, width: 100, height: 20 }
      }]
    }));
  }
}

async function createPdf(filePath) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const page = pdf.addPage([320, 240]);
    page.drawText(`ocr scheduling page ${pageNumber}`, { x: 32, y: 160, size: 10, font });
  }
  await fs.writeFile(filePath, Buffer.from(await pdf.save()));
}

async function main() {
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });

  const pdfPath = path.join(tempRoot, 'ocr-chunk-stress.pdf');
  await createPdf(pdfPath);

  const service = new FakeChunkOcrService();
  const checkpoints = [];
  const progressEvents = [];
  const started = performance.now();
  const pages = await service.ocrPdf(pdfPath, {
    forceChunk: true,
    chunkMaxPages,
    chunkDelayMs: 1,
    tempRoot,
    onChunkDone: async (chunk) => checkpoints.push({
      startPage: chunk.startPage,
      pageCount: chunk.pageCount,
      pages: chunk.pages.length
    })
  }, (event) => progressEvents.push(event));
  const ms = Math.round(performance.now() - started);

  const expectedChunks = Math.ceil(pageCount / chunkMaxPages);
  assert(pages.length === pageCount, `OCR result page count mismatch: ${pages.length}`);
  assert(checkpoints.length === expectedChunks, `checkpoint count mismatch: ${checkpoints.length}`);
  assert(checkpoints.every((checkpoint) => checkpoint.pages === checkpoint.pageCount), 'checkpoint page payload mismatch');
  assert(progressEvents.some((event) => event.stage === 'ocr_split_done'), 'missing split completion progress event');
  assert(progressEvents.some((event) => event.stage === 'ocr_checkpoint') === false, 'service layer should not emit database checkpoints');

  const leftovers = await fs.readdir(tempRoot);
  assert(!leftovers.some((name) => name.startsWith('pdf-chunks-')), `temporary chunks were not cleaned: ${leftovers.join(', ')}`);

  console.log(JSON.stringify({
    ok: true,
    pages: pageCount,
    chunkMaxPages,
    chunks: expectedChunks,
    checkpoints: checkpoints.length,
    progressEvents: progressEvents.length,
    ms
  }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });
