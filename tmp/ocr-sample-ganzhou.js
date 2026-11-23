const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PDFDocument } = require('pdf-lib');

const pdfPath = 'D:\\cursor\\workplace\\search\\pdf\\赣州府志（一、二、三）.pdf(历代地方志)(Z-Library).pdf';
const pageNumber = 740;
const outDir = path.resolve('tmp/pdfs');
const pagePdfPath = path.join(outDir, `ganzhou-page-${pageNumber}.pdf`);
const outTextPath = path.join(outDir, `ganzhou-page-${pageNumber}-umi.txt`);
const exePath = path.resolve('vendor/umi-ocr/Umi-OCR_Rapid_v2.1.5/Umi-OCR.exe');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function buildSinglePagePdf() {
  await fs.mkdir(outDir, { recursive: true });
  const bytes = await fs.readFile(pdfPath);
  const source = await PDFDocument.load(bytes);
  const target = await PDFDocument.create();
  const [page] = await target.copyPages(source, [pageNumber - 1]);
  target.addPage(page);
  const out = await target.save();
  await fs.writeFile(pagePdfPath, Buffer.from(out));
}

async function findRunningPort() {
  for (let port = 1224; port <= 1234; port += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        signal: AbortSignal.timeout(1000)
      });
      const text = await response.text();
      if (response.ok && text.includes('Umi-OCR')) return port;
    } catch {
      // Try the next port.
    }
  }
  return null;
}

async function ensureUmi() {
  const existing = await findRunningPort();
  if (existing) return { port: existing, child: null };
  const child = spawn(exePath, ['--hide'], {
    cwd: path.dirname(exePath),
    detached: false,
    stdio: 'ignore',
    windowsHide: true
  });

  const start = Date.now();
  while (Date.now() - start < 45000) {
    const port = await findRunningPort();
    if (port) return { port, child };
    await sleep(900);
  }
  throw new Error('Umi-OCR did not start in time.');
}

async function postJson(port, route, payload) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const text = await response.text();
  const body = JSON.parse(text);
  if (!response.ok || !body) throw new Error(text);
  return body;
}

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks.map((block) => `${block.text || ''}${block.end || ''}`).join('').trim();
}

async function upload(port) {
  const buffer = await fs.readFile(pagePdfPath);
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'application/pdf' }), path.basename(pagePdfPath));
  form.append('json', JSON.stringify({
    'doc.extractionMode': 'fullPage',
    'tbpu.parser': 'multi_para',
    'ocr.angle': true,
    'ocr.maxSideLen': 1600,
    pageRangeStart: 1,
    pageRangeEnd: -1,
    pageList: [],
    password: ''
  }));

  const response = await fetch(`http://127.0.0.1:${port}/api/doc/upload`, {
    method: 'POST',
    body: form
  });
  const text = await response.text();
  const body = JSON.parse(text);
  if (!response.ok || body.code !== 100) throw new Error(text);
  return body.data;
}

async function poll(port, jobId) {
  const start = Date.now();
  while (Date.now() - start < 10 * 60 * 1000) {
    const status = await postJson(port, '/api/doc/result', {
      id: jobId,
      is_data: true,
      format: 'dict',
      is_unread: false
    });
    if (status.is_done) {
      if (status.state !== 'success') throw new Error(status.message || 'OCR failed.');
      return Array.isArray(status.data) ? status.data : [];
    }
    await sleep(1000);
  }
  throw new Error('OCR timed out.');
}

async function main() {
  await buildSinglePagePdf();
  const { port, child } = await ensureUmi();
  let jobId = null;
  try {
    jobId = await upload(port);
    const pages = await poll(port, jobId);
    const first = pages[0] || {};
    const blocks = first.code === 100 ? first.data : [];
    const text = textFromBlocks(blocks);
    await fs.writeFile(outTextPath, text, 'utf8');
    console.log(JSON.stringify({
      ok: true,
      port,
      pageNumber,
      blocks: Array.isArray(blocks) ? blocks.length : 0,
      textLength: text.length,
      sample: text.slice(0, 300),
      outTextPath
    }, null, 2));
  } finally {
    if (jobId) {
      await fetch(`http://127.0.0.1:${port}/api/doc/clear/${encodeURIComponent(jobId)}`).catch(() => {});
    }
    await postJson(port, '/argv', ['--quit']).catch(() => {});
    await sleep(1200);
    if (child && !child.killed) child.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
