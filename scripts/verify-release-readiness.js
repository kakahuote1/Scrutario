const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { getSevenZipPath } = require('../out/main/ocr-packages');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const packagesDir = path.join(distDir, 'packages');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function fileSize(filePath) {
  return (await fs.stat(filePath)).size;
}

async function sha512Base64(filePath) {
  const hash = crypto.createHash('sha512');
  const handle = await fs.open(filePath, 'r');
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest('base64');
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd || root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr || stdout || `${command} exited with ${code}`));
    });
  });
}

async function readArchiveFile(archivePath, internalPath) {
  const { stdout } = await run(getSevenZipPath(), ['e', '-so', archivePath, internalPath]);
  return stdout;
}

async function listArchivePaths(archivePath) {
  const { stdout } = await run(getSevenZipPath(), ['l', '-slt', archivePath]);
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith('Path = '))
    .map((line) => line.slice('Path = '.length).replaceAll('\\', '/'))
    .filter(Boolean);
}

function ensureNoForbiddenLocalPath(label, text) {
  const forbidden = [
    /D:\\cursor/i,
    /D:\\python/i,
    /C:\\Users\\[^\\]+\\AppData/i,
    /C:\\Program Files\\Python/i,
    /C:\\Python/i
  ];
  for (const pattern of forbidden) {
    assert(!pattern.test(text), `${label} contains local machine path: ${pattern}`);
  }
}

async function verifyArtifacts() {
  const required = [
    ['installer', path.join(distDir, 'Scrutario_Setup.exe'), 50 * 1024 * 1024],
    ['blockmap', path.join(distDir, 'Scrutario_Setup.exe.blockmap'), 1024],
    ['latest', path.join(distDir, 'latest.yml'), 128],
    ['updateManifest', path.join(distDir, 'scrutario-update.json'), 512],
    ['sourceZip', path.join(distDir, 'Scrutario_Source_v0.1.zip'), 512 * 1024],
    ['portableExe', path.join(distDir, 'win-unpacked', 'Scrutario.exe'), 1024 * 1024]
  ];
  for (const [label, filePath, minSize] of required) {
    assert(await exists(filePath), `${label} missing: ${filePath}`);
    assert(await fileSize(filePath) >= minSize, `${label} is unexpectedly small`);
  }
}

