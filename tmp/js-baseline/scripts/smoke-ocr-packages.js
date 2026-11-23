const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { path7za } = require('7zip-bin');
const capabilities = require('../src/main/ocr-capabilities.json');
const { OcrPackageManager, hashFile, resolveAsarUnpackedPath } = require('../src/main/ocr-packages');

const root = path.join(process.cwd(), 'tmp', 'ocr-package-smoke');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code}`));
    });
  });
}

async function main() {
  await fs.rm(root, { recursive: true, force: true });
  await fs.mkdir(root, { recursive: true });
  assert(capabilities.length >= 5, 'OCR model list must expose at least five capabilities');
  for (const capability of capabilities) {
    const modes = new Set((capability.profiles || []).map((profile) => profile.mode));
    assert(modes.has('efficiency') && modes.has('balanced') && modes.has('precision'), `${capability.id} does not provide all three run modes`);
  }

  const packageSource = path.join(root, 'package-source', 'Umi-OCR_Paddle_v2.1.5');
  const simulatedAsarPath = path.join('D:\\app', 'resources', 'app.asar', 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
  assert(
    resolveAsarUnpackedPath(simulatedAsarPath).includes(`${path.sep}app.asar.unpacked${path.sep}`),
    'asar unpacked path resolver failed'
  );
  await fs.mkdir(packageSource, { recursive: true });
  await fs.writeFile(path.join(packageSource, 'Umi-OCR.exe'), 'fake exe');
  await fs.mkdir(path.join(packageSource, 'UmiOCR-data'), { recursive: true });
  await fs.writeFile(path.join(packageSource, 'UmiOCR-data', '.settings'), '[Global]\nwindow.startupInvisible=false\nserver.enable=false\n');
  const archivePath = path.join(root, 'fake.7z');
  await run(path7za, ['a', archivePath, '.'], { cwd: path.join(root, 'package-source') });
  const digest = await hashFile(archivePath);

  capabilities[0].downloadUrl = archivePath;
  capabilities[0].sha256 = digest;

  const manager = new OcrPackageManager(path.join(root, 'userData'));
  await manager.init();
  for (const capability of capabilities) {
    const efficiency = manager.resolveProfileOptions(capability.id, '', 'efficiency');
    const balanced = manager.resolveProfileOptions(capability.id, '', 'balanced');
    const precision = manager.resolveProfileOptions(capability.id, '', 'precision');
    assert(efficiency.ocrMode === 'efficiency', `${capability.id} efficiency mode did not resolve`);
    assert(balanced.ocrMode === 'balanced', `${capability.id} balanced mode did not resolve`);
    assert(precision.ocrMode === 'precision', `${capability.id} precision mode did not resolve`);
    assert(new Set([efficiency.profileId, balanced.profileId, precision.profileId]).size === 3, `${capability.id} modes must map to three distinct profiles`);
  }

  const uvSource = path.join(root, 'uv-source');
  await fs.mkdir(uvSource, { recursive: true });
  await fs.writeFile(path.join(uvSource, 'uv.exe'), 'fake uv executable');
  await fs.writeFile(path.join(uvSource, 'uvx.exe'), 'fake uvx executable');
  const uvArchivePath = path.join(root, 'fake-uv.zip');
  await run(path7za, ['a', uvArchivePath, '.'], { cwd: uvSource });
  const uvDigest = await hashFile(uvArchivePath);
  process.env.SCRUTARIO_UV_VERSION = 'test';
  process.env.SCRUTARIO_UV_DOWNLOAD_URL = uvArchivePath;
  process.env.SCRUTARIO_UV_SHA256 = uvDigest;
  process.env.SCRUTARIO_UV_MIN_BYTES = '1';
  const uvProgress = [];
  const managedUv = await manager.ensureUvCommand((event) => uvProgress.push(event.stage));
  assert(managedUv.endsWith('uv.exe'), 'managed uv path failed');
  assert(managedUv.includes(`${path.sep}rt${path.sep}ocr${path.sep}`), 'managed uv must be stored in app data');
  assert(uvProgress.includes('ocr_package_runtime') && uvProgress.includes('ocr_package_download'), 'managed uv progress missing');
  delete process.env.SCRUTARIO_UV_VERSION;
  delete process.env.SCRUTARIO_UV_DOWNLOAD_URL;
  delete process.env.SCRUTARIO_UV_SHA256;
  delete process.env.SCRUTARIO_UV_MIN_BYTES;

  let list = await manager.list();
  assert(list.some((item) => item.id === capabilities[0].id && !item.installed), 'initial package list failed');

  const progress = [];
  list = await manager.install(capabilities[0].id, (event) => progress.push(event.stage));
  assert(list.some((item) => item.id === capabilities[0].id && item.installed && item.active), 'package install failed');
  assert(progress.includes('ocr_package_verify') && progress.includes('ocr_package_done'), 'missing package progress');

  const enginePath = await manager.getActiveEnginePath();
  assert(enginePath.endsWith('Umi-OCR.exe'), 'active engine path failed');
  const settingsText = await fs.readFile(path.join(path.dirname(enginePath), 'UmiOCR-data', '.settings'), 'utf8');
  assert(settingsText.includes('window.startupInvisible=true'), 'background startup setting not applied');
  assert(settingsText.includes('server.enable=true'), 'server setting not applied');

  const offlinePath = path.join(root, 'umi_paddle.socr');
  const exportProgress = [];
  const exported = await manager.exportOfflinePackage(capabilities[0].id, offlinePath, (event) => exportProgress.push(event.stage));
  assert(exported.ok && await exists(exported.path), 'offline package export failed');
  assert(exportProgress.includes('ocr_package_export') && exportProgress.includes('ocr_package_done'), 'offline package export progress missing');

  manager.installing.add(capabilities[0].id);
  await manager.install(capabilities[0].id).then(
    () => {
      throw new Error('concurrent package install was not rejected');
    },
    (error) => assert(/正在下载安装/.test(error.message), 'concurrent package install error was not friendly')
  );
  await manager.remove(capabilities[0].id).then(
    () => {
      throw new Error('package remove during install was not rejected');
    },
    (error) => assert(/正在下载安装/.test(error.message), 'package remove during install error was not friendly')
  );
  manager.installing.delete(capabilities[0].id);

  list = await manager.remove(capabilities[0].id);
  assert(list.some((item) => item.id === capabilities[0].id && !item.installed && !item.active), 'package remove failed');

  const offlineImportProgress = [];
  list = await manager.importOfflinePackage(offlinePath, (event) => offlineImportProgress.push(event.stage));
  assert(list.some((item) => item.id === capabilities[0].id && item.installed && item.active), 'structured offline package import failed');
  assert(offlineImportProgress.includes('ocr_package_import') && offlineImportProgress.includes('ocr_package_verify'), 'structured offline import progress missing');
  list = await manager.remove(capabilities[0].id);
  assert(list.some((item) => item.id === capabilities[0].id && !item.installed && !item.active), 'package remove after structured import failed');

  const archiveImportProgress = [];
  list = await manager.importOfflinePackage(archivePath, (event) => archiveImportProgress.push(event.stage));
  assert(list.some((item) => item.id === capabilities[0].id && item.installed && item.active), 'local archive offline package import failed');
  assert(archiveImportProgress.includes('ocr_package_start') && archiveImportProgress.includes('ocr_package_verify'), 'local archive import progress missing');
  list = await manager.remove(capabilities[0].id);
  assert(list.some((item) => item.id === capabilities[0].id && !item.installed && !item.active), 'package remove after local archive import failed');

  list = await manager.list();
  assert(list.every((item) => item.canActivate || !item.installed), 'configured capabilities must be usable engines only');

  await manager.clearDownloadCache();
  console.log(JSON.stringify({ ok: true }));
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
