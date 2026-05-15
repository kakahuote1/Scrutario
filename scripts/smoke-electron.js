const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const electronPath = require('electron');

const userDataDir = path.join(process.cwd(), 'tmp', 'electron-smoke-userData');

async function main() {
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE = '1';
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;

  const child = spawn(electronPath, ['.'], {
    stdio: 'inherit',
    env,
    windowsHide: true
  });

  const code = await new Promise((resolve) => {
    child.on('exit', (exitCode, signal) => {
      if (signal) {
        resolve(1);
        return;
      }
      resolve(exitCode ?? 0);
    });
  });
  if (code === 0) {
    const logPath = path.join(userDataDir, 'logs', 'app.log');
    const logText = await fs.readFile(logPath, 'utf8');
    if (!logText.includes('app_start')) {
      throw new Error('application log was not written');
    }
    const firstRecord = JSON.parse(logText.trim().split(/\r?\n/)[0]);
    for (const field of ['time', 'level', 'sessionId', 'seq', 'pid', 'event', 'details']) {
      if (!(field in firstRecord)) throw new Error(`application log missing ${field}`);
    }
  }
  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  process.exit(code);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
