const fs = require('node:fs/promises');
const path = require('node:path');
const { LibraryDatabase } = require('../src/main/database');

const root = path.join(process.cwd(), 'tmp', 'search-db-smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });

  const db = new LibraryDatabase(path.join(root, 'lib'));
  await db.init();

  const documentId = await db.createDocument({
    title: '资治通鉴',
    author: '司马光',
    dynasty: '宋',
    version: '刻本',
    tags: '史部',
    remarks: '涑水旧稿'
  }, '');
  const otherDocumentId = await db.createDocument({
    title: '李太白集',
    author: '唐李白',
    dynasty: '唐',
    version: '影印本',
    tags: '集部',
    remarks: '分类检索隔离样本'
  }, '');
  await db.replacePages(documentId, ['大學之', '道在明明德', '大学问', '前文大学之道', '明德续文']);
  await db.replacePages(otherDocumentId, ['大学校样']);

  const fuzzy = await db.search('大学', { mode: 'fuzzy', limit: 20 });
  const exact = await db.search('大学', { mode: 'exact', limit: 20 });
  const metadata = await db.search('司马光', { mode: 'fuzzy', limit: 20 });
  const remarks = await db.search('涑水', { mode: 'fuzzy', limit: 20 });
  const crossPage = await db.search('大学之道', { mode: 'fuzzy', limit: 20 });
  const filtered = await db.search('大学', { mode: 'fuzzy', limit: 20, documentIds: [otherDocumentId] });

  assert(fuzzy.some((result) => result.page_number === 1), 'fuzzy search did not match traditional text');
  assert(exact.some((result) => result.page_number === 3), 'exact search did not match exact text');
  assert(!exact.some((result) => result.document_id === documentId && result.page_number === 1 && result.match_type === '正文'), 'exact search matched folded text');
  assert(metadata.some((result) => result.match_type === '资料属性'), 'metadata search did not return document metadata');
  assert(remarks.some((result) => result.match_type === '资料属性'), 'remarks search did not return document metadata');
  assert(crossPage.some((result) => result.match_type === '跨页正文' && result.page_number === 1 && result.page_end === 2), 'cross-page search failed');
  assert(!crossPage.some((result) => result.match_type === '跨页正文' && result.page_number === 4 && result.page_end === 5), 'same-page hit was incorrectly reported as cross-page');
  assert(crossPage.filter((result) => result.match_type === '跨页正文' && result.page_number === 1 && result.page_end === 2).length === 1, 'cross-page search returned duplicate boundary hits');
  assert(filtered.length && filtered.every((result) => result.document_id === otherDocumentId), 'document-scoped search returned results outside the selected category');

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
