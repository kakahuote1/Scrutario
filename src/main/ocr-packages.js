const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { path7za } = require('7zip-bin');

const CAPABILITIES = require('./ocr-capabilities.json');
const MARKER_FILE = '.scrutario-ocr';
const PYTHON_RUNNER_FILE = 'python-ocr-runner.py';
const OFFLINE_PACKAGE_FORMAT = 'scrutario.ocr';
const OFFLINE_PACKAGE_EXTENSION = '.socr';
const OFFLINE_PACKAGE_VERSION = 1;
const OFFLINE_MANIFEST_FILE = 'm.json';
const OFFLINE_PAYLOAD_DIR = 'p';
const DEFAULT_PYTHON_VERSION = '3.11';
const SHOW_EXPERIMENTAL_OCR = process.env.SCRUTARIO_SHOW_EXPERIMENTAL_OCR === '1';
const DEFAULT_UV_VERSION = '0.11.13';
const DEFAULT_UV_SHA256 = '0953ac2ef4fbe47ad469bfa80b658a577a02c4d73a2fb9c4c7c70dda432efded';
const DEFAULT_UV_MIN_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const TEMP_DIR_PREFIXES = ['.offline-export-', '.offline-import-', '.installing-'];

function resolveAsarUnpackedPath(filePath) {
  return String(filePath || '').replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function upsertIniValue(text, key, value) {
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${escapeRegExp(key)}=.*$`, 'm');
  if (pattern.test(text)) return text.replace(pattern, line);
  const globalPattern = /^\[Global\]\s*$/m;
  if (globalPattern.test(text)) return text.replace(globalPattern, `[Global]\n${line}`);
  return `[Global]\n${line}\n${text || ''}`;
}

async function configureUmiBackgroundSettings(packageDir) {
  let settingsPath = path.join(packageDir, 'UmiOCR-data', '.settings');
  if (!(await pathExists(settingsPath))) {
    const executablePath = await findFile(packageDir, 'Umi-OCR.exe');
    if (executablePath) {
      settingsPath = path.join(path.dirname(executablePath), 'UmiOCR-data', '.settings');
    }
  }
  let text = await fs.readFile(settingsPath, 'utf8').catch(() => '[Global]\n');
  const before = text;
  const settings = {
    'window.startupInvisible': 'true',
    'window.hideTrayIcon': 'true',
    'window.closeWin2Hide': 'true',
    'server.enable': 'true',
    'server.host': '127.0.0.1',
    'server.port': '1224',
    'logs.saveLogLevel': 'ERROR'
  };
  for (const [key, value] of Object.entries(settings)) {
    text = upsertIniValue(text, key, value);
  }
  if (text !== before) {
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(settingsPath, text, 'utf8');
  }
}

function getSevenZipPath() {
  return resolveAsarUnpackedPath(path7za);
}

function isInsideDirectory(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function safePackageId(value) {
  const id = String(value || '').trim();
  if (!/^[a-z0-9_-]+$/i.test(id)) {
    throw new Error('OCR 能力包标识不合法?');
  }
  return id;
}

function safeProfileId(value) {
  const id = String(value || '').trim();
  if (!id) return '';
  if (!/^[a-z0-9_-]+$/i.test(id)) {
    throw new Error('OCR 识别方案标识不合法?');
  }
  return id;
}

function safeRelativePath(value) {
  const raw = String(value || '').replace(/^[/\\]+/, '');
  const normalized = path.normalize(raw);
  if (!normalized || normalized.startsWith('..') || path.isAbsolute(normalized)) {
    throw new Error('OCR 能力包文件路径不安全?');
  }
  return normalized;
}

function isVisibleCapability(capability) {
  return capability.experimental !== true || SHOW_EXPERIMENTAL_OCR;
}

async function pathExists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function findFile(rootDir, fileName) {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) return fullPath;
    if (entry.isDirectory()) {
      const nested = await findFile(fullPath, fileName);
      if (nested) return nested;
    }
  }
  return '';
}

async function hasRequiredFiles(rootDir, requiredFiles = []) {
  if (!requiredFiles.length) return false;
  for (const requiredFile of requiredFiles) {
    const relativePath = safeRelativePath(requiredFile);
    if (!(await pathExists(path.join(rootDir, relativePath)))) return false;
  }
  return true;
}

function isSamePath(first, second) {
  return path.resolve(first || '').toLowerCase() === path.resolve(second || '').toLowerCase();
}

function ensureOfflinePackageExtension(outputPath) {
  const target = String(outputPath || '').trim();
  if (!target) throw new Error('请选择离线能力包保存位置?');
  if (target.toLowerCase().endsWith(OFFLINE_PACKAGE_EXTENSION)) return target;
  return `${target}${OFFLINE_PACKAGE_EXTENSION}`;
}

function offlineManifestFor(capability, installedInfo) {
  return {
    format: OFFLINE_PACKAGE_FORMAT,
    version: OFFLINE_PACKAGE_VERSION,
    packageId: capability.id,
    packageName: capability.name,
    engine: capability.engine,
    pythonEngine: capability.pythonEngine || '',
    exportedAt: new Date().toISOString(),
    app: 'Scrutario',
    capability: {
      id: capability.id,
      name: capability.name,
      engine: capability.engine,
      runtimeLabel: capability.runtimeLabel || '',
      profileCount: Array.isArray(capability.profiles) ? capability.profiles.length : 0
    },
    installed: {
      executable: installedInfo.executable || '',
      canActivate: Boolean(installedInfo.canActivate)
    }
  };
}

function windowsVenvPython(venvDir) {
  return path.join(venvDir, 'Scripts', 'python.exe');
}

function isPythonCapability(capability) {
  return capability.engine === 'python' || capability.installMode === 'python';
}

function buildPythonPackageEnv(packageDir, downloadDir) {
  const modelRoot = path.join(packageDir, 'models');
  return {
    ...process.env,
    UV_CACHE_DIR: path.join(downloadDir, 'uv-cache'),
    PIP_CACHE_DIR: path.join(downloadDir, 'pip-cache'),
    HF_HOME: path.join(modelRoot, 'huggingface'),
    PADDLE_HOME: path.join(modelRoot, 'paddle'),
    PADDLEOCR_HOME: path.join(modelRoot, 'paddleocr'),
    PADDLEX_HOME: path.join(modelRoot, 'paddlex'),
    XDG_CACHE_HOME: path.join(modelRoot, 'cache'),
    HOME: packageDir,
    USERPROFILE: packageDir,
    APPDATA: path.join(packageDir, 'appdata'),
    LOCALAPPDATA: path.join(packageDir, 'localappdata'),
    PADDLE_PDX_MODEL_SOURCE: process.env.PADDLE_PDX_MODEL_SOURCE || 'BOS',
    PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: process.env.PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK || 'True',
    FLAGS_allocator_strategy: process.env.FLAGS_allocator_strategy || 'auto_growth'
  };
}

function getManagedUvDescriptor() {
  const version = String(process.env.SCRUTARIO_UV_VERSION || DEFAULT_UV_VERSION).trim();
  const fileName = `uv-x86_64-pc-windows-msvc.zip`;
  const url = process.env.SCRUTARIO_UV_DOWNLOAD_URL
    || `https://github.com/astral-sh/uv/releases/download/${version}/${fileName}`;
  const sha256 = process.env.SCRUTARIO_UV_SHA256
    || (version === DEFAULT_UV_VERSION ? DEFAULT_UV_SHA256 : '');
  const minBytes = Number(process.env.SCRUTARIO_UV_MIN_BYTES || (sha256 ? DEFAULT_UV_MIN_BYTES : 0));
  return {
    id: `uv-${version}`,
    name: `uv ${version} Windows x64`,
    version,
    fileName,
    url,
    sha256,
    minBytes
  };
}

function truncateOutput(text, maxLength = 4000) {
  const value = String(text || '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}\n...`;
}

function runProcess(command, args, options = {}) {
  return runProcessCapture(command, args, options).then(() => undefined);
}

function runProcessCapture(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let timer = null;
    let settled = false;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const rejectOnce = (error, killChild = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (killChild && !child.killed) child.kill();
      reject(error);
    };
    if (options.timeoutMs) {
      timer = setTimeout(() => {
        rejectOnce(new Error(`进程超时：${command}`), true);
      }, options.timeoutMs);
    }
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      options.onStdout?.(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stderr += text;
      options.onStderr?.(text);
    });
    child.on('error', (error) => {
      rejectOnce(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(truncateOutput(stderr || stdout || `进程退出码 ${code}`)));
    });
  });
}

