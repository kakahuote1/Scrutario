const fs = require('node:fs/promises');
const path = require('node:path');
const { OcrPackageManager } = require('../src/main/ocr-packages');

const root = process.env.SCRUTARIO_OCR_VERIFY_ROOT || path.join(process.cwd(), 'tmp', 'ocr-verify');
const reportPath = path.join(root, 'report.json');

function shouldVerify(item) {
  const only = String(process.env.SCRUTARIO_OCR_VERIFY_ONLY || '').trim();
  if (only) return only.split(',').map((part) => part.trim()).includes(item.id);
  return Boolean(item.hasDownload);
}

async function main() {
  await fs.mkdir(root, { recursive: true });
  const manager = new OcrPackageManager(path.join(root, 'userData'));
  await manager.init();
  const initialList = await manager.list();
  const results = [];

  for (const item of initialList.filter(shouldVerify)) {
    const startedAt = Date.now();
    const events = [];
    let lastMessage = '';
    process.stdout.write(`install ${item.id} ${item.name}\n`);
    try {
      const list = await manager.install(item.id, (event) => {
        events.push({
          time: new Date().toISOString(),
          stage: event.stage,
          message: event.message,
          downloaded: event.downloaded || 0,
          total: event.total || 0
        });
        if (event.message && event.message !== lastMessage) {
          lastMessage = event.message;
          process.stdout.write(`${item.id}: ${event.message}\n`);
        }
      });
      const installed = list.find((candidate) => candidate.id === item.id);
      if (!installed?.installed) throw new Error('安装后列表状态仍不是已安装');
      if (installed.canActivate) {
        await manager.activate(item.id);
        const descriptor = await manager.getEngineDescriptor(item.id);
        if (!descriptor.type) throw new Error('无法解析 OCR 引擎描述');
      }
      results.push({
        id: item.id,
        name: item.name,
        ok: true,
        canActivate: Boolean(installed.canActivate),
        ms: Date.now() - startedAt,
        events
      });
    } catch (error) {
      results.push({
        id: item.id,
        name: item.name,
        ok: false,
        ms: Date.now() - startedAt,
        error: error.message,
        events
      });
    }
  }

  const report = {
    ok: results.every((result) => result.ok),
    root,
    generatedAt: new Date().toISOString(),
    results
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: report.ok,
    reportPath,
    results: results.map((result) => ({
      id: result.id,
      ok: result.ok,
      canActivate: result.canActivate,
      ms: result.ms,
      error: result.error || ''
    }))
  }));
  if (!report.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
