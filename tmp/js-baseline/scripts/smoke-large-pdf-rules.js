const fs = require('node:fs/promises');
const path = require('node:path');
const { preparePdfForScanRules } = require('../src/main/scan-rules');

const root = process.cwd();
const pdfPath = process.argv[2] || path.join(root, 'pdf', '千页_竖排_不清晰_带图.pdf');
const tempRoot = path.join(root, 'tmp', 'large-pdf-rules');
const pageLimit = Math.max(1, Math.min(300, Number(process.env.SCRUTARIO_LARGE_RULE_PAGES || 120)));
const actualPdfPath = process.argv[2] || path.join(root, 'test', '千页_竖排_不清晰_带图.pdf');

async function main() {
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });

  const rules = {
    enabled: true,
    limitRanges: `1-${pageLimit}`,
    profiles: [
      {
        id: 'first-300-vertical',
        name: '前 300 页竖排正文',
        action: 'scan',
        scope: 'range',
        ranges: `1-${pageLimit}`,
        direction: 'vertical-rtl',
        autoOrder: true,
        regions: [
          {
            id: 'main-text',
            type: 'include',
            x: 0.04,
            y: 0.04,
            width: 0.92,
            height: 0.92,
            direction: 'vertical-rtl'
          }
        ]
      }
    ]
  };

  let lastTick = Date.now();
  let maxTickGapMs = 0;
  let tickCount = 0;
  const progressEvents = [];
  const timer = setInterval(() => {
    const now = Date.now();
    maxTickGapMs = Math.max(maxTickGapMs, now - lastTick);
    lastTick = now;
    tickCount += 1;
  }, 50);

  const started = Date.now();
  console.error(JSON.stringify({ stage: 'start', pdf: path.basename(actualPdfPath), pageLimit }));
  const prepared = await preparePdfForScanRules(actualPdfPath, rules, {
    tempRoot,
    timeoutMs: 240 * 1000,
    progress: (event) => {
      progressEvents.push(event);
      if (progressEvents.length === 1 || progressEvents.length % 10 === 0) {
        console.error(JSON.stringify({
          stage: event.stage,
          processed: event.processed,
          total: event.total,
          elapsedMs: Date.now() - started
        }));
      }
    }
  });
  clearInterval(timer);
  const outputStat = prepared.pdfPath && prepared.pdfPath !== pdfPath
    ? await fs.stat(prepared.pdfPath).catch(() => null)
    : null;
  await prepared.cleanup();

  const result = {
    ok: true,
    pdf: path.basename(actualPdfPath),
    pages: prepared.pageMap?.length || 0,
    totalPages: prepared.totalPages,
    ms: Date.now() - started,
    outputBytes: outputStat?.size || 0,
    maxTickGapMs,
    tickCount,
    progressEvents: progressEvents.length
  };
  if (result.pages < pageLimit) {
    throw new Error(`Expected ${pageLimit} prepared pages, got ${result.pages}`);
  }
  if (result.maxTickGapMs > 500) {
    throw new Error(`Main event-loop gap too high during large PDF rule preparation: ${result.maxTickGapMs}ms`);
  }
  console.log(JSON.stringify(result));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  });