function progressMapper(progress, stage, message, startPercent, endPercent) {
  let last = -1;
  return (text = '') => {
    const matches = String(text).matchAll(/(\d{1,3})%/g);
    for (const match of matches) {
      const raw = Math.max(0, Math.min(100, Number(match[1])));
      const mapped = Math.round(startPercent + (raw / 100) * (endPercent - startPercent));
      if (Number.isFinite(mapped) && mapped !== last) {
        last = mapped;
        progress?.({ stage, percent: mapped, message });
      }
    }
  };
}

function shouldSkipPackageEntry(relativePath) {
  const rel = String(relativePath || '').replace(/\\/g, '/');
  return /(?:^|\/)__pycache__(?:\/|$)/i.test(rel)
    || /\.pyc$/i.test(rel)
    || /\.pyo$/i.test(rel)
    || /\.log$/i.test(rel)
    || /(?:^|\/)(?:logs?|cache|tmp|temp)(?:\/|$)/i.test(rel);
}

async function summarizeDirectory(rootDir, relativeDir = '') {
  const entries = await fs.readdir(path.join(rootDir, relativeDir), { withFileTypes: true }).catch(() => []);
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const relativePath = path.join(relativeDir, entry.name);
    if (shouldSkipPackageEntry(relativePath)) continue;
    const fullPath = path.join(rootDir, relativePath);
    if (entry.isDirectory()) {
      const nested = await summarizeDirectory(rootDir, relativePath);
      files += nested.files;
      bytes += nested.bytes;
    } else if (entry.isFile()) {
      const stat = await fs.stat(fullPath);
      files += 1;
      bytes += stat.size;
    }
  }
  return { files, bytes };
}

async function linkOrCopyTree(sourceDir, targetDir, progress, options = {}) {
  const summary = await summarizeDirectory(sourceDir);
  let processedFiles = 0;
  let processedBytes = 0;
  const startPercent = Number(options.startPercent || 0);
  const endPercent = Number(options.endPercent || 100);
  const stage = options.stage || 'ocr_package_prepare';
  const message = options.message || '正在准备能力包文件';
  let lastPercent = -1;

  async function walk(relativeDir = '') {
    const sourceRoot = path.join(sourceDir, relativeDir);
    const targetRoot = path.join(targetDir, relativeDir);
    await fs.mkdir(targetRoot, { recursive: true });
    const entries = await fs.readdir(sourceRoot, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = path.join(relativeDir, entry.name);
      if (shouldSkipPackageEntry(relativePath)) continue;
      const sourcePath = path.join(sourceDir, relativePath);
      const targetPath = path.join(targetDir, relativePath);
      if (entry.isDirectory()) {
        await walk(relativePath);
      } else if (entry.isFile()) {
        const stat = await fs.stat(sourcePath);
        await fs.mkdir(path.dirname(targetPath), { recursive: true });
        try {
          await fs.link(sourcePath, targetPath);
        } catch {
          await fs.copyFile(sourcePath, targetPath);
        }
        processedFiles += 1;
        processedBytes += stat.size;
        const ratio = summary.bytes > 0 ? processedBytes / summary.bytes : processedFiles / Math.max(1, summary.files);
        const percent = Math.round(startPercent + ratio * (endPercent - startPercent));
        if (percent !== lastPercent) {
          lastPercent = percent;
          progress?.({ stage, percent, processed: processedFiles, total: summary.files, message });
        }
      }
    }
  }

  await walk();
  progress?.({ stage, percent: endPercent, processed: processedFiles, total: summary.files, message });
  return summary;
}

