const fs = require('node:fs/promises');
const path = require('node:path');
const { LibraryDatabase } = require('../out/main/database');
const { fileIdentity } = require('../out/main/file-identity');

const root = path.join(process.cwd(), 'tmp', 'document-smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const sourcePdf = path.join(root, 'source.pdf');
  await fs.writeFile(sourcePdf, 'dummy pdf');

  const db = new LibraryDatabase(path.join(root, 'lib'));
  await db.init();

  const sourceIdentity = await fileIdentity(sourcePdf);
  const documentId = await db.createDocument({ title: '旧题名', author: '旧作者' }, sourcePdf, sourceIdentity);
  const storedPdf = await db.setStoredPdf(documentId, sourcePdf);
  const duplicate = await db.findDocumentByFileIdentity(sourceIdentity, sourcePdf);
  assert(duplicate?.id === documentId, 'hash duplicate lookup did not find existing document');
  const copiedDir = path.join(root, 'copied');
  await fs.mkdir(copiedDir, { recursive: true });
  const copiedSourcePdf = path.join(copiedDir, 'source.pdf');
  await fs.copyFile(sourcePdf, copiedSourcePdf);
  const copiedDuplicate = await db.findDocumentByFileIdentity(await fileIdentity(copiedSourcePdf), copiedSourcePdf);
  assert(copiedDuplicate?.id === documentId, 'same-content hash duplicate lookup did not find existing document');
  const differentSourcePdf = path.join(copiedDir, 'different.pdf');
  await fs.writeFile(differentSourcePdf, 'Dummy PDF');
  const differentDuplicate = await db.findDocumentByFileIdentity(await fileIdentity(differentSourcePdf), differentSourcePdf);
  assert(!differentDuplicate, 'different-content PDF was treated as duplicate');
  await db.replacePages(documentId, ['大学之道']);
  await db.upsertPage(documentId, 1, '甲\n乙', '', true, [
    { index: 0, text: '甲', end: '\n', bounds: { x: 0, y: 0, width: 10, height: 10 } },
    { index: 1, text: '乙', end: '\n', bounds: { x: 0, y: 12, width: 10, height: 10 } }
  ]);
  const blockUpdatedPage = await db.updatePageOcrBlocks(documentId, 1, [
    { index: 0, text: '乙', end: '\n', bounds: { x: 0, y: 12, width: 10, height: 10 } }
  ]);
  assert(blockUpdatedPage.ocr_text === '乙', 'OCR block update did not rebuild page text');

  const updated = await db.updateDocumentMetadata(documentId, {
    title: '新题名',
    author: '新作者',
    dynasty: '明',
    version: '刻本',
    tags: '经部',
    remarks: '可检索备注'
  });

  assert(updated.title === '新题名', 'metadata title was not updated');
  assert(updated.author === '新作者', 'metadata author was not updated');
  assert(updated.remarks === '可检索备注', 'metadata remarks was not updated');

  await db.upsertPage(documentId, 1, '低置信页', '', true, [
    { index: 0, text: '低置信页', score: 0.5, bounds: { x: 0, y: 0, width: 10, height: 10 } }
  ]);
  await db.markOcrPages(documentId, [2], 'failed', 'planned failure');
  const issues = await db.getOcrIssues(documentId);
  assert(issues.map((issue) => issue.page_number).join(',') === '1,2', `unexpected OCR issues: ${JSON.stringify(issues)}`);

  await db.upsertMappedPages(documentId, [{ text: '不应使用' }, { text: '第二页重试成功', blocks: [] }], [2]);
  const pageOne = await db.getPage(documentId, 1);
  const pageTwo = await db.getPage(documentId, 2);
  assert(pageOne.ocr_text === '低置信页', 'mapped page retry overwrote unrelated page');
  assert(pageTwo.ocr_text === '第二页重试成功', 'mapped page retry did not update selected page');
  await db.upsertSpecificPages(documentId, [2], [{ text: '', blocks: [] }], '', { preserveExistingOnEmpty: true });
  const preservedPageTwo = await db.getPage(documentId, 2);
  assert(preservedPageTwo.ocr_text === pageTwo.ocr_text, 'empty OCR checkpoint erased existing page text');
  assert(preservedPageTwo.ocr_status === pageTwo.ocr_status, 'empty OCR checkpoint changed existing page status');
  const remainingIssues = await db.getOcrIssues(documentId);
  assert(remainingIssues.length === 1 && remainingIssues[0].page_number === 1, 'failed page was not cleared after retry');

  await db.setDocumentStatus(documentId, 'ocr_running');
  const recovery = await db.recoverInterruptedOcrTasks();
  const recoveredDocument = await db.getDocument(documentId);
  assert(recovery.recovered === 1, 'interrupted OCR task was not counted');
  assert(recoveredDocument.status === 'ocr_cancelled', 'interrupted OCR task was not made retryable');

  const deleteResult = await db.deleteDocument(documentId);
  const documents = await db.listDocuments();
  const sourceExists = await fs.stat(sourcePdf).then(() => true, () => false);
  const storedExists = await fs.stat(storedPdf).then(() => true, () => false);

  assert(deleteResult.deleted === true, 'document delete did not report success');
  assert(documents.length === 0, 'deleted document is still listed');
  assert(sourceExists, 'source PDF was deleted unexpectedly');
  assert(!storedExists, 'managed PDF copy was not deleted');

  console.log(JSON.stringify({ ok: true, documentId }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
