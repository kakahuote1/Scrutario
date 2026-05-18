const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { LibraryDatabase } = require('../out/main/database');

const root = path.join(process.cwd(), 'tmp', 'stress-search-db');
const documentCount = Number(process.env.SCRUTARIO_STRESS_SEARCH_DOCS || 4);
const pagesPerDocument = Number(process.env.SCRUTARIO_STRESS_SEARCH_PAGES_PER_DOC || 1000);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0;
}

function pageText(documentIndex, pageNumber) {
  const base = '大学之道在明明德亲民止于至善Scrutario压力样本';
  if (pageNumber === 500) return `${base} 跨页连`;
  if (pageNumber === 501) return `续命中 ${base}`;
  if (pageNumber % 97 === 0) return `${base} 司马光 资治通鉴`;
  return `${base} 文献${documentIndex} 页次${pageNumber}`;
}

async function timedSearch(db, query, options = {}) {
  const started = performance.now();
  const results = await db.search(query, { limit: 80, mode: options.mode || 'fuzzy' });
  return {
    query,
    ms: Math.round(performance.now() - started),
    results
  };
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });

  const db = new LibraryDatabase(path.join(root, 'lib'));
  await db.init();

  const totalPages = documentCount * pagesPerDocument;
  const seedStarted = performance.now();
  for (let docIndex = 1; docIndex <= documentCount; docIndex += 1) {
    const sourcePath = path.join(root, `source-${docIndex}.pdf`);
    await fs.writeFile(sourcePath, `source ${docIndex}`);
    const documentId = await db.createDocument({
      title: `压力测试文献 ${docIndex}`,
      author: docIndex === 3 ? '司马光' : `作者 ${docIndex}`,
      dynasty: '宋',
      version: '索引压力样本',
      tags: '全文检索',
      remarks: docIndex === 4 ? '涑水先生 元数据命中' : ''
    }, sourcePath, {
      fileSize: 10 + docIndex,
      quickHash: `quick-${docIndex}`,
      fileHash: `hash-${docIndex}`,
      hashAlgorithm: 'sha256'
    });
    const pages = Array.from({ length: pagesPerDocument }, (_value, index) => pageText(docIndex, index + 1));
    await db.replacePages(documentId, pages);
    console.log(`seeded document ${docIndex}/${documentCount}`);
  }
  const seedMs = Math.round(performance.now() - seedStarted);

  const checks = [
    await timedSearch(db, '大学之道'),
    await timedSearch(db, '司马光'),
    await timedSearch(db, '涑水先生'),
    await timedSearch(db, '跨页连续命中'),
    await timedSearch(db, '"大学之道"', { mode: 'exact' }),
    await timedSearch(db, '大学 明德 -不存在')
  ];

  for (const check of checks) {
    console.log(`${check.query}: ${check.ms}ms, results=${check.results.length}`);
  }

  assert(checks.every((check) => check.results.length > 0), 'some search queries returned no results');
  assert(checks.find((check) => check.query === '司马光').results.some((result) => result.author === '司马光'), 'metadata author search failed');
  assert(checks.find((check) => check.query === '涑水先生').results.some((result) => String(result.remarks || '').includes('涑水')), 'metadata remarks search failed');
  assert(checks.find((check) => check.query === '跨页连续命中').results.some((result) => result.page_end && result.page_end !== result.page_number), 'cross-page search failed');

  const times = checks.map((check) => check.ms);
  const avgMs = Math.round(times.reduce((sum, value) => sum + value, 0) / times.length);
  const p95Ms = percentile(times, 0.95);
  assert(p95Ms < 3000, `search p95 is too slow: ${p95Ms}ms`);

  console.log(JSON.stringify({
    ok: true,
    documents: documentCount,
    pages: totalPages,
    seedMs,
    avgMs,
    p95Ms
  }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  });
