const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const electronPath = require('electron');

const root = process.cwd();
const userDataDir = path.join(root, 'tmp', 'large-pdf-ui-userData');
const actualPdfPath = process.argv[2] || path.join(root, 'test', '千页_竖排_不清晰_带图.pdf');
const pdfPath = process.argv[2] || path.join(root, 'pdf', '千页_竖排_不清晰_带图.pdf');

async function main() {
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;
  env.SCRUTARIO_SMOKE_LARGE_PDF = actualPdfPath;

  const child = spawn(electronPath, ['.'], {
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
    throw new Error(stderr || `Electron large PDF smoke exited with ${code}`);
  }

  const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop();
  const payload = JSON.parse(line || '{}');
  const result = payload.largePdfUi || {};
  if (!payload.ok || !result.imported?.length) {
    throw new Error(`Large PDF UI smoke did not import the sample: ${line}`);
  }
  if (result.maxTickGapMs > 900) {
    throw new Error(`Renderer tick gap too high while importing large PDF: ${result.maxTickGapMs}ms`);
  }
  if (result.maxIpcMs > 1500) {
    throw new Error(`Main-process IPC latency too high while importing large PDF: ${result.maxIpcMs}ms`);
  }

  console.log(JSON.stringify({
    ok: true,
    pdf: path.basename(actualPdfPath),
    importAndPreviewMs: result.importAndPreviewMs,
    maxTickGapMs: result.maxTickGapMs,
    maxIpcMs: result.maxIpcMs,
    tickCount: result.tickCount,
    ipcSamples: result.ipcSamples
  }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  });
