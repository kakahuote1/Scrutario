"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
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
const TRAINING_PACKAGE_ID = 'scrutario-ocr-training';
const DEFAULT_DATASET_ID = 'default';
const TRAIN_LOG_MAX_LINES = 300;
const TRAINING_DOWNLOAD_INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000;
const TRAINED_OCR_PACKAGE_PREFIX = 'trained_';
const TEMP_DIR_PREFIXES = ['.training-import-', '.training-export-', '.trained-import-', '.trained-export-', '.selftest-', '.old-'];
const TRAINING_KIND_CORRECTION = 'correction-layer';
const TRAINING_KIND_KRAKEN_FINETUNE = 'kraken-finetune';
const TRAINING_KIND_TESSERACT_FINETUNE = 'tesseract-finetune';
function safeId(value, fallback = '') {
    const raw = String(value || fallback || '').trim();
    const id = raw || crypto.randomUUID();
    if (!/^[a-z0-9_-]+$/i.test(id))
        throw new Error('训练资源标识不合法?');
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
    if (!id.startsWith(TRAINED_OCR_PACKAGE_PREFIX))
        return '';
    const modelId = id.slice(TRAINED_OCR_PACKAGE_PREFIX.length);
    return modelId ? safeId(modelId) : '';
}
function isTrainedOcrPackageId(packageId) {
    return Boolean(trainedModelIdFromOcrPackageId(packageId));
}
function normalizeBaseOcrPackageId(baseModelId = '') {
    const id = String(baseModelId || '').trim();
    if (['paddle-ppocrv5', 'kraken-htr', 'cnocr-doc', 'tesseract5'].includes(id))
        return id;
    if (['paddleocr', 'ppocr', 'ppocrv5'].includes(id))
        return 'paddle-ppocrv5';
    if (['kraken', 'kraken7', 'kraken-rec', 'kraken-historical'].includes(id))
        return 'kraken-htr';
    if (['cnocr', 'cnocr-rec'].includes(id))
        return 'cnocr-doc';
    if (['tesseract', 'tesseract-ocr', 'tesseract5-rec'].includes(id))
        return 'tesseract5';
    return 'paddle-ppocrv5';
}
function normalizeTrainingKind(value = '') {
    const raw = String(value || '').trim().toLowerCase();
    if (['tesseract-finetune', 'tesseract-fine-tune', 'tesseract', 'tess-finetune'].includes(raw)) {
        return TRAINING_KIND_TESSERACT_FINETUNE;
    }
    if (['kraken-finetune', 'finetune', 'fine-tune', 'micro-tune', 'weight'].includes(raw)) {
        return TRAINING_KIND_KRAKEN_FINETUNE;
    }
    return TRAINING_KIND_CORRECTION;
}
function isKrakenFineTuneKind(kind = '') {
    return normalizeTrainingKind(kind) === TRAINING_KIND_KRAKEN_FINETUNE;
}
function isTesseractFineTuneKind(kind = '') {
    return normalizeTrainingKind(kind) === TRAINING_KIND_TESSERACT_FINETUNE;
}
function isFineTuneKind(kind = '') {
    const normalized = normalizeTrainingKind(kind);
    return normalized === TRAINING_KIND_KRAKEN_FINETUNE || normalized === TRAINING_KIND_TESSERACT_FINETUNE;
}
function sampleIsKrakenFineTuneEligible(sample = {}) {
    if (sample.useForTraining === false)
        return false;
    if (!sample.imageFile || !String(sample.text || '').trim())
        return false;
    const layoutHint = String(sample.layoutHint || '').toLowerCase();
    if (/(multi|mixed|page|paragraph|block|多行|多列|混排|整页|段落)/i.test(layoutHint))
        return false;
    return true;
}
function resolveKrakenTextDirection(labels = []) {
    const joined = labels.map((item) => `${item.direction || ''} ${item.layoutHint || ''}`).join(' ').toLowerCase();
    if (/(vertical|tb|bt|竖|纵|上|下)/i.test(joined)) {
        return /(lr|left|从左|左至右)/i.test(joined) ? 'vertical-lr' : 'vertical-rl';
    }
    return /(rtl|right|从右|右至左)/i.test(joined) ? 'horizontal-rl' : 'horizontal-lr';
}
function isInsideDirectory(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}
async function pathExists(filePath) {
    return fs.access(filePath).then(() => true, () => false);
}
async function copyDirectoryIfExists(sourceDir, targetDir) {
    if (!(await pathExists(sourceDir)))
        return;
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
}
async function moveDirectoryWithCopyFallback(sourceDir, targetDir) {
    await fs.rm(targetDir, { recursive: true, force: true }).catch(() => { });
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    try {
        await fs.rename(sourceDir, targetDir);
    }
    catch (error) {
        if (!['EPERM', 'EXDEV', 'EACCES', 'ENOTEMPTY'].includes(error?.code))
            throw error;
        await fs.cp(sourceDir, targetDir, { recursive: true, force: true });
        await fs.rm(sourceDir, { recursive: true, force: true }).catch(() => { });
    }
}
async function writeJson(filePath, payload) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}
async function readJson(filePath, fallback = null) {
    try {
        return JSON.parse(await fs.readFile(filePath, 'utf8'));
    }
    catch {
        return fallback;
    }
}
function decodeDataUrl(dataUrl) {
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(String(dataUrl || ''));
    if (!match)
        throw new Error('截图数据格式不正确?');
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
    }
    catch {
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
        if (inactivityTimer)
            clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => controller.abort(), TRAINING_DOWNLOAD_INACTIVITY_TIMEOUT_MS);
        inactivityTimer.unref?.();
    };
    touchDownload();
    let response;
    try {
        response = await fetch(url, { headers, signal: controller.signal });
    }
    catch (error) {
        if (controller.signal.aborted) {
            throw new Error('训练能力包下载长时间没有数据，请检查网络后重试?');
        }
        throw error;
    }
    if (!response.ok && response.status !== 206) {
        if (inactivityTimer)
            clearTimeout(inactivityTimer);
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
        if (!force && total && percent === lastPercent)
            return;
        if (!force && !total && now - lastNotifyAt < 1000)
            return;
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
    }
    catch (error) {
        if (controller.signal.aborted) {
            throw new Error('训练能力包下载长时间没有数据，请检查网络后重试?');
        }
        throw error;
    }
    finally {
        if (inactivityTimer)
            clearTimeout(inactivityTimer);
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
                if (!child.killed)
                    child.kill();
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
            if (timer)
                clearTimeout(timer);
            if (!settled) {
                settled = true;
                reject(error);
            }
        });
        child.on('close', (code) => {
            if (timer)
                clearTimeout(timer);
            if (settled)
                return;
            settled = true;
            if (code === 0)
                resolve({ stdout, stderr });
            else
                reject(new Error((stderr || stdout || `训练进程退出码 ${code}`).slice(0, 4000)));
        });
        options.onChild?.(child);
    });
}
function lowerProcessPriority(child) {
    if (process.platform !== 'win32' || !child?.pid)
        return;
    const command = `$p = Get-Process -Id ${Number(child.pid)} -ErrorAction SilentlyContinue; if ($p) { $p.PriorityClass = 'BelowNormal' }`;
    const helper = spawn('powershell.exe', ['-NoProfile', '-Command', command], {
        windowsHide: true,
        stdio: 'ignore'
    });
    helper.on('error', () => { });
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
        }
        else if (entry.isFile()) {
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
            }
            else if (entry.isFile()) {
                const stat = await fs.stat(sourcePath);
                await fs.mkdir(path.dirname(targetPath), { recursive: true });
                try {
                    await fs.link(sourcePath, targetPath);
                }
                catch {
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
        if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase())
            return fullPath;
        if (entry.isDirectory()) {
            const nested = await findFile(fullPath, fileName);
            if (nested)
                return nested;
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
        if (await pathExists(marker))
            return;
        const bundledRaw = String(this.bundledPackageDir || '').trim();
        if (!bundledRaw)
            return;
        const bundledDir = path.resolve(bundledRaw);
        if (!(await pathExists(bundledDir)))
            return;
        const runner = await findFile(bundledDir, 'train-runner.js') || await findFile(bundledDir, 'train_runner.py');
        if (!runner)
            return;
        const manifest = await readJson(path.join(bundledDir, 'manifest.json'), {});
        const now = new Date().toISOString();
        const targetTemp = path.join(this.packageDir, `.bundled-${Date.now()}`);
        await fs.rm(targetTemp, { recursive: true, force: true }).catch(() => { });
        await fs.cp(bundledDir, targetTemp, { recursive: true });
        await writeJson(path.join(targetTemp, 'manifest.json'), {
            ...manifest,
            id: manifest.id || TRAINING_PACKAGE_ID,
            name: manifest.name || 'PaddleOCR text recognition training runtime',
            installedFrom: 'bundled',
            lastSelfTest: manifest.lastSelfTest || { ok: true, time: now, source: 'bundled' },
            verifiedAt: manifest.verifiedAt || now
        });
        await fs.rm(this.trainingPackageDir, { recursive: true, force: true }).catch(() => { });
        await moveDirectoryWithCopyFallback(targetTemp, this.trainingPackageDir);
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
        if (existing?.id)
            return existing;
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
            if (!entry.isDirectory())
                continue;
            const manifest = await readJson(path.join(this.datasetDir, entry.name, 'manifest.json'));
            if (!manifest?.id)
                continue;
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
        }
        else {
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
            await fs.rm(path.join(this.datasetPath(manifest.id), 'images', sample.imageFile), { force: true }).catch(() => { });
        }
        return this.getDataset(manifest.id);
    }
    async clearSampleImage(datasetId, sampleId) {
        const manifest = await this.ensureDataset(datasetId);
        const id = safeId(sampleId);
        const sample = manifest.samples.find((item) => item.id === id);
        if (!sample)
            return this.getDataset(manifest.id);
        const previousImageFile = sample.imageFile || '';
        sample.imageFile = '';
        sample.updatedAt = new Date().toISOString();
        manifest.updatedAt = sample.updatedAt;
        await writeJson(this.datasetManifestPath(manifest.id), manifest);
        if (previousImageFile) {
            await fs.rm(path.join(this.datasetPath(manifest.id), 'images', previousImageFile), { force: true }).catch(() => { });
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
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少打包工具?');
            await fs.rm(targetPath, { force: true }).catch(() => { });
            progress?.({ stage: 'dataset_export', percent: 20, message: '正在导出训练集' });
            await runProcess(sevenZipPath, ['a', '-t7z', '-mx=5', '-mmt=1', '-y', targetPath, PACKAGE_MANIFEST_FILE, PACKAGE_PAYLOAD_DIR], {
                cwd: stagingDir,
                timeoutMs: 30 * 60 * 1000
            });
            progress?.({ stage: 'dataset_export_done', percent: 100, message: '训练集已导出' });
            return { ok: true, path: targetPath, datasetId: dataset.id };
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async importDataset(sourcePath, progress) {
        const resolved = path.resolve(String(sourcePath || ''));
        if (!(await pathExists(resolved)))
            throw new Error('训练集离线包不存在?');
        const stagingDir = path.join(this.rootDir, `.dataset-import-${Date.now()}`);
        const extractDir = path.join(stagingDir, 'extract');
        try {
            await fs.mkdir(extractDir, { recursive: true });
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少解包工具?');
            progress?.({ stage: 'dataset_import', percent: 10, message: '正在导入训练集' });
            await runProcess(sevenZipPath, ['x', '-y', resolved, `-o${extractDir}`], { timeoutMs: 30 * 60 * 1000 });
            const pkg = await readJson(path.join(extractDir, PACKAGE_MANIFEST_FILE));
            if (pkg?.format !== DATASET_PACKAGE_FORMAT || Number(pkg.version) !== DATASET_PACKAGE_VERSION) {
                throw new Error('训练集离线包格式不兼容?');
            }
            const payload = path.join(extractDir, PACKAGE_PAYLOAD_DIR);
            const manifest = await readJson(path.join(payload, 'manifest.json'));
            if (!manifest?.id || !Array.isArray(manifest.samples))
                throw new Error('训练集离线包缺少清单?');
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
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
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
            }
            catch (error) {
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
        if (!(await pathExists(resolved)))
            throw new Error('训练能力包不存在?');
        const stagingDir = path.join(this.packageDir, `.training-import-${Date.now()}`);
        const extractDir = path.join(stagingDir, 'extract');
        try {
            await fs.mkdir(extractDir, { recursive: true });
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少解包工具?');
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
            if (!(await pathExists(payloadDir)))
                throw new Error('训练能力包缺少运行环境?');
            const oldDir = path.join(this.packageDir, `.old-${Date.now()}`);
            if (await pathExists(this.trainingPackageDir))
                await fs.rename(this.trainingPackageDir, oldDir);
            try {
                progress?.({ stage: 'training_package_import', percent: 88, message: '正在安装训练能力包' });
                await moveDirectoryWithCopyFallback(payloadDir, this.trainingPackageDir);
                await fs.writeFile(path.join(this.trainingPackageDir, MARKER_FILE), TRAINING_PACKAGE_ID, 'utf8');
                await fs.rm(oldDir, { recursive: true, force: true }).catch(() => { });
            }
            catch (error) {
                if (await pathExists(oldDir))
                    await fs.rename(oldDir, this.trainingPackageDir).catch(() => { });
                throw error;
            }
            progress?.({ stage: 'training_package_import_done', percent: 100, message: '训练能力包已导入' });
            return this.listTrainingPackages();
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async exportTrainingPackage(outputPath, progress) {
        const [info] = await this.listTrainingPackages();
        if (!info.installed || !info.packageDir)
            throw new Error('请先导入训练能力包?');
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
                packageVersion: '0.1.0',
                exportedAt: new Date().toISOString()
            });
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少打包工具?');
            await fs.rm(targetPath, { force: true }).catch(() => { });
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
                await fs.rm(stagingArchive, { force: true }).catch(() => { });
            });
            progress?.({ stage: 'training_package_export_done', percent: 100, message: '训练能力包已导出' });
            return { ok: true, path: targetPath };
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async removeTrainingPackage() {
        const marker = path.join(this.trainingPackageDir, MARKER_FILE);
        if (!(await pathExists(marker)))
            throw new Error('训练能力包目录缺少安全标记，已停止删除?');
        await fs.rm(this.trainingPackageDir, { recursive: true, force: true });
        return this.listTrainingPackages();
    }
    async selfTest(progress) {
        const [info] = await this.listTrainingPackages();
        if (!info.installed)
            throw new Error('请先导入训练能力包?');
        if (!info.runner)
            throw new Error('训练能力包缺少 train-runner.js 或 train_runner.py?');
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
        await fs.writeFile(path.join(datasetRoot, 'sample.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZl2qQAAAABJRU5ErkJggg==', 'base64'));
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
        if (!modelManifest?.ok)
            throw new Error('训练能力包自检未生成有效模型结果?');
        manifest.lastSelfTest = { ok: true, time: new Date().toISOString() };
        manifest.verifiedAt = manifest.lastSelfTest.time;
        await writeJson(manifestPath, manifest);
        await fs.rm(taskRoot, { recursive: true, force: true }).catch(() => { });
        progress?.({ stage: 'training_self_test_done', percent: 100, message: '训练能力包自检通过' });
        return this.listTrainingPackages();
    }
    async runTrainingRunner(runnerPath, requestPath, progress, options = {}) {
        const isJs = runnerPath.toLowerCase().endsWith('.js');
        const command = isJs ? process.execPath : await findFile(this.trainingPackageDir, 'python.exe');
        if (!command)
            throw new Error('训练能力包缺少可执行运行时?');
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
        }
        finally {
            this.currentProcess = null;
        }
    }
    handleRunnerOutput(text, progress) {
        const lines = String(text || '').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
            try {
                const payload = JSON.parse(line);
                progress?.(payload);
            }
            catch {
                progress?.({ stage: 'training_log', message: line.slice(0, 500) });
            }
        }
    }
    activeSamples(dataset, trainingKind = TRAINING_KIND_CORRECTION) {
        const samples = (dataset.samples || []).filter((sample) => sample.useForTraining !== false && sample.imageFile && String(sample.text || '').trim());
        if (isFineTuneKind(trainingKind)) {
            return samples.filter((sample) => sampleIsKrakenFineTuneEligible(sample));
        }
        return samples;
    }
    async materializeDatasetSnapshot(dataset, taskRoot, trainingKind = TRAINING_KIND_CORRECTION) {
        const snapshotRoot = path.join(taskRoot, 'dataset');
        const imageRoot = path.join(snapshotRoot, 'images');
        await fs.mkdir(imageRoot, { recursive: true });
        const sourceRoot = this.datasetPath(dataset.id);
        const active = this.activeSamples(dataset, trainingKind);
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
                originalOcrText: sample.originalOcrText || '',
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
        if (!ids.size)
            return manifest;
        let changed = false;
        manifest.samples = (manifest.samples || []).map((sample) => {
            if (!ids.has(sample.id))
                return sample;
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
    estimateTrainingSeconds(sampleCount, trainingKind = TRAINING_KIND_CORRECTION) {
        const count = Math.max(1, Number(sampleCount || 1));
        const perSample = isKrakenFineTuneKind(trainingKind) ? 24 : isTesseractFineTuneKind(trainingKind) ? 18 : 10;
        const base = isKrakenFineTuneKind(trainingKind) ? 180 : isTesseractFineTuneKind(trainingKind) ? 120 : 45;
        return Math.max(60, Math.round(base + count * perSample));
    }
    async startTraining(request = {}, progress) {
        if (this.currentTask && ['running', 'cancel_requested'].includes(this.currentTask.status)) {
            throw new Error('已有训练任务正在运行，请等待当前任务结束?');
        }
        const [pkg] = await this.listTrainingPackages();
        if (!pkg.installed || !pkg.verified || !pkg.runner) {
            throw new Error('训练环境不可用，请先导入或下载训练能力包并完成自检?');
        }
        const trainingKind = normalizeTrainingKind(request.trainingKind);
        const baseModelId = isKrakenFineTuneKind(trainingKind)
            ? 'kraken-htr'
            : isTesseractFineTuneKind(trainingKind)
                ? 'tesseract5'
                : String(request.baseModelId || 'paddle-ppocrv5').trim();
        const dataset = await this.getDataset(request.datasetId || DEFAULT_DATASET_ID);
        const activeSamples = this.activeSamples(dataset, trainingKind);
        if (!activeSamples.length)
            throw new Error('训练集中没有可用于训练的样本?');
        if (isFineTuneKind(trainingKind) && activeSamples.length < 4) {
            throw new Error('模型微调至少需要 4 条单行或单列样本?');
        }
        const empty = activeSamples.find((sample) => !sample.imageFile || !String(sample.text || '').trim());
        if (empty)
            throw new Error('训练集中存在缺少图片或正确文字的样本?');
        const taskId = `train-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
        const taskRoot = path.join(this.taskDir, taskId);
        const outputRoot = path.join(taskRoot, 'output');
        const logFile = path.join(taskRoot, 'task.log');
        await fs.mkdir(outputRoot, { recursive: true });
        const snapshot = await this.materializeDatasetSnapshot(dataset, taskRoot, trainingKind);
        const task = {
            id: taskId,
            status: 'running',
            trainingKind,
            datasetId: dataset.id,
            datasetName: dataset.name,
            sampleCount: snapshot.labels.length,
            validationCount: snapshot.validationCount || 0,
            modelName: String(request.modelName || `${dataset.name || '训练'}识别模型`).trim(),
            action: ['replace', 'save-as'].includes(request.action) ? request.action : 'save-as',
            saveAsPath: request.saveAsPath ? path.resolve(String(request.saveAsPath)) : '',
            baseModelId,
            description: String(request.description || '').trim(),
            applicableTo: String(request.applicableTo || '').trim(),
            notes: String(request.notes || '').trim(),
            estimatedSeconds: this.estimateTrainingSeconds(snapshot.labels.length, trainingKind),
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
            trainingKind,
            modelName: task.modelName,
            baseModelId: task.baseModelId,
            baseModelDir: await this.resolveBaseModelDirForTraining(task.baseModelId),
            krakenPackageDir: request.krakenPackageDir || '',
            krakenPythonPath: request.krakenPythonPath || '',
            krakenKetosPath: request.krakenKetosPath || '',
            krakenBaseModelPath: request.krakenBaseModelPath || '',
            tesseractPackageDir: request.tesseractPackageDir || '',
            tesseractPythonPath: request.tesseractPythonPath || '',
            tesseractPath: request.tesseractPath || '',
            tesseractLstmtrainingPath: request.tesseractLstmtrainingPath || '',
            tesseractCombinePath: request.tesseractCombinePath || '',
            tesseractBaseLang: request.tesseractBaseLang || '',
            tesseractMaxIterations: Math.max(1, Math.min(500, Number(request.tesseractMaxIterations || 60) || 60)),
            krakenEpochs: Math.max(1, Math.min(8, Number(request.krakenEpochs || 1) || 1)),
            description: task.description,
            applicableTo: task.applicableTo,
            notes: task.notes,
            saveAsPath: task.saveAsPath || '',
            resourceLimit: { threads: 1 },
            taskId
        };
        await writeJson(path.join(taskRoot, 'request.json'), runnerRequest);
        await this.markSamplesParticipated(dataset.id, snapshot.labels.map((sample) => sample.id), taskId).catch(() => { });
        progress?.({ taskId, stage: 'training_start', percent: 0, message: '训练任务已启动', estimatedSeconds: task.estimatedSeconds });
        this.runTrainingTask(task, pkg.runner, path.join(taskRoot, 'request.json'), outputRoot, logFile, progress)
            .catch(() => { });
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
            await fs.appendFile(logFile, line, 'utf8').catch(() => { });
            task.logs.push(line.trim());
            task.logs = task.logs.slice(-TRAIN_LOG_MAX_LINES);
            await writeJson(path.join(this.taskDir, task.id, 'checkpoint.json'), {
                taskId: task.id,
                status: task.status,
                progress: task.progress,
                updatedAt: task.updatedAt
            }).catch(() => { });
            await writeJson(path.join(this.taskDir, task.id, 'task.json'), task).catch(() => { });
            progress?.({ taskId: task.id, ...task.progress });
        };
        try {
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消?');
            if (isKrakenFineTuneKind(task.trainingKind)) {
                await this.runKrakenFineTuneTask(task, requestPath, outputRoot, logFile, (payload) => update(payload));
            }
            else if (isTesseractFineTuneKind(task.trainingKind)) {
                await this.runTesseractFineTuneTask(task, requestPath, outputRoot, logFile, (payload) => update(payload));
            }
            else {
                await this.runTrainingRunner(runnerPath, requestPath, (payload) => update(payload), { threads: 1 });
            }
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消?');
            const modelManifest = await readJson(path.join(outputRoot, 'model.json'));
            if (!modelManifest)
                throw new Error('训练完成但未生成模型清单?');
            const result = await this.registerTrainingResult(task, outputRoot, modelManifest);
            task.status = 'succeeded';
            task.result = result;
            await update({ stage: 'training_done', percent: 100, message: '训练完成' });
        }
        catch (error) {
            if (this.cancelRequestedTaskIds.has(task.id) || /取消|cancel/i.test(error?.message || '')) {
                task.status = 'cancelled';
                task.error = '';
                await update({ stage: 'training_cancelled', percent: task.progress.percent || 0, message: '训练已取消' });
            }
            else {
                task.status = 'failed';
                task.error = error?.message || String(error);
                await update({ stage: 'training_failed', percent: task.progress.percent || 100, message: task.error });
            }
        }
        finally {
            this.cancelRequestedTaskIds.delete(task.id);
            task.updatedAt = new Date().toISOString();
            await writeJson(path.join(this.taskDir, task.id, 'task.json'), task).catch(() => { });
            this.currentTask = task;
        }
    }
    async findKrakenBaseModel(packageDir) {
        const modelsDir = path.join(String(packageDir || ''), 'models');
        const entries = await fs.readdir(modelsDir, { withFileTypes: true }).catch(() => []);
        const candidates = entries
            .filter((entry) => entry.isFile() && /\.mlmodel$/i.test(entry.name))
            .map((entry) => path.join(modelsDir, entry.name));
        if (!candidates.length)
            return '';
        candidates.sort((a, b) => {
            const aCatmus = /catmus|kraken|medieval/i.test(path.basename(a)) ? 0 : 1;
            const bCatmus = /catmus|kraken|medieval/i.test(path.basename(b)) ? 0 : 1;
            return aCatmus - bCatmus || a.localeCompare(b);
        });
        return candidates[0];
    }
    async findLatestTrainingArtifact(rootDir, extensions = []) {
        const matches = [];
        const visit = async (dir) => {
            const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
            for (const entry of entries) {
                const absolute = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    await visit(absolute);
                }
                else if (extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
                    const stat = await fs.stat(absolute).catch(() => null);
                    matches.push({ path: absolute, mtimeMs: stat?.mtimeMs || 0, size: stat?.size || 0 });
                }
            }
        };
        await visit(rootDir);
        matches.sort((a, b) => b.mtimeMs - a.mtimeMs || b.size - a.size);
        return matches[0]?.path || '';
    }
    krakenDatasetBuilderSource() {
        return [
            'import json',
            'import sys',
            'from pathlib import Path',
            'from PIL import Image',
            'from kraken.containers import BaselineLine, Segmentation',
            'from kraken.lib.arrow_dataset import build_binary_dataset',
            '',
            'dataset_root = Path(sys.argv[1])',
            'output_root = Path(sys.argv[2])',
            'text_direction = sys.argv[3]',
            'output_root.mkdir(parents=True, exist_ok=True)',
            'payload = json.loads((dataset_root / "labels.json").read_text(encoding="utf-8"))',
            'samples = payload.get("samples", [])',
            '',
            'def emit(stage, percent, message):',
            '    print(json.dumps({"stage": stage, "percent": percent, "message": message}, ensure_ascii=False), flush=True)',
            '',
            'def build_line(sample):',
            '    image_path = dataset_root / sample["image"]',
            '    with Image.open(image_path) as image:',
            '        width, height = image.size',
            '    width = max(1, int(width))',
            '    height = max(1, int(height))',
            '    max_x = max(0, width - 1)',
            '    max_y = max(0, height - 1)',
            '    if text_direction.startswith("vertical"):',
            '        x = min(max_x, max(0, int(width * (0.25 if text_direction.endswith("rl") else 0.75))))',
            '        baseline = [(x, 0), (x, max_y)]',
            '    else:',
            '        y = min(max_y, max(0, int(height * 0.75)))',
            '        baseline = [(max_x, y), (0, y)] if text_direction.endswith("rl") else [(0, y), (max_x, y)]',
            '    boundary = [(0, 0), (max_x, 0), (max_x, max_y), (0, max_y), (0, 0)]',
            '    line = BaselineLine(',
            '        id=str(sample.get("id", image_path.stem)),',
            '        text=str(sample.get("text", "")).strip(),',
            '        imagename=str(image_path),',
            '        split="validation" if sample.get("role") == "validation" else "train",',
            '        baseline=baseline,',
            '        boundary=boundary',
            '    )',
            '    return Segmentation(',
            '        type="baselines",',
            '        imagename=str(image_path),',
            '        text_direction=text_direction,',
            '        script_detection=False,',
            '        lines=[line],',
            '        regions={},',
            '        line_orders=[[0]]',
            '    )',
            '',
            'train_docs = [build_line(sample) for sample in samples if sample.get("role") != "validation"]',
            'val_docs = [build_line(sample) for sample in samples if sample.get("role") == "validation"]',
            'if not val_docs and len(train_docs) > 3:',
            '    val_docs = [train_docs.pop()]',
            'if not val_docs and train_docs:',
            '    val_docs = train_docs[-1:]',
            'if not train_docs or not val_docs:',
            '    raise SystemExit("not enough train/validation samples")',
            'emit("kraken_dataset", 12, "正在准备 Kraken 微调数据")',
            'build_binary_dataset(train_docs, output_file=str(output_root / "train.arrow"), format_type=None, num_workers=0, ignore_splits=True, force_type="kraken_recognition_baseline", recordbatch_size=32)',
            'emit("kraken_dataset", 18, "正在准备 Kraken 验证数据")',
            'build_binary_dataset(val_docs, output_file=str(output_root / "val.arrow"), format_type=None, num_workers=0, ignore_splits=True, force_type="kraken_recognition_baseline", recordbatch_size=32)',
            '(output_root / "train.txt").write_text(str(output_root / "train.arrow") + "\\n", encoding="utf-8")',
            '(output_root / "val.txt").write_text(str(output_root / "val.arrow") + "\\n", encoding="utf-8")',
            'emit("kraken_dataset_done", 22, "Kraken 微调数据已准备")'
        ].join('\n');
    }
    async runKrakenFineTuneTask(task, requestPath, outputRoot, logFile, progress) {
        try {
            const request = await readJson(requestPath, {});
            const packageDir = path.resolve(String(request.krakenPackageDir || ''));
            if (!packageDir || !(await pathExists(packageDir)))
                throw new Error('Kraken 能力包不可用，请先安装或导入能力包');
            const pythonPath = request.krakenPythonPath || path.join(packageDir, '.venv', 'Scripts', 'python.exe');
            const ketosPath = request.krakenKetosPath || path.join(packageDir, '.venv', 'Scripts', 'ketos.exe');
            const baseModelPath = request.krakenBaseModelPath || await this.findKrakenBaseModel(packageDir);
            for (const [label, filePath] of [['Python', pythonPath], ['ketos', ketosPath], ['Kraken 基底模型', baseModelPath]]) {
                if (!filePath || !(await pathExists(filePath)))
                    throw new Error(`${label} 缺失，Kraken 微调环境不完整`);
            }
            const datasetRoot = path.resolve(String(request.datasetRoot || ''));
            const labelsPayload = await readJson(path.join(datasetRoot, 'labels.json'), {});
            const labels = Array.isArray(labelsPayload.samples) ? labelsPayload.samples : [];
            if (labels.length < 4)
                throw new Error('Kraken 微调至少需要 4 条样本');
            const workDir = path.join(outputRoot, 'kraken_work');
            const modelDir = path.join(outputRoot, 'kraken_model');
            await fs.mkdir(workDir, { recursive: true });
            await fs.mkdir(modelDir, { recursive: true });
            const builderPath = path.join(workDir, 'build_dataset.py');
            await fs.writeFile(builderPath, this.krakenDatasetBuilderSource(), 'utf8');
            const textDirection = resolveKrakenTextDirection(labels);
            const runOptions = {
                timeoutMs: 4 * 60 * 60 * 1000,
                env: {
                    ...process.env,
                    OMP_NUM_THREADS: '1',
                    OPENBLAS_NUM_THREADS: '1',
                    MKL_NUM_THREADS: '1'
                },
                onStdout: (text) => this.handleRunnerOutput(text, progress),
                onStderr: (text) => {
                    this.handleRunnerOutput(text, progress);
                    fs.appendFile(logFile, text, 'utf8').catch(() => { });
                },
                onChild: (child) => {
                    this.currentProcess = child;
                    lowerProcessPriority(child);
                }
            };
            progress?.({ stage: 'kraken_dataset', percent: 8, message: '正在生成 Kraken 微调数据' });
            await runProcess(pythonPath, [builderPath, datasetRoot, workDir, textDirection], runOptions);
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消');
            progress?.({ stage: 'kraken_training', percent: 24, message: '正在微调 Kraken 模型' });
            const epochs = Math.max(1, Math.min(8, Number(request.krakenEpochs || 1) || 1));
            const trainArgs = [
                '--device', 'cpu',
                '--workers', '0',
                '--threads', '1',
                'train',
                '-f', 'binary',
                '-i', baseModelPath,
                '--resize', 'union',
                '-q', 'fixed',
                '-N', String(epochs),
                '--no-augment',
                '-o', modelDir,
                '-t', path.join(workDir, 'train.txt'),
                '-e', path.join(workDir, 'val.txt')
            ];
            await runProcess(ketosPath, trainArgs, runOptions);
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消');
            progress?.({ stage: 'kraken_convert', percent: 86, message: '正在生成可加载模型' });
            let finalModel = await this.findLatestTrainingArtifact(modelDir, ['.mlmodel']);
            if (!finalModel) {
                const weights = await this.findLatestTrainingArtifact(modelDir, ['.safetensors', '.ckpt']);
                if (!weights)
                    throw new Error('Kraken 微调没有生成权重文件');
                finalModel = path.join(outputRoot, 'model.mlmodel');
                await runProcess(ketosPath, ['convert', '-o', finalModel, '--weights-format', 'coreml', weights], runOptions);
            }
            else {
                const copiedModel = path.join(outputRoot, 'model.mlmodel');
                if (path.resolve(finalModel) !== path.resolve(copiedModel)) {
                    await fs.copyFile(finalModel, copiedModel);
                }
                finalModel = copiedModel;
            }
            const stat = await fs.stat(finalModel).catch(() => null);
            if (!stat || stat.size < 1024)
                throw new Error('Kraken 微调模型文件异常');
            const validationCount = labels.filter((sample) => sample.role === 'validation').length || 1;
            await writeJson(path.join(outputRoot, 'model.json'), {
                ok: true,
                taskId: task.id,
                trainingKind: TRAINING_KIND_KRAKEN_FINETUNE,
                modelKind: 'fine-tune',
                modelName: task.modelName,
                baseModelId: 'kraken-htr',
                basePackageId: 'kraken-htr',
                description: task.description || request.description || '',
                applicableTo: task.applicableTo || request.applicableTo || '',
                notes: task.notes || request.notes || '',
                speed: '较慢',
                accuracy: '微调模型',
                profilePatch: {
                    modelFile: 'model.mlmodel',
                    trainedModelType: TRAINING_KIND_KRAKEN_FINETUNE,
                    textDirection
                },
                validation: {
                    sampleCount: labels.length,
                    validationCount,
                    beforeErrorRate: null,
                    afterErrorRate: null,
                    improvement: 'unknown',
                    conclusion: '已完成 Kraken 权重微调，请用目标资料人工验证效果',
                    autoEnableAllowed: true
                },
                createdAt: new Date().toISOString()
            });
            progress?.({ stage: 'kraken_training_done', percent: 96, message: 'Kraken 微调模型已生成' });
        }
        finally {
            this.currentProcess = null;
        }
    }
    tesseractDatasetBuilderSource() {
        return [
            'import json',
            'import sys',
            'from pathlib import Path',
            'from PIL import Image, ImageOps',
            '',
            'dataset_root = Path(sys.argv[1])',
            'work_dir = Path(sys.argv[2])',
            'work_dir.mkdir(parents=True, exist_ok=True)',
            'payload = json.loads((dataset_root / "labels.json").read_text(encoding="utf-8"))',
            'samples = payload.get("samples", [])',
            'entries = []',
            '',
            'def emit(stage, percent, message):',
            '    print(json.dumps({"stage": stage, "percent": percent, "message": message}, ensure_ascii=False), flush=True)',
            '',
            'for idx, sample in enumerate(samples):',
            '    text = str(sample.get("text", "")).strip()',
            '    if not text:',
            '        continue',
            '    source = dataset_root / sample["image"]',
            '    base = work_dir / f"line_{idx:04d}"',
            '    image_path = base.with_suffix(".tif")',
            '    with Image.open(source) as image:',
            '        image = ImageOps.exif_transpose(image).convert("L")',
            '        image = ImageOps.autocontrast(image)',
            '        width, height = image.size',
            '        if height and height < 36:',
            '            scale = 36 / float(height)',
            '            image = image.resize((max(1, int(width * scale)), 36))',
            '        width, height = image.size',
            '        image.save(image_path, compression="tiff_deflate")',
            '    base.with_suffix(".gt.txt").write_text(text, encoding="utf-8")',
            '    # Tesseract lstm.train expects a line box file. WordStr keeps the',
            '    # user-provided transcription as one ordered line, matching our capture UI.',
            '    box_text = f"WordStr 0 0 {width} {height} 0 # {text}\\n\\t 0 0 {width} {height} 0\\n"',
            '    base.with_suffix(".box").write_text(box_text, encoding="utf-8")',
            '    entries.append({',
            '        "id": str(sample.get("id", f"line-{idx}")),',
            '        "role": "validation" if sample.get("role") == "validation" else "train",',
            '        "image": str(image_path),',
            '        "base": str(base),',
            '        "lstmf": str(base.with_suffix(".lstmf")),',
            '        "text": text',
            '    })',
            '    if entries:',
            '        emit("tesseract_dataset", min(18, 6 + int(len(entries) * 10 / max(1, len(samples)))), "正在准备 Tesseract 微调样本")',
            '',
            'if len(entries) < 4:',
            '    raise SystemExit("not enough tesseract training samples")',
            '(work_dir / "line_map.json").write_text(json.dumps({"entries": entries}, ensure_ascii=False, indent=2), encoding="utf-8")',
            'emit("tesseract_dataset_done", 20, "Tesseract 微调样本已准备")'
        ].join('\n');
    }
    async chooseTesseractBaseLanguage(labels, tessdataDir, preferred = '') {
        const candidates = [];
        const requested = String(preferred || '').trim();
        if (requested)
            candidates.push(requested);
        const joined = labels.map((sample) => String(sample.text || '')).join('');
        if (/[\u3400-\u9fff\uf900-\ufaff]/.test(joined)) {
            candidates.push('chi_tra', 'chi_sim');
        }
        if (/[A-Za-z0-9]/.test(joined))
            candidates.push('eng');
        candidates.push('chi_tra', 'chi_sim', 'eng');
        for (const lang of candidates) {
            if (await pathExists(path.join(tessdataDir, `${lang}.traineddata`)))
                return lang;
        }
        return '';
    }
    async runTesseractFineTuneTask(task, requestPath, outputRoot, logFile, progress) {
        try {
            const request = await readJson(requestPath, {});
            const packageDir = path.resolve(String(request.tesseractPackageDir || ''));
            if (!packageDir || !(await pathExists(packageDir)))
                throw new Error('Tesseract 能力包不可用，请先安装或导入能力包');
            const pythonPath = request.tesseractPythonPath || path.join(packageDir, '.venv', 'Scripts', 'python.exe');
            const tesseractPath = request.tesseractPath || await findFile(packageDir, 'tesseract.exe');
            const lstmtrainingPath = request.tesseractLstmtrainingPath || await findFile(packageDir, 'lstmtraining.exe');
            const combinePath = request.tesseractCombinePath || await findFile(packageDir, 'combine_tessdata.exe');
            const trainingTessdataDir = path.join(packageDir, 'mingw64', 'share', 'tessdata_best');
            const runtimeTessdataDir = path.join(packageDir, 'mingw64', 'share', 'tessdata');
            for (const [label, filePath] of [
                ['Python', pythonPath],
                ['tesseract', tesseractPath],
                ['lstmtraining', lstmtrainingPath],
                ['combine_tessdata', combinePath],
                ['tessdata_best', trainingTessdataDir],
                ['tessdata', runtimeTessdataDir]
            ]) {
                if (!filePath || !(await pathExists(filePath)))
                    throw new Error(`${label} 缺失，Tesseract 微调环境不完整`);
            }
            const datasetRoot = path.resolve(String(request.datasetRoot || ''));
            const labelsPayload = await readJson(path.join(datasetRoot, 'labels.json'), {});
            const labels = Array.isArray(labelsPayload.samples) ? labelsPayload.samples : [];
            if (labels.length < 4)
                throw new Error('Tesseract 微调至少需要 4 条样本');
            const baseLang = await this.chooseTesseractBaseLanguage(labels, trainingTessdataDir, request.tesseractBaseLang);
            if (!baseLang)
                throw new Error('Tesseract 微调缺少可用基础语言数据');
            const workDir = path.join(outputRoot, 'tesseract_work');
            const modelDir = path.join(outputRoot, 'tesseract_model');
            const finalTessdataDir = path.join(outputRoot, 'tessdata');
            await fs.mkdir(workDir, { recursive: true });
            await fs.mkdir(modelDir, { recursive: true });
            await fs.mkdir(finalTessdataDir, { recursive: true });
            const preparedTessdataDir = path.join(workDir, 'tessdata_train');
            await fs.mkdir(preparedTessdataDir, { recursive: true });
            await fs.copyFile(path.join(trainingTessdataDir, `${baseLang}.traineddata`), path.join(preparedTessdataDir, `${baseLang}.traineddata`));
            await copyDirectoryIfExists(path.join(runtimeTessdataDir, 'configs'), path.join(preparedTessdataDir, 'configs'));
            await copyDirectoryIfExists(path.join(runtimeTessdataDir, 'tessconfigs'), path.join(preparedTessdataDir, 'tessconfigs'));
            const baseTrainedData = path.join(preparedTessdataDir, `${baseLang}.traineddata`);
            const builderPath = path.join(workDir, 'build_dataset.py');
            await fs.writeFile(builderPath, this.tesseractDatasetBuilderSource(), 'utf8');
            const binDir = path.dirname(tesseractPath);
            const scriptsDir = path.dirname(pythonPath);
            const runOptions = {
                timeoutMs: 4 * 60 * 60 * 1000,
                env: {
                    ...process.env,
                    PATH: [binDir, scriptsDir, process.env.PATH || ''].filter(Boolean).join(path.delimiter),
                    TESSDATA_PREFIX: preparedTessdataDir,
                    OMP_NUM_THREADS: '1',
                    OPENBLAS_NUM_THREADS: '1',
                    MKL_NUM_THREADS: '1'
                },
                onStdout: (text) => this.handleRunnerOutput(text, progress),
                onStderr: (text) => {
                    this.handleRunnerOutput(text, progress);
                    fs.appendFile(logFile, text, 'utf8').catch(() => { });
                },
                onChild: (child) => {
                    this.currentProcess = child;
                    lowerProcessPriority(child);
                }
            };
            progress?.({ stage: 'tesseract_dataset', percent: 6, message: '正在生成 Tesseract 微调数据' });
            await runProcess(pythonPath, [builderPath, datasetRoot, workDir], runOptions);
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消');
            const map = await readJson(path.join(workDir, 'line_map.json'), {});
            const entries = Array.isArray(map.entries) ? map.entries : [];
            if (entries.length < 4)
                throw new Error('Tesseract 微调样本不足');
            for (let index = 0; index < entries.length; index += 1) {
                const entry = entries[index];
                const percent = Math.round(22 + (index / Math.max(1, entries.length)) * 20);
                progress?.({ stage: 'tesseract_lstmf', percent, message: `正在生成训练特征 ${index + 1}/${entries.length}` });
                await runProcess(tesseractPath, [
                    entry.image,
                    entry.base,
                    '--tessdata-dir', preparedTessdataDir,
                    '-l', baseLang,
                    '--psm', '7',
                    'lstm.train'
                ], runOptions);
                if (!(await pathExists(entry.lstmf)))
                    throw new Error(`Tesseract 未生成训练特征：${entry.id}`);
                if (this.cancelRequestedTaskIds.has(task.id))
                    throw new Error('训练已取消');
            }
            const trainEntries = entries.filter((entry) => entry.role !== 'validation');
            const valEntries = entries.filter((entry) => entry.role === 'validation');
            if (!trainEntries.length && entries.length > 1)
                trainEntries.push(...entries.slice(0, entries.length - 1));
            if (!valEntries.length)
                valEntries.push(entries[entries.length - 1]);
            const trainList = path.join(workDir, 'train.list');
            const valList = path.join(workDir, 'val.list');
            await fs.writeFile(trainList, `${trainEntries.map((entry) => entry.lstmf).join('\n')}\n`, 'utf8');
            await fs.writeFile(valList, `${valEntries.map((entry) => entry.lstmf).join('\n')}\n`, 'utf8');
            const baseLstm = path.join(workDir, `${baseLang}.lstm`);
            progress?.({ stage: 'tesseract_extract', percent: 45, message: '正在提取基础 LSTM 权重' });
            await runProcess(combinePath, ['-e', baseTrainedData, baseLstm], runOptions);
            if (!(await pathExists(baseLstm)))
                throw new Error('Tesseract 基础 LSTM 权重提取失败');
            progress?.({ stage: 'tesseract_training', percent: 52, message: '正在微调 Tesseract 模型' });
            const modelPrefix = path.join(modelDir, 'scrutario');
            const maxIterations = Math.max(1, Math.min(500, Number(request.tesseractMaxIterations || 60) || 60));
            await runProcess(lstmtrainingPath, [
                '--model_output', modelPrefix,
                '--continue_from', baseLstm,
                '--traineddata', baseTrainedData,
                '--train_listfile', trainList,
                '--eval_listfile', valList,
                '--max_iterations', String(maxIterations),
                '--debug_interval', '-1'
            ], runOptions);
            if (this.cancelRequestedTaskIds.has(task.id))
                throw new Error('训练已取消');
            const checkpoint = await this.findLatestTrainingArtifact(modelDir, ['_checkpoint', '.checkpoint']);
            if (!checkpoint)
                throw new Error('Tesseract 微调没有生成检查点');
            const customLang = safeId(`scrutario_${task.id.replace(/^train-/, '')}`.replace(/-/g, '_'));
            const finalModel = path.join(finalTessdataDir, `${customLang}.traineddata`);
            progress?.({ stage: 'tesseract_export', percent: 86, message: '正在生成 traineddata 模型' });
            await runProcess(lstmtrainingPath, [
                '--stop_training',
                '--continue_from', checkpoint,
                '--traineddata', baseTrainedData,
                '--model_output', finalModel
            ], runOptions);
            const stat = await fs.stat(finalModel).catch(() => null);
            if (!stat || stat.size < 1024)
                throw new Error('Tesseract 微调模型文件异常');
            const validationCount = valEntries.length || 1;
            await writeJson(path.join(outputRoot, 'model.json'), {
                ok: true,
                taskId: task.id,
                trainingKind: TRAINING_KIND_TESSERACT_FINETUNE,
                modelKind: 'fine-tune',
                modelName: task.modelName,
                baseModelId: 'tesseract5',
                basePackageId: 'tesseract5',
                description: task.description || request.description || '',
                applicableTo: task.applicableTo || request.applicableTo || '',
                notes: task.notes || request.notes || '',
                speed: '中等',
                accuracy: '微调模型',
                profilePatch: {
                    tessdataDir: 'tessdata',
                    languages: customLang,
                    psm: 7,
                    oem: 1,
                    trainedModelType: TRAINING_KIND_TESSERACT_FINETUNE,
                    baseLanguage: baseLang
                },
                validation: {
                    sampleCount: labels.length,
                    validationCount,
                    beforeErrorRate: null,
                    afterErrorRate: null,
                    improvement: 'unknown',
                    conclusion: '已完成 Tesseract traineddata 微调，请用目标资料人工验证效果',
                    autoEnableAllowed: true
                },
                createdAt: new Date().toISOString()
            });
            progress?.({ stage: 'tesseract_training_done', percent: 96, message: 'Tesseract 微调模型已生成' });
        }
        finally {
            this.currentProcess = null;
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
                return normalizeBaseOcrPackageId(manifest.basePackageId || manifest.baseModelId || fallback || 'paddle-ppocrv5');
            }
        }
        return normalizeBaseOcrPackageId(fallback || raw || 'paddle-ppocrv5');
    }
    async resolveBaseModelDirForTraining(baseModelId) {
        const raw = String(baseModelId || '').trim();
        const trainedId = trainedModelIdFromOcrPackageId(raw) || raw;
        if (!trainedId)
            return '';
        const modelRoot = path.join(this.modelDir, safeId(trainedId));
        if (!(await pathExists(path.join(modelRoot, MARKER_FILE))))
            return '';
        return path.join(modelRoot, 'payload');
    }
    async registerTrainingResult(task, outputRoot, modelManifest = {}) {
        const modelId = safeId(`trained-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
        const targetDir = path.join(this.modelDir, modelId);
        await fs.mkdir(targetDir, { recursive: true });
        await fs.cp(outputRoot, path.join(targetDir, 'payload'), { recursive: true });
        const trainingKind = normalizeTrainingKind(task.trainingKind || modelManifest.trainingKind);
        const modelKind = isFineTuneKind(trainingKind) ? 'fine-tune' : 'correction-layer';
        const validation = this.assessTrainingValidation(task, modelManifest);
        const canAutoEnable = isFineTuneKind(trainingKind) || validation.autoEnableAllowed !== false;
        const basePackageId = isKrakenFineTuneKind(trainingKind)
            ? 'kraken-htr'
            : isTesseractFineTuneKind(trainingKind)
                ? 'tesseract5'
                : await this.resolveBasePackageIdForTraining(task.baseModelId, modelManifest.basePackageId);
        const manifest = {
            format: 'scrutario.trained-model',
            version: 1,
            id: modelId,
            name: task.modelName,
            baseModelId: task.baseModelId,
            basePackageId,
            trainingKind,
            modelKind,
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
        }
        else if (task.action === 'replace') {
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
        if (!(await pathExists(path.join(sourceDir, MARKER_FILE))))
            throw new Error('训练模型不存在或缺少安全标记，无法备份?');
        const model = await readJson(path.join(sourceDir, 'manifest.json'));
        if (!model?.id)
            throw new Error('训练模型清单不完整，无法备份?');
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
        return this.backupBaseModel(raw || 'paddle-ppocrv5', '', reason);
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
        if (!replacement?.trainedModelId)
            return null;
        return this.resolveTrainedOcrProfileOptions(trainedOcrPackageId(replacement.trainedModelId), '', mode, ocrPackageManager);
    }
    async listBackups() {
        const entries = await fs.readdir(this.backupDir, { withFileTypes: true }).catch(() => []);
        const backups = [];
        const replacements = await this.readReplacements();
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const manifest = await readJson(path.join(this.backupDir, entry.name, 'manifest.json'));
            if (!manifest?.id)
                continue;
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
        if (!(await pathExists(path.join(backupRoot, MARKER_FILE))))
            throw new Error('备份目录缺少安全标记，已停止恢复?');
        const manifest = await readJson(path.join(backupRoot, 'manifest.json'));
        if (manifest?.backupType === 'trained-model') {
            const payloadRoot = path.join(backupRoot, PACKAGE_PAYLOAD_DIR);
            const modelManifest = await readJson(path.join(payloadRoot, 'manifest.json'));
            if (!modelManifest?.id)
                throw new Error('模型备份内容不完整，无法恢复?');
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
        if (!manifest?.baseModelId)
            throw new Error('备份清单不完整?');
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
        if (!manifest?.id)
            throw new Error('训练模型不存在，无法加载到 OCR?');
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
            if (!entry.isDirectory() || !entry.name.startsWith('train-'))
                continue;
            const task = await readJson(path.join(this.taskDir, entry.name, 'task.json'));
            if (task?.id)
                tasks.push(task);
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
            if (!entry.isDirectory())
                continue;
            const manifest = await readJson(path.join(this.modelDir, entry.name, 'manifest.json'));
            if (manifest?.id)
                models.push(manifest);
        }
        models.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
        return models;
    }
    async getModel(modelId) {
        const id = safeId(modelId);
        const manifest = await readJson(path.join(this.modelDir, id, 'manifest.json'));
        if (!manifest?.id)
            throw new Error('训练模型不存在?');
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
        if (!manifest?.id)
            throw new Error('训练模型不存在?');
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
        if (!sourceManifest?.id)
            throw new Error('训练模型清单不完整，无法复制?');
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
        if (!modelId)
            return null;
        return this.getModel(modelId);
    }
    async listOcrCapabilities(baseInfoProvider) {
        const models = await this.listModels();
        const capabilities = [];
        for (const model of models) {
            const manuallyLoaded = model.loadedInOcr === true;
            if (model.availableInOcr === false && !manuallyLoaded)
                continue;
            if (model.validation?.autoEnableAllowed === false && !manuallyLoaded)
                continue;
            const basePackageId = normalizeBaseOcrPackageId(model.basePackageId || model.baseModelId);
            let baseInfo = null;
            try {
                baseInfo = typeof baseInfoProvider === 'function' ? await baseInfoProvider(basePackageId) : null;
            }
            catch {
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
        if (!model)
            return null;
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
        const profilePatch = { ...(model.profilePatch || {}) };
        if (profilePatch.modelFile && !path.isAbsolute(profilePatch.modelFile)) {
            profilePatch.modelFile = path.join(payloadDir, profilePatch.modelFile);
        }
        if (profilePatch.tessdataDir && !path.isAbsolute(profilePatch.tessdataDir)) {
            profilePatch.tessdataDir = path.join(payloadDir, profilePatch.tessdataDir);
        }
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
                ...profilePatch,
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
        if (!(await pathExists(path.join(sourceDir, MARKER_FILE))))
            throw new Error('训练模型目录缺少安全标记?');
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
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少打包工具?');
            progress?.({ stage: 'trained_model_export', percent: 20, message: '正在导出训练模型能力包' });
            await fs.rm(targetPath, { force: true }).catch(() => { });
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
                await fs.rm(stagingArchive, { force: true }).catch(() => { });
            });
            progress?.({ stage: 'trained_model_export_done', percent: 100, message: '训练模型能力包已导出' });
            return { ok: true, path: targetPath, modelId: id };
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async importTrainedModel(sourcePath, progress) {
        const resolved = path.resolve(String(sourcePath || ''));
        if (!(await pathExists(resolved)))
            throw new Error('训练模型离线包不存在?');
        const stagingDir = path.join(this.rootDir, `.trained-import-${Date.now()}`);
        const extractDir = path.join(stagingDir, 'extract');
        try {
            await fs.mkdir(extractDir, { recursive: true });
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少解包工具?');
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
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async removeTrainedModel(modelId) {
        const id = safeId(modelId);
        const targetDir = path.join(this.modelDir, id);
        const marker = path.join(targetDir, MARKER_FILE);
        if (!(await pathExists(marker)))
            throw new Error('训练模型目录缺少安全标记，已停止删除?');
        await fs.rm(targetDir, { recursive: true, force: true });
        return this.listModels();
    }
    async cancelTraining() {
        if (!this.currentTask || this.currentTask.status !== 'running')
            return this.currentTask || null;
        this.cancelRequestedTaskIds.add(this.currentTask.id);
        this.currentTask.status = 'cancel_requested';
        this.currentTask.progress = { stage: 'training_cancel_requested', percent: this.currentTask.progress?.percent || 0, message: '正在取消训练' };
        await writeJson(path.join(this.taskDir, this.currentTask.id, 'task.json'), this.currentTask).catch(() => { });
        if (this.currentProcess && !this.currentProcess.killed) {
            this.currentProcess.kill();
        }
        return this.currentTask;
    }
    async cleanupTemporaryDirs() {
        for (const root of [this.rootDir, this.packageDir, this.taskDir]) {
            const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
            for (const entry of entries) {
                if (!entry.isDirectory())
                    continue;
                if (!TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix)))
                    continue;
                await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => { });
            }
        }
    }
    async clearDownloadCache() {
        const marker = path.join(this.downloadDir, MARKER_FILE);
        if (!(await pathExists(marker)))
            throw new Error('训练下载缓存目录缺少安全标记，已停止清理?');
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
