const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const { extractTextFromPdf } = require('../src/main/pdf');
const { preparePdfForScanRules } = require('../src/main/scan-rules');

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'tmp', 'pdf-boundary');
const REPORT_PATH = path.join(OUT_DIR, 'report.json');
const RENDER_DPI = 60;
const INFO_TIMEOUT_MS = 15000;
const RENDER_TIMEOUT_MS = 65000;
const PREPARE_TIMEOUT_MS = 30000;
const TEXT_PROBE_TIMEOUT_MS = 30000;

function runProcess(command, args, options = {}) {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs || RENDER_TIMEOUT_MS;
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd || ROOT,
      env: options.env || process.env,
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      resolve({
        command,
        args,
        code: null,
        timedOut: true,
        ms: Date.now() - startedAt,
        stdout,
        stderr
      });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        args,
        code: null,
        timedOut: false,
        ms: Date.now() - startedAt,
        stdout,
        stderr: `${stderr}${error.message}`
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        command,
        args,
        code,
        timedOut: false,
        ms: Date.now() - startedAt,
        stdout,
        stderr
      });
    });
  });
}

function parsePdfInfo(stdout) {
  const pagesMatch = stdout.match(/^Pages:\s+(\d+)/m);
  const sizeMatch = stdout.match(/^Page size:\s+(.+)$/m);
  return {
    pages: pagesMatch ? Number(pagesMatch[1]) : 0,
    pageSize: sizeMatch ? sizeMatch[1].trim() : ''
  };
}

function pickPages(totalPages) {
  if (!totalPages) return [];
  return [...new Set([1, Math.ceil(totalPages / 2), totalPages])]
    .filter((page) => page >= 1 && page <= totalPages);
}

