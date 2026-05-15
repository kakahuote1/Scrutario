const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const electronPath = require('electron');

const root = path.join(process.cwd(), 'tmp', 'image-to-pdf-smoke');
const userDataDir = path.join(root, 'userData');
const imagePath = path.join(root, 'page-001.png');
const pdfPath = path.join(root, 'output.pdf');
const resultPath = path.join(root, 'result.json');

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });
  await fs.writeFile(imagePath, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
    'base64'
  ));

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;
  env.SCRUTARIO_SMOKE_IMAGE_INPUT = imagePath;
  env.SCRUTARIO_SMOKE_IMAGE_OUTPUT = pdfPath;
  env.SCRUTARIO_SMOKE_IMAGE_AUTO = '1';
  env.SCRUTARIO_SMOKE_OUT = resultPath;

  const child = spawn(electronPath, ['.'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });

  const code = await new Promise((resolve) => child.on('exit', (exitCode) => resolve(exitCode ?? 0)));
  if (code !== 0) throw new Error(stderr || `Electron image smoke exited with ${code}`);
  const stat = await fs.stat(pdfPath);
  if (stat.size < 500) throw new Error('Converted PDF is unexpectedly small.');
  const result = JSON.parse(await fs.readFile(resultPath, 'utf8'));
  if (!result.ok || result.imagePdf?.pageCount !== 1) throw new Error('Image PDF smoke result is invalid.');
  if (!result.imagePdfAuto?.pdfPath || result.imagePdfAuto?.pageCount !== 1) {
    throw new Error('Auto image PDF smoke result is invalid.');
  }
  const autoStat = await fs.stat(result.imagePdfAuto.pdfPath);
  if (autoStat.size < 500) throw new Error('Auto converted PDF is unexpectedly small.');
  console.log(JSON.stringify({ ok: true, bytes: stat.size, autoBytes: autoStat.size, pageCount: result.imagePdf.pageCount }));
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
