const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { getSevenZipPath } = require('./ocr-packages');
const { extractTextFromPdf } = require('./pdf');

type ProgressEvent = {
  stage: string;
  percent?: number;
  message?: string;
  processed?: number;
  total?: number;
  [key: string]: unknown;
};

type ProgressCallback = (event: ProgressEvent) => void;

interface RunProcessOptions {
  timeoutMs?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  [key: string]: unknown;
}

interface ProcessResult {
  stdout: string;
  stderr: string;
}

interface ConverterTools {
  builtin?: boolean;
  sofficePath?: string;
  pandocPath?: string;
  progress?: ProgressCallback;
  createPdfFromTextPages?: (input: { pages: string[]; outputPath: string; title?: string }) => Promise<void> | void;
}

interface PrepareImportedDocumentOptions {
  progress?: ProgressCallback;
  tempRoot?: string;
  importMode?: 'layout-pdf' | 'text-direct';
  converterTools?: ConverterTools;
  renderTextPreviewPdf?: boolean;
}

interface PreparedDocument {
  kind: 'pdf' | 'layout-pdf' | 'text';
  pdfPath: string;
  importMode: 'pdf' | 'layout-pdf' | 'text-direct';
  pages: string[] | null;
  needsOcr: boolean;
  cleanup: () => Promise<void>;
}

type FilePredicate = (filePath: string) => boolean;

type ElectronProcess = NodeJS.Process & {
  resourcesPath?: string;
};

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv']);
const HTML_EXTENSIONS = new Set(['.html', '.htm', '.xhtml']);
const RTF_EXTENSIONS = new Set(['.rtf']);
const ZIP_DOCUMENT_EXTENSIONS = new Set(['.docx', '.odt', '.epub']);
const OFFICE_CONVERT_EXTENSIONS = new Set(['.doc']);
const SUPPORTED_EXTENSIONS = new Set(['.pdf', ...TEXT_EXTENSIONS, ...HTML_EXTENSIONS, ...RTF_EXTENSIONS, ...ZIP_DOCUMENT_EXTENSIONS, ...OFFICE_CONVERT_EXTENSIONS]);

function supportedImportExtensions(): string[] {
  return [...SUPPORTED_EXTENSIONS].map((item) => item.slice(1)).sort();
}

function isSupportedDocumentFile(filePath: unknown): boolean {
  return SUPPORTED_EXTENSIONS.has(path.extname(String(filePath || '')).toLowerCase());
}

async function pathExists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(() => true, () => false);
}

function findExecutableOnPath(names: string[] = []): string {
  const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathEntries) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fsSync.existsSync(candidate)) return candidate;
    }
  }
  return '';
}

async function resolveSofficeCommand(explicitPath = ''): Promise<string> {
  if (process.env.SCRUTARIO_DISABLE_SOFFICE === '1') return '';
  const resourcesPath = (process as ElectronProcess).resourcesPath;
  const candidates = [
    explicitPath,
    process.env.SCRUTARIO_SOFFICE_PATH,
    resourcesPath ? path.join(resourcesPath, 'LibreOffice', 'program', 'soffice.com') : '',
    resourcesPath ? path.join(resourcesPath, 'LibreOffice', 'program', 'soffice.exe') : '',
    path.join(process.cwd(), 'tools', 'LibreOffice', 'program', 'soffice.com'),
    'D:\\cursor\\tools\\LibreOffice\\program\\soffice.com',
    findExecutableOnPath(['soffice.com', 'soffice.exe', 'soffice.cmd'])
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.endsWith('.cmd') || candidate.endsWith('.com') || candidate.endsWith('.exe')) {
      if (await pathExists(candidate)) return candidate;
    }
  }
  return '';
}

async function resolvePandocCommand(explicitPath = ''): Promise<string> {
  const resourcesPath = (process as ElectronProcess).resourcesPath;
  const candidates = [
    explicitPath,
    process.env.SCRUTARIO_PANDOC_PATH,
    resourcesPath ? path.join(resourcesPath, 'Pandoc', 'pandoc.exe') : '',
    path.join(process.cwd(), 'tools', 'Pandoc', 'pandoc.exe'),
    'D:\\cursor\\tools\\pandoc\\pandoc.exe',
    findExecutableOnPath(['pandoc.exe', 'pandoc.cmd', 'pandoc'])
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.endsWith('.cmd') || candidate.endsWith('.exe') || path.basename(candidate) === 'pandoc') {
      if (await pathExists(candidate)) {
        if (candidate.endsWith('.cmd')) {
          const content = await fs.readFile(candidate, 'utf8').catch(() => '');
          const target = content.match(/"([^"]*pandoc\.exe)"/i)?.[1];
          if (target && await pathExists(target)) return target;
        }
        return candidate;
      }
    }
  }
  return '';
}