async function verifyUpdateManifest() {
  const manifestPath = path.join(distDir, 'scrutario-update.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert(manifest.version === '0.1.0', 'update manifest app version mismatch');
  assert(Array.isArray(manifest.packages) && manifest.packages.length === 6, 'update manifest package count mismatch');
  for (const item of manifest.packages) {
    assert(item.version === '0.1.0', `${item.id} version mismatch`);
    assert(item.asset, `${item.id} missing asset name`);
    const assetPath = path.join(packagesDir, item.asset);
    assert(await exists(assetPath), `${item.id} asset missing`);
    assert(await fileSize(assetPath) === item.size, `${item.id} size mismatch`);
    assert(await sha512Base64(assetPath) === item.sha512, `${item.id} sha512 mismatch`);
  }
}

async function verifyOfflinePackages() {
  const packageSpecs = [
    ['paddle-ppocrv5', 'paddle_ppocrv5.socr', true, 250 * 1024 * 1024],
    ['kraken-htr', 'kraken_htr.socr', true, 150 * 1024 * 1024],
    ['cnocr-doc', 'cnocr_doc.socr', true, 250 * 1024 * 1024],
    ['tesseract5', 'tesseract5.socr', true, 80 * 1024 * 1024],
    ['document-layout-suite', 'doc_converter.sconv', false, 200 * 1024 * 1024],
    ['scrutario-ocr-training', 'ocr_train.strain', false, 1024]
  ];
  for (const [id, fileName, pythonPackage, minSize] of packageSpecs) {
    const archivePath = path.join(packagesDir, fileName);
    assert(await exists(archivePath), `${fileName} missing`);
    assert(await fileSize(archivePath) >= minSize, `${fileName} is unexpectedly small`);
    const manifestText = await readArchiveFile(archivePath, 'm.json');
    ensureNoForbiddenLocalPath(`${fileName} manifest`, manifestText);
    const manifest = JSON.parse(manifestText);
    assert(manifest.packageId === id, `${fileName} package id mismatch`);
    assert(manifest.packageVersion === '0.1.0', `${fileName} package version mismatch`);
    if (pythonPackage) {
      const pyvenv = await readArchiveFile(archivePath, 'p/.venv/pyvenv.cfg');
      ensureNoForbiddenLocalPath(`${fileName} pyvenv`, pyvenv);
      assert(/^home\s*=\s*\.\\\.py\\/mi.test(pyvenv.replace(/\//g, '\\')), `${fileName} pyvenv home is not package-relative`);
      assert(/relocatable\s*=\s*true/i.test(pyvenv), `${fileName} pyvenv is not marked relocatable`);
      const runtime = await readArchiveFile(archivePath, 'p/runtime.json');
      ensureNoForbiddenLocalPath(`${fileName} runtime`, runtime);
      assert(JSON.parse(runtime).portable === true, `${fileName} runtime is not portable`);
    }
  }
}

async function verifySourceZip() {
  const paths = await listArchivePaths(path.join(distDir, 'Scrutario_Source_v0.1.zip'));
  const bannedPrefixes = ['dist/', 'out/', 'tmp/', 'docs/', 'pdf/', 'test/', 'node_modules/', 'data/'];
  for (const item of paths) {
    for (const prefix of bannedPrefixes) {
      assert(!item.startsWith(prefix), `source zip includes banned path: ${item}`);
    }
  }
  assert(paths.includes('src/main/main.ts'), 'source zip missing TypeScript main source');
  assert(paths.includes('src/renderer/renderer.ts'), 'source zip missing TypeScript renderer source');
  assert(paths.includes('README.md'), 'source zip missing README');
  const generatedSourceJs = paths.filter((item) => (
    item.startsWith('src/main/') && item.endsWith('.js')
  ) || item === 'src/preload.js' || (
    item.startsWith('src/renderer/') && item.endsWith('.js')
  ));
  assert(generatedSourceJs.length === 0, `source zip includes generated JS: ${generatedSourceJs.join(', ')}`);
}

function assertNoRailAnimation(cssText, label) {
  const matches = cssText.match(/\.rail-side-card[\s\S]{0,220}?animation\s*:\s*([^;]+);/gi) || [];
  for (const match of matches) {
    assert(/animation\s*:\s*none\s*;?/i.test(match), `${label} has rail card animation: ${match}`);
  }
}

async function verifyFrontendAndStartupContracts() {
  const indexHtml = await fs.readFile(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
  const studioCss = await fs.readFile(path.join(root, 'src', 'renderer', 'studio-ui.css'), 'utf8');
  const trainingCss = await fs.readFile(path.join(root, 'src', 'renderer', 'training-window.css'), 'utf8');
  const desktopCss = await fs.readFile(path.join(root, 'src', 'renderer', 'desktop-ui.css'), 'utf8');
  const stylesCss = await fs.readFile(path.join(root, 'src', 'renderer', 'styles.css'), 'utf8');
  const preloadTs = await fs.readFile(path.join(root, 'src', 'preload.ts'), 'utf8');
  const rendererTs = await fs.readFile(path.join(root, 'src', 'renderer', 'renderer.ts'), 'utf8');
  assert(indexHtml.includes('id="windowDragStrip"'), 'main window manual drag strip is missing');
  assert(studioCss.includes('.window-drag-strip'), 'main window drag strip style is missing');
  assert(/\.window-drag-strip[\s\S]{0,260}-webkit-app-region:\s*drag/.test(studioCss), 'main top drag strip is not draggable');
  assert(/body::before[\s\S]{0,260}-webkit-app-region:\s*drag/.test(studioCss), 'main top pseudo titlebar region is not draggable');
  assert(/\.topbar[\s\S]{0,160}-webkit-app-region:\s*drag/.test(studioCss), 'main activity rail background is not draggable');
  assert(preloadTs.includes('windowDrag:start'), 'manual window drag preload bridge is missing');
  assert(rendererTs.includes('startNativeWindowDrag'), 'manual window drag renderer handler is missing');
  assert(rendererTs.includes('#windowDragStrip'), 'manual top titlebar drag strip is not part of renderer drag handles');
  assert(/\.topbar[\s\S]{0,220}height:\s*100%/.test(studioCss), 'activity rail can overflow the visible window height');
  assert(studioCss.includes('-webkit-app-region: no-drag'), 'interactive no-drag region is missing');
  assert(preloadTs.includes('importWizard:show'), 'detached import wizard preload bridge is missing');
  assert(preloadTs.includes('importFlow:show'), 'detached import flow preload bridge is missing');
  assert(/\.app-header[\s\S]{0,320}-webkit-app-region:\s*drag/.test(trainingCss), 'training window header is not draggable');
  assert(trainingCss.includes('-webkit-app-region: no-drag'), 'training window interactive no-drag region is missing');
  assertNoRailAnimation(studioCss, 'studio-ui.css');
  assertNoRailAnimation(desktopCss, 'desktop-ui.css');
  assertNoRailAnimation(stylesCss, 'styles.css');

  const mainTs = await fs.readFile(path.join(root, 'src', 'main', 'main.ts'), 'utf8');
  assert(mainTs.includes("ipcMain.on('windowDrag:start'"), 'manual window drag main-process handler is missing');
  assert(mainTs.includes("ipcMain.handle('importWizard:show'"), 'detached import wizard main-process handler is missing');
  assert(mainTs.includes("ipcMain.handle('importFlow:show'"), 'detached import flow main-process handler is missing');
  assert(mainTs.includes('runMainWindowChromeSmoke'), 'top titlebar drag smoke test is missing');
  assert(mainTs.includes('runDetachedImportWizardSmoke'), 'detached import wizard smoke test is missing');
  assert(mainTs.includes('runDetachedImportFlowSmoke'), 'detached import flow smoke test is missing');
  assert(mainTs.includes('options.deferLoad'), 'startup deferLoad path missing');
  assert(mainTs.includes('waitForStartupWindowPaint'), 'startup paint wait missing');
  assert(mainTs.includes('SCRUTARIO_SMOKE_FIRST_LAUNCH'), 'first-launch startup smoke hook is missing');
  assert(await exists(path.join(root, 'scripts', 'smoke-first-launch.js')), 'first-launch smoke test is missing');
  assert(/waitForStartupWindowPaint\(timeoutMs\s*=\s*1200\)/.test(mainTs), 'startup paint timeout should stay bounded');
  assert(/setTimeout\(\(\)\s*=>\s*finish\(false\),\s*1200\)/.test(mainTs), 'startup splash load timeout should stay bounded');
}

async function verifyTrainingAndConstraints() {
  const runner = await fs.readFile(path.join(root, 'assets', 'default-training-package', 'train-runner.js'), 'utf8');
  assert(runner.includes('lexicon.json'), 'training package does not emit lexicon correction layer');
  assert(runner.includes('profilePatch'), 'training package does not emit profile patch');
  const pyRunner = await fs.readFile(path.join(root, 'src', 'main', 'python-ocr-runner.py'), 'utf8');
  assert(pyRunner.includes('apply_trained_corrections'), 'OCR runner does not apply trained corrections');
  const scanRules = await fs.readFile(path.join(root, 'src', 'main', 'scan-rules.ts'), 'utf8');
  assert(/direction|order|orientation/i.test(scanRules), 'scan rules do not expose direction/order constraints');
}

async function verifyTypeScriptBoundary() {
  const packageJson = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  assert(packageJson.scripts?.typecheck === 'tsc --noEmit', 'typecheck script is missing');
  assert(packageJson.scripts?.['build:ts']?.includes('tsc -p tsconfig.build.json'), 'build:ts script is missing');
  const requiredTs = [
    'src/main/main.ts',
    'src/main/ocr-packages.ts',
    'src/main/training.ts',
    'src/main/document-importer.ts',
    'src/main/scan-rules.ts',
    'src/preload.ts',
    'src/renderer/renderer.ts',
    'src/renderer/training-window.ts'
  ];
  for (const relativePath of requiredTs) {
    assert(await exists(path.join(root, relativePath)), `missing TS source: ${relativePath}`);
  }
  const generatedJsInSource = [
    'src/main/main.js',
    'src/main/ocr-packages.js',
    'src/main/training.js',
    'src/preload.js',
    'src/renderer/renderer.js',
    'src/renderer/training-window.js'
  ];
  for (const relativePath of generatedJsInSource) {
    assert(!(await exists(path.join(root, relativePath))), `generated JS should not live in src: ${relativePath}`);
  }
}

async function verifyReadmeMedia() {
  const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
  const matches = [...readme.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]);
  assert(matches.length >= 6, 'README does not include enough GUI screenshots');
  for (const relativePath of matches) {
    const filePath = path.join(root, relativePath);
    assert(await exists(filePath), `README image missing: ${relativePath}`);
    assert(await fileSize(filePath) > 20 * 1024, `README image too small: ${relativePath}`);
  }
}

async function main() {
  await verifyArtifacts();
  await verifyUpdateManifest();
  await verifyOfflinePackages();
  await verifySourceZip();
  await verifyFrontendAndStartupContracts();
  await verifyTrainingAndConstraints();
  await verifyTypeScriptBoundary();
  await verifyReadmeMedia();
  console.log(JSON.stringify({ ok: true, checkedAt: new Date().toISOString() }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
