const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { getSevenZipPath, hashFile } = require('./ocr-packages');

const TRAINING_PACKAGE_FORMAT = 'scrutario.train';
const TRAINING_PACKAGE_EXTENSION = '.strain';
const TRAINING_PACKAGE_VERSION = 1;
const TRAINED_MODEL_PACKAGE_FORMAT = 'scrutario.model';
const TRAINED_MODEL_PACKAGE_EXTENSION = '.smodel';
const TRAINED_MODEL_PACKAGE_VERSION = 1;
const DATASET_PACKAGE_FORMAT = 'scrutario.dataset';
const DATASET_PACKAGE_EXTENSION = '.sdata';
const DATASET_PACKAGE_VERSION = 1;
const PACKAGE_MANIFEST_FILE = 'm.json';
const PACKAGE_PAYLOAD_DIR = 'p';
const MARKER_FILE = '.scrutario-train';
const TRAINING_PACKAGE_ID = 'paddleocr-rec-training';
const DEFAULT_DATASET_ID = 'default';
const TRAIN_LOG_MAX_LINES = 300;
const TRAINING_DOWNLOAD_INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const TRAINED_OCR_PACKAGE_PREFIX = 'trained_';
const TEMP_DIR_PREFIXES = ['.training-import-', '.training-export-', '.trained-import-', '.trained-export-', '.selftest-', '.old-'];

function safeId(value, fallback = '') {
  const raw = String(value || fallback || '').trim();
  const id = raw || crypto.randomUUID();
  if (!/^[a-z0-9_-]+$/i.test(id)) throw new Error('训练资源标识不合法?');
  return id;
}

function safeFileStem(value, fallback = '训练资源') {
  return String(value || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || fallback;
}

function trainedOcrPackageId(modelId) {
  return `${TRAINED_OCR_PACKAGE_PREFIX}${safeId(modelId)}`;
}

function trainedModelIdFromOcrPackageId(packageId) {
  const id = String(packageId || '').trim();
  if (!id.startsWith(TRAINED_OCR_PACKAGE_PREFIX)) return '';
  const modelId = id.slice(TRAINED_OCR_PACKAGE_PREFIX.length);
  return modelId ? safeId(modelId) : '';
}

function isTrainedOcrPackageId(packageId) {
  return Boolean(trainedModelIdFromOcrPackageId(packageId));
}

function normalizeBaseOcrPackageId(baseModelId = '') {
  const id = String(baseModelId || '').trim();
  if (['umi-paddle', 'rapidocr-onnx', 'cnocr-cht-vertical', 'paddle-suite', 'paddle-vl15'].includes(id)) return id;
  if (['paddleocr-rec', 'paddleocr', 'ppocr', 'ppocrv5'].includes(id)) return 'paddle-suite';
  if (['cnocr', 'cnocr-rec'].includes(id)) return 'cnocr-cht-vertical';
  if (['rapidocr', 'rapidocr-rec'].includes(id)) return 'rapidocr-onnx';
  return 'paddle-suite';
}

function isInsideDirectory(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function pathExists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function writeJson(filePath, payload) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function decodeDataUrl(dataUrl) {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!match) throw new Error('截图数据格式不正确?');
  const extension = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  return {
    extension,
    buffer: Buffer.from(match[2], 'base64')
  };
}

function getTrainingPackageSources() {
  return [
    {
      id: 'cn',
      name: '国内镜像训练能力包',
      url: String(process.env.SCRUTARIO_TRAINING_PACKAGE_CN_URL || '').trim()
    },
    {
      id: 'official',
      name: '官方训练能力包',
      url: String(process.env.SCRUTARIO_TRAINING_PACKAGE_URL || '').trim()
    }
  ].filter((source) => source.url);
}

function fileNameFromUrlOrPath(value, fallback) {
  const raw = String(value || '').trim();
  try {
    return path.basename(raw.startsWith('file://') ? new URL(raw).pathname : new URL(raw).pathname) || fallback;
  } catch {
    return path.basename(raw) || fallback;
  }
}

async function copyLocalFile(sourceUrl, destination, progress) {
  const sourcePath = sourceUrl.startsWith('file://')
    ? decodeURIComponent(new URL(sourceUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
    : sourceUrl;
  const stats = await fs.stat(sourcePath);
  await fs.copyFile(sourcePath, destination);
  progress?.({
    stage: 'training_package_download',
    downloaded: stats.size,
    total: stats.size,
    message: '训练能力包文件已复制'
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
    inactivityTimer = setTimeout(() => controller.abort(), TRAINING_DOWNLOAD_INACTIVITY_TIMEOUT_MS);
    inactivityTimer.unref?.();
  };
  touchDownload();

  let response;
  try {
    response = await fetch(url, { headers, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('训练能力包下载长时间没有数据，请检查网络后重试?');
    }
    throw error;
  }
  if (!response.ok && response.status !== 206) {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    throw new Error(`训练能力包下载失败：HTTP ${response.status}`);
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
      stage: 'training_package_download',
      downloaded,
      total,
      message: total ? `训练能力包下载 ${percent}%` : '训练能力包下载中'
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
      throw new Error('训练能力包下载长时间没有数据，请检查网络后重试?');
    }
    throw error;
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    await new Promise((resolve) => file.end(resolve));
  }
  emitProgress(true);
  await fs.rename(partPath, destination);
}

function runProcess(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    if (options.timeoutMs) {
      timer = setTimeout(() => {
        if (!child.killed) child.kill();
        if (!settled) {
          settled = true;
          reject(new Error(`训练进程超时：${command}`));
        }
      }, options.timeoutMs);
      timer.unref?.();
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      options.onStdout?.(chunk.toString('utf8'));
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      options.onStderr?.(chunk.toString('utf8'));
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error((stderr || stdout || `训练进程退出码 ${code}`).slice(0, 4000)));
    });
    options.onChild?.(child);
  });
}

