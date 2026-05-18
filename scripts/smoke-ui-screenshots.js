const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electronPath = require('electron');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { LibraryDatabase } = require('../src/main/database');

const screenshotDir = path.join(process.cwd(), 'tmp', 'ui-smoke');
const userDataDir = path.join(process.cwd(), 'tmp', 'ui-smoke-userData');

async function createSeedPdf(filePath) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 560]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Scrutario Preview', {
    x: 72,
    y: 430,
    size: 22,
    font,
    color: rgb(0.08, 0.16, 0.28)
  });
  page.drawText('Sample page for UI smoke test', {
    x: 72,
    y: 395,
    size: 12,
    font,
    color: rgb(0.25, 0.32, 0.42)
  });
  const bytes = await pdf.save();
  await fs.writeFile(filePath, bytes);
}

async function seedLibrary() {
  const sourcePdf = path.join(userDataDir, 'seed-source.pdf');
  const realSamplePdf = path.join(process.cwd(), 'test', '百页_简单高质量横排.pdf');
  try {
    await fs.copyFile(realSamplePdf, sourcePdf);
  } catch {
    await createSeedPdf(sourcePdf);
  }
  const db = new LibraryDatabase(path.join(userDataDir, 'lib'));
  await db.init();
  const documentId = await db.createDocument({
    title: '示例古籍',
    author: '佚名',
    dynasty: '清',
    version: '影印本',
    tags: '测试'
  }, sourcePdf);
  await db.setStoredPdf(documentId, sourcePdf);
  await db.replacePages(documentId, ['大学之道在明明德', '止于至善']);
}

async function main() {
  await fs.rm(screenshotDir, { recursive: true, force: true });
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(screenshotDir, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });
  await seedLibrary();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_SCREENSHOT_DIR = screenshotDir;
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;
  env.SCRUTARIO_SMOKE_IMPORT_FILE = path.join(process.cwd(), 'test', 'word测试.docx');

  const appPath = process.env.SCRUTARIO_SMOKE_APP_PATH || electronPath;
  const appArgs = process.env.SCRUTARIO_SMOKE_APP_PATH ? [] : ['.'];
  const child = spawn(appPath, appArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const code = await new Promise((resolve) => {
    child.on('exit', (exitCode) => resolve(exitCode ?? 0));
  });

  if (code !== 0) {
    throw new Error(stderr || `Electron screenshot smoke exited with ${code}`);
  }

  const files = await fs.readdir(screenshotDir);
  for (const name of ['reader.png', 'reader-empty-more-menu.png', 'reader-fullscreen.png', 'reader-dark.png', 'library-context-menu.png', 'settings.png', 'settings-storage-logs.png', 'settings-updates.png', 'update-prompt.png', 'document-converter-dialog.png', 'import-dialog.png', 'layout-pdf-preview.png', 'scan-rules-dialog.png', 'scan-rules-region-menu.png', 'ocr-profile-dialog.png', 'training-dialog.png', 'sidebar-search.png', 'search-jump-highlight.png', 'sidebar-category.png']) {
    if (!files.includes(name)) {
      throw new Error(`Missing screenshot: ${name}`);
    }
    const stat = await fs.stat(path.join(screenshotDir, name));
    if (stat.size < 1000) {
      throw new Error(`Screenshot is empty or too small: ${name}`);
    }
  }

  console.log(stdout.trim() || JSON.stringify({ ok: true, screenshots: files.length }));
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
