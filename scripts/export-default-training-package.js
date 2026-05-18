const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { getSevenZipPath } = require('../src/main/ocr-packages');

const root = path.resolve(__dirname, '..');
const sourceDir = path.join(root, 'assets', 'default-training-package');
const outputPath = path.resolve(process.argv[2] || path.join(root, 'dist', 'packages', 'ocr_train.strain'));
const stagingDir = path.join(root, 'tmp', 'default-training-package-export');

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || stdout || `exit ${code}`));
    });
  });
}

async function main() {
  await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(path.join(stagingDir, 'p'), { recursive: true });
  await fs.cp(sourceDir, path.join(stagingDir, 'p'), { recursive: true });
  await fs.writeFile(path.join(stagingDir, 'm.json'), `${JSON.stringify({
    format: 'scrutario.train',
    version: 1,
    packageId: 'scrutario-ocr-training',
    packageName: 'Scrutario OCR training runtime',
    packageVersion: '0.1.0',
    exportedAt: new Date().toISOString()
  }, null, 2)}\n`, 'utf8');
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.rm(outputPath, { force: true }).catch(() => {});
  await run(getSevenZipPath(), ['a', '-t7z', '-mx=5', '-mmt=1', '-y', outputPath, 'm.json', 'p'], { cwd: stagingDir });
  await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  console.log(JSON.stringify({ ok: true, path: outputPath }));
}

main().catch(async (error) => {
  await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  console.error(error);
  process.exit(1);
});