function slugify(name) {
  return name
    .replace(/\.pdf$/i, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'pdf';
}

async function getFileSize(filePath) {
  const stat = await fs.stat(filePath);
  return stat.size;
}

async function renderPage(pdfPath, slug, pageNumber) {
  const prefix = path.join(OUT_DIR, `${slug}-p${pageNumber}`);
  const pngPath = `${prefix}.png`;
  await fs.rm(pngPath, { force: true }).catch(() => {});
  const result = await runProcess(
    'pdftoppm',
    ['-png', '-r', String(RENDER_DPI), '-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', pdfPath, prefix],
    { timeoutMs: RENDER_TIMEOUT_MS }
  );
  let outputSize = 0;
  try {
    outputSize = await getFileSize(pngPath);
  } catch {
    outputSize = 0;
  }
  return {
    page: pageNumber,
    ok: result.code === 0 && outputSize > 0,
    timedOut: result.timedOut,
    ms: result.ms,
    output: path.relative(ROOT, pngPath),
    bytes: outputSize,
    stderr: result.stderr.trim().slice(0, 500)
  };
}

function buildRulesForPages(pages) {
  return {
    enabled: true,
    profiles: [
      {
        id: 'sample-range',
        name: '抽样页中央文字区',
        action: 'scan',
        scope: 'range',
        ranges: pages.join(','),
        direction: 'vertical-rtl',
        autoOrder: true,
        regions: [
          {
            id: 'main-text',
            type: 'include',
            x: 0.08,
            y: 0.06,
            width: 0.84,
            height: 0.88,
            direction: 'vertical-rtl'
          }
        ]
      }
    ]
  };
}

async function runPrepareChild() {
  const payload = JSON.parse(process.env.PDF_BOUNDARY_PAYLOAD || '{}');
  const startedAt = Date.now();
  const result = await preparePdfForScanRules(payload.pdfPath, payload.rules, {
    tempRoot: payload.tempRoot
  });
  let outputBytes = 0;
  let outputPath = '';
  if (result.pdfPath && result.pdfPath !== payload.pdfPath) {
    outputBytes = await getFileSize(result.pdfPath).catch(() => 0);
    outputPath = path.relative(ROOT, result.pdfPath);
  }
  if (!payload.keepOutput) {
    await result.cleanup();
    outputPath = '';
  }
  process.stdout.write(JSON.stringify({
    ok: true,
    ms: Date.now() - startedAt,
    totalPages: result.totalPages,
    pageMap: result.pageMap,
    outputBytes,
    outputPath
  }));
}

async function runTextProbeChild() {
  const payload = JSON.parse(process.env.PDF_BOUNDARY_PAYLOAD || '{}');
  const startedAt = Date.now();
  const pages = await extractTextFromPdf(payload.pdfPath, payload.options || {});
  const sampleText = pages
    .slice(0, 5)
    .map((page) => String(page || '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 120);
  process.stdout.write(JSON.stringify({
    ok: true,
    ms: Date.now() - startedAt,
    pages: pages.length,
    nonEmptyPages: pages.filter((page) => String(page || '').trim()).length,
    sampleText
  }));
}

async function probeScanRules(pdfPath, selectedPages) {
  const payload = {
    pdfPath,
    rules: buildRulesForPages(selectedPages),
    tempRoot: OUT_DIR,
    keepOutput: true
  };
  const result = await runProcess(
    process.execPath,
    [__filename],
    {
      timeoutMs: PREPARE_TIMEOUT_MS,
      env: {
        ...process.env,
        PDF_BOUNDARY_PREP_CHILD: '1',
        PDF_BOUNDARY_PAYLOAD: JSON.stringify(payload)
      }
    }
  );
  let parsed = null;
  if (result.stdout.trim()) {
    try {
      parsed = JSON.parse(result.stdout.trim());
    } catch {
      parsed = null;
    }
  }
  return {
    ok: result.code === 0 && Boolean(parsed?.ok),
    timedOut: result.timedOut,
    ms: result.ms,
    totalPages: parsed?.totalPages || null,
    pageMap: parsed?.pageMap || [],
    outputBytes: parsed?.outputBytes || 0,
    outputPath: parsed?.outputPath || '',
    stderr: result.stderr.trim().slice(0, 500)
  };
}

async function probeTextExtraction(pdfPath) {
  const payload = {
    pdfPath,
    options: {
      autoSkipScanned: true,
      scanProbeThresholdPages: 300,
      probePageCount: 5
    }
  };
  const result = await runProcess(
    process.execPath,
    [__filename],
    {
      timeoutMs: TEXT_PROBE_TIMEOUT_MS,
      env: {
        ...process.env,
        PDF_BOUNDARY_TEXT_CHILD: '1',
        PDF_BOUNDARY_PAYLOAD: JSON.stringify(payload)
      }
    }
  );
  let parsed = null;
  if (result.stdout.trim()) {
    try {
      parsed = JSON.parse(result.stdout.trim());
    } catch {
      parsed = null;
    }
  }
  return {
    ok: result.code === 0 && Boolean(parsed?.ok),
    timedOut: result.timedOut,
    ms: result.ms,
    pages: parsed?.pages || 0,
    nonEmptyPages: parsed?.nonEmptyPages || 0,
    sampleText: parsed?.sampleText || '',
    stderr: result.stderr.trim().slice(0, 500)
  };
}

async function inspectPdf(pdfPath) {
  const fileName = path.basename(pdfPath);
  const slug = slugify(fileName);
  const sizeBytes = await getFileSize(pdfPath);
  const infoResult = await runProcess('pdfinfo', [pdfPath], { timeoutMs: INFO_TIMEOUT_MS });
  const info = parsePdfInfo(infoResult.stdout);
  const selectedPages = pickPages(info.pages);
  const renders = [];

  for (const page of selectedPages) {
    renders.push(await renderPage(pdfPath, slug, page));
  }

  const prepare = info.pages
    ? await probeScanRules(pdfPath, selectedPages)
    : { ok: false, timedOut: false, ms: 0, totalPages: null, pageMap: [], outputBytes: 0, stderr: 'no page count' };
  let preparedRender = null;
  if (prepare.outputPath) {
    const preparedPage = Math.min(2, Math.max(1, prepare.pageMap.length || 1));
    preparedRender = await renderPage(path.join(ROOT, prepare.outputPath), `${slug}-prepared`, preparedPage);
    preparedRender.syntaxOk = !/NaN|Too few/i.test(preparedRender.stderr);
  }
  const textProbe = info.pages
    ? await probeTextExtraction(pdfPath)
    : { ok: false, timedOut: false, ms: 0, pages: 0, nonEmptyPages: 0, sampleText: '', stderr: 'no page count' };

  return {
    fileName,
    sizeBytes,
    pages: info.pages,
    pageSize: info.pageSize,
    pdfinfo: {
      ok: infoResult.code === 0 && info.pages > 0,
      timedOut: infoResult.timedOut,
      ms: infoResult.ms,
      stderr: infoResult.stderr.trim().slice(0, 500)
    },
    selectedPages,
    renders,
    prepare,
    preparedRender,
    textProbe
  };
}

async function resolvePdfDir() {
  for (const dirName of ['pdf', 'test']) {
    const dirPath = path.join(ROOT, dirName);
    try {
      const stat = await fs.stat(dirPath);
      if (stat.isDirectory()) return dirPath;
    } catch {
      // Try the next conventional sample directory.
    }
  }
  throw new Error('找不到 PDF 样本目录：需要 pdf 或 test 目录');
}

async function main() {
  if (process.env.PDF_BOUNDARY_PREP_CHILD === '1') {
    await runPrepareChild();
    return;
  }
  if (process.env.PDF_BOUNDARY_TEXT_CHILD === '1') {
    await runTextProbeChild();
    return;
  }

  await fs.rm(OUT_DIR, { recursive: true, force: true });
  await fs.mkdir(OUT_DIR, { recursive: true });

  const pdfDir = await resolvePdfDir();
  const files = (await fs.readdir(pdfDir))
    .filter((name) => name.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => a.localeCompare(b, 'zh-CN'))
    .map((name) => path.join(pdfDir, name));

  const report = {
    createdAt: new Date().toISOString(),
    renderDpi: RENDER_DPI,
    infoTimeoutMs: INFO_TIMEOUT_MS,
    renderTimeoutMs: RENDER_TIMEOUT_MS,
    prepareTimeoutMs: PREPARE_TIMEOUT_MS,
    textProbeTimeoutMs: TEXT_PROBE_TIMEOUT_MS,
    results: []
  };

  for (const file of files) {
    const result = await inspectPdf(file);
    report.results.push(result);
    const renderStatus = result.renders.every((item) => item.ok) ? 'ok' : 'fail';
    const prepareStatus = result.prepare.ok ? 'ok' : (result.prepare.timedOut ? 'timeout' : 'fail');
    const preparedRenderStatus = !result.preparedRender
      ? 'skip'
      : (result.preparedRender.ok && result.preparedRender.syntaxOk ? 'ok' : 'fail');
    const textStatus = result.textProbe.ok ? 'ok' : (result.textProbe.timedOut ? 'timeout' : 'fail');
    console.log(`${result.fileName}: pages=${result.pages} renders=${renderStatus} prepare=${prepareStatus} preparedRender=${preparedRenderStatus} prepareMs=${result.prepare.ms} text=${textStatus} textMs=${result.textProbe.ms}`);
  }

  await fs.writeFile(REPORT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(`report=${path.relative(ROOT, REPORT_PATH)}`);

  const hardFailures = report.results.filter((result) => {
    if (!result.pdfinfo.ok) return true;
    if (result.renders.some((item) => !item.ok)) return true;
    if (result.preparedRender && (!result.preparedRender.ok || !result.preparedRender.syntaxOk)) return true;
    if (!result.textProbe.ok) return true;
    return false;
  });

  if (hardFailures.length) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