function runProcess(command: string, args: string[], options: RunProcessOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | null = null;
    let settled = false;
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const finish = (callback: (value: any) => void, value: any, kill = false) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (kill && !child.killed) child.kill();
      callback(value);
    };
    if (options.timeoutMs) {
      timer = setTimeout(() => finish(reject, new Error('文档解包超时，已停止?'), true), options.timeoutMs);
      timer.unref?.();
    }
    child.on('error', (error: Error) => finish(reject, error));
    child.on('close', (code: number | null) => {
      if (code === 0) finish(resolve, { stdout, stderr });
      else finish(reject, new Error((stderr || stdout || `进程退出码 ${code}`).slice(0, 1200)));
    });
  });
}

function decodeEntities(text: unknown): string {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function normalizeExtractedText(text: unknown): string {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\f/g, '\n\f\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n*\f\n*/g, '\f')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHtml(html: unknown): string {
  return normalizeExtractedText(decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|table|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')));
}

function stripRtf(rtf: unknown): string {
  return normalizeExtractedText(String(rtf || '')
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\'[0-9a-fA-F]{2}/g, ' ')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, '')
    .replace(/[{}]/g, ' '));
}

function stripXml(xml: unknown): string {
  return normalizeExtractedText(decodeEntities(String(xml || '')
    .replace(/<w:br\b[^>]*w:type=["']page["'][^>]*\/?>/gi, '\f')
    .replace(/<w:lastRenderedPageBreak\b[^>]*\/?>/gi, '\f')
    .replace(/<(w:p|text:p|p|h[1-6]|item|dc:title)\b[^>]*>/gi, '\n')
    .replace(/<w:tab\s*\/?>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')));
}

async function extractArchive(filePath: string, tempRoot: string): Promise<string> {
  const sevenZipPath = getSevenZipPath();
  if (!(await pathExists(sevenZipPath))) {
    throw new Error('文档解包工具缺失，请使用最新测试版或重新安装软件?');
  }
  const extractDir = path.join(tempRoot, `doc-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(extractDir, { recursive: true });
  await runProcess(sevenZipPath, ['x', '-y', filePath, `-o${extractDir}`], {
    timeoutMs: 10 * 60 * 1000
  });
  return extractDir;
}

async function readIfExists(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8').catch(() => '');
}

async function readDocxText(extractDir: string): Promise<string> {
  const parts: string[] = [];
  for (const name of ['document.xml', 'footnotes.xml', 'endnotes.xml']) {
    const text = await readIfExists(path.join(extractDir, 'word', name));
    if (text) parts.push(stripXml(text));
  }
  return normalizeExtractedText(parts.join('\n\n'));
}

async function readOdtText(extractDir: string): Promise<string> {
  return stripXml(await readIfExists(path.join(extractDir, 'content.xml')));
}

async function collectFiles(rootDir: string, predicate: FilePredicate, output: string[] = []): Promise<string[]> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(fullPath, predicate, output);
    } else if (predicate(fullPath)) {
      output.push(fullPath);
    }
  }
  return output;
}

async function readEpubText(extractDir: string): Promise<string> {
  const htmlFiles = await collectFiles(extractDir, (filePath) => HTML_EXTENSIONS.has(path.extname(filePath).toLowerCase()));
  htmlFiles.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  const parts: string[] = [];
  for (const filePath of htmlFiles) {
    const html = await fs.readFile(filePath, 'utf8').catch(() => '');
    const text = stripHtml(html);
    if (text) parts.push(text);
  }
  return normalizeExtractedText(parts.join('\f'));
}

function paginateText(text: unknown, maxChars = 1400): string[] {
  const normalized = normalizeExtractedText(text);
  if (!normalized) return [''];
  const pages: string[] = [];
  let current = '';
  const flush = () => {
    if (current) {
      pages.push(current);
      current = '';
    }
  };
  for (const section of normalized.split(/\f+/)) {
    flush();
    for (const paragraph of section.split(/\n{2,}/)) {
      const part = paragraph.trim();
      if (!part) continue;
      if (current && current.length + part.length + 2 > maxChars) {
        flush();
      }
      if (part.length > maxChars) {
        for (let index = 0; index < part.length; index += maxChars) {
          const slice = part.slice(index, index + maxChars);
          flush();
          pages.push(slice);
        }
      } else {
        current = current ? `${current}\n\n${part}` : part;
      }
    }
  }
  flush();
  return pages.length ? pages : [''];
}

function safePdfPreviewText(text: unknown): string {
  return String(text || '')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .slice(0, 100);
}

function escapeHtml(text: unknown): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textPagesToPreviewHtml(pages: string[], title?: string): string {
  const pageItems = (pages.length ? pages : ['']).map((pageText, index) => `
    <section class="page">
      <header>
        <strong>${escapeHtml(title || '导入文档')}</strong>
        <span>第 ${index + 1} / ${Math.max(1, pages.length)} 页</span>
      </header>
      <main>${escapeHtml(pageText).replace(/\n/g, '<br>')}</main>
    </section>
  `).join('\n');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    body { margin: 0; font-family: "Microsoft YaHei", "SimSun", "Noto Sans CJK SC", sans-serif; color: #111827; background: #fff; }
    .page { page-break-after: always; min-height: 250mm; }
    .page:last-child { page-break-after: auto; }
    header { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 18px; color: #475569; font-size: 11pt; }
    strong { color: #111827; font-weight: 700; }
    main { font-size: 14pt; line-height: 1.85; white-space: normal; word-break: break-word; }
  </style>
</head>
<body>${pageItems}</body>
</html>`;
}

async function writePlaceholderPdf(pages: string[], outputPath: string, title?: string): Promise<string> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pageCount = Math.max(1, pages.length);
  for (let index = 0; index < pageCount; index += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Text document preview`, { x: 56, y: 790, size: 16, font });
    page.drawText(safePdfPreviewText(title || 'Imported document'), { x: 56, y: 762, size: 11, font });
    page.drawText(`Page ${index + 1} / ${pageCount}`, { x: 56, y: 736, size: 11, font });
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, Buffer.from(await pdf.save()));
  return outputPath;
}

async function writeTextPreviewPdf(
  pages: string[],
  outputPath: string,
  title: string,
  tempRoot: string,
  tools: ConverterTools = {},
  progress: ProgressCallback | null = null
): Promise<string> {
  if (typeof tools.createPdfFromTextPages === 'function') {
    progress?.({ stage: 'document_preview_pdf_start', percent: 35, message: '正在生成文档预览 PDF' });
    await tools.createPdfFromTextPages({ pages, outputPath, title });
    progress?.({ stage: 'document_preview_pdf_done', percent: 70, message: '文档预览 PDF 已生成' });
    return outputPath;
  }
  const soffice = await resolveSofficeCommand(tools.sofficePath);
  if (!soffice) return writePlaceholderPdf(pages, outputPath, title);

  const previewDir = path.join(tempRoot, `preview-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(previewDir, { recursive: true });
  const htmlPath = path.join(previewDir, 'preview.html');
  const generatedPdf = path.join(previewDir, 'preview.pdf');
  try {
    progress?.({ stage: 'document_preview_pdf_start', percent: 35, message: '正在生成文档预览 PDF' });
    await fs.writeFile(htmlPath, textPagesToPreviewHtml(pages, title), 'utf8');
    await runProcess(soffice, [
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      previewDir,
      htmlPath
    ], { timeoutMs: 60 * 1000 });
    if (!(await pathExists(generatedPdf))) throw new Error('文档预览 PDF 转换失败?');
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.copyFile(generatedPdf, outputPath);
    progress?.({ stage: 'document_preview_pdf_done', percent: 70, message: '文档预览 PDF 已生成' });
    return outputPath;
  } catch (_error) {
    return writePlaceholderPdf(pages, outputPath, title);
  } finally {
    await fs.rm(previewDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function convertWithLibreOffice(
  inputPath: string,
  outputPath: string,
  tempRoot: string,
  filter = 'pdf',
  timeoutMs = 3 * 60 * 1000,
  tools: ConverterTools = {}
): Promise<string> {
  const soffice = await resolveSofficeCommand(tools.sofficePath);
  if (!soffice) {
    throw new Error('缺少文档排版转换能力，无法把该格式转换为 PDF?请先下载或导入文档转换能力包?');
  }
  const outputDir = path.join(tempRoot, `layout-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(outputDir, { recursive: true });
  try {
    tools.progress?.({ stage: 'document_convert_start', percent: 30, message: '正在调用文档排版引擎转换为 PDF' });
    await runProcess(soffice, [
      '--headless',
      '--convert-to',
      filter,
      '--outdir',
      outputDir,
      inputPath
    ], { timeoutMs });
    const candidates = (await fs.readdir(outputDir).catch(() => []))
      .filter((name: string) => path.extname(name).toLowerCase() === '.pdf')
      .map((name: string) => path.join(outputDir, name));
    if (!candidates.length) throw new Error('文档转换后没有得到 PDF?');
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.copyFile(candidates[0], outputPath);
    tools.progress?.({ stage: 'document_convert_done', percent: 65, message: '文档已转换为 PDF' });
    return outputPath;
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function convertEpubToPdf(
  filePath: string,
  outputPath: string,
  tempRoot: string,
  tools: ConverterTools = {}
): Promise<string> {
  const pandoc = await resolvePandocCommand(tools.pandocPath);
  if (!pandoc) {
    tools.progress?.({ stage: 'document_epub_text_fallback', percent: 28, message: '正在读取 EPUB 文字并生成预览 PDF' });
    const pages = paginateText(await extractTextDocument(filePath, tempRoot));
    return writeTextPreviewPdf(pages, outputPath, path.basename(filePath), tempRoot, tools, tools.progress || null);
  }
  const workDir = path.join(tempRoot, `epub-layout-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(workDir, { recursive: true });
  const htmlPath = path.join(workDir, 'epub.html');
  try {
    tools.progress?.({ stage: 'document_epub_parse_start', percent: 20, message: '正在解析 EPUB 章节' });
    await runProcess(pandoc, [
      filePath,
      '-t',
      'html',
      '-s',
      '-o',
      htmlPath
    ], { timeoutMs: 3 * 60 * 1000 });
    tools.progress?.({ stage: 'document_epub_parse_done', percent: 38, message: 'EPUB 已整理为中间排版文件' });
    return await convertWithLibreOffice(htmlPath, outputPath, tempRoot, 'pdf', 5 * 60 * 1000, tools);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function convertDocumentToLayoutPdf(
  filePath: string,
  outputPath: string,
  tempRoot: string,
  tools: ConverterTools = {}
): Promise<string> {
  const extension = path.extname(filePath).toLowerCase();
  if (tools.builtin) {
    tools.progress?.({ stage: 'document_convert_builtin_start', percent: 28, message: '正在读取文档文字并生成预览 PDF' });
    const text = await extractTextDocument(filePath, tempRoot);
    const pages = paginateText(text);
    return writeTextPreviewPdf(pages, outputPath, path.basename(filePath), tempRoot, tools, tools.progress || null);
  }
  if (extension === '.epub') {
    return convertEpubToPdf(filePath, outputPath, tempRoot, tools);
  }
  if (['.doc', '.docx', '.odt', '.rtf', '.html', '.htm', '.xhtml', '.txt', '.csv', '.tsv'].includes(extension)) {
    return convertWithLibreOffice(filePath, outputPath, tempRoot, 'pdf', 3 * 60 * 1000, tools);
  }
  if (['.md', '.markdown'].includes(extension)) {
    const pandoc = await resolvePandocCommand(tools.pandocPath);
    if (!pandoc) return writeTextPreviewPdf(paginateText(await fs.readFile(filePath, 'utf8')), outputPath, path.basename(filePath), tempRoot, tools, tools.progress || null);
    const workDir = path.join(tempRoot, `md-layout-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await fs.mkdir(workDir, { recursive: true });
    const htmlPath = path.join(workDir, 'markdown.html');
    try {
      await runProcess(pandoc, [filePath, '-t', 'html', '-s', '-o', htmlPath], { timeoutMs: 2 * 60 * 1000 });
      return await convertWithLibreOffice(htmlPath, outputPath, tempRoot, 'pdf', 3 * 60 * 1000, tools);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  throw new Error('该格式暂不支持保留排版转换?');
}

function hasUsefulExtractedPages(pages: string[] = []): boolean {
  const text = (Array.isArray(pages) ? pages : []).join('').replace(/\s/g, '');
  return text.length >= 12;
}

function isReadableDocCode(code: number): boolean {
  return code === 0x09
    || code === 0x0a
    || code === 0x0d
    || code === 0x20
    || (code >= 0x30 && code <= 0x39)
    || (code >= 0x41 && code <= 0x5a)
    || (code >= 0x61 && code <= 0x7a)
    || (code >= 0x3000 && code <= 0x303f)
    || (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xff00 && code <= 0xffef);
}

function readableRunScore(text: unknown): number {
  const value = String(text || '');
  const cjk = (value.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const latin = (value.match(/[A-Za-z0-9]/g) || []).length;
  return cjk * 3 + latin;
}

function collectUtf16Runs(buffer: Buffer): string[] {
  const runs: string[] = [];
  for (const offset of [0, 1]) {
    let current = '';
    for (let index = offset; index + 1 < buffer.length; index += 2) {
      const code = buffer.readUInt16LE(index);
      if (isReadableDocCode(code)) {
        current += code === 0x0d ? '\n' : String.fromCharCode(code);
      } else {
        if (readableRunScore(current) >= 18) runs.push(current);
        current = '';
      }
    }
    if (readableRunScore(current) >= 18) runs.push(current);
  }
  return runs;
}

function collectSingleByteRuns(buffer: Buffer): string[] {
  const runs: string[] = [];
  let current = '';
  for (const byte of buffer) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0d || (byte >= 0x20 && byte <= 0x7e)) {
      current += byte === 0x0d ? '\n' : String.fromCharCode(byte);
    } else {
      if (readableRunScore(current) >= 24) runs.push(current);
      current = '';
    }
  }
  if (readableRunScore(current) >= 24) runs.push(current);
  return runs;
}

async function extractLegacyDocTextFallback(filePath: string): Promise<string> {
  const buffer = await fs.readFile(filePath);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const raw of [...collectUtf16Runs(buffer), ...collectSingleByteRuns(buffer)]) {
    const text = normalizeExtractedText(raw)
      .replace(/[^\t\n\r 0-9A-Za-z\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]+/g, ' ')
      .trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    parts.push(text);
  }
  const extracted = normalizeExtractedText(parts.join('\n\n'));
  if (readableRunScore(extracted) < 24) {
    throw new Error('无法从 .doc 文档中直接读取出有效文本?');
  }
  return extracted;
}

function isUsableLegacyDocFallback(text: unknown): boolean {
  const value = String(text || '').replace(/\s+/g, '');
  const cjk = (value.match(/[\u3400-\u4dbf\u4e00-\u9fff]/g) || []).length;
  const latin = (value.match(/[A-Za-z0-9]/g) || []).length;
  return value.length >= 30
    && readableRunScore(value) >= 120
    && (cjk >= 8 || latin >= 30);
}

async function convertOfficeToText(filePath: string, tempRoot: string): Promise<string> {
  const fastFallback = await extractLegacyDocTextFallback(filePath).catch(() => '');
  if (isUsableLegacyDocFallback(fastFallback)) {
    return fastFallback;
  }
  const soffice = await resolveSofficeCommand();
  if (!soffice) {
    if (fastFallback) return fastFallback;
    return extractLegacyDocTextFallback(filePath);
  }
  const outputDir = path.join(tempRoot, `office-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(outputDir, { recursive: true });
  try {
    await runProcess(soffice, [
      '--headless',
      '--convert-to',
      'txt:Text (encoded):UTF8',
      '--outdir',
      outputDir,
      filePath
    ], { timeoutMs: 2 * 60 * 1000 });
    const stem = path.basename(filePath, path.extname(filePath));
    const directPath = path.join(outputDir, `${stem}.txt`);
    const candidates = [
      directPath,
      ...((await fs.readdir(outputDir).catch(() => []))
        .filter((name: string) => path.extname(name).toLowerCase() === '.txt')
        .map((name: string) => path.join(outputDir, name)))
    ];
    for (const candidate of candidates) {
      if (await pathExists(candidate)) {
        return normalizeExtractedText(await fs.readFile(candidate, 'utf8'));
      }
    }
    throw new Error('文档转换后没有得到可读取文本?');
  } catch (error) {
    if (fastFallback) return fastFallback;
    throw error;
  } finally {
    await fs.rm(outputDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function extractTextDocument(filePath: string, tempRoot: string): Promise<string> {
  const extension = path.extname(filePath).toLowerCase();
  if (TEXT_EXTENSIONS.has(extension)) {
    return normalizeExtractedText(await fs.readFile(filePath, 'utf8'));
  }
  if (HTML_EXTENSIONS.has(extension)) {
    return stripHtml(await fs.readFile(filePath, 'utf8'));
  }
  if (RTF_EXTENSIONS.has(extension)) {
    return stripRtf(await fs.readFile(filePath, 'utf8'));
  }
  if (OFFICE_CONVERT_EXTENSIONS.has(extension)) {
    return convertOfficeToText(filePath, tempRoot);
  }
  if (ZIP_DOCUMENT_EXTENSIONS.has(extension)) {
    const extractDir = await extractArchive(filePath, tempRoot);
    try {
      if (extension === '.docx') return readDocxText(extractDir);
      if (extension === '.odt') return readOdtText(extractDir);
      if (extension === '.epub') return readEpubText(extractDir);
    } finally {
      await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  throw new Error('暂不支持该文件格式?');
}

async function prepareImportedDocument(
  filePath: string,
  options: PrepareImportedDocumentOptions = {}
): Promise<PreparedDocument> {
  const extension = path.extname(String(filePath || '')).toLowerCase();
  const progress = typeof options.progress === 'function' ? options.progress : () => {};
  if (extension === '.pdf') {
    progress({ stage: 'document_pdf_ready', percent: 20, message: 'PDF 文件已准备，正在导入' });
    return {
      kind: 'pdf',
      pdfPath: filePath,
      importMode: 'pdf',
      pages: null,
      needsOcr: true,
      cleanup: async () => {}
    };
  }
  if (!isSupportedDocumentFile(filePath)) {
    throw new Error('暂不支持该文件格式?');
  }
  const tempRoot = options.tempRoot || path.join(process.cwd(), 'tmp', 'import');
  await fs.mkdir(tempRoot, { recursive: true });
  const outputPath = path.join(tempRoot, `${path.basename(filePath, extension)}-${Date.now()}.pdf`);
  const importMode = options.importMode === 'text-direct' ? 'text-direct' : 'layout-pdf';
  if (importMode === 'layout-pdf') {
    progress({ stage: 'document_convert_prepare', percent: 18, message: '正在准备文档排版转换' });
    const converterTools = {
      ...(options.converterTools || {}),
      progress
    };
    await convertDocumentToLayoutPdf(filePath, outputPath, tempRoot, converterTools);
    progress({ stage: 'document_pdf_text_extract_start', percent: 72, message: '正在解析转换后的 PDF 文字' });
    const pdfPages = await extractTextFromPdf(outputPath, {
      timeoutMs: 3 * 60 * 1000,
      progress: (event: ProgressEvent) => {
        const total = Math.max(1, Number(event?.total || 0));
        const processed = Math.max(0, Number(event?.processed || 0));
        const percent = total ? Math.min(88, 72 + Math.round((processed / total) * 16)) : 76;
        progress({
          ...event,
          stage: event?.stage || 'document_pdf_text_extract',
          percent,
          message: event?.message || `正在解析转换后的 PDF 文字 ${processed}/${total}`
        });
      }
    }).catch(() => []);
    let pages = pdfPages;
    if (!hasUsefulExtractedPages(pdfPages)) {
      progress({ stage: 'document_text_fallback_start', percent: 90, message: '正在读取文档文字作为检索底稿' });
      pages = paginateText(await extractTextDocument(filePath, tempRoot));
    }
    progress({ stage: 'document_layout_ready', percent: 94, message: '文档转换结果已准备' });
    return {
      kind: 'layout-pdf',
      pdfPath: outputPath,
      importMode: 'layout-pdf',
      pages: hasUsefulExtractedPages(pdfPages) ? pdfPages : pages,
      needsOcr: true,
      cleanup: async () => {
        await fs.rm(outputPath, { force: true }).catch(() => {});
      }
    };
  }
  progress({ stage: 'document_text_extract_start', percent: 25, message: '正在读取文档文字' });
  const text = await extractTextDocument(filePath, tempRoot);
  const pages = paginateText(text);
  if (options.renderTextPreviewPdf) {
    await writeTextPreviewPdf(pages, outputPath, path.basename(filePath), tempRoot, options.converterTools || {}, progress);
  } else {
    await writePlaceholderPdf(pages, outputPath, path.basename(filePath));
  }
  return {
    kind: 'text',
    pdfPath: outputPath,
    importMode: 'text-direct',
    pages,
    needsOcr: false,
    cleanup: async () => {
      await fs.rm(outputPath, { force: true }).catch(() => {});
    }
  };
}

module.exports = {
  isSupportedDocumentFile,
  prepareImportedDocument,
  supportedImportExtensions
};