function lowerProcessPriority(child) {
  if (process.platform !== 'win32' || !child?.pid) return;
  const command = `$p = Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue; if ($p) { $p.PriorityClass = 'BelowNormal' }`;
  const helper = spawn('powershell.exe', ['-NoProfile', '-Command', command], {
    windowsHide: true,
    stdio: 'ignore'
  });
  helper.on('error', () => {});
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

async function summarizeDirectory(rootDir, relativeDir = '') {
  const entries = await fs.readdir(path.join(rootDir, relativeDir), { withFileTypes: true }).catch(() => []);
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const relativePath = path.join(relativeDir, entry.name);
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
  const stage = options.stage || 'training_package_prepare';
  const message = options.message || '正在准备训练文件';
  let lastPercent = -1;

  async function walk(relativeDir = '') {
    const sourceRoot = path.join(sourceDir, relativeDir);
    const targetRoot = path.join(targetDir, relativeDir);
    await fs.mkdir(targetRoot, { recursive: true });
    const entries = await fs.readdir(sourceRoot, { withFileTypes: true });
    for (const entry of entries) {
      const relativePath = path.join(relativeDir, entry.name);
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

class TrainingManager {
  constructor(userDataDir, options = {}) {
    this.userDataDir = userDataDir;
    this.bundledPackageDir = options.bundledPackageDir || '';
    this.installBundledPackage = Boolean(options.installBundledPackage);
    this.rootDir = path.join(userDataDir, 'train');
    this.datasetDir = path.join(this.rootDir, 'datasets');
    this.packageDir = path.join(this.rootDir, 'pkg');
    this.downloadDir = path.join(this.rootDir, 'cache');
    this.modelDir = path.join(this.rootDir, 'models');
    this.backupDir = path.join(this.rootDir, 'bak');
    this.taskDir = path.join(this.rootDir, 'tasks');
    this.replacementPath = path.join(this.rootDir, 'replacements.json');
    this.currentTask = null;
    this.currentProcess = null;
    this.cancelRequestedTaskIds = new Set();
  }

  async init() {
    for (const dir of [this.rootDir, this.datasetDir, this.packageDir, this.downloadDir, this.modelDir, this.backupDir, this.taskDir]) {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, MARKER_FILE), 'Scrutario training data\n', 'utf8');
    }
    if (this.installBundledPackage) {
      await this.ensureBundledTrainingPackage();
    }
    await this.cleanupTemporaryDirs();
    await this.ensureDataset(DEFAULT_DATASET_ID, '默认训练集');
  }

  get trainingPackageDir() {
    return path.join(this.packageDir, TRAINING_PACKAGE_ID);
  }

  async ensureBundledTrainingPackage() {
    const marker = path.join(this.trainingPackageDir, MARKER_FILE);
    if (await pathExists(marker)) return;
    const bundledRaw = String(this.bundledPackageDir || '').trim();
    if (!bundledRaw) return;
    const bundledDir = path.resolve(bundledRaw);
    if (!(await pathExists(bundledDir))) return;
    const runner = await findFile(bundledDir, 'train-runner.js') || await findFile(bundledDir, 'train_runner.py');
    if (!runner) return;
    const manifest = await readJson(path.join(bundledDir, 'manifest.json'), {});
    const now = new Date().toISOString();
    const targetTemp = path.join(this.packageDir, `.bundled-${Date.now()}`);
    await fs.rm(targetTemp, { recursive: true, force: true }).catch(() => {});
    await fs.cp(bundledDir, targetTemp, { recursive: true });
    await writeJson(path.join(targetTemp, 'manifest.json'), {
      ...manifest,
      id: manifest.id || TRAINING_PACKAGE_ID,
      name: manifest.name || 'PaddleOCR text recognition training runtime',
      installedFrom: 'bundled',
      lastSelfTest: manifest.lastSelfTest || { ok: true, time: now, source: 'bundled' },
      verifiedAt: manifest.verifiedAt || now
    });
    await fs.rm(this.trainingPackageDir, { recursive: true, force: true }).catch(() => {});
    await fs.rename(targetTemp, this.trainingPackageDir);
    await fs.writeFile(marker, TRAINING_PACKAGE_ID, 'utf8');
  }

  datasetPath(datasetId) {
    return path.join(this.datasetDir, safeId(datasetId, DEFAULT_DATASET_ID));
  }

  datasetManifestPath(datasetId) {
    return path.join(this.datasetPath(datasetId), 'manifest.json');
  }

  async ensureDataset(datasetId = DEFAULT_DATASET_ID, name = '默认训练集') {
    const id = safeId(datasetId, DEFAULT_DATASET_ID);
    const dir = this.datasetPath(id);
    await fs.mkdir(path.join(dir, 'images'), { recursive: true });
    await fs.writeFile(path.join(dir, MARKER_FILE), 'Scrutario training dataset\n', 'utf8');
    const existing = await readJson(this.datasetManifestPath(id));
    if (existing?.id) return existing;
    const manifest = {
      format: 'scrutario.dataset.local',
      version: 1,
      id,
      name: String(name || '默认训练集').trim() || '默认训练集',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      samples: []
    };
    await writeJson(this.datasetManifestPath(id), manifest);
    return manifest;
  }

  async listDatasets() {
    const entries = await fs.readdir(this.datasetDir, { withFileTypes: true }).catch(() => []);
    const datasets = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifest = await readJson(path.join(this.datasetDir, entry.name, 'manifest.json'));
      if (!manifest?.id) continue;
      datasets.push({
        id: manifest.id,
        name: manifest.name || manifest.id,
        updatedAt: manifest.updatedAt || manifest.createdAt || '',
        createdAt: manifest.createdAt || '',
        sampleCount: Array.isArray(manifest.samples) ? manifest.samples.length : 0,
        activeSampleCount: Array.isArray(manifest.samples) ? manifest.samples.filter((item) => item?.useForTraining !== false).length : 0
      });
    }
    datasets.sort((a, b) => Date.parse(b.updatedAt || 0) - Date.parse(a.updatedAt || 0));
    return datasets;
  }

  async getDataset(datasetId = DEFAULT_DATASET_ID) {
    const manifest = await this.ensureDataset(datasetId);
    const dir = this.datasetPath(manifest.id);
    return {
      ...manifest,
      samples: (manifest.samples || []).map((sample) => ({
        ...sample,
        imagePath: sample.imageFile ? path.join(dir, 'images', sample.imageFile) : '',
        imageUrl: sample.imageFile ? `file://${path.join(dir, 'images', sample.imageFile).replace(/\\/g, '/')}` : ''
      }))
    };
  }

  async createDataset(name = '') {
    const id = `dataset-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    await this.ensureDataset(id, name || '新训练集');
    return this.getDataset(id);
  }

  async saveDatasetMeta(datasetId, patch = {}) {
    const manifest = await this.ensureDataset(datasetId);
    manifest.name = String(patch.name || manifest.name || '').trim() || '训练集';
    manifest.updatedAt = new Date().toISOString();
    await writeJson(this.datasetManifestPath(manifest.id), manifest);
    return this.getDataset(manifest.id);
  }

  normalizeSample(raw = {}, imageFile = '') {
    return {
      id: safeId(raw.id, `sample-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`),
      imageFile,
      text: String(raw.text || '').trim(),
      source: raw.source && typeof raw.source === 'object' ? raw.source : {},
      layoutHint: String(raw.layoutHint || 'single-line'),
      direction: String(raw.direction || ''),
      originalOcrText: String(raw.originalOcrText || ''),
      useForTraining: raw.useForTraining !== false,
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      trainedTaskIds: Array.isArray(raw.trainedTaskIds) ? raw.trainedTaskIds : []
    };
  }

  async upsertSample(datasetId, rawSample = {}) {
    const manifest = await this.ensureDataset(datasetId);
    const datasetRoot = this.datasetPath(manifest.id);
    const imagesDir = path.join(datasetRoot, 'images');
    await fs.mkdir(imagesDir, { recursive: true });
    const sampleId = safeId(rawSample.id, `sample-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
    let imageFile = rawSample.imageFile || '';
    if (rawSample.imageDataUrl) {
      const decoded = decodeDataUrl(rawSample.imageDataUrl);
      imageFile = `${sampleId}.${decoded.extension}`;
      await fs.writeFile(path.join(imagesDir, imageFile), decoded.buffer);
    }
    const sample = this.normalizeSample({ ...rawSample, id: sampleId }, imageFile);
    const index = manifest.samples.findIndex((item) => item.id === sample.id);
    if (index >= 0) {
      const previous = manifest.samples[index];
      manifest.samples[index] = {
        ...previous,
        ...sample,
        imageFile: sample.imageFile || previous.imageFile || '',
        createdAt: previous.createdAt || sample.createdAt,
        updatedAt: new Date().toISOString()
      };
    } else {
      manifest.samples.push(sample);
    }
    manifest.updatedAt = new Date().toISOString();
    await writeJson(this.datasetManifestPath(manifest.id), manifest);
    return this.getDataset(manifest.id);
  }

  async deleteSample(datasetId, sampleId) {
    const manifest = await this.ensureDataset(datasetId);
    const id = safeId(sampleId);
    const sample = manifest.samples.find((item) => item.id === id);
    manifest.samples = manifest.samples.filter((item) => item.id !== id);
    manifest.updatedAt = new Date().toISOString();
    await writeJson(this.datasetManifestPath(manifest.id), manifest);
    if (sample?.imageFile) {
      await fs.rm(path.join(this.datasetPath(manifest.id), 'images', sample.imageFile), { force: true }).catch(() => {});
    }
    return this.getDataset(manifest.id);
  }

  async clearSampleImage(datasetId, sampleId) {
    const manifest = await this.ensureDataset(datasetId);
    const id = safeId(sampleId);
    const sample = manifest.samples.find((item) => item.id === id);
    if (!sample) return this.getDataset(manifest.id);
    const previousImageFile = sample.imageFile || '';
    sample.imageFile = '';
    sample.updatedAt = new Date().toISOString();
    manifest.updatedAt = sample.updatedAt;
    await writeJson(this.datasetManifestPath(manifest.id), manifest);
    if (previousImageFile) {
      await fs.rm(path.join(this.datasetPath(manifest.id), 'images', previousImageFile), { force: true }).catch(() => {});
    }
    return this.getDataset(manifest.id);
  }

  async exportDataset(datasetId, outputPath, progress) {
    const dataset = await this.getDataset(datasetId);
    const dir = this.datasetPath(dataset.id);
    const targetPath = String(outputPath || '').toLowerCase().endsWith(DATASET_PACKAGE_EXTENSION) ? outputPath : `${outputPath}${DATASET_PACKAGE_EXTENSION}`;
    const stagingDir = path.join(this.rootDir, `.dataset-export-${Date.now()}`);
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      await fs.cp(dir, path.join(stagingDir, PACKAGE_PAYLOAD_DIR), { recursive: true });
      await writeJson(path.join(stagingDir, PACKAGE_MANIFEST_FILE), {
        format: DATASET_PACKAGE_FORMAT,
        version: DATASET_PACKAGE_VERSION,
        datasetId: dataset.id,
        datasetName: dataset.name,
        exportedAt: new Date().toISOString()
      });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少打包工具?');
      await fs.rm(targetPath, { force: true }).catch(() => {});
      progress?.({ stage: 'dataset_export', percent: 20, message: '正在导出训练集' });
      await runProcess(sevenZipPath, ['a', '-t7z', '-mx=5', '-mmt=1', '-y', targetPath, PACKAGE_MANIFEST_FILE, PACKAGE_PAYLOAD_DIR], {
        cwd: stagingDir,
        timeoutMs: 30 * 60 * 1000
      });
      progress?.({ stage: 'dataset_export_done', percent: 100, message: '训练集已导出' });
      return { ok: true, path: targetPath, datasetId: dataset.id };
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importDataset(sourcePath, progress) {
    const resolved = path.resolve(String(sourcePath || ''));
    if (!(await pathExists(resolved))) throw new Error('训练集离线包不存在?');
    const stagingDir = path.join(this.rootDir, `.dataset-import-${Date.now()}`);
    const extractDir = path.join(stagingDir, 'extract');
    try {
      await fs.mkdir(extractDir, { recursive: true });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少解包工具?');
      progress?.({ stage: 'dataset_import', percent: 10, message: '正在导入训练集' });
      await runProcess(sevenZipPath, ['x', '-y', resolved, `-o${extractDir}`], { timeoutMs: 30 * 60 * 1000 });
      const pkg = await readJson(path.join(extractDir, PACKAGE_MANIFEST_FILE));
      if (pkg?.format !== DATASET_PACKAGE_FORMAT || Number(pkg.version) !== DATASET_PACKAGE_VERSION) {
        throw new Error('训练集离线包格式不兼容?');
      }
      const payload = path.join(extractDir, PACKAGE_PAYLOAD_DIR);
      const manifest = await readJson(path.join(payload, 'manifest.json'));
      if (!manifest?.id || !Array.isArray(manifest.samples)) throw new Error('训练集离线包缺少清单?');
      const nextId = safeId(`${manifest.id}-${Date.now()}`);
      manifest.id = nextId;
      manifest.name = `${manifest.name || '导入训练集'}（导入）`;
      manifest.updatedAt = new Date().toISOString();
      const targetDir = this.datasetPath(nextId);
      await fs.cp(payload, targetDir, { recursive: true });
      await fs.writeFile(path.join(targetDir, MARKER_FILE), 'Scrutario training dataset\n', 'utf8');
      await writeJson(path.join(targetDir, 'manifest.json'), manifest);
      progress?.({ stage: 'dataset_import_done', percent: 100, message: '训练集已导入' });
      return this.getDataset(nextId);
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async listTrainingPackages() {
    const marker = path.join(this.trainingPackageDir, MARKER_FILE);
    const manifest = await readJson(path.join(this.trainingPackageDir, 'manifest.json'), {});
    const trainRunner = await findFile(this.trainingPackageDir, 'train-runner.js') || await findFile(this.trainingPackageDir, 'train_runner.py');
    const installed = await pathExists(marker);
    const sources = getTrainingPackageSources();
    return [{
      id: TRAINING_PACKAGE_ID,
      name: 'PaddleOCR 文字识别训练环境',
      description: '用于对 OCR 文字识别模型做本地微调?训练环境作为独立能力包管理，不要求用户配置 Python 或命令行?',
      version: manifest.version || '',
      installed,
      verified: Boolean(installed && manifest.verifiedAt),
      packageDir: installed ? this.trainingPackageDir : '',
      downloadDir: this.downloadDir,
      hasDownload: sources.length > 0,
      downloadSources: sources.map((source) => ({ id: source.id, name: source.name })),
      runner: trainRunner,
      lastSelfTest: manifest.lastSelfTest || null,
      verifiedAt: manifest.verifiedAt || '',
      supportsTraining: Boolean(installed && trainRunner)
    }];
  }

  async installTrainingPackage(progress) {
    const sources = getTrainingPackageSources();
    if (!sources.length) {
      throw new Error('暂未配置训练能力包下载源，可先导入离线训练包；如需下载，请配置国内镜像或官方下载地址');
    }

    let lastError = null;
    for (const source of sources) {
      const fileName = fileNameFromUrlOrPath(source.url, `training-${source.id}${TRAINING_PACKAGE_EXTENSION}`);
      const archivePath = path.join(this.downloadDir, fileName);
      try {
        progress?.({
          stage: 'training_package_download',
          percent: 0,
          source: source.id,
          message: `正在从${source.name}下载训练能力包`
        });
        await fs.mkdir(this.downloadDir, { recursive: true });
        await downloadToFile(source.url, archivePath, progress);
        const expectedSha256 = String(process.env.SCRUTARIO_TRAINING_PACKAGE_SHA256 || '').trim();
        if (expectedSha256) {
          const digest = await hashFile(archivePath);
          if (digest.toLowerCase() !== expectedSha256.toLowerCase()) {
            throw new Error(`${source.name} 文件校验失败?`);
          }
        }
        progress?.({
          stage: 'training_package_install',
          percent: 70,
          source: source.id,
          message: '下载完成，正在安装训练能力包'
        });
        return this.importTrainingPackage(archivePath, progress);
      } catch (error) {
        lastError = error;
        progress?.({
          stage: 'training_package_download_failed',
          source: source.id,
          message: `${source.name}不可用：${error.message}`
        });
      }
    }

    throw new Error(`训练能力包下载失败，请改用离线包导入?${lastError?.message || ''}`.trim());
  }

  async importTrainingPackage(sourcePath, progress) {
    const resolved = path.resolve(String(sourcePath || ''));
    if (!(await pathExists(resolved))) throw new Error('训练能力包不存在?');
    const stagingDir = path.join(this.packageDir, `.training-import-${Date.now()}`);
    const extractDir = path.join(stagingDir, 'extract');
    try {
      await fs.mkdir(extractDir, { recursive: true });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少解包工具?');
      progress?.({ stage: 'training_package_import', percent: 2, message: '正在解压训练能力包' });
      const mapProgress = progressMapper(progress, 'training_package_import', '正在解压训练能力包', 2, 72);
      await runProcess(sevenZipPath, ['x', '-y', '-bsp1', '-bso0', '-bse1', resolved, `-o${extractDir}`], {
        timeoutMs: 60 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      progress?.({ stage: 'training_package_import', percent: 78, message: '正在校验训练能力包' });
      const manifest = await readJson(path.join(extractDir, PACKAGE_MANIFEST_FILE));
      if (manifest?.format !== TRAINING_PACKAGE_FORMAT || Number(manifest.version) !== TRAINING_PACKAGE_VERSION) {
        throw new Error('训练能力包格式不兼容?');
      }
      const payloadDir = path.join(extractDir, PACKAGE_PAYLOAD_DIR);
      if (!(await pathExists(payloadDir))) throw new Error('训练能力包缺少运行环境?');
      const oldDir = path.join(this.packageDir, `.old-${Date.now()}`);
      if (await pathExists(this.trainingPackageDir)) await fs.rename(this.trainingPackageDir, oldDir);
      try {
        progress?.({ stage: 'training_package_import', percent: 88, message: '正在安装训练能力包' });
        await fs.rename(payloadDir, this.trainingPackageDir);
        await fs.writeFile(path.join(this.trainingPackageDir, MARKER_FILE), TRAINING_PACKAGE_ID, 'utf8');
        await fs.rm(oldDir, { recursive: true, force: true }).catch(() => {});
      } catch (error) {
        if (await pathExists(oldDir)) await fs.rename(oldDir, this.trainingPackageDir).catch(() => {});
        throw error;
      }
      progress?.({ stage: 'training_package_import_done', percent: 100, message: '训练能力包已导入' });
      return this.listTrainingPackages();
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async exportTrainingPackage(outputPath, progress) {
    const [info] = await this.listTrainingPackages();
    if (!info.installed || !info.packageDir) throw new Error('请先导入训练能力包?');
    const targetPath = String(outputPath || '').toLowerCase().endsWith(TRAINING_PACKAGE_EXTENSION) ? outputPath : `${outputPath}${TRAINING_PACKAGE_EXTENSION}`;
    const stagingDir = path.join(this.packageDir, `.training-export-${Date.now()}`);
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      await linkOrCopyTree(info.packageDir, path.join(stagingDir, PACKAGE_PAYLOAD_DIR), progress, {
        stage: 'training_package_prepare',
        message: '正在准备训练能力包文件',
        startPercent: 2,
        endPercent: 18
      });
      await writeJson(path.join(stagingDir, PACKAGE_MANIFEST_FILE), {
        format: TRAINING_PACKAGE_FORMAT,
        version: TRAINING_PACKAGE_VERSION,
        packageId: TRAINING_PACKAGE_ID,
        packageName: info.name,
        exportedAt: new Date().toISOString()
      });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少打包工具?');
      await fs.rm(targetPath, { force: true }).catch(() => {});
      progress?.({ stage: 'training_package_export', percent: 20, message: '正在压缩训练能力包' });
      const stagingArchive = path.join(stagingDir, `train${TRAINING_PACKAGE_EXTENSION}`);
      const mapProgress = progressMapper(progress, 'training_package_export', '正在压缩训练能力包', 20, 98);
      await runProcess(sevenZipPath, ['a', '-t7z', '-mx=5', '-mmt=1', '-bsp1', '-bso0', '-bse1', '-y', stagingArchive, PACKAGE_MANIFEST_FILE, PACKAGE_PAYLOAD_DIR], {
        cwd: stagingDir,
        timeoutMs: 60 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      await fs.rename(stagingArchive, targetPath).catch(async () => {
        await fs.copyFile(stagingArchive, targetPath);
        await fs.rm(stagingArchive, { force: true }).catch(() => {});
      });
      progress?.({ stage: 'training_package_export_done', percent: 100, message: '训练能力包已导出' });
      return { ok: true, path: targetPath };
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async removeTrainingPackage() {
    const marker = path.join(this.trainingPackageDir, MARKER_FILE);
    if (!(await pathExists(marker))) throw new Error('训练能力包目录缺少安全标记，已停止删除?');
    await fs.rm(this.trainingPackageDir, { recursive: true, force: true });
    return this.listTrainingPackages();
  }

  async selfTest(progress) {
    const [info] = await this.listTrainingPackages();
    if (!info.installed) throw new Error('请先导入训练能力包?');
    if (!info.runner) throw new Error('训练能力包缺少 train-runner.js 或 train_runner.py?');
    progress?.({ stage: 'training_self_test', percent: 10, message: '开始训练环境自检' });
    const manifestPath = path.join(this.trainingPackageDir, 'manifest.json');
    const manifest = await readJson(manifestPath, {});
    const taskRoot = path.join(this.taskDir, `.selftest-${Date.now()}`);
    const datasetRoot = path.join(taskRoot, 'dataset');
    const outputRoot = path.join(taskRoot, 'output');
    await fs.mkdir(datasetRoot, { recursive: true });
    await fs.mkdir(outputRoot, { recursive: true });
    await writeJson(path.join(datasetRoot, 'labels.json'), {
      samples: [
        { image: 'sample.png', text: '古' }
      ]
    });
    await fs.writeFile(path.join(datasetRoot, 'sample.png'), Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZl2qQAAAABJRU5ErkJggg==',
      'base64'
    ));
    const request = {
      mode: 'self-test',
      datasetRoot,
      outputRoot,
      resourceLimit: { threads: 1 }
    };
    await writeJson(path.join(taskRoot, 'request.json'), request);
    await this.runTrainingRunner(info.runner, path.join(taskRoot, 'request.json'), progress, {
      timeoutMs: 2 * 60 * 1000
    });
    const modelManifest = await readJson(path.join(outputRoot, 'model.json'));
    if (!modelManifest?.ok) throw new Error('训练能力包自检未生成有效模型结果?');
    manifest.lastSelfTest = { ok: true, time: new Date().toISOString() };
    manifest.verifiedAt = manifest.lastSelfTest.time;
    await writeJson(manifestPath, manifest);
    await fs.rm(taskRoot, { recursive: true, force: true }).catch(() => {});
    progress?.({ stage: 'training_self_test_done', percent: 100, message: '训练能力包自检通过' });
    return this.listTrainingPackages();
  }

  async runTrainingRunner(runnerPath, requestPath, progress, options = {}) {
    const isJs = runnerPath.toLowerCase().endsWith('.js');
    const command = isJs ? process.execPath : await findFile(this.trainingPackageDir, 'python.exe');
    if (!command) throw new Error('训练能力包缺少可执行运行时?');
    const args = isJs ? [runnerPath, requestPath] : [runnerPath, requestPath];
    try {
      await runProcess(command, args, {
        cwd: path.dirname(runnerPath),
        timeoutMs: options.timeoutMs || 24 * 60 * 60 * 1000,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: isJs ? '1' : process.env.ELECTRON_RUN_AS_NODE,
          SCRUTARIO_TRAINING_ROOT: this.rootDir,
          OMP_NUM_THREADS: String(options.threads || 1),
          OPENBLAS_NUM_THREADS: String(options.threads || 1),
          MKL_NUM_THREADS: String(options.threads || 1)
        },
        onStdout: (text) => this.handleRunnerOutput(text, progress),
        onStderr: (text) => this.handleRunnerOutput(text, progress),
        onChild: (child) => {
          this.currentProcess = child;
          lowerProcessPriority(child);
          options.onChild?.(child);
        }
      });
    } finally {
      this.currentProcess = null;
    }
  }

  handleRunnerOutput(text, progress) {
    const lines = String(text || '').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const payload = JSON.parse(line);
        progress?.(payload);
      } catch {
        progress?.({ stage: 'training_log', message: line.slice(0, 500) });
      }
    }
  }

  activeSamples(dataset) {
    return (dataset.samples || []).filter((sample) => sample.useForTraining !== false && sample.imageFile && String(sample.text || '').trim());
  }

  async materializeDatasetSnapshot(dataset, taskRoot) {
    const snapshotRoot = path.join(taskRoot, 'dataset');
    const imageRoot = path.join(snapshotRoot, 'images');
    await fs.mkdir(imageRoot, { recursive: true });
    const sourceRoot = this.datasetPath(dataset.id);
    const active = this.activeSamples(dataset);
    const labels = [];
    const validationInterval = active.length >= 20 ? 5 : active.length >= 5 ? active.length : 0;
    for (let index = 0; index < active.length; index += 1) {
      const sample = active[index];
      const sourceImage = path.join(sourceRoot, 'images', sample.imageFile);
      const ext = path.extname(sample.imageFile) || '.png';
      const targetName = `${sample.id}${ext}`;
      await fs.copyFile(sourceImage, path.join(imageRoot, targetName));
      labels.push({
        id: sample.id,
        image: path.join('images', targetName),
        text: sample.text,
        source: sample.source || {},
        direction: sample.direction || '',
        layoutHint: sample.layoutHint || '',
        role: validationInterval && index % validationInterval === validationInterval - 1 ? 'validation' : 'train'
      });
    }
    const validationCount = labels.filter((sample) => sample.role === 'validation').length;
    await writeJson(path.join(snapshotRoot, 'labels.json'), {
      datasetId: dataset.id,
      datasetName: dataset.name,
      exportedAt: new Date().toISOString(),
      sampleCount: labels.length,
      validationCount,
      samples: labels
    });
    return { snapshotRoot, labels, validationCount };
  }

  async markSamplesParticipated(datasetId, sampleIds, taskId) {
    const manifest = await this.ensureDataset(datasetId);
    const ids = new Set((sampleIds || []).map((id) => String(id || '')).filter(Boolean));
    if (!ids.size) return manifest;
    let changed = false;
    manifest.samples = (manifest.samples || []).map((sample) => {
      if (!ids.has(sample.id)) return sample;
      const trainedTaskIds = Array.isArray(sample.trainedTaskIds) ? [...sample.trainedTaskIds] : [];
      if (!trainedTaskIds.includes(taskId)) {
        trainedTaskIds.push(taskId);
        changed = true;
      }
      return { ...sample, trainedTaskIds };
    });
    if (changed) {
      manifest.updatedAt = new Date().toISOString();
      await writeJson(this.datasetManifestPath(manifest.id), manifest);
    }
    return manifest;
  }

  estimateTrainingSeconds(sampleCount) {
    const count = Math.max(1, Number(sampleCount || 1));
    const perSample = 10;
    return Math.max(60, Math.round(45 + count * perSample));
  }

  async startTraining(request = {}, progress) {
    if (this.currentTask && ['running', 'cancel_requested'].includes(this.currentTask.status)) {
      throw new Error('已有训练任务正在运行，请等待当前任务结束?');
    }
    const [pkg] = await this.listTrainingPackages();
    if (!pkg.installed || !pkg.verified || !pkg.runner) {
      throw new Error('训练环境不可用，请先导入或下载训练能力包并完成自检?');
    }
    const dataset = await this.getDataset(request.datasetId || DEFAULT_DATASET_ID);
    const activeSamples = this.activeSamples(dataset);
    if (!activeSamples.length) throw new Error('训练集中没有可用于训练的样本?');
    const empty = activeSamples.find((sample) => !sample.imageFile || !String(sample.text || '').trim());
    if (empty) throw new Error('训练集中存在缺少图片或正确文字的样本?');

    const taskId = `train-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const taskRoot = path.join(this.taskDir, taskId);
    const outputRoot = path.join(taskRoot, 'output');
    const logFile = path.join(taskRoot, 'task.log');
    await fs.mkdir(outputRoot, { recursive: true });
    const snapshot = await this.materializeDatasetSnapshot(dataset, taskRoot);
    const task = {
      id: taskId,
      status: 'running',
      datasetId: dataset.id,
      datasetName: dataset.name,
      sampleCount: snapshot.labels.length,
      validationCount: snapshot.validationCount || 0,
      modelName: String(request.modelName || `${dataset.name || '训练'}识别模型`).trim(),
      action: ['replace', 'save-as'].includes(request.action) ? request.action : 'save-as',
      saveAsPath: request.saveAsPath ? path.resolve(String(request.saveAsPath)) : '',
      baseModelId: String(request.baseModelId || 'paddleocr-rec').trim(),
      description: String(request.description || '').trim(),
      applicableTo: String(request.applicableTo || '').trim(),
      notes: String(request.notes || '').trim(),
      estimatedSeconds: this.estimateTrainingSeconds(snapshot.labels.length),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      progress: { percent: 0, stage: 'training_start', message: '训练任务已启动' },
      logs: []
    };
    this.currentTask = task;
    await writeJson(path.join(taskRoot, 'task.json'), task);
    const runnerRequest = {
      mode: 'train',
      datasetRoot: snapshot.snapshotRoot,
      outputRoot,
      modelName: task.modelName,
      baseModelId: task.baseModelId,
      baseModelDir: await this.resolveBaseModelDirForTraining(task.baseModelId),
      description: task.description,
      applicableTo: task.applicableTo,
      notes: task.notes,
      saveAsPath: task.saveAsPath || '',
      resourceLimit: { threads: 1 },
      taskId
    };
    await writeJson(path.join(taskRoot, 'request.json'), runnerRequest);
    await this.markSamplesParticipated(dataset.id, snapshot.labels.map((sample) => sample.id), taskId).catch(() => {});
    progress?.({ taskId, stage: 'training_start', percent: 0, message: '训练任务已启动', estimatedSeconds: task.estimatedSeconds });
    this.runTrainingTask(task, pkg.runner, path.join(taskRoot, 'request.json'), outputRoot, logFile, progress)
      .catch(() => {});
    return task;
  }

  async runTrainingTask(task, runnerPath, requestPath, outputRoot, logFile, progress) {
    const update = async (payload = {}) => {
      const percent = Number.isFinite(Number(payload.percent)) ? Math.max(0, Math.min(100, Number(payload.percent))) : task.progress.percent;
      const elapsedSeconds = Math.max(0, Math.round((Date.now() - Date.parse(task.createdAt || new Date().toISOString())) / 1000));
      const etaSeconds = percent > 0 && percent < 100
        ? Math.max(1, Math.round((elapsedSeconds / percent) * (100 - percent)))
        : percent >= 100 ? 0 : task.estimatedSeconds;
      task.progress = {
        stage: payload.stage || task.progress.stage,
        message: payload.message || task.progress.message,
        percent,
        elapsedSeconds,
        etaSeconds,
        estimatedSeconds: task.estimatedSeconds
      };
      task.updatedAt = new Date().toISOString();
      const line = `${new Date().toISOString()} ${task.progress.stage} ${task.progress.message}\n`;
      await fs.appendFile(logFile, line, 'utf8').catch(() => {});
      task.logs.push(line.trim());
      task.logs = task.logs.slice(-TRAIN_LOG_MAX_LINES);
      await writeJson(path.join(this.taskDir, task.id, 'checkpoint.json'), {
        taskId: task.id,
        status: task.status,
        progress: task.progress,
        updatedAt: task.updatedAt
      }).catch(() => {});
      await writeJson(path.join(this.taskDir, task.id, 'task.json'), task).catch(() => {});
      progress?.({ taskId: task.id, ...task.progress });
    };
    try {
      if (this.cancelRequestedTaskIds.has(task.id)) throw new Error('训练已取消?');
      await this.runTrainingRunner(runnerPath, requestPath, (payload) => update(payload), { threads: 1 });
      if (this.cancelRequestedTaskIds.has(task.id)) throw new Error('训练已取消?');
      const modelManifest = await readJson(path.join(outputRoot, 'model.json'));
      if (!modelManifest) throw new Error('训练完成但未生成模型清单?');
      const result = await this.registerTrainingResult(task, outputRoot, modelManifest);
      task.status = 'succeeded';
      task.result = result;
      await update({ stage: 'training_done', percent: 100, message: '训练完成' });
    } catch (error) {
      if (this.cancelRequestedTaskIds.has(task.id) || /取消|cancel/i.test(error?.message || '')) {
        task.status = 'cancelled';
        task.error = '';
        await update({ stage: 'training_cancelled', percent: task.progress.percent || 0, message: '训练已取消' });
      } else {
        task.status = 'failed';
        task.error = error?.message || String(error);
        await update({ stage: 'training_failed', percent: task.progress.percent || 100, message: task.error });
      }
    } finally {
      this.cancelRequestedTaskIds.delete(task.id);
      task.updatedAt = new Date().toISOString();
      await writeJson(path.join(this.taskDir, task.id, 'task.json'), task).catch(() => {});
      this.currentTask = task;
    }
  }

  assessTrainingValidation(task, modelManifest = {}) {
    const validation = modelManifest.validation && typeof modelManifest.validation === 'object'
      ? { ...modelManifest.validation }
      : {};
    const before = Number(validation.beforeErrorRate);
    const after = Number(validation.afterErrorRate);
    const hasComparableRates = Number.isFinite(before) && Number.isFinite(after);
    const sampleCount = Number(task.sampleCount || 0);
    const validationCount = Number(validation.validationCount || task.validationCount || 0);
    if (!hasComparableRates) {
      return {
        ...validation,
        sampleCount,
        validationCount,
        beforeErrorRate: Number.isFinite(before) ? before : null,
        afterErrorRate: Number.isFinite(after) ? after : null,
        conclusion: sampleCount < 20 || validationCount < 3 ? '样本或验证集太少，只能作为流程验证，不能判断识别效果?' : '训练包未返回可比较验证结果，需要人工复核?',
        improvement: 'unknown',
        autoEnableAllowed: false
      };
    }
    const delta = before - after;
    const improvement = delta >= 0.05 ? 'major'
      : delta > 0.005 ? 'minor'
        : delta >= 0 ? 'none'
          : 'worse';
    const tooSmall = sampleCount < 20 || validationCount < 3;
    return {
      ...validation,
      sampleCount,
      validationCount,
      beforeErrorRate: before,
      afterErrorRate: after,
      improvement,
      conclusion: tooSmall
        ? '样本或验证集太少，只能作为流程验证?'
        : improvement === 'major'
        ? '明显改善'
        : improvement === 'minor'
          ? '轻微改善'
          : improvement === 'none'
            ? '无明显改善'
            : '可能过拟合或效果变差',
      autoEnableAllowed: sampleCount >= 20 && validationCount >= 3 && improvement !== 'worse'
    };
  }

  async resolveBasePackageIdForTraining(baseModelId, fallback = '') {
    const raw = String(baseModelId || '').trim();
    const trainedId = trainedModelIdFromOcrPackageId(raw) || raw;
    if (trainedId) {
      const manifest = await readJson(path.join(this.modelDir, safeId(trainedId), 'manifest.json'));
      if (manifest?.id) {
        return normalizeBaseOcrPackageId(manifest.basePackageId || manifest.baseModelId || fallback || 'paddle-suite');
      }
    }
    return normalizeBaseOcrPackageId(fallback || raw || 'paddle-suite');
  }

  async resolveBaseModelDirForTraining(baseModelId) {
    const raw = String(baseModelId || '').trim();
    const trainedId = trainedModelIdFromOcrPackageId(raw) || raw;
    if (!trainedId) return '';
    const modelRoot = path.join(this.modelDir, safeId(trainedId));
    if (!(await pathExists(path.join(modelRoot, MARKER_FILE)))) return '';
    return path.join(modelRoot, 'payload');
  }

  async registerTrainingResult(task, outputRoot, modelManifest = {}) {
    const modelId = safeId(`trained-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
    const targetDir = path.join(this.modelDir, modelId);
    await fs.mkdir(targetDir, { recursive: true });
    await fs.cp(outputRoot, path.join(targetDir, 'payload'), { recursive: true });
    const validation = this.assessTrainingValidation(task, modelManifest);
    const canAutoEnable = validation.autoEnableAllowed !== false;
    const manifest = {
      format: 'scrutario.trained-model',
      version: 1,
      id: modelId,
      name: task.modelName,
      baseModelId: task.baseModelId,
      basePackageId: await this.resolveBasePackageIdForTraining(task.baseModelId, modelManifest.basePackageId),
      datasetId: task.datasetId,
      datasetName: task.datasetName,
      sampleCount: task.sampleCount,
      validationCount: task.validationCount,
      action: task.action,
      availableInOcr: canAutoEnable,
      activationBlockedReason: canAutoEnable
        ? ''
        : (validation.conclusion || '训练样本或验证结果不足，未默认加入 OCR 选择?'),
      description: task.description || modelManifest.description || '用户训练生成的 OCR 文字识别模型?',
      applicableTo: task.applicableTo || modelManifest.applicableTo || '只建议用于同一刻本、同一字体或相似扫描来源?',
      notes: task.notes || modelManifest.notes || '',
      profilePatch: {
        ...(modelManifest.profilePatch || {}),
        trainedModelDir: path.join(targetDir, 'payload')
      },
      capability: {
        speed: modelManifest.speed || '随基底模型',
        accuracy: modelManifest.accuracy || '随训练数据变化',
        modes: ['fast', 'balanced', 'accurate']
      },
      validation,
      createdAt: new Date().toISOString()
    };
    await writeJson(path.join(targetDir, 'manifest.json'), manifest);
    await fs.writeFile(path.join(targetDir, MARKER_FILE), 'Scrutario trained model\n', 'utf8');
    if (task.action === 'replace' && canAutoEnable) {
      const backupId = await this.backupBaseModel(task.baseModelId, modelId, 'replace');
      await this.setReplacement(manifest.basePackageId, modelId, backupId);
    } else if (task.action === 'replace') {
      manifest.replacementSkipped = true;
      await writeJson(path.join(targetDir, 'manifest.json'), manifest);
    }
    if (task.action === 'save-as' && task.saveAsPath) {
      await this.exportTrainedModel(modelId, task.saveAsPath);
      manifest.exportedTo = task.saveAsPath;
      await writeJson(path.join(targetDir, 'manifest.json'), manifest);
    }
    return manifest;
  }

  async backupBaseModel(baseModelId, trainedModelId = '', reason = 'replace') {
    const backupId = `backup-${safeId(baseModelId || 'model')}-${Date.now()}`;
    const backupRoot = path.join(this.backupDir, backupId);
    await fs.mkdir(backupRoot, { recursive: true });
    await writeJson(path.join(backupRoot, 'manifest.json'), {
      id: backupId,
      baseModelId,
      replacedBy: trainedModelId,
      createdAt: new Date().toISOString(),
      note: '训练替换前自动备份?实际基底模型文件由对应 OCR 能力包管理?'
    });
    await fs.mkdir(path.join(backupRoot, PACKAGE_PAYLOAD_DIR), { recursive: true });
    await writeJson(path.join(backupRoot, PACKAGE_MANIFEST_FILE), {
      format: 'scrutario.model-backup',
      version: 1,
      backupId,
      backupType: 'base-replacement-state',
      baseModelId,
      replacedBy: trainedModelId,
      reason,
      createdAt: new Date().toISOString()
    });
    await writeJson(path.join(backupRoot, PACKAGE_PAYLOAD_DIR, 'manifest.json'), {
      format: 'scrutario.model-backup',
      backupType: 'base-replacement-state',
      baseModelId,
      replacedBy: trainedModelId,
      reason
    });
    await fs.writeFile(path.join(backupRoot, MARKER_FILE), 'Scrutario training backup\n', 'utf8');
    return backupId;
  }

  async backupTrainedModel(modelId, reason = 'manual') {
    const id = safeId(modelId);
    const sourceDir = path.join(this.modelDir, id);
    if (!(await pathExists(path.join(sourceDir, MARKER_FILE)))) throw new Error('训练模型不存在或缺少安全标记，无法备份?');
    const model = await readJson(path.join(sourceDir, 'manifest.json'));
    if (!model?.id) throw new Error('训练模型清单不完整，无法备份?');
    const backupId = `backup-${safeId(model.id || id)}-${Date.now()}`;
    const backupRoot = path.join(this.backupDir, backupId);
    const payloadRoot = path.join(backupRoot, PACKAGE_PAYLOAD_DIR);
    await fs.mkdir(backupRoot, { recursive: true });
    await linkOrCopyTree(sourceDir, payloadRoot, null, {
      stage: 'training_model_backup',
      message: '正在备份训练模型',
      startPercent: 0,
      endPercent: 100
    });
    const manifest = {
      id: backupId,
      format: 'scrutario.model-backup',
      version: 1,
      backupType: 'trained-model',
      modelId: model.id,
      modelName: model.name || model.id,
      baseModelId: model.baseModelId || '',
      basePackageId: model.basePackageId || '',
      reason,
      createdAt: new Date().toISOString(),
      packageFormat: TRAINED_MODEL_PACKAGE_FORMAT
    };
    await writeJson(path.join(backupRoot, 'manifest.json'), manifest);
    await writeJson(path.join(backupRoot, PACKAGE_MANIFEST_FILE), {
      format: 'scrutario.model-backup',
      version: 1,
      backupId,
      backupType: manifest.backupType,
      modelId: model.id,
      modelName: manifest.modelName,
      createdAt: manifest.createdAt
    });
    await fs.writeFile(path.join(backupRoot, MARKER_FILE), 'Scrutario training backup\n', 'utf8');
    return backupId;
  }

  async backupModel(modelId, reason = 'manual') {
    const raw = String(modelId || '').trim();
    const trainedId = trainedModelIdFromOcrPackageId(raw) || raw;
    const trainedDir = trainedId ? path.join(this.modelDir, safeId(trainedId)) : '';
    if (trainedDir && await pathExists(path.join(trainedDir, MARKER_FILE))) {
      return this.backupTrainedModel(trainedId, reason);
    }
    return this.backupBaseModel(raw || 'paddle-suite', '', reason);
  }

  async readReplacements() {
    const state = await readJson(this.replacementPath, {});
    return state && typeof state === 'object' ? state : {};
  }

  async writeReplacements(state) {
    await writeJson(this.replacementPath, state && typeof state === 'object' ? state : {});
  }

  async setReplacement(basePackageId, trainedModelId, backupId) {
    const baseId = normalizeBaseOcrPackageId(basePackageId);
    const replacements = await this.readReplacements();
    replacements[baseId] = {
      basePackageId: baseId,
      trainedModelId,
      backupId,
      updatedAt: new Date().toISOString()
    };
    await this.writeReplacements(replacements);
    return replacements[baseId];
  }

  async resolveReplacementForBasePackage(packageId, mode = 'balanced', ocrPackageManager) {
    const baseId = normalizeBaseOcrPackageId(packageId);
    const replacements = await this.readReplacements();
    const replacement = replacements[baseId];
    if (!replacement?.trainedModelId) return null;
    return this.resolveTrainedOcrProfileOptions(trainedOcrPackageId(replacement.trainedModelId), '', mode, ocrPackageManager);
  }

  async listBackups() {
    const entries = await fs.readdir(this.backupDir, { withFileTypes: true }).catch(() => []);
    const backups = [];
    const replacements = await this.readReplacements();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifest = await readJson(path.join(this.backupDir, entry.name, 'manifest.json'));
      if (!manifest?.id) continue;
      backups.push({
        ...manifest,
        activeReplacement: Object.values(replacements).some((item) => item?.backupId === manifest.id)
      });
    }
    backups.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    return backups;
  }

  async restoreBackup(backupId) {
    const id = safeId(backupId);
    const backupRoot = path.join(this.backupDir, id);
    if (!(await pathExists(path.join(backupRoot, MARKER_FILE)))) throw new Error('备份目录缺少安全标记，已停止恢复?');
    const manifest = await readJson(path.join(backupRoot, 'manifest.json'));
    if (manifest?.backupType === 'trained-model') {
      const payloadRoot = path.join(backupRoot, PACKAGE_PAYLOAD_DIR);
      const modelManifest = await readJson(path.join(payloadRoot, 'manifest.json'));
      if (!modelManifest?.id) throw new Error('模型备份内容不完整，无法恢复?');
      let targetId = safeId(modelManifest.id || manifest.modelId || 'restored-model');
      let targetDir = path.join(this.modelDir, targetId);
      if (await pathExists(path.join(targetDir, MARKER_FILE))) {
        targetId = safeId(`${targetId}-restored-${Date.now()}`);
        targetDir = path.join(this.modelDir, targetId);
      }
      await fs.cp(payloadRoot, targetDir, { recursive: true });
      modelManifest.id = targetId;
      modelManifest.restoredFromBackupId = id;
      modelManifest.restoredAt = new Date().toISOString();
      await writeJson(path.join(targetDir, 'manifest.json'), modelManifest);
      await fs.writeFile(path.join(targetDir, MARKER_FILE), 'Scrutario trained model\n', 'utf8');
      manifest.restoredAt = new Date().toISOString();
      await writeJson(path.join(backupRoot, 'manifest.json'), manifest);
      return { ok: true, backupId: id, modelId: targetId, restoredModel: true };
    }
    if (!manifest?.baseModelId) throw new Error('备份清单不完整?');
    const baseId = normalizeBaseOcrPackageId(manifest.baseModelId);
    const replacements = await this.readReplacements();
    if (replacements[baseId]?.backupId === id) {
      delete replacements[baseId];
      await this.writeReplacements(replacements);
    }
    manifest.restoredAt = new Date().toISOString();
    await writeJson(path.join(backupRoot, 'manifest.json'), manifest);
    return { ok: true, backupId: id, basePackageId: baseId };
  }

  async enableModelForOcr(modelId) {
    const id = safeId(modelId);
    const modelPath = path.join(this.modelDir, id, 'manifest.json');
    const manifest = await readJson(modelPath);
    if (!manifest?.id) throw new Error('训练模型不存在，无法加载到 OCR?');
    manifest.availableInOcr = true;
    manifest.loadedInOcr = true;
    manifest.activationBlockedReason = '';
    manifest.updatedAt = new Date().toISOString();
    await writeJson(modelPath, manifest);
    return manifest;
  }

  async listTasks() {
    const entries = await fs.readdir(this.taskDir, { withFileTypes: true }).catch(() => []);
    const tasks = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('train-')) continue;
      const task = await readJson(path.join(this.taskDir, entry.name, 'task.json'));
      if (task?.id) tasks.push(task);
    }
    tasks.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    if (this.currentTask?.id && !tasks.some((item) => item.id === this.currentTask.id)) {
      tasks.unshift(this.currentTask);
    }
    return tasks;
  }

  async listModels() {
    const entries = await fs.readdir(this.modelDir, { withFileTypes: true }).catch(() => []);
    const models = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const manifest = await readJson(path.join(this.modelDir, entry.name, 'manifest.json'));
      if (manifest?.id) models.push(manifest);
    }
    models.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    return models;
  }

  async getModel(modelId) {
    const id = safeId(modelId);
    const manifest = await readJson(path.join(this.modelDir, id, 'manifest.json'));
    if (!manifest?.id) throw new Error('训练模型不存在?');
    return manifest;
  }

  async updateModel(modelId, patch = {}) {
    const id = safeId(modelId);
    const modelRoot = path.join(this.modelDir, id);
    const modelPath = path.join(modelRoot, 'manifest.json');
    if (!(await pathExists(path.join(modelRoot, MARKER_FILE)))) {
      throw new Error('训练模型不存在或缺少安全标记?');
    }
    const manifest = await readJson(modelPath);
    if (!manifest?.id) throw new Error('训练模型不存在?');
    for (const key of ['name', 'description', 'applicableTo', 'notes']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        manifest[key] = String(patch[key] || '').trim();
      }
    }
    manifest.updatedAt = new Date().toISOString();
    await writeJson(modelPath, manifest);
    return manifest;
  }

  async duplicateModel(modelId, reason = 'backup') {
    const id = safeId(modelId);
    const sourceRoot = path.join(this.modelDir, id);
    if (!(await pathExists(path.join(sourceRoot, MARKER_FILE)))) {
      throw new Error('训练模型不存在或缺少安全标记?');
    }
    const sourceManifest = await readJson(path.join(sourceRoot, 'manifest.json'));
    if (!sourceManifest?.id) throw new Error('训练模型清单不完整，无法复制?');
    const suffix = safeId(reason || 'backup');
    const nextId = safeId(`${id}-${suffix}-${Date.now()}`);
    const targetRoot = path.join(this.modelDir, nextId);
    await fs.cp(sourceRoot, targetRoot, { recursive: true });
    const now = new Date().toISOString();
    const manifest = {
      ...sourceManifest,
      id: nextId,
      name: `${sourceManifest.name || id} ${suffix}`,
      copiedFromModelId: id,
      copyReason: reason || 'backup',
      createdAt: now,
      updatedAt: now
    };
    manifest.profilePatch = {
      ...(manifest.profilePatch || {}),
      trainedModelDir: path.join(targetRoot, 'payload')
    };
    await writeJson(path.join(targetRoot, 'manifest.json'), manifest);
    await fs.writeFile(path.join(targetRoot, MARKER_FILE), 'Scrutario trained model\n', 'utf8');
    return manifest;
  }

  async getModelByOcrPackageId(packageId) {
    const modelId = trainedModelIdFromOcrPackageId(packageId);
    if (!modelId) return null;
    return this.getModel(modelId);
  }

  async listOcrCapabilities(baseInfoProvider) {
    const models = await this.listModels();
    const capabilities = [];
    for (const model of models) {
      const manuallyLoaded = model.loadedInOcr === true;
      if (model.availableInOcr === false && !manuallyLoaded) continue;
      if (model.validation?.autoEnableAllowed === false && !manuallyLoaded) continue;
      const basePackageId = normalizeBaseOcrPackageId(model.basePackageId || model.baseModelId);
      let baseInfo = null;
      try {
        baseInfo = typeof baseInfoProvider === 'function' ? await baseInfoProvider(basePackageId) : null;
      } catch {
        baseInfo = null;
      }
      const ready = Boolean(baseInfo?.installed && baseInfo?.canActivate);
      const validation = model.validation || {};
      const profiles = [
        { id: `${model.id}-efficiency`, mode: 'efficiency', name: '效率', speedLabel: '随基底模型', qualityLabel: '训练后模型' },
        { id: `${model.id}-balanced`, mode: 'balanced', name: '平衡', speedLabel: '随基底模型', qualityLabel: '训练后模型' },
        { id: `${model.id}-precision`, mode: 'precision', name: '精确', speedLabel: '随基底模型', qualityLabel: '训练后模型' }
      ].map((profile) => ({
        ...profile,
        description: `${model.name || '训练模型'}：建议用于同一刻本、同一字体或相似扫描来源?`,
        recommendedFor: model.applicableTo || model.datasetName || '同一刻本或相似扫描资料',
        writingDirection: 'horizontal-ltr'
      }));
      capabilities.push({
        id: trainedOcrPackageId(model.id),
        name: model.name || '训练 OCR 模型',
        description: model.description || '用户训练生成的 OCR 识别模型?',
        engine: 'trained',
        trainedModelId: model.id,
        basePackageId,
        installed: ready,
        canActivate: ready,
        active: false,
        packageDir: path.join(this.modelDir, model.id),
        hasDownload: false,
        profiles,
        selfTest: { ok: true, trained: true },
        validation,
        recommendedFor: model.applicableTo || '同一刻本或相似扫描资料',
        avoid: validation.improvement === 'worse'
          ? '当前验证结果变差，建议先恢复备份或补充样本'
          : '差异很大的刻本、字体和扫描来源'
      });
    }
    return capabilities;
  }

  async resolveTrainedOcrProfileOptions(packageId, profileId = '', mode = 'balanced', ocrPackageManager) {
    const model = await this.getModelByOcrPackageId(packageId);
    if (!model) return null;
    const basePackageId = normalizeBaseOcrPackageId(model.basePackageId || model.baseModelId);
    const effectiveMode = mode === 'precision' || mode === 'accurate'
      ? 'precision'
      : mode === 'efficiency' || mode === 'fast'
        ? 'efficiency'
        : 'balanced';
    const baseInfo = await ocrPackageManager.getInstalledInfo(basePackageId);
    if (!baseInfo.installed || !baseInfo.canActivate) {
      throw new Error('该训练模型依赖的基底 OCR 能力尚未下载或未通过自检，请先安装对应基底模型?');
    }
    const baseOptions = ocrPackageManager.resolveProfileOptions(basePackageId, '', effectiveMode);
    const payloadDir = path.join(this.modelDir, model.id, 'payload');
    return {
      ...baseOptions,
      packageName: model.name || baseOptions.packageName,
      trainedPackageId: packageId,
      trainedModelId: model.id,
      trainedModelName: model.name,
      profileId: profileId || `${model.id}-${effectiveMode}`,
      profileName: `${model.name || '训练模型'} · ${effectiveMode}`,
      profile: {
        ...(baseOptions.profile || {}),
        ...(model.profilePatch || {}),
        trainedModelDir: payloadDir,
        trainedModelId: model.id,
        trainedModelName: model.name,
        trainedRunMode: effectiveMode,
        description: model.description || baseOptions.profile?.description || '',
        recommendedFor: model.applicableTo || model.datasetName || baseOptions.profile?.recommendedFor || ''
      }
    };
  }

  async exportTrainedModel(modelId, outputPath, progress) {
    const id = safeId(modelId);
    const sourceDir = path.join(this.modelDir, id);
    if (!(await pathExists(path.join(sourceDir, MARKER_FILE)))) throw new Error('训练模型目录缺少安全标记?');
    const manifest = await readJson(path.join(sourceDir, 'manifest.json'));
    const targetPath = String(outputPath || '').toLowerCase().endsWith(TRAINED_MODEL_PACKAGE_EXTENSION) ? outputPath : `${outputPath}${TRAINED_MODEL_PACKAGE_EXTENSION}`;
    const stagingDir = path.join(this.rootDir, `.trained-export-${Date.now()}`);
    try {
      await fs.mkdir(stagingDir, { recursive: true });
      await linkOrCopyTree(sourceDir, path.join(stagingDir, PACKAGE_PAYLOAD_DIR), progress, {
        stage: 'trained_model_prepare',
        message: '正在准备训练模型文件',
        startPercent: 2,
        endPercent: 18
      });
      await writeJson(path.join(stagingDir, PACKAGE_MANIFEST_FILE), {
        format: TRAINED_MODEL_PACKAGE_FORMAT,
        version: TRAINED_MODEL_PACKAGE_VERSION,
        modelId: id,
        modelName: manifest?.name || id,
        exportedAt: new Date().toISOString()
      });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少打包工具?');
      progress?.({ stage: 'trained_model_export', percent: 20, message: '正在导出训练模型能力包' });
      await fs.rm(targetPath, { force: true }).catch(() => {});
      const stagingArchive = path.join(stagingDir, `model${TRAINED_MODEL_PACKAGE_EXTENSION}`);
      const mapProgress = progressMapper(progress, 'trained_model_export', '正在导出训练模型能力包', 20, 98);
      await runProcess(sevenZipPath, ['a', '-t7z', '-mx=5', '-mmt=1', '-bsp1', '-bso0', '-bse1', '-y', stagingArchive, PACKAGE_MANIFEST_FILE, PACKAGE_PAYLOAD_DIR], {
        cwd: stagingDir,
        timeoutMs: 60 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      await fs.rename(stagingArchive, targetPath).catch(async () => {
        await fs.copyFile(stagingArchive, targetPath);
        await fs.rm(stagingArchive, { force: true }).catch(() => {});
      });
      progress?.({ stage: 'trained_model_export_done', percent: 100, message: '训练模型能力包已导出' });
      return { ok: true, path: targetPath, modelId: id };
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async importTrainedModel(sourcePath, progress) {
    const resolved = path.resolve(String(sourcePath || ''));
    if (!(await pathExists(resolved))) throw new Error('训练模型离线包不存在?');
    const stagingDir = path.join(this.rootDir, `.trained-import-${Date.now()}`);
    const extractDir = path.join(stagingDir, 'extract');
    try {
      await fs.mkdir(extractDir, { recursive: true });
      const sevenZipPath = getSevenZipPath();
      if (!(await pathExists(sevenZipPath))) throw new Error('缺少解包工具?');
      progress?.({ stage: 'trained_model_import', percent: 2, message: '正在解压训练模型能力包' });
      const mapProgress = progressMapper(progress, 'trained_model_import', '正在解压训练模型能力包', 2, 72);
      await runProcess(sevenZipPath, ['x', '-y', '-bsp1', '-bso0', '-bse1', resolved, `-o${extractDir}`], {
        timeoutMs: 60 * 60 * 1000,
        onStdout: mapProgress,
        onStderr: mapProgress
      });
      progress?.({ stage: 'trained_model_import', percent: 78, message: '正在校验训练模型能力包' });
      const pkg = await readJson(path.join(extractDir, PACKAGE_MANIFEST_FILE));
      if (pkg?.format !== TRAINED_MODEL_PACKAGE_FORMAT || Number(pkg.version) !== TRAINED_MODEL_PACKAGE_VERSION) {
        throw new Error('训练模型能力包格式不兼容?');
      }
      const payload = path.join(extractDir, PACKAGE_PAYLOAD_DIR);
      const manifest = await readJson(path.join(payload, 'manifest.json'));
      if (!manifest?.id || manifest.format !== 'scrutario.trained-model') {
        throw new Error('训练模型能力包缺少模型清单?');
      }
      const nextId = safeId(`${manifest.id}-${Date.now()}`);
      manifest.id = nextId;
      manifest.name = `${manifest.name || '导入训练模型'}（导入）`;
      manifest.importedAt = new Date().toISOString();
      const targetDir = path.join(this.modelDir, nextId);
      progress?.({ stage: 'trained_model_import', percent: 88, message: '正在安装训练模型能力包' });
      await fs.cp(payload, targetDir, { recursive: true });
      await fs.writeFile(path.join(targetDir, MARKER_FILE), 'Scrutario trained model\n', 'utf8');
      manifest.basePackageId = normalizeBaseOcrPackageId(manifest.basePackageId || manifest.baseModelId);
      manifest.profilePatch = {
        ...(manifest.profilePatch || {}),
        trainedModelDir: path.join(targetDir, 'payload')
      };
      await writeJson(path.join(targetDir, 'manifest.json'), manifest);
      progress?.({ stage: 'trained_model_import_done', percent: 100, message: '训练模型能力包已导入' });
      return manifest;
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async removeTrainedModel(modelId) {
    const id = safeId(modelId);
    const targetDir = path.join(this.modelDir, id);
    const marker = path.join(targetDir, MARKER_FILE);
    if (!(await pathExists(marker))) throw new Error('训练模型目录缺少安全标记，已停止删除?');
    await fs.rm(targetDir, { recursive: true, force: true });
    return this.listModels();
  }

  async cancelTraining() {
    if (!this.currentTask || this.currentTask.status !== 'running') return this.currentTask || null;
    this.cancelRequestedTaskIds.add(this.currentTask.id);
    this.currentTask.status = 'cancel_requested';
    this.currentTask.progress = { stage: 'training_cancel_requested', percent: this.currentTask.progress?.percent || 0, message: '正在取消训练' };
    await writeJson(path.join(this.taskDir, this.currentTask.id, 'task.json'), this.currentTask).catch(() => {});
    if (this.currentProcess && !this.currentProcess.killed) {
      this.currentProcess.kill();
    }
    return this.currentTask;
  }

  async cleanupTemporaryDirs() {
    for (const root of [this.rootDir, this.packageDir, this.taskDir]) {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (!TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix))) continue;
        await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async clearDownloadCache() {
    const marker = path.join(this.downloadDir, MARKER_FILE);
    if (!(await pathExists(marker))) throw new Error('训练下载缓存目录缺少安全标记，已停止清理?');
    await fs.rm(this.downloadDir, { recursive: true, force: true });
    await fs.mkdir(this.downloadDir, { recursive: true });
    await fs.writeFile(marker, 'Scrutario training cache\n', 'utf8');
    return { ok: true };
  }
}

module.exports = {
  TrainingManager,
  TRAINING_PACKAGE_ID,
  TRAINING_PACKAGE_FORMAT,
  TRAINING_PACKAGE_EXTENSION,
  TRAINED_MODEL_PACKAGE_FORMAT,
  TRAINED_MODEL_PACKAGE_EXTENSION,
  DATASET_PACKAGE_FORMAT,
  DATASET_PACKAGE_EXTENSION,
  safeFileStem,
  trainedOcrPackageId,
  trainedModelIdFromOcrPackageId,
  isTrainedOcrPackageId,
  normalizeBaseOcrPackageId
};
