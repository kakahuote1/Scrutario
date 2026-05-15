const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const electronPath = require('electron');

const screenshotDir = path.join(process.cwd(), 'tmp', 'ui-empty-smoke');
const userDataDir = path.join(process.cwd(), 'tmp', 'ui-empty-userData');

async function main() {
  await fs.rm(screenshotDir, { recursive: true, force: true });
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(screenshotDir, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_SCREENSHOT_DIR = screenshotDir;
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;

  const child = spawn(electronPath, ['.'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: true
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  const code = await new Promise((resolve) => {
    child.on('exit', (exitCode) => resolve(exitCode ?? 0));
  });
  if (code !== 0) {
    throw new Error(stderr || `Electron empty UI smoke exited with ${code}`);
  }

  const files = await fs.readdir(screenshotDir);
  for (const name of ['reader.png', 'settings.png', 'reader-dark.png']) {
    if (!files.includes(name)) {
      throw new Error(`Missing empty-state screenshot: ${name}`);
    }
  }

  console.log(stdout.trim() || JSON.stringify({ ok: true, screenshots: files.length }));
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
