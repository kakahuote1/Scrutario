const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { LibraryDatabase } = require('../out/main/database');
const { fileIdentity } = require('../out/main/file-identity');
const { exportLibraryPackage, importLibraryPackage } = require('../out/main/library-package');
const { getSevenZipPath } = require('../out/main/ocr-packages');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `exit ${code}`));
    });
  });
}

async function makeSamplePdf(filePath) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([360, 480]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Scrutario package smoke', {
    x: 36,
    y: 420,
    size: 14,
    font
  });
  await fs.writeFile(filePath, await pdf.save());
}

async function main() {
  const root = path.join(process.cwd(), 'tmp', 'smoke-library-package');
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const sourcePdf = path.join(root, 'sample.pdf');
  await makeSamplePdf(sourcePdf);

  const sourceDb = new LibraryDatabase(path.join(root, 'src-lib'));
  await sourceDb.init();
  const identity = await fileIdentity(sourcePdf);
  const documentId = await sourceDb.createDocument({
    title: '资料包测试书',
    author: '测试作者',
    version: '半识别样本'
  }, sourcePdf, identity);
  await sourceDb.setStoredPdf(documentId, sourcePdf);
  await sourceDb.replacePages(documentId, [
    { text: '第一页已经识别', blocks: [{ text: '第一页已经识别', score: 0.95 }] },
    { text: '', blocks: [] }
  ]);
  await sourceDb.setDocumentStatus(documentId, 'ocr_partial');
  await sourceDb.updateScanRules(documentId, {
    enabled: true,
    profiles: [{ id: 'profile-1', name: '正文', scope: 'all', action: 'scan', regions: [] }]
  });

  const packagePath = path.join(root, 'backup.slib');
  const exported = await exportLibraryPackage(sourceDb, packagePath);
  if (exported.documentCount !== 1) throw new Error('export document count mismatch');

  const targetDb = new LibraryDatabase(path.join(root, 'dst-lib'));
  await targetDb.init();
  const imported = await importLibraryPackage(targetDb, packagePath);
  if (imported.imported !== 1 || imported.skipped !== 0 || imported.errors.length) {
    throw new Error(`unexpected import result: ${JSON.stringify(imported)}`);
  }

  const docs = await targetDb.listDocuments();
  if (docs.length !== 1) throw new Error('target document count mismatch');
  if (docs[0].status !== 'ocr_partial') throw new Error(`status not preserved: ${docs[0].status}`);
  if (!docs[0].stored_pdf_path) throw new Error('stored pdf path missing');
  await fs.access(docs[0].stored_pdf_path);

  const page = await targetDb.getPage(docs[0].id, 1);
  if (!String(page?.ocr_text || '').includes('第一页已经识别')) {
    throw new Error('page text not imported');
  }

  const duplicate = await importLibraryPackage(targetDb, packagePath);
  if (duplicate.imported !== 0 || duplicate.skipped !== 1) {
    throw new Error(`duplicate import did not skip: ${JSON.stringify(duplicate)}`);
  }

  const corruptDir = path.join(root, 'corrupt-package');
  const corruptPath = path.join(root, 'corrupt.slib');
  await fs.rm(corruptDir, { recursive: true, force: true }).catch(() => {});
  await run(getSevenZipPath(), ['x', '-y', packagePath, `-o${corruptDir}`]);
  await fs.rm(path.join(corruptDir, 'doc', '1.pdf'), { force: true });
  await run(getSevenZipPath(), ['a', '-t7z', '-mx=5', '-mmt=1', '-y', corruptPath, 'm.json', 'db.sqlite', 'doc'], { cwd: corruptDir });
  const beforeFailedImportCount = (await targetDb.listDocuments()).length;
  await importLibraryPackage(targetDb, corruptPath).then(
    () => {
      throw new Error('corrupt library package import unexpectedly succeeded');
    },
    () => {}
  );
  const afterFailedImportCount = (await targetDb.listDocuments()).length;
  if (beforeFailedImportCount !== afterFailedImportCount) {
    throw new Error('failed library import did not rollback document state');
  }

  console.log(JSON.stringify({
    ok: true,
    exported: exported.documentCount,
    imported: imported.imported,
    skippedOnSecondImport: duplicate.skipped,
    rollbackPreservedDocuments: afterFailedImportCount
  }));

  await fs.rm(root, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
