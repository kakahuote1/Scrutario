const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const electronPath = require('electron');

const root = process.cwd();
const userDataDir = path.join(root, 'tmp', 'first-launch-smoke-userData');
const smokeOut = path.join(userDataDir, 'first-launch.json');

async function main() {
  await fs.rm(userDataDir, { recursive: true, force: true });
  await fs.mkdir(userDataDir, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.SCRUTARIO_SMOKE_FIRST_LAUNCH = '1';
  env.SCRUTARIO_USER_DATA_DIR = userDataDir;
  env.SCRUTARIO_SMOKE_OUT = smokeOut;

  const appPath = process.env.SCRUTARIO_SMOKE_APP_PATH || electronPath;
  const appArgs = process.env.SCRUTARIO_SMOKE_APP_PATH ? [] : ['.'];
  const child = spawn(appPath, appArgs, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
    windowsHide: false
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });

  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(124);
    }, Number(process.env.SCRUTARIO_FIRST_LAUNCH_TIMEOUT_MS || 30000));
    child.on('exit', (exitCode, signal) => {
      clearTimeout(timer);
      resolve(signal ? 1 : (exitCode ?? 0));
    });
  });

  if (code !== 0) {
    throw new Error(`first launch smoke exited with ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }

  const payload = JSON.parse(await fs.readFile(smokeOut, 'utf8'));
  if (!payload.ok || !payload.startupVisible || !payload.mainLoaded || !payload.finalVisible) {
    throw new Error(`first launch smoke failed: ${JSON.stringify(payload)}`);
  }
  if (payload.elapsedMs > 15000) {
    throw new Error(`first launch smoke was too slow: ${payload.elapsedMs}ms`);
  }

  await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  console.log(JSON.stringify({
    ok: true,
    startupVisible: payload.startupVisible,
    mainLoaded: payload.mainLoaded,
    finalVisible: payload.finalVisible,
    elapsedMs: payload.elapsedMs
  }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
