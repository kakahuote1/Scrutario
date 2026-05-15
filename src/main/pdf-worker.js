const fs = require('node:fs/promises');
const { PDFDocument } = require('pdf-lib');

function send(message) {
  if (typeof process.send === 'function') process.send(message);
}

function progress(payload) {
  send({ type: 'progress', payload });
}

async function getPdfPageCount(pdfPath) {
  const sourceBytes = await fs.readFile(pdfPath);
  const pdf = await PDFDocument.load(sourceBytes, {
    ignoreEncryption: false,
    updateMetadata: false
  });
  return pdf.getPageCount();
}

async function runTask(message) {
  const { task, payload = {} } = message || {};
  if (task === 'extractTextFromPdf') {
    const { extractTextFromPdf } = require('./pdf');
    const pages = await extractTextFromPdf(payload.pdfPath, {
      ...(payload.options || {}),
      useWorker: false,
      progress
    });
    return { pages };
  }

  if (task === 'preparePdfForScanRules') {
    const { preparePdfForScanRules } = require('./scan-rules');
    const result = await preparePdfForScanRules(payload.pdfPath, payload.rawRules || {}, {
      ...(payload.options || {}),
      useWorker: false,
      progress
    });
    return {
      pdfPath: result.pdfPath,
      pageMap: result.pageMap,
      pageTransforms: result.pageTransforms,
      totalPages: result.totalPages,
      createdTemp: Boolean(result.pdfPath && result.pdfPath !== payload.pdfPath)
    };
  }

  if (task === 'splitPdfIntoChunks') {
    const { splitPdfIntoChunks } = require('./ocr');
    return splitPdfIntoChunks(payload.pdfPath, {
      ...(payload.options || {}),
      useWorker: false
    }, progress);
  }

  if (task === 'getPdfPageCount') {
    return { pageCount: await getPdfPageCount(payload.pdfPath) };
  }

  throw new Error(`未知 PDF 后台任务：${task || ''}`);
}

process.on('message', async (message) => {
  try {
    const payload = await runTask(message);
    send({ type: 'result', payload });
  } catch (error) {
    send({
      type: 'error',
      message: error?.message || String(error),
      stack: error?.stack || ''
    });
  } finally {
    setTimeout(() => process.exit(0), 0);
  }
});
