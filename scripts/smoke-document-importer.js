const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { path7za } = require('7zip-bin');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { prepareImportedDocument } = require('../src/main/document-importer');

const root = path.join(process.cwd(), 'tmp', 'document-importer-smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code}`));
    });
  });
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function zipDir(sourceDir, outputPath) {
  await run(path7za, ['a', outputPath, '.'], { cwd: sourceDir });
}

async function localConverterTools() {
  const sofficeCandidates = [
    process.env.SCRUTARIO_SOFFICE_PATH,
    'D:\\cursor\\tools\\LibreOffice\\program\\soffice.com',
    'D:\\cursor\\tools\\LibreOffice\\program\\soffice.exe'
  ].filter(Boolean);
  const pandocCandidates = [
    process.env.SCRUTARIO_PANDOC_PATH,
    'D:\\cursor\\tools\\pandoc\\pandoc.exe'
  ].filter(Boolean);
  const sofficePath = (await Promise.all(sofficeCandidates.map(async (item) => [item, await exists(item)]))).find(([, ok]) => ok)?.[0] || '';
  const pandocPath = (await Promise.all(pandocCandidates.map(async (item) => [item, await exists(item)]))).find(([, ok]) => ok)?.[0] || '';
  return { sofficePath, pandocPath };
}

async function createSyntheticFiles() {
  const txtPath = path.join(root, 'sample.txt');
  await fs.writeFile(txtPath, '第一段\n\n第二段 大学之道', 'utf8');

  const htmlPath = path.join(root, 'sample.html');
  await fs.writeFile(htmlPath, '<html><body><h1>题名</h1><p>明明德&nbsp;止于至善</p></body></html>', 'utf8');

  const rtfPath = path.join(root, 'sample.rtf');
  await fs.writeFile(rtfPath, '{\\rtf1\\ansi 古籍文本\\par OCR TEST}', 'utf8');

  const longParagraphs = Array.from({ length: 180 }, (_value, index) => `第${index + 1}段 资治通鉴 卷一 Scrutario 分页校验 正文连续读取`);
  const docxSource = path.join(root, 'docx-src', 'word');
  await fs.mkdir(docxSource, { recursive: true });
  await fs.writeFile(
    path.join(docxSource, 'document.xml'),
    `<w:document><w:body>${longParagraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
    'utf8'
  );
  const docxPath = path.join(root, 'sample.docx');
  await zipDir(path.join(root, 'docx-src'), docxPath);

  const odtSource = path.join(root, 'odt-src');
  await fs.mkdir(odtSource, { recursive: true });
  await fs.writeFile(path.join(odtSource, 'content.xml'), '<office:text><text:p>地方志</text:p><text:p>卷二</text:p></office:text>', 'utf8');
  const odtPath = path.join(root, 'sample.odt');
  await zipDir(odtSource, odtPath);

  const epubSource = path.join(root, 'epub-src', 'OEBPS');
  await fs.mkdir(epubSource, { recursive: true });
  await fs.writeFile(
    path.join(epubSource, 'chapter.xhtml'),
    `<html><body><p>电子书正文</p>${longParagraphs.map((text) => `<p>${text}</p>`).join('')}</body></html>`,
    'utf8'
  );
  const epubPath = path.join(root, 'sample.epub');
  await zipDir(path.join(root, 'epub-src'), epubPath);

  return [
    [txtPath, '大学之道'],
    [htmlPath, '明明德'],
    [rtfPath, 'OCR TEST'],
    [docxPath, '资治通鉴'],
    [odtPath, '地方志'],
    [epubPath, '电子书正文']
  ];
}

async function assertDirectTextFallbackStillWorks(files) {
  for (const [filePath, expected] of files) {
    const prepared = await prepareImportedDocument(filePath, {
      tempRoot: path.join(root, 'direct-temp'),
      importMode: 'text-direct'
    });
    assert(prepared.kind === 'text', `${path.basename(filePath)} direct fallback kind changed`);
    assert(prepared.needsOcr === false, `${path.basename(filePath)} direct fallback should not need OCR`);
    assert(prepared.pages.join('\n').includes(expected), `${path.basename(filePath)} direct text extraction failed`);
    assert(prepared.pdfPath.endsWith('.pdf'), `${path.basename(filePath)} preview PDF missing`);
    await prepared.cleanup();
  }
}

async function assertLayoutImport(filePath, tools) {
  const prepared = await prepareImportedDocument(filePath, {
    tempRoot: path.join(root, 'layout-temp'),
    importMode: 'layout-pdf',
    converterTools: tools
  });
  const stat = await fs.stat(prepared.pdfPath);
  assert(prepared.kind === 'layout-pdf', `${path.basename(filePath)} should be converted to layout PDF`);
  assert(prepared.needsOcr === true, `${path.basename(filePath)} should continue into OCR flow`);
  assert(stat.size > 1000, `${path.basename(filePath)} converted PDF is too small`);
  assert(prepared.pages.join('').trim().length > 0, `${path.basename(filePath)} converted PDF text/pages empty`);
  await prepared.cleanup();
  return prepared;
}

async function writeMockTextPreviewPdf({ pages = [], outputPath }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pageCount = Math.max(1, pages.length);
  for (let index = 0; index < pageCount; index += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Scrutario preview ${index + 1} / ${pageCount}`, { x: 56, y: 790, size: 14, font });
  }
  await fs.writeFile(outputPath, Buffer.from(await pdf.save()));
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const syntheticFiles = await createSyntheticFiles();
  await assertDirectTextFallbackStillWorks(syntheticFiles);
  await assertLayoutImport(syntheticFiles.find(([filePath]) => filePath.endsWith('.docx'))[0], {
    builtin: true,
    createPdfFromTextPages: writeMockTextPreviewPdf
  });

  const fixtureDir = path.join(process.cwd(), 'test');
  const pdfFixtures = [
    '百页_简单高质量横排.pdf',
    '百页_高质量横排_页面不稳飘逸.pdf',
    '千页_竖排_不清晰_带图.pdf',
    '万页_竖排.pdf'
  ];
  for (const name of pdfFixtures) {
    const filePath = path.join(fixtureDir, name);
    if (!(await exists(filePath))) continue;
    const prepared = await prepareImportedDocument(filePath, { tempRoot: path.join(root, 'pdf-temp') });
    assert(prepared.kind === 'pdf' && prepared.needsOcr === true, `${name} PDF import path failed`);
    await prepared.cleanup();
  }

  const tools = await localConverterTools();
  assert(tools.sofficePath, 'LibreOffice converter is missing for layout import smoke');
  assert(tools.pandocPath, 'Pandoc converter is missing for EPUB layout import smoke');

  const layoutFixtures = [
    'txt测试.txt',
    'md测试.md',
    'word测试.docx',
    'epub测试.epub'
  ];
  for (const name of layoutFixtures) {
    const filePath = path.join(fixtureDir, name);
    if (!(await exists(filePath))) continue;
    await assertLayoutImport(filePath, tools);
  }

  const fixtureDocx = path.join(fixtureDir, 'word测试.docx');
  if (await exists(fixtureDocx)) {
    await run(tools.sofficePath, ['--headless', '--convert-to', 'doc', '--outdir', root, fixtureDocx]);
    const docPath = path.join(root, 'word测试.doc');
    if (await exists(docPath)) {
      await assertLayoutImport(docPath, tools);
    }
  }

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