async function hashFile(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fsSync.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

async function validateDownloadedFile(filePath, descriptor = {}) {
  const stats = await fs.stat(filePath);
  const minBytes = Number(descriptor.minBytes || 0);
  if (minBytes > 0 && stats.size < minBytes) {
    throw new Error(`能力包文件不完整：${descriptor.name || path.basename(filePath)}`);
  }
  if (descriptor.sha256) {
    const digest = await hashFile(filePath);
    if (digest.toLowerCase() !== String(descriptor.sha256).toLowerCase()) {
      throw new Error(`能力包文件校验失败：${descriptor.name || path.basename(filePath)}`);
    }
  }
}

async function copyLocalFile(sourceUrl, destination, progress) {
  const sourcePath = sourceUrl.startsWith('file://')
    ? decodeURIComponent(new URL(sourceUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
    : sourceUrl;
  const stats = await fs.stat(sourcePath);
  await fs.copyFile(sourcePath, destination);
  progress?.({
    stage: 'ocr_package_download',
    downloaded: stats.size,
    total: stats.size,
    message: '能力包文件已复制'
  });
}

async function downloadToFile(url, destination, progress) {
  if (url.startsWith('file://') || /^[A-Za-z]:[\\/]/.test(url)) {
    await copyLocalFile(url, destination, progress);
    return;
  }

  const partPath = `${destination}.part`;
  const existing = await fs.stat(partPath).then((stat) => stat.size, () => 0);
  const headers = existing ? { Range: `bytes=${existing}-` } : {};
  const controller = new AbortController();
  let inactivityTimer = null;
  const touchDownload = () => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      controller.abort();
    }, DOWNLOAD_INACTIVITY_TIMEOUT_MS);
    inactivityTimer.unref?.();
  };
  touchDownload();

  let response;
  try {
    response = await fetch(url, { headers, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('能力包下载长时间没有数据，请检查网络后重试?');
    }
    throw error;
  }
  if (!response.ok && response.status !== 206) {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    throw new Error(`能力包下载失败：HTTP ${response.status}`);
  }

  const totalHeader = response.headers.get('content-length');
  const total = totalHeader ? Number(totalHeader) + (response.status === 206 ? existing : 0) : 0;
  const file = fsSync.createWriteStream(partPath, { flags: response.status === 206 ? 'a' : 'w' });
  let downloaded = response.status === 206 ? existing : 0;
  let lastPercent = -1;
  let lastNotifyAt = 0;

  const emitProgress = (force = false) => {
    const now = Date.now();
    const percent = total ? Math.round((downloaded / total) * 100) : -1;
    if (!force && total && percent === lastPercent) return;
    if (!force && !total && now - lastNotifyAt < 1000) return;
    lastPercent = percent;
    lastNotifyAt = now;
    progress?.({
      stage: 'ocr_package_download',
      downloaded,
      total,
      message: total ? `能力包下载 ${percent}%` : '能力包下载中'
    });
  };

  try {
    for await (const chunk of response.body) {
      touchDownload();
      file.write(Buffer.from(chunk));
      downloaded += chunk.length;
      emitProgress();
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('能力包下载长时间没有数据，请检查网络后重试?');
    }
    throw error;
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    await new Promise((resolve) => file.end(resolve));
  }
  emitProgress(true);

  await fs.rename(partPath, destination);
}

class OcrPackageManager {
  constructor(userDataDir, options = {}) {
    this.rootDir = path.join(userDataDir, 'pkg', 'ocr');
    this.downloadDir = path.join(userDataDir, 'cache', 'ocr');
    this.runtimeDir = path.join(userDataDir, 'rt', 'ocr');
    this.statePath = path.join(this.rootDir, 'state.json');
    this.state = { activePackageId: '', selfTests: {} };
    this.installing = new Set();
    this.bundledPackagesDir = options.bundledPackagesDir || '';
    this.installBundledPackages = Boolean(options.installBundledPackages);
  }

  async init() {
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.mkdir(this.downloadDir, { recursive: true });
    await fs.mkdir(this.runtimeDir, { recursive: true });
    await fs.writeFile(path.join(this.rootDir, MARKER_FILE), 'Scrutario OCR packages\n', 'utf8');
    await fs.writeFile(path.join(this.downloadDir, MARKER_FILE), 'Scrutario OCR cache\n', 'utf8');
    await fs.writeFile(path.join(this.runtimeDir, MARKER_FILE), 'Scrutario OCR runtime\n', 'utf8');
    const existing = await fs.readFile(this.statePath, 'utf8').catch(() => '');
    if (existing) {
      try {
        this.state = { ...this.state, ...JSON.parse(existing) };
      } catch {
        this.state = { activePackageId: '', selfTests: {} };
      }
    }
    if (!this.state.selfTests || typeof this.state.selfTests !== 'object') {
      this.state.selfTests = {};
    }
    if (this.state.activePackageId && !CAPABILITIES.some((item) => item.id === this.state.activePackageId && isVisibleCapability(item))) {
      this.state.activePackageId = '';
    }
    await this.cleanupTemporaryDirs();
    if (this.installBundledPackages) {
      await this.installBundledDefaults().catch(() => {});
    }
    await this.persistState();
  }

  async persistState() {
    await fs.writeFile(this.statePath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
  }

  getCapability(packageId) {
    const id = safePackageId(packageId);
    const capability = CAPABILITIES.find((item) => item.id === id);
    if (!capability) throw new Error('未知 OCR 能力包?');
    return capability;
  }

  getProfile(packageId, profileId = '', mode = 'balanced') {
    const capability = this.getCapability(packageId);
    const profiles = Array.isArray(capability.profiles) ? capability.profiles : [];
    const id = safeProfileId(profileId);
    const preferredMode = String(mode || 'balanced').trim();
    const profile = (id ? profiles.find((item) => item.id === id) : null)
      || profiles.find((item) => item.mode === preferredMode)
      || profiles.find((item) => item.mode === 'balanced')
      || profiles[0]
      || null;
    if (!profile) {
      return {
        id: '',
        name: capability.name,
        maxSideLen: 1600,
        chunkMaxPages: 10,
        chunkDelayMs: 80
      };
    }
    return profile;
  }

  resolveProfileOptions(packageId, profileId = '', mode = 'balanced') {
    const capability = this.getCapability(packageId);
    const profile = this.getProfile(capability.id, profileId, mode);
    return {
      packageId: capability.id,
      packageName: capability.name,
      engine: capability.engine,
      pythonEngine: capability.pythonEngine || '',
      profileId: profile.id || '',
      profileName: profile.name || capability.name,
      ocrMode: profile.mode || mode || 'balanced',
      maxSideLen: Number(profile.maxSideLen || 1600),
      chunkMaxPages: Number(profile.chunkMaxPages || 10),
      chunkDelayMs: Number(profile.chunkDelayMs || 80),
      chunkConcurrency: Number(profile.chunkConcurrency || 1),
      dpi: Number(profile.dpi || 220),
      writingDirection: profile.writingDirection || 'horizontal-ltr',
      profile
    };
  }

  getPackageDir(packageId) {
    return path.join(this.rootDir, safePackageId(packageId));
  }

  async resolveBundledPackageSource(capability) {
    if (!this.bundledPackagesDir || !(await pathExists(this.bundledPackagesDir))) return '';
    const candidates = [
      path.join(this.bundledPackagesDir, capability.id),
      this.bundledPackagesDir
    ];
    for (const candidate of candidates) {
      if (!(await pathExists(candidate))) continue;
      if (isPythonCapability(capability)) {
        const pythonPath = windowsVenvPython(path.join(candidate, '.venv'));
        const runnerPath = path.join(candidate, PYTHON_RUNNER_FILE);
        if ((await pathExists(pythonPath)) && (await pathExists(runnerPath))) return candidate;
        continue;
      }
      const requiredFiles = Array.isArray(capability.requiredFiles) ? capability.requiredFiles : [];
      if (requiredFiles.length && await hasRequiredFiles(candidate, requiredFiles)) return candidate;
      if (await findFile(candidate, capability.executable || 'Umi-OCR.exe')) return candidate;
    }
    return '';
  }

  async installBundledPackage(capabilityId, progress) {
    const capability = this.getCapability(capabilityId);
    const installed = await this.getInstalledInfo(capability.id);
    if (installed.installed) return false;
    const sourceDir = await this.resolveBundledPackageSource(capability);
    if (!sourceDir) return false;
    const stagingDir = path.join(this.rootDir, `.installing-${capability.id}-bundled-${Date.now()}`);
    this.installing.add(capability.id);
    try {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(stagingDir, { recursive: true });
      progress?.({ stage: 'ocr_package_bundled', percent: 5, message: `正在安装内置 OCR 能力：${capability.name}` });
      await fs.cp(sourceDir, stagingDir, { recursive: true });
      progress?.({ stage: 'ocr_package_bundled', percent: 80, message: `正在启用内置 OCR 能力：${capability.name}` });
      await this.commitInstall(capability, stagingDir, progress);
      await this.selfTest(capability.id, progress).catch(() => null);
      return true;
    } catch (error) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      this.installing.delete(capability.id);
    }
  }

  async installBundledDefaults(progress) {
    await this.installBundledPackage('umi-paddle', progress);
  }

  async ensureUvCommand(progress) {
    const explicitUv = String(process.env.SCRUTARIO_UV_PATH || '').trim();
    if (explicitUv) {
      if (!(await pathExists(explicitUv))) {
        throw new Error(`指定的 OCR 运行时工具不存在：${explicitUv}`);
      }
      return explicitUv;
    }

    const descriptor = getManagedUvDescriptor();
    const finalDir = path.join(this.runtimeDir, descriptor.id);
    const existingUv = await findFile(finalDir, 'uv.exe');
    if (existingUv) return existingUv;

    const runtimeCacheDir = path.join(this.downloadDir, 'runtimes');
    const archivePath = path.join(runtimeCacheDir, descriptor.fileName);
    await fs.mkdir(runtimeCacheDir, { recursive: true });

    progress?.({
      stage: 'ocr_package_runtime',
      message: '准备本地 OCR 运行工具'
    });
    if (await pathExists(archivePath)) {
      try {
        await validateDownloadedFile(archivePath, descriptor);
      } catch {
        await fs.rm(archivePath, { force: true }).catch(() => {});
      }
    }
    if (!(await pathExists(archivePath))) {
      await downloadToFile(descriptor.url, archivePath, progress);
    }
    await validateDownloadedFile(archivePath, descriptor);

    const sevenZipPath = getSevenZipPath();
    if (!(await pathExists(sevenZipPath))) {
      throw new Error(`OCR 运行时解压工具缺失：${sevenZipPath}`);
    }

    const stagingDir = path.join(this.runtimeDir, `.installing-${descriptor.id}-${Date.now()}`);
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(stagingDir, { recursive: true });
    try {
      await runProcess(sevenZipPath, ['x', '-y', archivePath, `-o${stagingDir}`], {
        timeoutMs: 5 * 60 * 1000
      });
      const extractedUv = await findFile(stagingDir, 'uv.exe');
      if (!extractedUv) {
        throw new Error('下载的 OCR 运行工具中没有找到 uv.exe?');
      }
      await fs.rm(finalDir, { recursive: true, force: true }).catch(() => {});
      await fs.rename(stagingDir, finalDir);
      await fs.writeFile(path.join(finalDir, MARKER_FILE), descriptor.id, 'utf8');
    } catch (error) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }

    const uvPath = await findFile(finalDir, 'uv.exe');
    if (!uvPath) throw new Error('OCR 运行工具安装失败，请重新下载?');
    progress?.({
      stage: 'ocr_package_runtime',
      message: '本地 OCR 运行工具准备完成'
    });
    return uvPath;
  }

  async hasInstalledPythonCapability() {
    for (const capability of CAPABILITIES) {
      if (!isPythonCapability(capability)) continue;
      const info = await this.getInstalledInfo(capability.id);
      if (info.installed) return true;
    }
    return false;
  }

  async clearManagedRuntimesIfUnused() {
    if (await this.hasInstalledPythonCapability()) return;
    const marker = path.join(this.runtimeDir, MARKER_FILE);
    if (!(await pathExists(marker))) return;
    await fs.rm(this.runtimeDir, { recursive: true, force: true });
    await fs.mkdir(this.runtimeDir, { recursive: true });
    await fs.writeFile(marker, 'Scrutario OCR runtime\n', 'utf8');
    const runtimeCacheDir = path.join(this.downloadDir, 'runtimes');
    if (isInsideDirectory(this.downloadDir, runtimeCacheDir)) {
      await fs.rm(runtimeCacheDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async getInstalledInfo(packageId) {
    const capability = this.getCapability(packageId);
    const packageDir = this.getPackageDir(packageId);
    const selfTest = this.state.selfTests?.[capability.id] || null;
    let executablePath = '';
    let pythonPath = '';
    let runnerPath = '';
    if (isPythonCapability(capability)) {
      pythonPath = windowsVenvPython(path.join(packageDir, '.venv'));
      runnerPath = path.join(packageDir, PYTHON_RUNNER_FILE);
    } else {
      executablePath = await findFile(packageDir, capability.executable || 'Umi-OCR.exe');
    }
    const requiredFiles = Array.isArray(capability.requiredFiles) ? capability.requiredFiles : [];
    let installed = requiredFiles.length
      ? await hasRequiredFiles(packageDir, requiredFiles)
      : Boolean(executablePath);
    if (isPythonCapability(capability)) {
      installed = (await pathExists(pythonPath)) && (await pathExists(runnerPath));
    }
    const canActivate = capability.engine === 'umi'
      ? Boolean(executablePath)
      : Boolean(installed && selfTest?.ok);
    return {
      ...capability,
      installed,
      active: canActivate && this.state.activePackageId === capability.id,
      canActivate,
      selfTest,
      packageDir,
      executablePath: installed ? executablePath : '',
      pythonPath: installed ? pythonPath : '',
      runnerPath: installed ? runnerPath : ''
    };
  }

  async list() {
    const items = [];
    for (const capability of CAPABILITIES) {
      if (!isVisibleCapability(capability)) continue;
      items.push(await this.getInstalledInfo(capability.id));
    }
    return items.map(({ downloadUrl, resources, sha256, executable, requiredFiles, pythonPackages, pipArgs, packageDir, executablePath, pythonPath, runnerPath, ...safe }) => ({
      ...safe,
      hasDownload: Boolean(downloadUrl || isPythonCapability(safe) || (Array.isArray(resources) && resources.length)),
      packageDir: safe.installed ? packageDir : '',
      executablePath: safe.installed ? executablePath : '',
      pythonPath: safe.installed ? pythonPath : '',
      runnerPath: safe.installed ? runnerPath : ''
    }));
  }

  async activate(packageId) {
    const info = await this.getInstalledInfo(packageId);
    if (!info.installed) throw new Error('请先安装该 OCR 能力包?');
    if (!info.canActivate) {
      throw new Error('该识别能力不完整，无法启用?请删除后重新下载?');
    }
    this.state.activePackageId = info.id;
    await this.persistState();
    return this.list();
  }

  async commitInstall(capability, stagingDir, progress) {
    const finalDir = this.getPackageDir(capability.id);
    const backupDir = path.join(this.rootDir, `.old-${capability.id}-${Date.now()}`);

    if (await pathExists(finalDir)) {
      await fs.rename(finalDir, backupDir);
    }
    try {
      await fs.rename(stagingDir, finalDir);
      await fs.writeFile(path.join(finalDir, MARKER_FILE), capability.id, 'utf8');
      if (isPythonCapability(capability) && await pathExists(backupDir)) {
        for (const cacheName of ['models', '.paddlex']) {
          const sourceCache = path.join(backupDir, cacheName);
          const targetCache = path.join(finalDir, cacheName);
          if ((await pathExists(sourceCache)) && !(await pathExists(targetCache))) {
            await fs.cp(sourceCache, targetCache, { recursive: true, force: false }).catch(() => {});
          }
        }
      }
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    } catch (error) {
      if (await pathExists(backupDir)) await fs.rename(backupDir, finalDir).catch(() => {});
      throw error;
    }

    if (capability.engine === 'umi') {
      await configureUmiBackgroundSettings(finalDir);
      this.state.activePackageId = capability.id;
      await this.persistState();
      progress?.({ stage: 'ocr_package_done', message: `${capability.name} 已安装并启用` });
    } else {
      progress?.({ stage: 'ocr_package_done', message: `${capability.name} 已安装` });
    }
  }

  async installPythonCapability(capability, stagingDir, progress) {
    const packages = Array.isArray(capability.pythonPackages) ? capability.pythonPackages : [];
    if (!packages.length) throw new Error('该 OCR 能力包缺少 Python 依赖配置?');

    const runnerSource = path.join(__dirname, PYTHON_RUNNER_FILE);
    const runnerTarget = path.join(stagingDir, PYTHON_RUNNER_FILE);
    if (!(await pathExists(runnerSource))) {
      throw new Error('OCR Python 运行器缺失，请重新安装软件?');
    }
    await fs.copyFile(runnerSource, runnerTarget);
    await fs.mkdir(path.join(stagingDir, 'models'), { recursive: true });

    const uv = await this.ensureUvCommand(progress);
    const venvDir = path.join(stagingDir, '.venv');
    const pythonPath = windowsVenvPython(venvDir);
    const env = buildPythonPackageEnv(stagingDir, this.downloadDir);
    await fs.mkdir(env.UV_CACHE_DIR, { recursive: true });
    await fs.mkdir(env.PIP_CACHE_DIR, { recursive: true });

    progress?.({
      stage: 'ocr_package_runtime',
      message: `准备 ${capability.name} 的本地运行环境`
    });
    try {
      await runProcess(uv, [
        'venv',
        '--python',
        capability.pythonVersion || DEFAULT_PYTHON_VERSION,
        venvDir
      ], {
        cwd: stagingDir,
        env,
        timeoutMs: 10 * 60 * 1000
      });
    } catch (error) {
      throw new Error(`创建本地 Python 运行环境失败：${error.message}?请确认网络可用，或安装 uv 后重试?`);
    }

    progress?.({
      stage: 'ocr_package_download',
      message: `下载 ${capability.name} 依赖和模型基础包`
    });
    try {
      await runProcess(uv, [
        'pip',
        'install',
        '--python',
        pythonPath,
        ...(Array.isArray(capability.pipArgs) ? capability.pipArgs : []),
        ...packages
      ], {
        cwd: stagingDir,
        env,
        timeoutMs: 90 * 60 * 1000
      });
    } catch (error) {
      throw new Error(`安装 ${capability.name} 依赖失败：${error.message}`);
    }

    if (!(await pathExists(pythonPath))) {
      throw new Error('本地 Python 运行环境创建失败?');
    }
    await fs.writeFile(path.join(stagingDir, 'runtime.json'), `${JSON.stringify({
      engine: capability.pythonEngine,
      runtimeLabel: capability.runtimeLabel || '',
      pythonVersion: capability.pythonVersion || DEFAULT_PYTHON_VERSION,
      installedAt: new Date().toISOString()
    }, null, 2)}\n`, 'utf8');
    progress?.({ stage: 'ocr_package_verify', message: '运行环境和依赖安装完成' });
  }

  async installArchiveCapability(capability, stagingDir, progress) {
    if (!capability.downloadUrl) throw new Error('该 OCR 能力包暂未配置下载地址?');
    const archivePath = path.join(this.downloadDir, `${capability.id}.package`);
    const existingArchive = await pathExists(archivePath);
    if (existingArchive) {
      try {
        await validateDownloadedFile(archivePath, capability);
        progress?.({ stage: 'ocr_package_download', message: '已找到完整下载文件，跳过下载' });
      } catch {
        await fs.rm(archivePath, { force: true }).catch(() => {});
        await downloadToFile(capability.downloadUrl, archivePath, progress);
      }
    } else {
      await downloadToFile(capability.downloadUrl, archivePath, progress);
    }

    try {
      await validateDownloadedFile(archivePath, capability);
    } catch (error) {
      await fs.rm(archivePath, { force: true }).catch(() => {});
      throw error;
    }
    await this.extractArchiveCapability(capability, archivePath, stagingDir, progress);
  }

  async extractArchiveCapability(capability, archivePath, stagingDir, progress) {
    await validateDownloadedFile(archivePath, capability);
    progress?.({ stage: 'ocr_package_verify', message: '能力包校验通过' });

    const sevenZipPath = getSevenZipPath();
    if (!(await pathExists(sevenZipPath))) {
      throw new Error(`能力包解压工具缺失：${sevenZipPath}?请使用最新免安装版或重新安装软件?`);
    }
    await runProcess(sevenZipPath, ['x', '-y', archivePath, `-o${stagingDir}`]);
    const executablePath = await findFile(stagingDir, capability.executable || 'Umi-OCR.exe');
    if (!executablePath) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw new Error('能力包缺少 OCR 主程序?');
    }
  }

  async installFileSetCapability(capability, stagingDir, progress) {
    const resources = Array.isArray(capability.resources) ? capability.resources : [];
    if (!resources.length) throw new Error('该 OCR 能力包暂未配置下载文件?');
    const cacheDir = path.join(this.downloadDir, capability.id);
    await fs.mkdir(cacheDir, { recursive: true });

    for (let index = 0; index < resources.length; index += 1) {
      const resource = resources[index];
      const relativePath = safeRelativePath(resource.path || resource.fileName || `file-${index + 1}`);
      const cachePath = path.join(cacheDir, relativePath);
      const targetPath = path.join(stagingDir, relativePath);
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      await fs.mkdir(path.dirname(targetPath), { recursive: true });

      progress?.({
        stage: 'ocr_package_download',
        message: `下载 ${capability.name}：${index + 1}/${resources.length}`
      });
      if (await pathExists(cachePath)) {
        try {
          await validateDownloadedFile(cachePath, resource);
        } catch {
          await fs.rm(cachePath, { force: true }).catch(() => {});
        }
      }
      if (!(await pathExists(cachePath))) {
        await downloadToFile(resource.url, cachePath, progress);
      }
      await validateDownloadedFile(cachePath, resource);
      await fs.copyFile(cachePath, targetPath);
    }

    const requiredFiles = Array.isArray(capability.requiredFiles) ? capability.requiredFiles : [];
    if (requiredFiles.length && !(await hasRequiredFiles(stagingDir, requiredFiles))) {
      throw new Error('能力包缺少必要模型文件?');
    }
    progress?.({ stage: 'ocr_package_verify', message: '模型文件校验通过' });
  }

  async matchLocalArchiveCapability(filePath) {
    const fileName = path.basename(filePath || '').toLowerCase();
    if (fileName.endsWith(OFFLINE_PACKAGE_EXTENSION)) return null;
    const digest = await hashFile(filePath).catch(() => '');
    const visibleCapabilities = CAPABILITIES.filter(isVisibleCapability);
    if (digest) {
      const byHash = visibleCapabilities.find((capability) => (
        capability.sha256 && String(capability.sha256).toLowerCase() === digest.toLowerCase()
      ));
      if (byHash) return byHash;
    }
    return visibleCapabilities.find((capability) => {
      const id = capability.id.toLowerCase();
      return fileName === `${id}.package` || fileName.startsWith(`${id}.`);
    }) || null;
  }

  async installFromLocalArchive(capability, archivePath, progress) {
    if (this.installing.has(capability.id)) {
      throw new Error('该 OCR 能力正在下载安装，请等待当前任务完成?');
    }
    const stagingDir = path.join(this.rootDir, `.installing-${capability.id}-${Date.now()}`);
    this.installing.add(capability.id);
    try {
      await fs.mkdir(this.downloadDir, { recursive: true });
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(stagingDir, { recursive: true });
      progress?.({ stage: 'ocr_package_start', message: `导入离线能力包：${capability.name}` });
      await this.extractArchiveCapability(capability, archivePath, stagingDir, progress);
      const cachePath = path.join(this.downloadDir, `${capability.id}.package`);
      if (!isSamePath(cachePath, archivePath)) {
        await fs.copyFile(archivePath, cachePath).catch(() => {});
      }
      await this.commitInstall(capability, stagingDir, progress);
      await this.selfTest(capability.id, progress);
      return this.list();
    } catch (error) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      this.installing.delete(capability.id);
    }
  }

  async exportOfflinePackage(packageId, outputPath, progress) {
    const capability = this.getCapability(packageId);
    if (this.installing.has(capability.id)) {
      throw new Error('该 OCR 能力正在下载安装，完成或失败后才能导出?');
    }
    const info = await this.getInstalledInfo(capability.id);
    if (!info.installed || !info.packageDir) {
      throw new Error('请先安装该 OCR 能力，再导出离线能力包?');
    }
    const marker = path.join(info.packageDir, MARKER_FILE);
    if (!(await pathExists(marker))) {
      throw new Error('能力包缺少安全标记，已停止导出?');
    }
    const targetPath = ensureOfflinePackageExtension(outputPath);
    const stagingDir = path.join(this.rootDir, `.offline-export-${capability.id}-${Date.now()}`);
    const payloadDir = path.join(stagingDir, OFFLINE_PAYLOAD_DIR);
    progress?.({ stage: 'ocr_package_export', percent: 1, message: `正在打包 ${capability.name}` });
    try {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(stagingDir, { recursive: true });
      const packageSummary = await linkOrCopyTree(info.packageDir, payloadDir, progress, {
        stage: 'ocr_package_prepare',
        message: `正在准备 ${capability.name} 文件`,
        startPercent: 2,
        endPercent: 18
      });
      await fs.writeFile(
        path.join(stagingDir, OFFLINE_MANIFEST_FILE),
        `${JSON.stringify(offlineManifestFor(capability, info), null, 2)}\n`,
        'utf8'
      );
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) {
        throw new Error(`能力包打包工具缺失：${sevenZipPath}?请使用最新免安装版或重新安装软件?`);
      }
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.rm(targetPath, { force: true }).catch(() => {});
      progress?.({ stage: 'ocr_package_export', percent: 20, message: `正在压缩 ${capability.name}` });
      const stagingArchive = path.join(stagingDir, `${capability.id}${OFFLINE_PACKAGE_EXTENSION}`);
      const mapProgress = progressMapper(progress, 'ocr_package_export', `正在压缩 ${capability.name}`, 20, 98);
      const compressionLevel = packageSummary.bytes > 250 * 1024 * 1024 ? '-mx=1' : '-mx=5';
      await runProcess(sevenZipPath, ['a', '-t7z', compressionLevel, '-mmt=1', '-bsp1', '-bso0', '-bse1', '-y', stagingArchive, OFFLINE_MANIFEST_FILE, OFFLINE_PAYLOAD_DIR], {
        cwd: stagingDir,
        timeoutMs: 90 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      await fs.rename(stagingArchive, targetPath).catch(async () => {
        await fs.copyFile(stagingArchive, targetPath);
        await fs.rm(stagingArchive, { force: true }).catch(() => {});
      });
      progress?.({ stage: 'ocr_package_done', percent: 100, message: `离线能力包已导出：${path.basename(targetPath)}` });
      return { ok: true, path: targetPath, packageId: capability.id };
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importStructuredOfflinePackage(filePath, progress) {
    const stagingDir = path.join(this.rootDir, `.offline-import-${Date.now()}`);
    const extractDir = path.join(stagingDir, 'extract');
    try {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(extractDir, { recursive: true });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) {
        throw new Error(`能力包解压工具缺失：${sevenZipPath}?请使用最新免安装版或重新安装软件?`);
      }
      progress?.({ stage: 'ocr_package_import', percent: 2, message: '正在解压离线能力包' });
      const mapProgress = progressMapper(progress, 'ocr_package_import', '正在解压离线能力包', 2, 70);
      await runProcess(sevenZipPath, ['x', '-y', '-bsp1', '-bso0', '-bse1', filePath, `-o${extractDir}`], {
        timeoutMs: 90 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      progress?.({ stage: 'ocr_package_verify', percent: 74, message: '正在校验离线能力包' });
      const manifestPath = path.join(extractDir, OFFLINE_MANIFEST_FILE);
      if (!(await pathExists(manifestPath))) {
        throw new Error('离线能力包缺少 m.json?');
      }
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      if (manifest.format !== OFFLINE_PACKAGE_FORMAT || Number(manifest.version) !== OFFLINE_PACKAGE_VERSION) {
        throw new Error('离线能力包格式不兼容，请使用当前软件重新导出?');
      }
      const capability = this.getCapability(manifest.packageId);
      if (this.installing.has(capability.id)) {
        throw new Error('该 OCR 能力正在下载安装，请等待当前任务完成?');
      }
      const payloadDir = path.join(extractDir, OFFLINE_PAYLOAD_DIR);
      if (!(await pathExists(payloadDir))) {
        throw new Error('离线能力包缺少 OCR 运行文件?');
      }
      this.installing.add(capability.id);
      try {
        progress?.({ stage: 'ocr_package_verify', percent: 82, message: `校验离线能力包：${capability.name}` });
        await this.commitInstall(capability, payloadDir, progress);
        await this.selfTest(capability.id, progress);
        progress?.({ stage: 'ocr_package_import_done', percent: 100, message: `OCR 离线能力包已导入：${capability.name}` });
      } finally {
        this.installing.delete(capability.id);
      }
      return this.list();
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importOfflinePackage(filePath, progress) {
    const sourcePath = path.resolve(String(filePath || ''));
    if (!(await pathExists(sourcePath))) throw new Error('离线能力包文件不存在?');
    await fs.mkdir(this.rootDir, { recursive: true });
    await fs.mkdir(this.downloadDir, { recursive: true });

    const archiveCapability = await this.matchLocalArchiveCapability(sourcePath);
    if (archiveCapability) {
      return this.installFromLocalArchive(archiveCapability, sourcePath, progress);
    }
    return this.importStructuredOfflinePackage(sourcePath, progress);
  }

  async install(packageId, progress) {
    const capability = this.getCapability(packageId);
    if (this.installing.has(capability.id)) {
      throw new Error('该 OCR 能力正在下载安装，请等待当前任务完成?');
    }
    if (!isPythonCapability(capability) && !capability.downloadUrl && !(Array.isArray(capability.resources) && capability.resources.length)) {
      throw new Error('该 OCR 能力包暂未配置下载地址?');
    }

    const stagingDir = path.join(this.rootDir, `.installing-${capability.id}-${Date.now()}`);
    this.installing.add(capability.id);

    try {
      await fs.mkdir(this.downloadDir, { recursive: true });
      progress?.({ stage: 'ocr_package_start', message: `开始安装：${capability.name}` });
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(stagingDir, { recursive: true });
      if (isPythonCapability(capability)) {
        await this.installPythonCapability(capability, stagingDir, progress);
      } else if (Array.isArray(capability.resources) && capability.resources.length) {
        await this.installFileSetCapability(capability, stagingDir, progress);
      } else {
        await this.installArchiveCapability(capability, stagingDir, progress);
      }
      await this.commitInstall(capability, stagingDir, progress);
      if (isPythonCapability(capability)) {
        await this.selfTest(capability.id, progress);
      }
      return this.list();
    } catch (error) {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      this.installing.delete(capability.id);
    }
  }

  async selfTest(packageId, progress) {
    const capability = this.getCapability(packageId);
    const packageDir = this.getPackageDir(capability.id);
    const startedAt = Date.now();

    if (capability.engine === 'umi') {
      const info = await this.getInstalledInfo(capability.id);
      if (!info.installed || !info.executablePath) throw new Error('Umi OCR 主程序不完整，无法自检?');
      this.state.selfTests[capability.id] = {
        ok: true,
        testedAt: new Date().toISOString(),
        ms: Date.now() - startedAt,
        sample: '本地程序完整'
      };
      await this.persistState();
      return this.state.selfTests[capability.id];
    }

    if (!isPythonCapability(capability)) {
      throw new Error('该 OCR 能力不支持自动自检?');
    }

    const pythonPath = windowsVenvPython(path.join(packageDir, '.venv'));
    const runnerPath = path.join(packageDir, PYTHON_RUNNER_FILE);
    if (!(await pathExists(pythonPath)) || !(await pathExists(runnerPath))) {
      throw new Error('OCR 运行环境不完整，请先重新下载安装?');
    }

    const profile = this.getProfile(capability.id, '');
    progress?.({
      stage: 'ocr_package_self_test',
      message: `正在自检 ${capability.name}`
    });
    try {
      const result = await runProcessCapture(pythonPath, [
        runnerPath,
        '--self-test',
        '--engine',
        capability.pythonEngine,
        '--package-dir',
        packageDir,
        '--profile-json',
        JSON.stringify(profile || {})
      ], {
        cwd: packageDir,
        env: buildPythonPackageEnv(packageDir, this.downloadDir),
        timeoutMs: capability.pythonEngine === 'paddle-vl'
          ? 45 * 60 * 1000
          : 20 * 60 * 1000
      });
      const payload = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() || '{}');
      if (!payload.ok) throw new Error(payload.error || '自检未通过');
      this.state.selfTests[capability.id] = {
        ok: true,
        testedAt: new Date().toISOString(),
        ms: Date.now() - startedAt,
        chars: payload.chars || 0,
        blocks: payload.blocks || 0,
        sample: payload.sample || ''
      };
      this.state.activePackageId = capability.id;
      await this.persistState();
      progress?.({ stage: 'ocr_package_self_test_done', message: `${capability.name} 自检通过` });
      return this.state.selfTests[capability.id];
    } catch (error) {
      this.state.selfTests[capability.id] = {
        ok: false,
        testedAt: new Date().toISOString(),
        ms: Date.now() - startedAt,
        error: error.message
      };
      await this.persistState();
      progress?.({ stage: 'ocr_package_self_test_failed', message: `${capability.name} 自检失败` });
      throw error;
    }
  }

  async remove(packageId) {
    const capability = this.getCapability(packageId);
    if (this.installing.has(capability.id)) {
      throw new Error('该 OCR 能力正在下载安装，完成或失败后才能删除?');
    }
    const packageDir = this.getPackageDir(capability.id);
    if (!isInsideDirectory(this.rootDir, packageDir)) throw new Error('能力包路径不安全?');
    if (await pathExists(packageDir)) {
      const marker = path.join(packageDir, MARKER_FILE);
      if (!(await pathExists(marker))) throw new Error('缺少能力包标记，已停止删除?');
      await fs.rm(packageDir, { recursive: true, force: true });
    }
    if (this.state.activePackageId === capability.id) {
      this.state.activePackageId = '';
    }
    delete this.state.selfTests[capability.id];
    await this.persistState();
    const archivePath = path.join(this.downloadDir, `${capability.id}.package`);
    const cacheDir = path.join(this.downloadDir, capability.id);
    if (isInsideDirectory(this.downloadDir, archivePath)) {
      await fs.rm(archivePath, { force: true }).catch(() => {});
    }
    if (isInsideDirectory(this.downloadDir, cacheDir)) {
      await fs.rm(cacheDir, { recursive: true, force: true }).catch(() => {});
    }
    if (isPythonCapability(capability)) {
      await this.clearManagedRuntimesIfUnused();
    }
    return this.list();
  }

  async getEnginePath(packageId = '') {
    const targetPackageId = packageId ? safePackageId(packageId) : this.state.activePackageId;
    if (!targetPackageId) {
      throw new Error('请先在“能力包”中安装并启用 OCR 能力?');
    }
    const info = await this.getInstalledInfo(targetPackageId);
    if (!info.installed) {
      throw new Error('当前 OCR 能力包不完整，请重新安装?');
    }
    if (!info.canActivate || !info.executablePath) {
      throw new Error('当前 OCR 能力不是可直接启用的本地识别引擎，请重新选择 OCR 能力?');
    }
    await configureUmiBackgroundSettings(info.packageDir);
    return info.executablePath;
  }

  async getEngineDescriptor(packageId = '') {
    const targetPackageId = packageId ? safePackageId(packageId) : this.state.activePackageId;
    if (!targetPackageId) {
      throw new Error('请先下载并选择 OCR 识别能力?');
    }
    const info = await this.getInstalledInfo(targetPackageId);
    if (!info.installed) {
      throw new Error('当前 OCR 能力包不完整，请重新安装?');
    }
    if (!info.canActivate) {
      const error = info.selfTest?.error ? `：${info.selfTest.error}` : '';
      throw new Error(`当前 OCR 能力尚未通过自检${error}`);
    }
    if (info.engine === 'umi') {
      await configureUmiBackgroundSettings(info.packageDir);
      return {
        type: 'umi',
        packageId: info.id,
        packageName: info.name,
        executablePath: info.executablePath,
        packageDir: info.packageDir
      };
    }
    if (isPythonCapability(info)) {
      return {
        type: 'python',
        packageId: info.id,
        packageName: info.name,
        pythonEngine: info.pythonEngine,
        pythonPath: info.pythonPath,
        runnerPath: info.runnerPath,
        packageDir: info.packageDir
      };
    }
    throw new Error('未知 OCR 识别能力类型?');
  }

  async getActiveEnginePath() {
    return this.getEnginePath('');
  }

  async clearDownloadCache() {
    if (this.installing.size) {
      throw new Error('OCR 能力正在下载安装，暂不能清理下载缓存?');
    }
    const marker = path.join(this.downloadDir, MARKER_FILE);
    if (!(await pathExists(marker))) {
      throw new Error('下载缓存目录缺少安全标记，已停止清理?');
    }
    await fs.rm(this.downloadDir, { recursive: true, force: true });
    await fs.mkdir(this.downloadDir, { recursive: true });
    await fs.writeFile(path.join(this.downloadDir, MARKER_FILE), 'Scrutario OCR cache\n', 'utf8');
    return { ok: true };
  }

  async cleanupTemporaryDirs() {
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
      await fs.rm(path.join(this.rootDir, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

module.exports = {
  OcrPackageManager,
  configureUmiBackgroundSettings,
  getSevenZipPath,
  hashFile,
  resolveAsarUnpackedPath
};
