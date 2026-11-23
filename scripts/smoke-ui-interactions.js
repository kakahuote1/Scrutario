const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const electronPath = require('electron');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { LibraryDatabase } = require('../out/main/database');

const userDataDir = path.join(process.cwd(), 'tmp', 'ui-interactions-userData');
const smokeOut = path.join(process.cwd(), 'tmp', 'ui-interactions-result.json');

async function createSeedPdf(filePath, label = 'interaction') {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index += 1) {
    const page = pdf.addPage([360, 520]);
    page.drawText(`${label} page ${index + 1}`, { x: 64, y: 440, size: 18, font });
    page.drawText('sample body text', { x: 64, y: 300, size: 14, font });
  }
  await fs.writeFile(filePath, Buffer.from(await pdf.save()));
}

async function seedLibrary() {
  const sourcePdf = path.join(userDataDir, 'seed-source.pdf');
  const secondPdf = path.join(userDataDir, 'seed-source-two.pdf');
  await createSeedPdf(sourcePdf, 'interaction');
  await createSeedPdf(secondPdf, 'immersive split');
  const db = new LibraryDatabase(path.join(userDataDir, 'lib'));
  await db.init();
  const documentId = await db.createDocument({
    title: '交互验收样本',
    author: '测试',
    dynasty: '清',
    version: '影印本',
    tags: '验收'
  }, sourcePdf);
  await db.setStoredPdf(documentId, sourcePdf);
  await db.replacePages(documentId, ['大学之道在明明德', '止于至善']);
  const secondDocumentId = await db.createDocument({
    title: '沉浸分屏样本',
    author: '测试',
    dynasty: '清',
    version: '影印本',
    tags: '验收'
  }, secondPdf);
  await db.setStoredPdf(secondDocumentId, secondPdf);
  await db.replacePages(secondDocumentId, ['沉浸分屏第一页', '沉浸分屏第二页']);
}

async function main() {
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.rm(smokeOut, { force: true });
  await fs.mkdir(userDataDir, { recursive: true });
  await seedLibrary();

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_SMOKE_UI_INTERACTIONS = '1';
  env.SCRUTARIO_SMOKE_OUT = smokeOut;
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;
  env.SCRUTARIO_SMOKE_IMPORT_FLOW_FILE = path.join(userDataDir, 'seed-source.pdf');

  const appPath = process.env.SCRUTARIO_SMOKE_APP_PATH || electronPath;
  const appArgs = process.env.SCRUTARIO_SMOKE_APP_PATH ? [] : ['.'];
  const child = spawn(appPath, appArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(124);
    }, Number(process.env.SCRUTARIO_UI_INTERACTION_TIMEOUT_MS || 45000));
    child.on('exit', (exitCode) => resolve(exitCode ?? 0));
    child.on('exit', () => clearTimeout(timer));
  });
  if (code !== 0) throw new Error(stderr || stdout || `Electron UI interaction smoke exited with ${code}`);

  const payload = JSON.parse(await fs.readFile(smokeOut, 'utf8'));
  if (!payload.ok || !payload.uiInteractions?.ok || !payload.nativeRuleMouse?.ok) {
    throw new Error(stdout || JSON.stringify(payload));
  }
  console.log(JSON.stringify({
    uiInteractions: payload.uiInteractions,
    detachedImportFlow: payload.detachedImportFlow,
    windowChrome: payload.windowChrome,
    nativeRuleMouse: payload.nativeRuleMouse
  }));
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  await fs.rm(smokeOut, { force: true }).catch(() => {});
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
