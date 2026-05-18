const fs = require('node:fs/promises');
const { PDFDocument } = require('pdf-lib');

interface WorkerTaskMessage {
  task?: string;
  payload?: {
    pdfPath?: string;
    rawRules?: Record<string, unknown>;
    options?: Record<string, unknown>;
  };
}

function send(message: Record<string, unknown>): void {
  if (typeof process.send === 'function') process.send(message);
}

function progress(payload: Record<string, unknown>): void {
  send({ type: 'progress', payload });
}

async function getPdfPageCount(pdfPath: string): Promise<number> {
  const sourceBytes = await fs.readFile(pdfPath);
  const pdf = await PDFDocument.load(sourceBytes, {
    ignoreEncryption: false,
    updateMetadata: false
  });
  return pdf.getPageCount();
}

async function runTask(message: WorkerTaskMessage): Promise<Record<string, unknown>> {
  const { task, payload = {} } = message || {};
  const pdfPath = String(payload.pdfPath || '');
  if (task === 'extractTextFromPdf') {
    const { extractTextFromPdf } = require('./pdf');
    const pages = await extractTextFromPdf(pdfPath, {
      ...(payload.options || {}),
      useWorker: false,
      progress
    });
    return { pages };
  }

  if (task === 'preparePdfForScanRules') {
    const { preparePdfForScanRules } = require('./scan-rules');
    const result = await preparePdfForScanRules(pdfPath, payload.rawRules || {}, {
      ...(payload.options || {}),
      useWorker: false,
      progress
    });
    return {
      pdfPath: result.pdfPath,
      pageMap: result.pageMap,
      pageTransforms: result.pageTransforms,
      totalPages: result.totalPages,
      createdTemp: Boolean(result.pdfPath && result.pdfPath !== pdfPath)
    };
  }

  if (task === 'splitPdfIntoChunks') {
    const { splitPdfIntoChunks } = require('./ocr');
    return splitPdfIntoChunks(pdfPath, {
      ...(payload.options || {}),
      useWorker: false
    }, progress);
  }

  if (task === 'getPdfPageCount') {
    return { pageCount: await getPdfPageCount(pdfPath) };
  }

  throw new Error(`未知 PDF 后台任务：${task || ''}`);
}

process.on('message', async (message) => {
  try {
    const payload = await runTask(message as WorkerTaskMessage);
    send({ type: 'result', payload });
  } catch (error: unknown) {
    const failure = error instanceof Error ? error : new Error(String(error));
    send({
      type: 'error',
      message: failure.message,
      stack: failure.stack || ''
    });
  } finally {
    setTimeout(() => process.exit(0), 0);
  }
});
