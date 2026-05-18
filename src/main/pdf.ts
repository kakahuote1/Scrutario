const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { runPdfWorker } = require('./pdf-worker-host');

type PdfProgress = {
  stage: string;
  processed?: number;
  total?: number;
  message?: string;
  [key: string]: unknown;
};

interface ExtractPdfOptions {
  useWorker?: boolean;
  timeoutMs?: number;
  shouldCancel?: () => boolean;
  progress?: (event: PdfProgress) => void;
  autoSkipScanned?: boolean;
  scanProbeThresholdPages?: unknown;
  probePageCount?: unknown;
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
}

interface PdfjsDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items: PdfTextItem[] }> }>;
}

let pdfjsPromise: Promise<any> | undefined;
const DEFAULT_SCAN_PROBE_THRESHOLD_PAGES = 300;
const DEFAULT_PROBE_PAGE_COUNT = 5;

async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
        require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')
      ).toString();
      return pdfjs;
    });
  }
  return pdfjsPromise;
}

function joinTextItems(items: PdfTextItem[]): string {
  let text = '';
  let lastY = null;

  for (const item of items) {
    const y = Math.round(item.transform?.[5] || 0);
    if (lastY !== null && Math.abs(y - lastY) > 5) {
      text += '\n';
    } else if (text && !text.endsWith('\n')) {
      text += ' ';
    }
    text += item.str || '';
    lastY = y;
  }

  return text.trim();
}

function positiveInteger(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.floor(number);
}

function pickProbePages(totalPages: number, pageCount: unknown = DEFAULT_PROBE_PAGE_COUNT): number[] {
  const count = Math.max(1, Math.min(totalPages, positiveInteger(pageCount, DEFAULT_PROBE_PAGE_COUNT)));
  if (count === 1) return [1];
  const pages = new Set<number>();
  for (let index = 0; index < count; index += 1) {
    pages.add(Math.max(1, Math.min(totalPages, Math.round(1 + ((totalPages - 1) * index) / (count - 1)))));
  }
  return [...pages].sort((a, b) => a - b);
}

function hasUsefulNativeText(texts: string[] = [], totalPages = texts.length): boolean {
  const textLength = texts.reduce((sum, page) => sum + String(page || '').replace(/\s/g, '').length, 0);
  return textLength >= Math.max(8, Math.min(80, totalPages * 2));
}

async function extractPdfjsPage(pdf: PdfjsDocument, pageNumber: number): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  const content = await page.getTextContent();
  return joinTextItems(content.items);
}

function emptyPages(totalPages: number): string[] {
  return Array.from({ length: Math.max(1, totalPages) }, () => '');
}

async function extractWithPdfjs(pdfPath: string, options: ExtractPdfOptions = {}): Promise<string[]> {
  const pdfjs = await loadPdfjs();
  const buffer = await fs.readFile(pdfPath);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    disableWorker: true
  });
  const pdf = await loadingTask.promise;
  const pages: string[] = [];

  try {
    const probeThreshold = positiveInteger(options.scanProbeThresholdPages, DEFAULT_SCAN_PROBE_THRESHOLD_PAGES);
    if (options.autoSkipScanned && pdf.numPages >= probeThreshold) {
      const probePages = pickProbePages(pdf.numPages, options.probePageCount);
      const probeTexts: string[] = [];
      for (const pageNumber of probePages) {
        options.progress?.({
          stage: 'pdf_text_probe',
          processed: probeTexts.length + 1,
          total: probePages.length,
          message: `正在抽样检测 PDF 文字层 ${probeTexts.length + 1}/${probePages.length}`
        });
        probeTexts.push(await extractPdfjsPage(pdf, pageNumber));
      }
      if (!hasUsefulNativeText(probeTexts, pdf.numPages)) {
        options.progress?.({
          stage: 'pdf_text_skip_scanned',
          processed: pdf.numPages,
          total: pdf.numPages,
          message: '未检测到可靠文字层，已跳过全文抽取'
        });
        return emptyPages(pdf.numPages);
      }
    }

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      pages.push(await extractPdfjsPage(pdf, pageNumber));
      if (pageNumber === 1 || pageNumber === pdf.numPages || pageNumber % 10 === 0) {
        options.progress?.({
          stage: 'pdf_text_extract',
          processed: pageNumber,
          total: pdf.numPages,
          message: `正在解析 PDF 文字层 ${pageNumber}/${pdf.numPages}`
        });
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  return pages.length ? pages : [''];
}

function extractWithPdftotext(pdfPath: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('pdftotext', ['-layout', '-enc', 'UTF-8', pdfPath, '-'], {
      windowsHide: true
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', reject);
    child.on('close', (code: number | null) => {
      if (code !== 0) {
        reject(new Error(stderr || `pdftotext exited with ${code}`));
        return;
      }

      const pages = stdout
        .split('\f')
        .map((page) => page.replace(/\r\n/g, '\n').trim())
        .filter((page, index, all) => page || index < all.length - 1);

      resolve(pages.length ? pages : ['']);
    });
  });
}

async function extractTextFromPdf(pdfPath: string, options: ExtractPdfOptions = {}): Promise<string[]> {
  if (process.env.SCRUTARIO_PDF_WORKER_CHILD !== '1' && options.useWorker !== false) {
    const result = await runPdfWorker('extractTextFromPdf', {
      pdfPath,
      options: {
        ...options,
        useWorker: false
      }
    }, {
      timeoutMs: options.timeoutMs || 5 * 60 * 1000,
      shouldCancel: options.shouldCancel,
      progress: options.progress
    });
    return Array.isArray(result?.pages) ? result.pages : [''];
  }

  try {
    return await extractWithPdfjs(pdfPath, options);
  } catch (error) {
    return extractWithPdftotext(pdfPath);
  }
}

module.exports = {
  extractTextFromPdf
};
