"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, screen, shell } = require('electron');
const path = require('node:path');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const crypto = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { LibraryDatabase } = require('./database');
const { extractTextFromPdf } = require('./pdf');
const { OcrRouterService, UmiOcrService } = require('./ocr');
const { OcrPackageManager } = require('./ocr-packages');
const { DocumentConverterManager } = require('./document-converters');
const { TrainingManager, safeFileStem: safeTrainingFileStem, isTrainedOcrPackageId } = require('./training');
const { buildScanRuleTemplate, normalizeScanRules, parseScanRuleTemplate } = require('./scan-rules');
const { cleanDisplayText } = require('./text-clean');
const { fileIdentity } = require('./file-identity');
const { exportLibraryPackage, importLibraryPackage } = require('./library-package');
const { prepareImportedDocument, supportedImportExtensions } = require('./document-importer');
const UPDATE_FEED = require('./update-feed.json');
const { buildExportHtml, buildExportMarkdown, buildExportText, resolveExportFormat, safeFileStem } = require('./exporters');
let mainWindow;
let library;
let ocrService;
let ocrPackageManager;
let documentConverterManager;
let trainingManager;
let trainingWindow;
let pendingTrainingCapture = null;
const windowDragSessions = new Map();
const ocrControls = new Map();
const ocrQueue = [];
const ocrPersistState = new Map();
let ocrQueuePumpScheduled = false;
let logPath = '';
let appIsQuitting = false;
let startupWindowLoadPromise = Promise.resolve(false);
let autoUpdater = null;
const isFirstLaunchSmoke = process.env.SCRUTARIO_SMOKE_FIRST_LAUNCH === '1';
const isSmokeRun = process.env.SCRUTARIO_SMOKE === '1' || process.argv.includes('--smoke') || isFirstLaunchSmoke;
if (isSmokeRun) {
    app.disableHardwareAcceleration();
}
function positiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0)
        return fallback;
    return Math.floor(number);
}
function resolveOcrMaxConcurrency() {
    const cpuCount = Array.isArray(os.cpus()) ? os.cpus().length : 4;
    const defaultConcurrency = cpuCount >= 8 ? 2 : 1;
    return Math.max(1, Math.min(3, positiveInteger(process.env.SCRUTARIO_OCR_CONCURRENCY, defaultConcurrency)));
}
const OCR_MAX_CONCURRENCY = resolveOcrMaxConcurrency();
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_KEEP_FILES = 5;
const LOG_SESSION_ID = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
let logSequence = 0;
const OCR_CHECKPOINT_PERSIST_PAGES = positiveInteger(process.env.SCRUTARIO_OCR_CHECKPOINT_PERSIST_PAGES, 40);
const OCR_CHECKPOINT_PERSIST_MS = positiveInteger(process.env.SCRUTARIO_OCR_CHECKPOINT_PERSIST_MS, 30000);
const isScreenshotSmoke = Boolean(process.env.SCRUTARIO_SCREENSHOT_DIR);
const shouldShowSmokeWindow = isScreenshotSmoke || isFirstLaunchSmoke;
const PORTABLE_DATA_DIR = 'data';
const APP_DATA_MARKER = '.scrutario-owned';
const UPDATE_CONFIG_FILE = 'updates.json';
const UPDATE_PACKAGE_META_FILE = 'update-meta.json';
const UPDATE_RELEASE_MANIFEST_ASSET = 'scrutario-update.json';
let appPathsConfigured = false;
function fixedUpdateFeed() {
    const owner = String(process.env.SCRUTARIO_UPDATE_OWNER || UPDATE_FEED.owner || '').trim();
    const repo = String(process.env.SCRUTARIO_UPDATE_REPO || UPDATE_FEED.repo || '').trim();
    const channel = String(process.env.SCRUTARIO_UPDATE_CHANNEL || UPDATE_FEED.channel || 'latest').trim() || 'latest';
    const enabled = String(process.env.SCRUTARIO_UPDATE_ENABLED || '').trim()
        ? process.env.SCRUTARIO_UPDATE_ENABLED === '1'
        : Boolean(UPDATE_FEED.enabled);
    return {
        owner,
        repo,
        channel,
        enabled,
        checkIntervalMinutes: positiveInteger(process.env.SCRUTARIO_UPDATE_CHECK_MINUTES, positiveInteger(UPDATE_FEED.checkIntervalMinutes, 360))
    };
}
function configureAppPaths() {
    if (appPathsConfigured)
        return;
    app.setName('Scrutario');
    if (process.platform === 'win32') {
        app.setAppUserModelId('app.scrutario.desktop');
    }
    const userDataOverride = process.env.SCRUTARIO_USER_DATA_DIR;
    const portableRoot = app.isPackaged
        ? path.join(path.dirname(process.execPath), PORTABLE_DATA_DIR)
        : path.join(process.cwd(), 'data-dev');
    app.setPath('userData', userDataOverride || portableRoot);
    appPathsConfigured = true;
}
configureAppPaths();
function resolveAppIconPath() {
    const candidates = [
        path.join(process.resourcesPath || '', 'icon.ico'),
        path.join(process.resourcesPath || '', 'build', 'icon.ico'),
        path.join(process.resourcesPath || '', 'app.asar.unpacked', 'build', 'icon.ico'),
        path.join(__dirname, '..', '..', 'build', 'icon.ico')
    ];
    return candidates.find((candidate) => candidate && fsSync.existsSync(candidate)) || candidates[0];
}
function resolveAppIconPngPath() {
    const candidates = [
        path.join(process.resourcesPath || '', 'icon.png'),
        path.join(process.resourcesPath || '', 'build', 'icon.png'),
        path.join(process.resourcesPath || '', 'app.asar.unpacked', 'build', 'icon.png'),
        path.join(__dirname, '..', '..', 'build', 'icon.png')
    ];
    return candidates.find((candidate) => candidate && fsSync.existsSync(candidate)) || '';
}
function resolveStartupIconDataUri() {
    const candidates = [
        { file: resolveAppIconPngPath(), mime: 'image/png' },
        { file: resolveAppIconPath(), mime: 'image/x-icon' }
    ];
    for (const candidate of candidates) {
        if (!candidate.file || !fsSync.existsSync(candidate.file))
            continue;
        try {
            const data = fsSync.readFileSync(candidate.file).toString('base64');
            return `data:${candidate.mime};base64,${data}`;
        }
        catch {
            // Try the next icon candidate.
        }
    }
    return '';
}
function resolveStartupAnimationSvgMarkup() {
    const candidates = [
        path.join(process.resourcesPath || '', 'splash.svg'),
        path.join(process.resourcesPath || '', 'build', 'splash.svg'),
        path.join(process.resourcesPath || '', 'app.asar.unpacked', 'build', 'splash.svg'),
        path.join(__dirname, '..', '..', 'build', 'splash.svg')
    ];
    for (const candidate of candidates) {
        if (!candidate || !fsSync.existsSync(candidate))
            continue;
        try {
            const svg = fsSync.readFileSync(candidate, 'utf8').trim();
            if (/^<svg[\s>]/i.test(svg))
                return svg;
        }
        catch {
            // Try the next splash asset.
        }
    }
    return '';
}
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
    app.quit();
}
else {
    app.on('second-instance', () => {
        if (!mainWindow || mainWindow.isDestroyed())
            return;
        if (mainWindow.isMinimized())
            mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    });
}
function resolveBundledTrainingPackageDir() {
    if (process.env.SCRUTARIO_BUNDLED_TRAINING_PACKAGE_DIR) {
        return process.env.SCRUTARIO_BUNDLED_TRAINING_PACKAGE_DIR;
    }
    if (app.isPackaged && process.resourcesPath) {
        return path.join(process.resourcesPath, 'default_training_package');
    }
    return path.join(process.cwd(), 'assets', 'default-training-package');
}
function resolveBundledOcrPackagesDir() {
    if (process.env.SCRUTARIO_BUNDLED_OCR_PACKAGES_DIR) {
        return process.env.SCRUTARIO_BUNDLED_OCR_PACKAGES_DIR;
    }
    if (app.isPackaged && process.resourcesPath) {
        return path.join(process.resourcesPath, 'default_ocr');
    }
    return path.join(process.cwd(), 'vendor', 'umi-ocr');
}
function resolveBundledDocumentConverterPackageDir() {
    if (process.env.SCRUTARIO_BUNDLED_DOCUMENT_CONVERTER_DIR) {
        return process.env.SCRUTARIO_BUNDLED_DOCUMENT_CONVERTER_DIR;
    }
    if (app.isPackaged && process.resourcesPath) {
        return path.join(process.resourcesPath, 'default_document_converter');
    }
    return path.join(process.cwd(), 'assets', 'default-document-converter');
}
async function initLog() {
    const logsDir = path.join(app.getPath('userData'), 'logs');
    await fs.mkdir(logsDir, { recursive: true });
    logPath = path.join(logsDir, 'app.log');
    await rotateLogs(logsDir, logPath);
    await logInfo('app_start', {
        userData: app.getPath('userData'),
        exe: process.execPath,
        packaged: app.isPackaged,
        ocrMaxConcurrency: OCR_MAX_CONCURRENCY
    });
}
async function rotateLogs(logsDir, activeLogPath) {
    const stat = await fs.stat(activeLogPath).catch(() => null);
    if (stat && stat.size > LOG_MAX_BYTES) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fs.rename(activeLogPath, path.join(logsDir, `app-${stamp}.log`)).catch(() => { });
    }
    const files = await fs.readdir(logsDir, { withFileTypes: true }).catch(() => []);
    const rotated = [];
    for (const entry of files) {
        if (!entry.isFile() || !/^app-.+\.log$/.test(entry.name))
            continue;
        const fullPath = path.join(logsDir, entry.name);
        const fileStat = await fs.stat(fullPath).catch(() => null);
        if (fileStat)
            rotated.push({ path: fullPath, mtimeMs: fileStat.mtimeMs });
    }
    rotated.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of rotated.slice(LOG_KEEP_FILES)) {
        await fs.rm(file.path, { force: true }).catch(() => { });
    }
}
async function logInfo(event, details = {}) {
    if (!logPath)
        return;
    const recordDetails = details && typeof details === 'object' ? details : { value: details };
    const line = JSON.stringify({
        time: new Date().toISOString(),
        level: 'info',
        sessionId: LOG_SESSION_ID,
        seq: ++logSequence,
        pid: process.pid,
        event,
        taskId: recordDetails.taskId || recordDetails.documentId || recordDetails.packageId || recordDetails.modelId || '',
        resourceId: recordDetails.resourceId || recordDetails.documentId || recordDetails.packageId || recordDetails.datasetId || recordDetails.modelId || '',
        details: recordDetails
    });
    await fs.appendFile(logPath, `${line}\n`, 'utf8').catch(() => { });
}
async function logError(event, error, details = {}) {
    if (!logPath)
        return;
    const recordDetails = details && typeof details === 'object' ? details : { value: details };
    const line = JSON.stringify({
        time: new Date().toISOString(),
        level: 'error',
        sessionId: LOG_SESSION_ID,
        seq: ++logSequence,
        pid: process.pid,
        event,
        taskId: recordDetails.taskId || recordDetails.documentId || recordDetails.packageId || recordDetails.modelId || '',
        resourceId: recordDetails.resourceId || recordDetails.documentId || recordDetails.packageId || recordDetails.datasetId || recordDetails.modelId || '',
        message: error?.message || String(error),
        stack: error?.stack || '',
        details: recordDetails
    });
    await fs.appendFile(logPath, `${line}\n`, 'utf8').catch(() => { });
}
async function listLogFiles() {
    const logsDir = path.join(app.getPath('userData'), 'logs');
    const entries = await fs.readdir(logsDir, { withFileTypes: true }).catch(() => []);
    const files = [];
    for (const entry of entries) {
        if (!entry.isFile() || !/^app(?:-.+)?\.log$/.test(entry.name))
            continue;
        const fullPath = path.join(logsDir, entry.name);
        const stat = await fs.stat(fullPath).catch(() => null);
        if (!stat)
            continue;
        files.push({
            name: entry.name,
            path: fullPath,
            bytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            active: path.resolve(fullPath) === path.resolve(logPath)
        });
    }
    files.sort((a, b) => Number(b.active) - Number(a.active) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
    return {
        logsDir,
        activeLogPath: logPath,
        maxBytes: LOG_MAX_BYTES,
        keepFiles: LOG_KEEP_FILES,
        files
    };
}
async function clearOldLogFiles() {
    const snapshot = await listLogFiles();
    let removed = 0;
    for (const file of snapshot.files) {
        if (file.active)
            continue;
        await fs.rm(file.path, { force: true }).catch(() => { });
        removed += 1;
    }
    await logInfo('logs_clear_old', { removed });
    return { removed, ...(await listLogFiles()) };
}
let autoUpdaterConfigured = false;
let updateDownloadAbortController = null;
let updateDownloadCancelled = false;
let appUpdateState = {
    status: 'idle',
    message: '尚未检查更新',
    updateInfo: null,
    downloaded: false,
    progress: null,
    error: ''
};
function updateConfigPath() {
    return path.join(app.getPath('userData'), 'config', UPDATE_CONFIG_FILE);
}
function defaultUpdateConfig() {
    const feed = fixedUpdateFeed();
    return {
        enabled: feed.enabled,
        owner: feed.owner,
        repo: feed.repo,
        channel: feed.channel,
        autoDownload: false,
        checkIntervalMinutes: feed.checkIntervalMinutes
    };
}
function normalizeUpdateConfig(input = {}) {
    const defaults = defaultUpdateConfig();
    return {
        enabled: input.enabled === undefined ? Boolean(defaults.enabled) : Boolean(input.enabled),
        owner: String(input.owner || defaults.owner).trim(),
        repo: String(input.repo || defaults.repo).trim(),
        channel: String(input.channel || defaults.channel || 'latest').trim() || 'latest',
        autoDownload: Boolean(input.autoDownload ?? defaults.autoDownload),
        checkIntervalMinutes: defaults.checkIntervalMinutes,
        skipped: {
            app: String(input.skipped?.app || ''),
            packages: {
                ...(input.skipped?.packages && typeof input.skipped.packages === 'object' ? input.skipped.packages : {})
            }
        }
    };
}
function hasUpdateFeedConfig(config = {}) {
    return Boolean(String(config.owner || '').trim() && String(config.repo || '').trim());
}
async function readUpdateConfig() {
    const filePath = updateConfigPath();
    try {
        const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
        return normalizeUpdateConfig(parsed);
    }
    catch {
        return normalizeUpdateConfig();
    }
}
async function saveUpdateConfig(config) {
    const normalized = normalizeUpdateConfig(config);
    const filePath = updateConfigPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    await logInfo('app_update_config_save', {
        enabled: normalized.enabled,
        owner: normalized.owner,
        repo: normalized.repo,
        channel: normalized.channel,
        autoDownload: normalized.autoDownload
    });
    return normalized;
}
function updateCacheDir() {
    return path.join(app.getPath('userData'), 'cache', 'updates');
}
function updatePackageKey(kind, id) {
    return `${String(kind || '').trim()}:${String(id || '').trim()}`;
}
function normalizeReleaseVersion(value = '') {
    return String(value || '').trim().replace(/^v/i, '') || '';
}
function looksLikePackageVersion(value = '') {
    return /^v?\d+(?:\.\d+){1,2}(?:[-+][0-9A-Za-z.-]+)?$/.test(String(value || '').trim());
}
function installedPackageVersion(value = '') {
    const normalized = normalizeReleaseVersion(value);
    if (!normalized || /^(unknown|未知|null|undefined|n\/a|na)$/i.test(normalized) || !looksLikePackageVersion(normalized)) {
        return app.getVersion();
    }
    return normalized;
}
function beginUpdateDownloadSession() {
    if (updateDownloadAbortController)
        updateDownloadAbortController.abort();
    updateDownloadCancelled = false;
    updateDownloadAbortController = new AbortController();
    return updateDownloadAbortController;
}
function endUpdateDownloadSession(controller) {
    if (controller && updateDownloadAbortController === controller)
        updateDownloadAbortController = null;
}
function assertUpdateDownloadActive() {
    if (updateDownloadCancelled || updateDownloadAbortController?.signal?.aborted) {
        throw new Error('更新下载已取消');
    }
}
function parseComparableVersion(value = '') {
    const match = String(value || '').trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+.]([0-9A-Za-z.-]+))?/);
    if (!match)
        return null;
    return [match[1], match[2], match[3]].map((part) => Number(part || 0));
}
function versionIsNewer(remoteVersion, currentVersion) {
    const remote = normalizeReleaseVersion(remoteVersion);
    const current = normalizeReleaseVersion(currentVersion);
    if (!remote)
        return false;
    if (!current)
        return true;
    const remoteParts = parseComparableVersion(remote);
    const currentParts = parseComparableVersion(current);
    if (remoteParts && currentParts) {
        for (let index = 0; index < remoteParts.length; index += 1) {
            if (remoteParts[index] > currentParts[index])
                return true;
            if (remoteParts[index] < currentParts[index])
                return false;
        }
        return false;
    }
    return remote !== current;
}
function safeUpdateAssetName(value) {
    return path.basename(String(value || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')).slice(0, 160) || 'asset.bin';
}
function progressPercentFromPayload(payload = {}) {
    if (Number.isFinite(payload.percent))
        return Math.max(0, Math.min(100, Number(payload.percent)));
    const downloaded = Number(payload.downloaded || payload.transferred || 0);
    const total = Number(payload.total || 0);
    if (total > 0)
        return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
    return null;
}
async function fetchJson(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            'User-Agent': 'Scrutario-Updater',
            Accept: 'application/vnd.github+json',
            ...(options.headers || {})
        }
    });
    if (!response.ok)
        throw new Error(`GitHub 请求失败：HTTP ${response.status}`);
    return response.json();
}
async function fetchText(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: {
            'User-Agent': 'Scrutario-Updater',
            ...(options.headers || {})
        }
    });
    if (!response.ok)
        throw new Error(`GitHub 请求失败：HTTP ${response.status}`);
    return response.text();
}
async function fetchGitHubRelease(config) {
    const normalized = normalizeUpdateConfig(config);
    if (!hasUpdateFeedConfig(normalized)) {
        throw new Error('请先填写 GitHub Release 的 owner 和 repo');
    }
    const channel = normalized.channel || 'latest';
    const endpoint = channel === 'latest'
        ? `https://api.github.com/repos/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}/releases/latest`
        : `https://api.github.com/repos/${encodeURIComponent(normalized.owner)}/${encodeURIComponent(normalized.repo)}/releases/tags/${encodeURIComponent(channel)}`;
    return fetchJson(endpoint);
}
function releaseAssetMap(release = {}) {
    const map = new Map();
    for (const asset of Array.isArray(release.assets) ? release.assets : []) {
        if (!asset?.name)
            continue;
        map.set(String(asset.name).toLowerCase(), asset);
    }
    return map;
}
async function fetchReleasePackageManifest(release = {}) {
    const manifestAsset = (Array.isArray(release.assets) ? release.assets : [])
        .find((asset) => String(asset.name || '').toLowerCase() === UPDATE_RELEASE_MANIFEST_ASSET);
    if (!manifestAsset?.browser_download_url)
        return null;
    const text = await fetchText(manifestAsset.browser_download_url, {
        headers: { Accept: 'application/octet-stream' }
    });
    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object')
            return parsed;
    }
    catch (error) {
        throw new Error(`更新清单 ${UPDATE_RELEASE_MANIFEST_ASSET} 不是有效 JSON：${error.message}`);
    }
    return null;
}
async function inferReleasePackageEntries(release = {}) {
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const ocrPackages = ocrPackageManager ? await ocrPackageManager.list() : [];
    const entries = [];
    for (const asset of assets) {
        const assetName = String(asset.name || '');
        const lower = assetName.toLowerCase();
        if (lower.endsWith('.socr')) {
            const matched = ocrPackages.find((item) => {
                const id = String(item.id || '').toLowerCase();
                return lower.includes(id) || lower.includes(id.replace(/-/g, '_'));
            });
            if (matched) {
                entries.push({ kind: 'ocr', id: matched.id, name: matched.name, asset: assetName });
            }
        }
        else if (lower.endsWith('.sconv')) {
            entries.push({ kind: 'converter', id: 'document-layout-suite', name: '文档转换能力', asset: assetName });
        }
        else if (lower.endsWith('.strain')) {
            entries.push({ kind: 'training', id: 'scrutario-ocr-training', name: '训练能力包', asset: assetName });
        }
    }
    return entries;
}
async function resolveReleasePackageEntries(release = {}) {
    const manifest = await fetchReleasePackageManifest(release).catch((error) => {
        logError('app_update_manifest_fetch_failed', error).catch(() => { });
        return null;
    });
    const assetMap = releaseAssetMap(release);
    const releaseVersion = normalizeReleaseVersion(release.tag_name || release.name || '');
    const manifestPackages = Array.isArray(manifest?.packages) ? manifest.packages : [];
    const rawEntries = manifestPackages.length ? manifestPackages : await inferReleasePackageEntries(release);
    return rawEntries.map((entry) => {
        const kind = String(entry.kind || entry.type || '').trim();
        const id = String(entry.id || entry.packageId || '').trim();
        const assetName = String(entry.asset || entry.assetName || entry.file || '').trim();
        const asset = assetMap.get(assetName.toLowerCase()) || null;
        const version = normalizeReleaseVersion(entry.version || manifest?.version || releaseVersion);
        return {
            kind,
            id,
            name: entry.name || entry.packageName || id,
            version,
            assetName,
            assetUrl: entry.url || asset?.browser_download_url || '',
            size: Number(entry.size || asset?.size || 0),
            sha512: String(entry.sha512 || ''),
            notes: String(entry.notes || manifest?.notes || release.body || ''),
            releaseTag: String(release.tag_name || ''),
            releaseName: release.name || release.tag_name || '',
            releaseUrl: release.html_url || ''
        };
    }).filter((entry) => ['ocr', 'converter', 'training'].includes(entry.kind) && entry.id && entry.assetUrl);
}
async function findReleaseCapabilityPackage(kind, id) {
    const config = await readUpdateConfig();
    if (!config.owner || !config.repo)
        return null;
    const release = await fetchGitHubRelease(config);
    const entries = await resolveReleasePackageEntries(release);
    return entries.find((entry) => entry.kind === kind && entry.id === id) || null;
}
async function readPackageUpdateMeta(packageDir) {
    if (!packageDir)
        return {};
    try {
        return JSON.parse(await fs.readFile(path.join(packageDir, UPDATE_PACKAGE_META_FILE), 'utf8'));
    }
    catch {
        return {};
    }
}
async function writePackageUpdateMeta(packageDir, payload) {
    if (!packageDir)
        return;
    await fs.writeFile(path.join(packageDir, UPDATE_PACKAGE_META_FILE), `${JSON.stringify({
        ...payload,
        updatedAt: new Date().toISOString()
    }, null, 2)}\n`, 'utf8').catch(() => { });
}
async function ensureInstalledPackageUpdateMeta(packageDir, payload = {}) {
    if (!packageDir)
        return;
    const current = await readPackageUpdateMeta(packageDir);
    if (looksLikePackageVersion(current.version))
        return;
    await writePackageUpdateMeta(packageDir, {
        ...payload,
        version: app.getVersion(),
        source: current.source || 'bundled'
    });
}
async function ensureCurrentPackageVersionMeta() {
    const tasks = [];
    if (ocrPackageManager) {
        const packages = await ocrPackageManager.list().catch(() => []);
        for (const info of packages) {
            if (!info.installed || !info.packageDir)
                continue;
            tasks.push(ensureInstalledPackageUpdateMeta(info.packageDir, { kind: 'ocr', id: info.id }));
        }
    }
    if (documentConverterManager) {
        const info = await documentConverterManager.getInstalledInfo().catch(() => null);
        if (info?.installed && info.packageDir) {
            tasks.push(ensureInstalledPackageUpdateMeta(info.packageDir, { kind: 'converter', id: 'document-layout-suite' }));
        }
    }
    if (trainingManager) {
        const packages = await trainingManager.listTrainingPackages().catch(() => []);
        for (const info of packages) {
            if (!info.installed || !info.packageDir)
                continue;
            tasks.push(ensureInstalledPackageUpdateMeta(info.packageDir, { kind: 'training', id: 'scrutario-ocr-training' }));
        }
    }
    await Promise.all(tasks);
}
async function getCurrentCapabilityPackageInfo(kind, id) {
    if (kind === 'ocr') {
        const info = await ocrPackageManager.getInstalledInfo(id);
        const meta = await readPackageUpdateMeta(info.installed ? info.packageDir : '');
        return {
            id,
            kind,
            name: info.name || id,
            installed: Boolean(info.installed),
            currentVersion: info.installed ? installedPackageVersion(meta.version || info.version) : '',
            packageDir: info.installed ? info.packageDir : ''
        };
    }
    if (kind === 'converter') {
        const info = await documentConverterManager.getInstalledInfo();
        const meta = await readPackageUpdateMeta(info.installed ? info.packageDir : '');
        return {
            id: 'document-layout-suite',
            kind,
            name: info.name || '文档转换能力',
            installed: Boolean(info.installed),
            currentVersion: info.installed ? installedPackageVersion(meta.version || info.version) : '',
            packageDir: info.installed ? info.packageDir : ''
        };
    }
    if (kind === 'training') {
        const [info] = await trainingManager.listTrainingPackages();
        const meta = await readPackageUpdateMeta(info.installed ? info.packageDir : '');
        return {
            id: 'scrutario-ocr-training',
            kind,
            name: info.name || '训练能力包',
            installed: Boolean(info.installed),
            currentVersion: info.installed ? installedPackageVersion(meta.version || info.version) : '',
            packageDir: info.installed ? info.packageDir : ''
        };
    }
    return { id, kind, name: id, installed: false, currentVersion: '', packageDir: '' };
}
async function buildCapabilityUpdateList(options = {}) {
    const config = await readUpdateConfig();
    const release = await fetchGitHubRelease(config);
    const entries = await resolveReleasePackageEntries(release);
    const skippedPackages = config.skipped?.packages || {};
    const includeSkipped = Boolean(options.includeSkipped);
    const includeInstallable = Boolean(options.includeInstallable);
    const updates = [];
    for (const entry of entries) {
        let current;
        try {
            current = await getCurrentCapabilityPackageInfo(entry.kind, entry.id);
        }
        catch (error) {
            await logInfo('update_package_skip_unknown', { kind: entry.kind, id: entry.id, reason: error?.message || String(error) }).catch(() => { });
            continue;
        }
        const key = updatePackageKey(entry.kind, entry.id);
        const skipped = skippedPackages[key] && normalizeReleaseVersion(skippedPackages[key]) === entry.version;
        const updateAvailable = current.installed
            ? versionIsNewer(entry.version, current.currentVersion)
            : includeInstallable;
        if (!updateAvailable)
            continue;
        if (skipped && !includeSkipped)
            continue;
        updates.push({
            updateId: key,
            type: 'package',
            key,
            kind: entry.kind,
            id: entry.id,
            name: entry.name || current.name,
            version: entry.version,
            currentVersion: current.currentVersion,
            installed: current.installed,
            skipped: Boolean(skipped),
            assetName: entry.assetName,
            assetUrl: entry.assetUrl,
            size: entry.size,
            sha512: entry.sha512,
            notes: entry.notes,
            releaseTag: entry.releaseTag,
            releaseName: entry.releaseName,
            releaseUrl: entry.releaseUrl
        });
    }
    return { config, release, updates };
}
async function checkAllUpdates(options = {}) {
    const config = await readUpdateConfig();
    const release = await fetchGitHubRelease(config);
    const releaseVersion = normalizeReleaseVersion(release.tag_name || release.name || '');
    const skippedApp = normalizeReleaseVersion(config.skipped?.app || '');
    const updates = [];
    const appAssetNames = new Set((release.assets || []).map((asset) => String(asset.name || '').toLowerCase()));
    if (releaseVersion
        && versionIsNewer(releaseVersion, app.getVersion())
        && (options.includeSkipped || skippedApp !== releaseVersion)
        && appAssetNames.has('scrutario_setup.exe')) {
        updates.push({
            updateId: 'app',
            type: 'app',
            key: 'app',
            kind: 'app',
            id: 'app',
            name: 'Scrutario 主程序',
            version: releaseVersion,
            currentVersion: app.getVersion(),
            installed: true,
            skipped: skippedApp === releaseVersion,
            notes: release.body || '',
            releaseTag: release.tag_name || '',
            releaseName: release.name || release.tag_name || '',
            releaseUrl: release.html_url || ''
        });
    }
    const packageResult = await buildCapabilityUpdateList({
        includeSkipped: Boolean(options.includeSkipped),
        includeInstallable: Boolean(options.manual || options.includeInstallable)
    });
    updates.push(...packageResult.updates);
    const filtered = updates.filter((item) => options.includeSkipped || !item.skipped);
    publishAppUpdateState({
        status: filtered.length ? 'available' : 'current',
        message: filtered.length ? `发现 ${filtered.length} 项可更新内容` : '当前没有可更新内容',
        availableUpdates: filtered,
        error: ''
    });
    await logInfo('app_update_check_all_done', {
        release: release.tag_name || '',
        updates: filtered.map((item) => ({ type: item.type, kind: item.kind, id: item.id, version: item.version }))
    });
    return { ok: true, updates: filtered, state: { ...appUpdateState }, config, release: { tag: release.tag_name || '', name: release.name || '', url: release.html_url || '' } };
}
async function skipUpdateVersion(updateId, version) {
    const config = await readUpdateConfig();
    const normalizedVersion = normalizeReleaseVersion(version);
    if (!normalizedVersion)
        throw new Error('缺少要跳过的版本号');
    if (updateId === 'app') {
        config.skipped.app = normalizedVersion;
    }
    else {
        config.skipped.packages[String(updateId || '')] = normalizedVersion;
    }
    await saveUpdateConfig(config);
    await logInfo('app_update_skip_version', { updateId, version: normalizedVersion });
    return checkAllUpdates({ manual: true });
}
async function downloadGitHubAssetToCache(item, progressTitle = '能力包更新') {
    if (!item?.assetUrl)
        throw new Error('更新资产缺少下载地址');
    await fs.mkdir(updateCacheDir(), { recursive: true });
    const controller = beginUpdateDownloadSession();
    const targetName = safeUpdateAssetName(`${item.kind}-${item.id}-${item.version}-${item.assetName || 'package'}`);
    const destination = path.join(updateCacheDir(), targetName);
    await fs.rm(destination, { force: true }).catch(() => { });
    let response;
    try {
        response = await fetch(item.assetUrl, {
            signal: controller.signal,
            headers: {
                'User-Agent': 'Scrutario-Updater',
                Accept: 'application/octet-stream'
            }
        });
    }
    catch (error) {
        endUpdateDownloadSession(controller);
        if (updateDownloadCancelled || controller.signal.aborted)
            throw new Error('更新下载已取消');
        throw error;
    }
    if (!response.ok) {
        endUpdateDownloadSession(controller);
        throw new Error(`${progressTitle} 下载失败：HTTP ${response.status}`);
    }
    const total = Number(response.headers.get('content-length') || item.size || 0);
    const partPath = `${destination}.part`;
    await fs.rm(partPath, { force: true }).catch(() => { });
    const file = fsSync.createWriteStream(partPath);
    let downloaded = 0;
    try {
        for await (const chunk of response.body) {
            assertUpdateDownloadActive();
            file.write(Buffer.from(chunk));
            downloaded += chunk.length;
            publishAppUpdateState({
                status: 'downloading',
                message: total ? `${progressTitle} 下载 ${Math.round(downloaded / total * 100)}%` : `${progressTitle} 下载中`,
                progress: { percent: total ? Math.round(downloaded / total * 100) : null, downloaded, total }
            });
        }
        assertUpdateDownloadActive();
    }
    finally {
        await new Promise((resolve) => file.end(resolve));
        endUpdateDownloadSession(controller);
        if (updateDownloadCancelled || controller.signal.aborted) {
            await fs.rm(partPath, { force: true }).catch(() => { });
        }
    }
    if (updateDownloadCancelled || controller.signal.aborted)
        throw new Error('更新下载已取消');
    await fs.rename(partPath, destination);
    if (item.sha512) {
        const digest = crypto.createHash('sha512').update(await fs.readFile(destination)).digest('base64');
        if (digest !== item.sha512) {
            await fs.rm(destination, { force: true }).catch(() => { });
            throw new Error(`${progressTitle} 校验失败，请重新下载`);
        }
    }
    return destination;
}
async function installCapabilityUpdate(updateId) {
    const { updates } = await buildCapabilityUpdateList({ includeSkipped: true, includeInstallable: true });
    const item = updates.find((entry) => entry.updateId === updateId || entry.key === updateId);
    if (!item)
        throw new Error('没有找到对应的能力包更新');
    await logInfo('capability_update_install_start', { updateId, kind: item.kind, packageId: item.id, version: item.version });
    const archivePath = await downloadGitHubAssetToCache(item, `${item.name} 更新`);
    const progressPayload = (progress) => publishAppUpdateState({
        status: 'installing',
        message: progress.message || `正在安装 ${item.name}`,
        progress: { percent: progressPercentFromPayload(progress), ...progress }
    });
    if (item.kind === 'ocr') {
        await ocrPackageManager.importOfflinePackage(archivePath, (progress) => {
            sendOcrPackageProgress({ packageId: item.id, ...progress });
            progressPayload(progress);
        });
        const info = await ocrPackageManager.getInstalledInfo(item.id);
        await writePackageUpdateMeta(info.packageDir, { kind: item.kind, id: item.id, version: item.version, releaseTag: item.releaseTag, assetName: item.assetName });
    }
    else if (item.kind === 'converter') {
        await documentConverterManager.importOfflinePackage(archivePath, (progress) => {
            sendDocumentConverterProgress(progress);
            progressPayload(progress);
        });
        const info = await documentConverterManager.getInstalledInfo();
        await writePackageUpdateMeta(info.packageDir, { kind: item.kind, id: item.id, version: item.version, releaseTag: item.releaseTag, assetName: item.assetName });
    }
    else if (item.kind === 'training') {
        await trainingManager.importTrainingPackage(archivePath, (progress) => {
            sendTrainingProgress(progress);
            progressPayload(progress);
        });
        const [info] = await trainingManager.listTrainingPackages();
        await writePackageUpdateMeta(info.packageDir, { kind: item.kind, id: item.id, version: item.version, releaseTag: item.releaseTag, assetName: item.assetName });
    }
    else {
        throw new Error('不支持的能力包类型');
    }
    publishAppUpdateState({ status: 'downloaded', message: `${item.name} 已更新`, progress: { percent: 100 } });
    await logInfo('capability_update_install_done', { updateId, kind: item.kind, packageId: item.id, version: item.version });
    return checkAllUpdates({ manual: true });
}
function publishAppUpdateState(patch = {}) {
    appUpdateState = { ...appUpdateState, ...patch };
    const payload = { ...appUpdateState, appVersion: app.getVersion(), packaged: app.isPackaged };
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('appUpdate:progress', payload);
    }
    return payload;
}
function getAutoUpdater() {
    if (autoUpdater)
        return autoUpdater;
    const updaterModule = require('electron-updater');
    autoUpdater = updaterModule.autoUpdater;
    if (!autoUpdater)
        throw new Error('更新模块初始化失败');
    return autoUpdater;
}
function setupAutoUpdater() {
    const updater = getAutoUpdater();
    if (autoUpdaterConfigured)
        return updater;
    autoUpdaterConfigured = true;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.logger = null;
    updater.on('checking-for-update', () => {
        publishAppUpdateState({ status: 'checking', message: '正在检查 GitHub Release 更新', error: '' });
        logInfo('app_update_checking').catch(() => { });
    });
    updater.on('update-available', (info) => {
        publishAppUpdateState({ status: 'available', message: `发现新版本 ${info?.version || ''}`.trim(), updateInfo: info || null, downloaded: false, progress: null, error: '' });
        logInfo('app_update_available', { version: info?.version || '' }).catch(() => { });
    });
    updater.on('update-not-available', (info) => {
        publishAppUpdateState({ status: 'current', message: '当前已经是最新版本', updateInfo: info || null, downloaded: false, progress: null, error: '' });
        logInfo('app_update_not_available', { version: info?.version || '' }).catch(() => { });
    });
    updater.on('download-progress', (progress = {}) => {
        const percent = Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, progress.percent)) : 0;
        publishAppUpdateState({
            status: 'downloading',
            message: `正在下载更新 ${percent.toFixed(1)}%`,
            progress: {
                percent,
                transferred: progress.transferred || 0,
                total: progress.total || 0,
                bytesPerSecond: progress.bytesPerSecond || 0
            },
            error: ''
        });
    });
    updater.on('update-downloaded', (info) => {
        publishAppUpdateState({ status: 'downloaded', message: '更新已下载，重启后安装', updateInfo: info || appUpdateState.updateInfo, downloaded: true, progress: { percent: 100 }, error: '' });
        logInfo('app_update_downloaded', { version: info?.version || '' }).catch(() => { });
    });
    updater.on('error', (error) => {
        if (updateDownloadCancelled) {
            publishAppUpdateState({ status: 'cancelled', message: '更新下载已取消', progress: null, error: '' });
            return;
        }
        publishAppUpdateState({ status: 'error', message: '更新失败', error: error?.message || String(error) });
        logError('app_update_error', error).catch(() => { });
    });
    return updater;
}
async function configureAutoUpdaterFeed(config) {
    const updater = setupAutoUpdater();
    const normalized = normalizeUpdateConfig(config);
    updater.autoDownload = normalized.autoDownload;
    if (!hasUpdateFeedConfig(normalized))
        return false;
    updater.setFeedURL({
        provider: 'github',
        owner: normalized.owner,
        repo: normalized.repo,
        channel: normalized.channel,
        releaseType: 'release'
    });
    return true;
}
async function appUpdateSnapshot() {
    const config = await readUpdateConfig();
    return {
        config,
        state: { ...appUpdateState, appVersion: app.getVersion(), packaged: app.isPackaged },
        distFiles: ['Scrutario_Setup.exe', 'Scrutario_Setup.exe.blockmap', 'latest.yml', UPDATE_RELEASE_MANIFEST_ASSET, '*.socr', '*.sconv', '*.strain']
    };
}
async function checkForAppUpdates(options = {}) {
    const config = await readUpdateConfig();
    await configureAutoUpdaterFeed(config);
    if (!hasUpdateFeedConfig(config)) {
        return {
            ok: false,
            status: 'not_configured',
            message: '请先填写 GitHub Release 的 owner 和 repo',
            ...(await appUpdateSnapshot())
        };
    }
    if (!app.isPackaged) {
        return {
            ok: false,
            status: 'dev',
            message: '开发环境不会自动更新，打包后会从 GitHub Release 检查',
            ...(await appUpdateSnapshot())
        };
    }
    try {
        publishAppUpdateState({ status: 'checking', message: '正在检查更新', error: '' });
        const result = await getAutoUpdater().checkForUpdates();
        return { ok: true, result, ...(await appUpdateSnapshot()) };
    }
    catch (error) {
        await logError('app_update_check_failed', error);
        publishAppUpdateState({ status: 'error', message: '检查更新失败', error: error?.message || String(error) });
        if (options.silent)
            return { ok: false, error: error?.message || String(error), ...(await appUpdateSnapshot()) };
        throw error;
    }
}
async function downloadAppUpdate() {
    const controller = beginUpdateDownloadSession();
    const config = await readUpdateConfig();
    await configureAutoUpdaterFeed(config);
    if (!app.isPackaged) {
        return { ok: false, status: 'dev', message: '开发环境不能下载更新', ...(await appUpdateSnapshot()) };
    }
    publishAppUpdateState({ status: 'downloading', message: '正在下载更新', error: '' });
    try {
        await logInfo('app_update_download_start');
        const files = await getAutoUpdater().downloadUpdate();
        assertUpdateDownloadActive();
        return { ok: true, files, ...(await appUpdateSnapshot()) };
    }
    catch (error) {
        if (updateDownloadCancelled || controller.signal.aborted) {
            publishAppUpdateState({ status: 'cancelled', message: '更新下载已取消', progress: null, error: '' });
            await logInfo('app_update_download_cancelled').catch(() => { });
            return { ok: false, status: 'cancelled', message: '更新下载已取消', ...(await appUpdateSnapshot()) };
        }
        await logError('app_update_download_failed', error);
        publishAppUpdateState({ status: 'error', message: '下载更新失败', error: error?.message || String(error) });
        throw error;
    }
    finally {
        endUpdateDownloadSession(controller);
    }
}
async function cancelAppUpdateDownload() {
    updateDownloadCancelled = true;
    if (updateDownloadAbortController)
        updateDownloadAbortController.abort();
    const updater = getAutoUpdater();
    if (typeof updater.cancelDownload === 'function') {
        try {
            updater.cancelDownload();
        }
        catch (error) {
            await logError('app_update_cancel_download_failed', error).catch(() => { });
        }
    }
    publishAppUpdateState({ status: 'cancelled', message: '更新下载已取消', progress: null, error: '' });
    await logInfo('app_update_cancel_download').catch(() => { });
    return { ok: true, ...(await appUpdateSnapshot()) };
}
async function installDownloadedAppUpdate() {
    if (!appUpdateState.downloaded) {
        return { ok: false, status: 'not_downloaded', message: '更新尚未下载完成', ...(await appUpdateSnapshot()) };
    }
    await logInfo('app_update_install_requested');
    await shutdownBackgroundWorkForQuit();
    quitAfterOcrShutdown = true;
    getAutoUpdater().quitAndInstall(false, true);
    return { ok: true };
}
function maybeAutoCheckForUpdates() {
    if (isSmokeRun)
        return;
    setTimeout(async () => {
        const config = await readUpdateConfig();
        if (!config.enabled || !hasUpdateFeedConfig(config) || !app.isPackaged)
            return;
        await checkForAppUpdates({ silent: true });
    }, 4500).unref?.();
}
async function appendCorrectionTrainingSample(documentId, pageNumber, page) {
    const correctedText = String(page?.corrected_text || '').trim();
    const ocrText = String(page?.ocr_text || '').trim();
    if (!correctedText || correctedText === ocrText)
        return;
    const doc = await library.getDocument(documentId);
    if (!doc)
        return;
    const trainingDir = path.join(app.getPath('userData'), 'train', 'corrections');
    await fs.mkdir(trainingDir, { recursive: true });
    const sample = {
        type: 'correction',
        createdAt: new Date().toISOString(),
        documentId: Number(documentId),
        pageNumber: Number(pageNumber),
        title: doc.title || '',
        author: doc.author || '',
        dynasty: doc.dynasty || '',
        version: doc.version || '',
        sourcePath: doc.source_path || '',
        ocrText,
        correctedText,
        confidence: page.ocr_confidence ?? null,
        blocks: Array.isArray(page.ocr_blocks) ? page.ocr_blocks : []
    };
    await fs.appendFile(path.join(trainingDir, 'corrections.jsonl'), `${JSON.stringify(sample)}\n`, 'utf8');
}
process.on('uncaughtExceptionMonitor', (error) => {
    logError('uncaught_exception', error);
});
process.on('unhandledRejection', (error) => {
    logError('unhandled_rejection', error);
});
async function writeSmokeResult(payload) {
    if (!process.env.SCRUTARIO_SMOKE_OUT)
        return;
    await fs.writeFile(process.env.SCRUTARIO_SMOKE_OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}
function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function waitForSmokePdfPreview(timeoutMs = 8000) {
    await mainWindow.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const startedAt = Date.now();
      const check = () => {
        const status = document.querySelector('#pdfPreviewStatus');
        if (!status || status.hidden) {
          resolve(true);
          return;
        }
        if (Date.now() - startedAt >= ${Number(timeoutMs)}) {
          resolve(false);
          return;
        }
        setTimeout(check, 80);
      };
      check();
    });
  `).catch(() => false);
}
async function captureUiScreenshots() {
    if (!process.env.SCRUTARIO_SCREENSHOT_DIR)
        return [];
    const screenshotDir = process.env.SCRUTARIO_SCREENSHOT_DIR;
    await fs.mkdir(screenshotDir, { recursive: true });
    const captures = [];
    const captureToFile = async (filePath) => {
        let lastPng = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const image = await mainWindow.capturePage();
            const png = image.toPNG();
            lastPng = png;
            if (png.length >= 1000) {
                await fs.writeFile(filePath, png);
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 180));
        }
        await fs.writeFile(filePath, lastPng || Buffer.alloc(0));
    };
    const runScript = async (label, script) => {
        try {
            return await mainWindow.webContents.executeJavaScript(script);
        }
        catch (error) {
            throw new Error(`UI screenshot step "${label}" failed: ${error.message}`);
        }
    };
    const pages = [
        ['reader', '校对工作台'],
        ['settings', '设置']
    ];
    for (const [page, label] of pages) {
        await runScript(`open ${page}`, `
      setActivePage(${JSON.stringify(page)});
      document.body.dataset.capturePage = ${JSON.stringify(label)};
    `);
        const pageVisible = await runScript(`wait ${page} visible`, `
      new Promise((resolve) => {
        const expected = ${JSON.stringify(page)} + 'Page';
        const startedAt = Date.now();
        const check = () => {
          const active = document.querySelector('#' + expected);
          if (active && active.hidden === false) {
            resolve(true);
            return;
          }
          if (Date.now() - startedAt > 1800) {
            resolve(false);
            return;
          }
          setTimeout(check, 60);
        };
        check();
      });
    `);
        if (!pageVisible) {
            throw new Error(`UI screenshot page did not become visible: ${page}`);
        }
        const pageStateOk = await runScript(`verify ${page} shell state`, `
      (() => {
        if (${JSON.stringify(page)} === 'settings') {
          return document.body.classList.contains('settings-active')
            && document.querySelector('#settingsPage')?.hidden === false
            && document.querySelector('#readerPage')?.hidden === true;
        }
        return !document.body.classList.contains('settings-active')
          && document.querySelector('#readerPage')?.hidden === false;
      })();
    `);
        if (!pageStateOk) {
            throw new Error(`UI screenshot shell state mismatch: ${page}`);
        }
        await waitForSmokePdfPreview();
        await wait(page === 'settings' ? 320 : 120);
        const filePath = path.join(screenshotDir, `${page}.png`);
        await captureToFile(filePath);
        captures.push(filePath);
        if (page === 'reader') {
            const emptyMoreCaptured = await runScript('open empty reader more menu capture', `
        (async () => {
          const savedDocumentId = state.currentDocument?.id || null;
          const savedPage = state.currentPage || 1;
          state.currentDocument = null;
          state.currentPageData = null;
          updateActionStates();
          const menu = document.querySelector('.toolbar-more-menu');
          if (!menu) return false;
          menu.open = true;
          if (typeof positionToolbarMoreMenu === 'function') positionToolbarMoreMenu();
          await new Promise((resolve) => setTimeout(resolve, 140));
          const popover = document.querySelector('.toolbar-more-popover');
          const rect = popover?.getBoundingClientRect?.();
          window.__smokeEmptyMoreRestore = { savedDocumentId, savedPage };
          return Boolean(rect && rect.width > 170 && rect.height > 120);
        })();
      `);
            if (emptyMoreCaptured) {
                const emptyMoreFilePath = path.join(screenshotDir, 'reader-empty-more-menu.png');
                await captureToFile(emptyMoreFilePath);
                captures.push(emptyMoreFilePath);
                await runScript('restore empty reader more menu capture', `
          (async () => {
            const restore = window.__smokeEmptyMoreRestore || {};
            document.querySelector('.toolbar-more-menu')?.removeAttribute('open');
            if (restore.savedDocumentId) await selectDocument(restore.savedDocumentId, restore.savedPage || 1, 'reader');
            delete window.__smokeEmptyMoreRestore;
            await new Promise((resolve) => setTimeout(resolve, 180));
          })();
        `);
            }
            const menuOpened = await runScript('open library context menu', `
        const item = document.querySelector('.document-item');
        if (item) {
          const rect = item.getBoundingClientRect();
          item.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 24,
            clientY: rect.top + 24
          }));
          true;
        } else {
          false;
        }
      `);
            if (menuOpened) {
                await wait(120);
                const menuFilePath = path.join(screenshotDir, 'library-context-menu.png');
                await captureToFile(menuFilePath);
                captures.push(menuFilePath);
                await runScript('close library context menu', 'hideContextMenu();');
            }
            const fullscreenCaptured = await runScript('open reader fullscreen capture', `
        (async () => {
          if (typeof syncReaderFullscreenState !== 'function') return false;
          syncReaderFullscreenState(true);
          await new Promise((resolve) => setTimeout(resolve, 320));
          const button = document.querySelector('#readerFullscreenButton');
          const rect = button?.getBoundingClientRect?.();
          return Boolean(document.body.classList.contains('reader-fullscreen') && rect && rect.width >= 88 && rect.height >= 30);
        })();
      `);
            if (fullscreenCaptured) {
                const fullscreenPath = path.join(screenshotDir, 'reader-fullscreen.png');
                await captureToFile(fullscreenPath);
                captures.push(fullscreenPath);
                await runScript('exit reader fullscreen capture', `
          syncReaderFullscreenState(false);
          hideContextMenu();
          new Promise((resolve) => setTimeout(resolve, 220));
        `);
            }
            const bookmarkCaptured = await runScript('open bookmark rail capture', `
        (async () => {
          if (!state.currentDocument || !window.scrutario?.bookmarks) return false;
          syncReaderFullscreenState(false);
          hideContextMenu();
          await window.scrutario.bookmarks.create({
            documentId: state.currentDocument.id,
            pageNumber: state.currentPage,
            name: '截图检查书签',
            color: '#f59e0b',
            notes: '用于检查书签侧栏'
          });
          await refreshBookmarks();
          setRailMode('bookmarks');
          await new Promise((resolve) => setTimeout(resolve, 180));
          return Boolean(document.querySelector('#railBookmarksCard')?.classList.contains('active') && document.querySelector('.bookmark-item'));
        })();
      `);
            if (bookmarkCaptured) {
                const bookmarkPath = path.join(screenshotDir, 'sidebar-bookmarks.png');
                await captureToFile(bookmarkPath);
                captures.push(bookmarkPath);
            }
            const immersiveCaptured = await runScript('open immersive capture', `
        (async () => {
          if (typeof enterImmersiveReader !== 'function') return false;
          syncReaderFullscreenState(false);
          hideContextMenu();
          await enterImmersiveReader();
          await new Promise((resolve) => setTimeout(resolve, 700));
          return Boolean(document.body.classList.contains('immersive-active') && document.querySelector('.immersive-pane canvas')?.width > 0);
        })();
      `);
            if (immersiveCaptured) {
                const immersivePath = path.join(screenshotDir, 'immersive-reader.png');
                await captureToFile(immersivePath);
                captures.push(immersivePath);
                await runScript('exit immersive capture', `exitImmersiveReader();`);
            }
        }
        if (page === 'settings') {
            await runScript('scroll settings lower', `
        const settings = document.querySelector('.settings-shell');
        if (settings) settings.scrollTop = settings.scrollHeight;
      `);
            await wait(160);
            const lowerFilePath = path.join(screenshotDir, 'settings-storage-logs.png');
            await captureToFile(lowerFilePath);
            captures.push(lowerFilePath);
        }
    }
    if (process.env.SCRUTARIO_SMOKE_IMPORT_FILE) {
        const converterDialogCaptured = await runScript('open converter dialog', `
      (async () => {
        setActivePage('reader');
        const filePath = ${JSON.stringify(process.env.SCRUTARIO_SMOKE_IMPORT_FILE)};
        if (typeof openImportDialogWithFiles === 'function') {
          openImportDialogWithFiles([filePath]);
        } else {
          const summary = document.querySelector('#importFileSummary');
          const title = document.querySelector('#importTitle');
          if (summary) summary.textContent = '已选择：' + filePath;
          if (title) title.value = filePath.split(/[\\\\/]/).pop().replace(/\\.[^.]+$/i, '');
          document.querySelector('#importDialog')?.showModal();
        }
        await new Promise((resolve) => setTimeout(resolve, 900));
        return Boolean(document.querySelector('#documentConverterDialog')?.open);
      })();
    `);
        if (converterDialogCaptured) {
            await wait(300);
            const filePath = path.join(screenshotDir, 'document-converter-dialog.png');
            await captureToFile(filePath);
            captures.push(filePath);
        }
        await runScript('continue to import metadata dialog', `
      (async () => {
        if (document.querySelector('#documentConverterDialog')?.open && typeof continueDocumentConverterImport === 'function') {
          continueDocumentConverterImport();
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
        return true;
      })();
    `);
        const importWizardWindow = BrowserWindow.getAllWindows()
            .find((win) => {
            const id = safeWindowWebContentsId(win);
            return id !== null
                && win !== mainWindow
                && win !== trainingWindow
                && (importWizardSessions.has(id) || importFlowSessions.has(id));
        });
        const importDialogCaptured = importWizardWindow
            || await runScript('check legacy import metadata dialog', `Boolean(document.querySelector('#importDialog')?.open);`);
        if (importDialogCaptured) {
            const filePath = path.join(screenshotDir, 'import-dialog.png');
            const importWizardContents = safeWindowWebContents(importWizardWindow);
            const importWizardId = safeWindowWebContentsId(importWizardWindow);
            if (importWizardWindow && importWizardContents && importWizardId !== null) {
                const image = await importWizardContents.capturePage();
                await fs.writeFile(filePath, image.toPNG());
                const settleImportWizard = importWizardSessions.get(importWizardId) || importFlowSessions.get(importWizardId);
                if (typeof settleImportWizard === 'function')
                    settleImportWizard({ id: 'cancel' });
            }
            else {
                await captureToFile(filePath);
                await runScript('close import dialog', `document.querySelector('#importDialog')?.close();`);
            }
            captures.push(filePath);
            const layoutPreviewCaptured = await runScript('import layout PDF document preview', `
        (async () => {
          const originalId = state.currentDocument?.id || null;
          window.__smokeOriginalDocumentId = originalId;
          const imported = await window.scrutario.documents.importPdf({
            files: [${JSON.stringify(process.env.SCRUTARIO_SMOKE_IMPORT_FILE)}],
            autoOcr: false,
            documentImportMode: 'layout-pdf',
            metadata: { title: 'Word 排版转换测试', author: '测试' }
          });
          const importedId = imported.find((item) => item.id && !item.error)?.id;
          if (!importedId) return false;
          await loadDocuments();
          await selectDocument(importedId, 1, 'reader');
          await new Promise((resolve) => setTimeout(resolve, 900));
          const preview = document.querySelector('#textSourcePreview');
          const canvas = document.querySelector('#pdfCanvas');
          return Boolean(state.currentDocument?.import_mode === 'layout-pdf' && preview?.hidden && canvas && !canvas.hidden);
        })();
      `);
            if (!layoutPreviewCaptured) {
                throw new Error('Layout PDF document preview smoke failed.');
            }
            await waitForSmokePdfPreview();
            await wait(120);
            const previewFilePath = path.join(screenshotDir, 'layout-pdf-preview.png');
            await captureToFile(previewFilePath);
            captures.push(previewFilePath);
            await runScript('restore original document after layout preview', `
        (async () => {
          if (window.__smokeOriginalDocumentId) {
            await selectDocument(window.__smokeOriginalDocumentId, 1, 'reader');
          }
        })();
      `);
        }
    }
    await runScript('open reader dark', `
    setActivePage('reader');
    applyTheme('dark');
  `);
    await waitForSmokePdfPreview();
    await wait(120);
    const darkFilePath = path.join(screenshotDir, 'reader-dark.png');
    await captureToFile(darkFilePath);
    captures.push(darkFilePath);
    await runScript('open settings dark', `setActivePage('settings');`);
    await wait(160);
    const settingsDarkFilePath = path.join(screenshotDir, 'settings-dark.png');
    await captureToFile(settingsDarkFilePath);
    captures.push(settingsDarkFilePath);
    await runScript('open update settings capture', `
    setActivePage('settings');
    setSettingsSection('updates');
  `);
    await wait(160);
    const settingsUpdatesFilePath = path.join(screenshotDir, 'settings-updates.png');
    await captureToFile(settingsUpdatesFilePath);
    captures.push(settingsUpdatesFilePath);
    const updatePromptCaptured = await runScript('open update prompt capture', `
    (() => {
      state.availableUpdates = [
        {
          updateId: 'app',
          type: 'app',
          name: 'Scrutario',
          name: 'PaddleOCR PP-OCRv5',
          currentVersion: '0.1.0',
          version: '0.1.1',
          installed: true,
          notes: '更新说明：修复更新弹窗横向滚动、能力包版本误报和下载取消流程。这里故意放入较长文本，用来验证内容会自动换行并且不会出现横向滑块。'
        },
        {
          updateId: 'ocr:paddle-ppocrv5',
          type: 'package',
          kind: 'ocr',
          name: 'PaddleOCR PP-OCRv5',
          currentVersion: '0.1.0',
          version: '0.1.1',
          installed: true
        }
      ];
      renderUpdatePromptList();
      document.querySelector('#updatePromptDialog')?.showModal();
      const list = document.querySelector('#updatePromptList');
      return Boolean(
        document.querySelector('#updatePromptDialog')?.open
        && document.querySelectorAll('.update-prompt-item').length === 2
        && !document.querySelector('.update-prompt-release-notes')
        && !document.querySelector('.update-prompt-actions')
        && list
        && list.scrollWidth <= list.clientWidth + 1
      );
    })();
  `);
    if (!updatePromptCaptured) {
        throw new Error('Update prompt smoke failed.');
    }
    await wait(160);
    const updatePromptFilePath = path.join(screenshotDir, 'update-prompt.png');
    await captureToFile(updatePromptFilePath);
    captures.push(updatePromptFilePath);
    await runScript('close update prompt capture', `document.querySelector('#updatePromptDialog')?.close();`);
    const scanRulesDialogDarkCaptured = await runScript('open scan rules dark', `
    (async () => {
      setActivePage('reader');
      await new Promise((resolve) => setTimeout(resolve, 260));
      if (typeof beginOcrWithRuleReview === 'function') {
        beginOcrWithRuleReview();
      } else if (typeof openScanRulesDialog === 'function') {
        openScanRulesDialog();
      } else {
        document.querySelector('#scanRulesButton')?.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 320));
      return Boolean(document.querySelector('#scanRulesDialog')?.open);
    })();
  `);
    if (scanRulesDialogDarkCaptured) {
        const filePath = path.join(screenshotDir, 'scan-rules-dialog-dark.png');
        await captureToFile(filePath);
        captures.push(filePath);
        await runScript('close scan rules dark', `document.querySelector('#scanRulesDialog')?.close();`);
    }
    await runScript('restore light theme', `applyTheme('light');`);
    const scanRulesDialogCaptured = await runScript('open scan rules light', `
    (async () => {
      setActivePage('reader');
      await new Promise((resolve) => setTimeout(resolve, 260));
      if (typeof beginOcrWithRuleReview === 'function') {
        beginOcrWithRuleReview();
      } else if (typeof openScanRulesDialog === 'function') {
        openScanRulesDialog();
      } else {
        document.querySelector('#scanRulesButton')?.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 320));
      return Boolean(document.querySelector('#scanRulesDialog')?.open);
    })();
  `);
    if (scanRulesDialogCaptured) {
        const filePath = path.join(screenshotDir, 'scan-rules-dialog.png');
        await captureToFile(filePath);
        captures.push(filePath);
        const regionMenuCaptured = await runScript('open scan region context menu', `
      const box = document.querySelector('.rule-box.include');
      if (box) {
        const rect = box.getBoundingClientRect();
        box.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect.left + Math.min(18, Math.max(6, rect.width / 2)),
          clientY: rect.top + Math.min(18, Math.max(6, rect.height / 2))
        }));
        !document.querySelector('#scanRegionContextMenu')?.hidden;
      } else {
        false;
      }
    `);
        if (regionMenuCaptured) {
            await wait(120);
            const menuFilePath = path.join(screenshotDir, 'scan-rules-region-menu.png');
            await captureToFile(menuFilePath);
            captures.push(menuFilePath);
            await runScript('close scan region context menu', 'closeScanRegionContextMenu();');
        }
        await runScript('open ocr profile dialog', `
      state.wizardStepTransition = true;
      document.querySelector('#scanRulesDialog')?.close();
      state.wizardStepTransition = false;
      openOcrProfileDialog({ documentIds: [state.currentDocument?.id].filter(Boolean) });
    `);
        await wait(420);
    }
    const profileDialogCaptured = await runScript('check ocr profile dialog', `
    Boolean(document.querySelector('#ocrProfileDialog')?.open);
  `);
    if (profileDialogCaptured) {
        const filePath = path.join(screenshotDir, 'ocr-profile-dialog.png');
        await captureToFile(filePath);
        captures.push(filePath);
        await runScript('close ocr profile dialog', `document.querySelector('#ocrProfileDialog')?.close();`);
    }
    const trainingDialogCaptured = await runScript('open training window', `
    (async () => {
      document.querySelector('#ocrProfileDialog')?.close();
      document.querySelector('#scanRulesDialog')?.close();
      document.querySelector('#importDialog')?.close();
      setActivePage('reader');
      if (typeof openTrainingDialog !== 'function') return false;
      await openTrainingDialog();
      await new Promise((resolve) => setTimeout(resolve, 360));
      return Boolean(window.scrutario?.training?.window);
    })();
  `);
    if (trainingDialogCaptured && trainingWindow && !trainingWindow.isDestroyed()) {
        const filePath = path.join(screenshotDir, 'training-dialog.png');
        const image = await trainingWindow.webContents.capturePage();
        await fs.writeFile(filePath, image.toPNG());
        captures.push(filePath);
        trainingWindow.close();
    }
    const searchCaptured = await runScript('perform sidebar search', `
    (async () => {
      setActivePage('reader');
      const input = document.querySelector('#searchInput');
      if (!input || typeof runSearch !== 'function') return { ok: false, reason: 'missing search input' };
      input.value = '大学';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const startedAt = Date.now();
      while (Date.now() - startedAt < 4000) {
        const countText = document.querySelector('#resultCount')?.textContent || '';
        const resultCount = document.querySelectorAll('#resultsList .result-item').length;
        const empty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
        if ((resultCount > 0 || empty) && !countText.includes('检索中')) {
          return { ok: true, resultCount, empty, countText };
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      const countText = document.querySelector('#resultCount')?.textContent || '';
      const resultCount = document.querySelectorAll('#resultsList .result-item').length;
      const empty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
      return { ok: false, resultCount, empty, countText };
    })();
  `);
    if (searchCaptured?.ok) {
        await runScript('wait sidebar search results', `
      new Promise((resolve) => {
        const startedAt = Date.now();
        const check = () => {
          const countText = document.querySelector('#resultCount')?.textContent || '';
          const hasResult = Boolean(document.querySelector('#resultsList .result-item'));
          const hasEmpty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
          if (hasResult || hasEmpty || !countText.includes('检索中') || Date.now() - startedAt > 2500) {
            resolve(true);
            return;
          }
          setTimeout(check, 80);
        };
        check();
      });
    `);
        const filePath = path.join(screenshotDir, 'sidebar-search.png');
        await captureToFile(filePath);
        captures.push(filePath);
        if (searchCaptured.resultCount > 0) {
            const jumpHighlighted = await runScript('click sidebar search result and verify highlight', `
      (async () => {
        const first = document.querySelector('#resultsList .result-item');
        if (!first) return false;
        first.click();
        await new Promise((resolve) => setTimeout(resolve, 700));
        const mark = document.querySelector('#readingView mark.search-hit');
        return Boolean(mark && mark.textContent.includes('大学') && !document.querySelector('#readingView')?.hidden);
      })();
    `);
            if (!jumpHighlighted) {
                throw new Error('Search result jump highlight smoke failed.');
            }
            const highlightFilePath = path.join(screenshotDir, 'search-jump-highlight.png');
            await captureToFile(highlightFilePath);
            captures.push(highlightFilePath);
        }
        const categoryCaptured = await runScript('switch sidebar category card', `
      (async () => {
        document.querySelector('#railCategoryTab')?.click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const categoryCard = document.querySelector('#railCategoryCard');
        const searchCard = document.querySelector('#railSearchCard');
        return Boolean(
          categoryCard?.classList.contains('active')
          && !searchCard?.classList.contains('active')
          && getComputedStyle(categoryCard).display !== 'none'
          && getComputedStyle(searchCard).display === 'none'
        );
      })();
    `);
        if (!categoryCaptured) {
            throw new Error('Sidebar category card smoke failed.');
        }
        const categoryFilePath = path.join(screenshotDir, 'sidebar-category.png');
        await captureToFile(categoryFilePath);
        captures.push(categoryFilePath);
    }
    else {
        throw new Error(`Sidebar search smoke failed: ${JSON.stringify(searchCaptured)}`);
    }
    return captures;
}
async function runLargePdfUiResponsivenessSmoke(pdfPath) {
    return mainWindow.webContents.executeJavaScript(`
    (async () => {
      const pdfPath = ${JSON.stringify(pdfPath)};
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      let lastTick = performance.now();
      let maxTickGapMs = 0;
      let tickCount = 0;
      let stop = false;
      let maxIpcMs = 0;
      let ipcSamples = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        maxTickGapMs = Math.max(maxTickGapMs, now - lastTick);
        lastTick = now;
        tickCount += 1;
      }, 50);
      const ipcProbe = (async () => {
        while (!stop) {
          const started = performance.now();
          await window.scrutario.documents.list();
          maxIpcMs = Math.max(maxIpcMs, performance.now() - started);
          ipcSamples += 1;
          await sleep(120);
        }
      })();
      const started = performance.now();
      const imported = await window.scrutario.documents.importPdf({
        files: [pdfPath],
        autoOcr: false,
        metadata: {
          title: '千页竖排卡顿测试',
          author: '测试'
        }
      });
      const importedId = imported.find((item) => item.id && !item.error)?.id;
      if (importedId && typeof selectDocument === 'function') {
        await selectDocument(importedId, 1, 'reader');
        await sleep(900);
        if (typeof goToPage === 'function') {
          await goToPage(120);
          await sleep(900);
          await goToPage(260);
          await sleep(900);
        }
      }
      stop = true;
      clearInterval(timer);
      await ipcProbe.catch(() => {});
      return {
        importAndPreviewMs: Math.round(performance.now() - started),
        maxTickGapMs: Math.round(maxTickGapMs),
        tickCount,
        maxIpcMs: Math.round(maxIpcMs),
        ipcSamples,
        imported
      };
    })();
  `, true);
}
async function runUiInteractionSmoke() {
    console.log('[smoke-ui] drag probe start');
    const dragProbeStart = mainWindow.getPosition();
    const dragProbeSizeStart = mainWindow.getSize();
    const dragProbeContentSizeStart = mainWindow.getContentSize();
    const dragProbeContentBoundsStart = mainWindow.getContentBounds();
    await mainWindow.webContents.executeJavaScript(`
    (() => {
      const target = document.querySelector('.topbar');
      if (!target) throw new Error('missing topbar for native window drag probe');
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: rect.left + 28,
        clientY: rect.top + Math.min(28, rect.height / 2),
        screenX: 260,
        screenY: 220
      }));
      window.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: rect.left + 58,
        clientY: rect.top + Math.min(44, rect.height / 2 + 16),
        screenX: 290,
        screenY: 236
      }));
      window.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: rect.left + 58,
        clientY: rect.top + Math.min(44, rect.height / 2 + 16),
        screenX: 290,
        screenY: 236
      }));
      return true;
    })();
  `, true);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const dragProbeEnd = mainWindow.getPosition();
    const dragProbeSizeEnd = mainWindow.getSize();
    const dragProbeContentSizeEnd = mainWindow.getContentSize();
    mainWindow.setContentBounds(dragProbeContentBoundsStart, false);
    if (Math.abs(dragProbeEnd[0] - dragProbeStart[0]) < 8 || Math.abs(dragProbeEnd[1] - dragProbeStart[1]) < 4) {
        throw new Error(`main window native drag probe failed: ${JSON.stringify({ dragProbeStart, dragProbeEnd })}`);
    }
    if (Math.abs(dragProbeSizeEnd[0] - dragProbeSizeStart[0]) > 1 || Math.abs(dragProbeSizeEnd[1] - dragProbeSizeStart[1]) > 1) {
        throw new Error(`main window drag resized the window frame: ${JSON.stringify({ dragProbeSizeStart, dragProbeSizeEnd, dragProbeContentSizeStart, dragProbeContentSizeEnd })}`);
    }
    console.log('[smoke-ui] app dialog probe start');
    const dialogPromise = mainWindow.webContents.executeJavaScript(`
    window.scrutario.dialogs.show({
      title: 'Smoke Dialog',
      message: 'Dialog center check',
      buttons: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'ok', label: 'OK', role: 'primary' }
      ],
      defaultId: 'ok',
      cancelId: 'cancel'
    })
  `, true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const appDialogWindow = BrowserWindow.getAllWindows()
        .find((win) => {
        const contents = safeWindowWebContents(win);
        return win !== mainWindow && win !== trainingWindow && Boolean(contents?.getURL().startsWith('data:text/html'));
    });
    if (!appDialogWindow) {
        const windows = BrowserWindow.getAllWindows().map((win) => ({
            id: win.id,
            destroyed: win.isDestroyed(),
            visible: !win.isDestroyed() && win.isVisible(),
            url: safeWindowWebContents(win)?.getURL().slice(0, 80) || ''
        }));
        throw new Error(`app-owned dialog window was not created: ${JSON.stringify(windows)}`);
    }
    const appDialogContents = safeWindowWebContents(appDialogWindow);
    if (!appDialogContents)
        throw new Error('app-owned dialog webContents was destroyed before verification');
    if (appDialogContents.isLoading()) {
        await Promise.race([
            new Promise((resolve) => appDialogContents.once('did-finish-load', resolve)),
            new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
    }
    const dialogBounds = appDialogWindow.getBounds();
    const display = screen.getDisplayMatching(dialogBounds);
    const workArea = display.workArea || display.bounds;
    if (dialogBounds.x < workArea.x
        || dialogBounds.y < workArea.y
        || dialogBounds.x + dialogBounds.width > workArea.x + workArea.width
        || dialogBounds.y + dialogBounds.height > workArea.y + workArea.height) {
        throw new Error(`app-owned dialog is not inside the visible screen: ${JSON.stringify({ dialogBounds, workArea })}`);
    }
    const settleAppDialog = appDialogSessions.get(appDialogContents.id);
    if (typeof settleAppDialog !== 'function') {
        throw new Error('app-owned dialog session was not registered');
    }
    settleAppDialog('ok');
    const dialogResult = await Promise.race([
        dialogPromise,
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('app-owned dialog response timed out')), 2500))
    ]);
    if (dialogResult?.id !== 'ok')
        throw new Error(`app-owned dialog returned wrong result: ${JSON.stringify(dialogResult)}`);
    console.log('[smoke-ui] renderer interaction probe start');
    const result = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const assert = (condition, message) => {
        if (!condition) throw new Error(message);
      };
      const dispatchPointer = (target, type, x, y, options = {}) => {
        const event = new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 11,
          pointerType: 'mouse',
          button: options.button ?? 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        });
        target.dispatchEvent(event);
      };
      const dispatchDrag = (target, x1, y1, x2, y2, options = {}) => {
        dispatchPointer(target, 'pointerdown', x1, y1, options);
        dispatchPointer(document.querySelector('#ruleCanvas'), 'pointermove', x2, y2, options);
        dispatchPointer(document.querySelector('#ruleCanvas'), 'pointerup', x2, y2, options);
      };
      const keydown = (key, options = {}) => {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key,
          code: options.code || key,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        }));
      };
      const keyup = (key, options = {}) => {
        window.dispatchEvent(new KeyboardEvent('keyup', {
          bubbles: true,
          cancelable: true,
          key,
          code: options.code || key,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        }));
      };
      const clickAt = (target, x, y) => {
        target.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: x,
          clientY: y
        }));
      };
      const contextMenu = (target, x, y) => {
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: x,
          clientY: y
        }));
      };
      const profile = () => getActiveScanProfile();
      const regions = () => profile().regions || [];
      const appRegion = (selector) => {
        const element = document.querySelector(selector);
        assert(element, 'missing drag audit target: ' + selector);
        const style = getComputedStyle(element);
        return style.getPropertyValue('-webkit-app-region') || style.webkitAppRegion || '';
      };
      const pseudoAppRegion = (selector, pseudo) => {
        const element = document.querySelector(selector);
        assert(element, 'missing pseudo drag audit target: ' + selector);
        const style = getComputedStyle(element, pseudo);
        return style.getPropertyValue('-webkit-app-region') || style.webkitAppRegion || '';
      };

      setActivePage('reader');
      await sleep(250);
      assert(state.currentDocument, 'no current document for UI interaction smoke');
      assert(typeof window.scrutario?.app?.windowDrag?.start === 'function', 'manual window drag bridge is missing');
      assert(document.querySelector('#windowDragStrip'), 'manual titlebar drag strip is missing');
      assert(appRegion('#windowDragStrip') === 'drag', 'top titlebar drag strip must use CSS app-region drag');
      assert(pseudoAppRegion('body', '::before') === 'drag', 'top titlebar pseudo region must be draggable');
      assert(appRegion('.topbar') === 'drag', 'main activity rail background should be draggable');
      assert(appRegion('.document-strip') === 'no-drag', 'document header should use manual drag, not CSS app-region drag');
      assert(appRegion('.reader-toolbar') === 'no-drag', 'reader toolbar should use manual drag, not CSS app-region drag');
      assert(appRegion('#prevPageButton') === 'no-drag', 'reader toolbar controls should not drag the window');
      const primarySmokeDocument = state.documents.find((doc) => doc.title === '交互验收样本') || state.documents[0];
      if (primarySmokeDocument && state.currentDocument.id !== primarySmokeDocument.id) {
        await selectDocument(primarySmokeDocument.id, 1, 'reader');
        await sleep(250);
      }
      const savedDocumentForMoreMenu = state.currentDocument;
      const savedPageDataForMoreMenu = state.currentPageData;
      const savedPageForMoreMenu = state.currentPage || 1;
      state.currentDocument = null;
      state.currentPageData = null;
      updateActionStates();
      const moreMenu = document.querySelector('.toolbar-more-menu');
      moreMenu.open = true;
      await sleep(80);
      const morePopover = document.querySelector('.toolbar-more-popover');
      const moreLabels = [...morePopover.querySelectorAll('button')].map((button) => button.textContent.trim());
      const moreRect = morePopover.getBoundingClientRect();
      const moreDebug = JSON.stringify({
        open: moreMenu.open,
        width: Math.round(moreRect.width),
        height: Math.round(moreRect.height),
        display: getComputedStyle(morePopover).display,
        position: getComputedStyle(morePopover).position,
        overflow: getComputedStyle(morePopover.parentElement).overflow,
        labels: moreLabels
      });
      assert(moreRect.height > 120 && moreRect.width > 170, 'reader more menu collapsed into a blank strip without a document: ' + moreDebug);
      assert(moreLabels.includes('导入资料') && moreLabels.includes('导入资料包') && moreLabels.includes('导出资料包'), 'reader more menu does not expose import/export actions without a document');
      assert(moreLabels.includes('导入文本') && moreLabels.includes('导出全文'), 'reader more menu lost text import/export actions');
      moreMenu.open = false;
      if (savedDocumentForMoreMenu?.id) {
        await selectDocument(savedDocumentForMoreMenu.id, savedPageForMoreMenu, 'reader');
        await sleep(160);
      } else {
        state.currentDocument = savedDocumentForMoreMenu;
        state.currentPageData = savedPageDataForMoreMenu;
        updateActionStates();
      }
      setRailMode('category');
      await sleep(80);
      assert(document.querySelector('#railCategoryTab')?.classList.contains('active'), 'category side card tab did not activate');
      assert(document.querySelector('#railCategoryCard')?.classList.contains('active'), 'category side card did not show');
      assert(!document.querySelector('#railSearchCard')?.classList.contains('active'), 'search side card still occupies the rail in category mode');
      assert(!document.querySelector('#documentList')?.hidden, 'directory mode should show document list by default');
      setRailMode('search');
      await sleep(80);
      assert(document.querySelector('#railSearchTab')?.classList.contains('active'), 'search side card tab did not activate');
      assert(document.querySelector('#railSearchCard')?.classList.contains('active'), 'search side card did not show');
      assert(!document.querySelector('#railCategoryCard')?.classList.contains('active'), 'category side card still occupies the rail in search mode');
      assert(document.querySelector('#documentList')?.hidden, 'search mode should not list existing documents');
      setActivePage('settings');
      await sleep(80);
      assert(
        [...document.querySelectorAll('[data-settings-section]')].filter((card) => card.hidden === false).length === 1,
        'settings page should show exactly one settings section on first open'
      );
      setSettingsSection('updates');
      await sleep(80);
      assert(document.querySelector('#settingsUpdateCard')?.hidden === false, 'update settings section did not show');
      assert(document.querySelector('#checkUpdatesButton') && !document.querySelector('#checkUpdatesButton').hidden, 'manual update check button is not visible');
      setActivePage('settings');
      setSettingsSection('keybinds');
      await sleep(80);
      document.querySelector('#excludeKeyButton')?.click();
      await sleep(80);
      assert(state.awaitingExcludeKey, 'key binding capture did not start');
      setActivePage('reader');
      setRailMode('search');
      await sleep(80);
      const keyCaptureSearchInput = document.querySelector('#searchInput');
      keyCaptureSearchInput.focus();
      await sleep(40);
      assert(!state.awaitingExcludeKey, 'key binding capture did not clear after focusing an input');
      const typedWhileCaptureWasPending = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'x',
        code: 'KeyX'
      });
      assert(keyCaptureSearchInput.dispatchEvent(typedWhileCaptureWasPending), 'key binding capture prevented normal input typing');
      keyCaptureSearchInput.blur();
      document.body.focus();
      setActivePage('settings');
      setSettingsSection('keybinds');
      await sleep(80);
      const previousInfoKey = { ...state.settings.infoKey };
      document.querySelector('#infoKeyButton')?.click();
      await sleep(80);
      keydown(previousInfoKey.key || 'a', { code: previousInfoKey.code || 'KeyA' });
      await sleep(80);
      assert(state.settingsDirtyKeys.has('keybinds'), 'key binding change did not mark settings dirty');
      assert(!state.awaitingInfoKey, 'key binding capture stayed active after assigning a key');
      const settingsLeaveResult = await leaveSettingsWithPrompt('reader');
      assert(settingsLeaveResult === true, 'dirty settings app dialog did not save and leave settings');
      await sleep(120);
      const progressPopup = document.querySelector('#operationProgressPopup');
      setOperationProgress({ title: 'progress layer smoke', message: 'done', percent: 100, active: false });
      assert(state.activePage === 'reader', 'settings leave save did not return to reader');
      assert(!document.querySelector('#settingsLeaveDialog')?.open, 'legacy settings leave dialog should not open');
      assert(!state.awaitingInfoKey && !state.awaitingExcludeKey, 'key capture stayed active after settings leave save');
      setRailMode('search');
      await sleep(40);
      keyCaptureSearchInput.focus();
      const typedAfterSettingsSave = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        key: 'y',
        code: 'KeyY'
      });
      assert(keyCaptureSearchInput.dispatchEvent(typedAfterSettingsSave), 'settings leave save caused inputs to stop accepting keys');
      keyCaptureSearchInput.blur();
      document.body.focus();
      keydown('p', { code: 'KeyP', ctrlKey: true });
      await sleep(80);
      assert(document.querySelector('#bookmarkDialog')?.open, 'bookmark shortcut did not open the bookmark dialog');
      document.querySelector('#bookmarkDialog')?.close();
      keyup('p', { code: 'KeyP', ctrlKey: true });
      const createdBookmark = await window.scrutario.bookmarks.create({
        documentId: state.currentDocument.id,
        pageNumber: state.currentPage,
        name: '交互烟测书签',
        color: '#f59e0b',
        notes: 'bookmark smoke note'
      });
      await refreshBookmarks();
      setRailMode('bookmarks');
      await sleep(120);
      assert(document.querySelector('#railBookmarksTab')?.classList.contains('active'), 'bookmark side card tab did not activate');
      assert(document.querySelector('#railBookmarksCard')?.classList.contains('active'), 'bookmark side card did not show');
      assert(document.querySelector('#documentList')?.hidden, 'bookmark mode should not list existing documents');
      assert(document.querySelector('.bookmark-item'), 'bookmark item did not render');
      document.querySelector('#bookmarkSearchInput').value = 'smoke note';
      document.querySelector('#bookmarkSearchInput').dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      assert(document.querySelector('.bookmark-item')?.textContent.includes('交互烟测书签'), 'bookmark private search did not find note');
      const bookmarkItem = document.querySelector('.bookmark-item');
      const bookmarkRect = bookmarkItem.getBoundingClientRect();
      contextMenu(bookmarkItem, bookmarkRect.left + 20, bookmarkRect.top + 20);
      await sleep(80);
      assert(!document.querySelector('#bookmarkContextMenu')?.hidden, 'bookmark context menu did not open');
      document.body.click();
      await window.scrutario.bookmarks.delete(createdBookmark.id);
      await refreshBookmarks();
      setRailMode('category');
      await sleep(80);
      openScanRulesDialog({
        initialRules: {
          enabled: true,
          defaultProfile: {
            id: '__default__',
            name: 'Default',
            action: 'scan',
            scope: 'all',
            direction: 'horizontal-ltr',
            regions: []
          },
          profiles: [{
            id: 'profile-main',
            name: 'Main rule',
            action: 'scan',
            scope: 'all',
            direction: 'horizontal-ltr',
            autoOrder: false,
            regions: []
          }]
        }
      });
      await sleep(250);
      assert(document.querySelector('#scanRulesDialog')?.open, 'scan rules dialog did not open');
      assert(state.scanRulesEditing.profiles.length === 1, 'default rule occupies user profile list');
      assert(document.querySelector('#scanRuleProfileSelect option')?.value === '-1', 'default rule option is not separate');
      assert(document.querySelector('#scanRuleProfileSelect')?.hidden, 'legacy profile dropdown is still visible');
      const workbench = document.querySelector('.rules-workbench');
      const groupPanel = document.querySelector('.rule-groups-panel');
      const canvasPanel = document.querySelector('.rule-canvas-section');
      const inspectorPanel = document.querySelector('.rule-inspector-panel');
      const pageDock = document.querySelector('.rule-page-overview-dock');
      assert(workbench && groupPanel && canvasPanel && inspectorPanel && pageDock, 'rule workbench four-area layout missing');
      const workbenchRect = workbench.getBoundingClientRect();
      const groupRect = groupPanel.getBoundingClientRect();
      const canvasPanelRect = canvasPanel.getBoundingClientRect();
      const inspectorRect = inspectorPanel.getBoundingClientRect();
      const pageDockRect = pageDock.getBoundingClientRect();
      assert(groupRect.right <= canvasPanelRect.left + 2 && canvasPanelRect.right <= inspectorRect.left + 2, 'rule panels are not left-center-right aligned');
      assert(pageDockRect.top >= workbenchRect.bottom - 2, 'page overview is not docked below the workbench');
      assert(canvasPanelRect.width > inspectorRect.width && canvasPanelRect.width > groupRect.width, 'PDF canvas is not the main rule-editing surface');
      assert([...document.querySelector('#scanRuleDirection').options].some((option) => option.textContent.includes('先从上至下，再从右至左')), 'direction selector is not using ordered direction labels');
      const scopeSelect = document.querySelector('#scanRuleScope');
      scopeSelect.value = 'current';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(document.querySelector('#scanRuleRangesField').hidden && document.querySelector('#scanRulePeriodFields').hidden, 'current-page scope still shows extra page fields');
      scopeSelect.value = 'range';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(!document.querySelector('#scanRuleRangesField').hidden && document.querySelector('#scanRulePeriodFields').hidden, 'range scope did not show only page range');
      scopeSelect.value = 'periodic';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(document.querySelector('#scanRuleRangesField').hidden && !document.querySelector('#scanRulePeriodFields').hidden, 'periodic scope did not show only interval fields');
      scopeSelect.value = 'all';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);

      const canvas = document.querySelector('#ruleCanvas');
      const rect = canvas.getBoundingClientRect();
      let preview = document.querySelector('.rule-pdf-preview');
      for (let waitIndex = 0; waitIndex < 12 && (!preview || !preview.width || !preview.height); waitIndex += 1) {
        await sleep(80);
        preview = document.querySelector('.rule-pdf-preview');
      }
      assert(preview && preview.width > 0 && preview.height > 0, 'rule PDF preview canvas did not render');
      const surface = document.querySelector('.rule-canvas-content');
      const surfaceRect = surface.getBoundingClientRect();
      const previewRatio = preview.width / preview.height;
      const surfaceRatio = surfaceRect.width / surfaceRect.height;
      assert(Math.abs(surfaceRatio - previewRatio) < 0.04, 'rule PDF preview is vertically compressed or not preserving page ratio');
      dispatchDrag(canvas, surfaceRect.left + surfaceRect.width * 0.18, surfaceRect.top + surfaceRect.height * 0.18, surfaceRect.left + surfaceRect.width * 0.48, surfaceRect.top + surfaceRect.height * 0.48);
      await sleep(120);
      assert(regions().length === 1 && regions()[0].type === 'include', 'include region draw failed');
      assert(!document.querySelector('.scan-region-actions'), 'region list still exposes inline action controls');
      assert(getComputedStyle(document.querySelector('.region-summary-section')).display === 'none', 'region info is still shown in a fixed inspector area');
      const firstId = regions()[0].id;
      state.settings.infoKey = { code: 'KeyA', key: 'a', label: 'A' };
      state.settings.ruleInfoOpacity = 0.7;
      const firstInfoBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const firstInfoRect = firstInfoBox.getBoundingClientRect();
      dispatchPointer(firstInfoBox, 'pointerenter', firstInfoRect.left + firstInfoRect.width / 2, firstInfoRect.top + firstInfoRect.height / 2);
      dispatchPointer(firstInfoBox, 'pointermove', firstInfoRect.left + firstInfoRect.width / 2, firstInfoRect.top + firstInfoRect.height / 2);
      keydown('a', { code: 'KeyA' });
      await sleep(80);
      const tooltip = document.querySelector('#ruleInfoTooltip');
      assert(document.querySelector('#scanRulesDialog').contains(tooltip), 'rule info tooltip is not inside the modal top layer');
      assert(!tooltip.hidden && tooltip.textContent.includes('识别区'), 'rule info tooltip did not show with real hover plus info key');
      keyup('a', { code: 'KeyA' });
      await sleep(40);
      assert(document.querySelector('#ruleInfoTooltip').hidden, 'rule info tooltip did not hide after info key release');

      state.settings.excludeKey = { code: 'AltLeft', key: 'Alt', label: 'Alt' };
      state.settings.insideKey = { code: 'ShiftLeft', key: 'Shift', label: 'Shift' };
      syncSettingsControls();
      const firstBox = document.querySelector('.rule-box.include');
      const boxRect = firstBox.getBoundingClientRect();
      dispatchDrag(firstBox, boxRect.left + boxRect.width * 0.25, boxRect.top + boxRect.height * 0.25, boxRect.left + boxRect.width * 0.55, boxRect.top + boxRect.height * 0.55, { shiftKey: true, altKey: true });
      await sleep(120);
      assert(regions().some((region) => region.type === 'exclude'), 'nested exclude draw with custom key combination failed');

      const include = regions().find((region) => region.id === firstId);
      const beforeMove = { x: include.x, y: include.y, width: include.width, height: include.height };
      const moveBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const moveRect = moveBox.getBoundingClientRect();
      dispatchDrag(moveBox, moveRect.left + moveRect.width / 2, moveRect.top + moveRect.height / 2, moveRect.left + moveRect.width / 2 + 42, moveRect.top + moveRect.height / 2 + 28);
      await sleep(120);
      assert(Math.abs(include.x - beforeMove.x) > 0.01 || Math.abs(include.y - beforeMove.y) > 0.01, 'region move failed');

      const resizedBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const handle = resizedBox.querySelector('[data-handle="se"]');
      const resizeRect = handle.getBoundingClientRect();
      dispatchDrag(handle, resizeRect.left + 2, resizeRect.top + 2, resizeRect.left + 44, resizeRect.top + 36);
      await sleep(120);
      assert(include.width > beforeMove.width || include.height > beforeMove.height, 'region resize failed');

      const nudgeBefore = include.x;
      selectScanRegion(firstId);
      keydown('ArrowRight', { code: 'ArrowRight' });
      await sleep(80);
      assert(include.x > nudgeBefore, 'keyboard nudge failed');
      keydown('z', { code: 'KeyZ', ctrlKey: true });
      await sleep(80);
      const undoX = regions().find((region) => region.id === firstId).x;
      assert(Math.abs(undoX - nudgeBefore) < 0.002, 'rule undo failed');
      keydown('y', { code: 'KeyY', ctrlKey: true });
      await sleep(80);
      const redoX = regions().find((region) => region.id === firstId).x;
      assert(redoX > nudgeBefore, 'rule redo failed');
      const snapped = snapRegionGeometry({ x: 0.004, y: 0.004, width: 0.1, height: 0.1 }, profile(), '');
      assert(snapped.x === 0 && snapped.y === 0, 'snap guide failed');

      const menuBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const menuRect = menuBox.getBoundingClientRect();
      contextMenu(menuBox, menuRect.left + 12, menuRect.top + 12);
      await sleep(80);
      const directionSelect = document.querySelector('#scanRegionContextMenu select');
      directionSelect.value = 'vertical-ttb-rtl';
      directionSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(regions().find((region) => region.id === firstId).direction === 'vertical-ttb-rtl', 'region context direction change failed');

      const afterDirectionBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const afterDirectionRect = afterDirectionBox.getBoundingClientRect();
      contextMenu(afterDirectionBox, afterDirectionRect.left + 12, afterDirectionRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[0].click();
      await sleep(80);
      contextMenu(document.querySelector('[data-region-id="' + firstId + '"]'), afterDirectionRect.left + 12, afterDirectionRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[1].click();
      await sleep(120);
      assert(regions().length >= 3, 'region context copy/paste failed');
      const countBeforeBlankPaste = regions().length;
      const blankCanvasRect = canvas.getBoundingClientRect();
      const blankX = blankCanvasRect.left + blankCanvasRect.width * 0.72;
      const blankY = blankCanvasRect.top + blankCanvasRect.height * 0.68;
      contextMenu(canvas, blankX, blankY);
      await sleep(80);
      const blankMenu = document.querySelector('#scanRegionContextMenu');
      assert(!blankMenu?.hidden && blankMenu.querySelector('button')?.textContent.trim() === '粘贴框', 'blank canvas paste menu did not open');
      blankMenu.querySelector('button').click();
      await sleep(120);
      assert(regions().length === countBeforeBlankPaste + 1, 'blank canvas paste failed');

      const pasted = regions()[regions().length - 1];
      const layerBefore = Number(pasted.layer || 0);
      const pastedBox = document.querySelector('[data-region-id="' + pasted.id + '"]');
      const pastedRect = pastedBox.getBoundingClientRect();
      contextMenu(pastedBox, pastedRect.left + 12, pastedRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[4].click();
      await sleep(80);
      assert(Number(regions().find((region) => region.id === pasted.id).layer || 0) > layerBefore, 'layer move to top failed');

      const exclude = regions().find((region) => region.type === 'exclude');
      const excludeBox = document.querySelector('[data-region-id="' + exclude.id + '"]');
      const excludeRect = excludeBox.getBoundingClientRect();
      const countBeforeDelete = regions().length;
      contextMenu(excludeBox, excludeRect.left + 12, excludeRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[6].click();
      await sleep(120);
      assert(regions().length === countBeforeDelete - 1, 'region context delete failed');

      const zoomBefore = state.ruleZoom;
      canvas.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      }));
      await sleep(80);
      assert(state.ruleZoom > zoomBefore, 'rule canvas wheel zoom failed');
      assert(canvas.scrollWidth > canvas.clientWidth || canvas.scrollHeight > canvas.clientHeight, 'rule canvas zoom did not create a scrollable full-page workspace');
      document.querySelector('#rulePreviewZoomReset').click();
      await sleep(80);
      assert(state.ruleZoom === 1 && state.rulePanX === 0 && state.rulePanY === 0, 'rule zoom reset failed');

      document.querySelector('#rulePreviewPageInput').value = '2';
      document.querySelector('#rulePreviewPageInput').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(120);
      assert(state.rulePreviewPage === 2 && regions().length >= 2, 'rule preview page switch changed rules or failed');
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(120);
      assert(getActiveScanProfile().applied !== false, 'rule apply button did not apply active profile');
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length >= 2, 'page overview missing chips');
      document.querySelector('#rulePageSearch').value = '2';
      document.querySelector('#rulePageSearch').dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(80);
      assert([...document.querySelectorAll('#rulePageOverview .rule-page-chip')].every((chip) => chip.textContent.includes('2')), 'page overview search failed');
      document.querySelector('#rulePageSearch').value = '';
      document.querySelector('#rulePageSearch').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rulePageFilter').value = 'active';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length >= 2, 'page overview active-rule filter failed');
      document.querySelector('#rulePageFilter').value = 'default';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length === 0, 'page overview default-rule filter failed');
      document.querySelector('#rulePageFilter').value = 'all';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);

      const profileCard = document.querySelector('.rule-profile-card:not(.default)');
      const profileRect = profileCard.getBoundingClientRect();
      contextMenu(profileCard, profileRect.left + 18, profileRect.top + 18);
      await sleep(80);
      assert(!document.querySelector('#scanRuleProfileContextMenu')?.hidden, 'profile context menu did not open');
      assert(document.querySelectorAll('#scanRuleProfileContextMenu button').length >= 4, 'profile context menu is incomplete');
      document.body.click();
      await sleep(40);

      const profileCountBeforeCopy = state.scanRulesEditing.profiles.length;
      document.querySelector('#copyScanRuleProfileButton').click();
      await sleep(120);
      assert(state.scanRulesEditing.profiles.length === profileCountBeforeCopy + 1, 'profile copy failed');
      assert(state.scanRulesEditing.defaultProfile && state.scanRulesEditing.defaultProfile.id === '__default__', 'default profile missing after profile copy');
      document.querySelector('#scanRuleScope').value = 'range';
      document.querySelector('#scanRuleScope').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#scanRuleRanges').value = '2';
      document.querySelector('#scanRuleRanges').dispatchEvent(new Event('input', { bubbles: true }));
      window.__scrutarioSmokeDialogResult = 'cancel';
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(520);
      assert(getActiveScanProfile().applied === false, 'conflict cancel still applied profile');
      window.__scrutarioSmokeDialogResult = 'ok';
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(520);
      delete window.__scrutarioSmokeDialogResult;
      assert(getActiveScanProfile().applied !== false, 'conflict overwrite did not apply profile');

      document.querySelector('#scanRulesDialog')?.close();
      await sleep(120);
      assert(highlightTextInEditor('明明德'), 'search hit highlight did not locate page text');
      assert(document.querySelector('#readingView mark.search-hit'), 'search hit mark missing in reading text');
      assert(document.querySelector('#correctionEditor').selectionEnd > document.querySelector('#correctionEditor').selectionStart, 'search jump did not select the hit in correction text');
      document.querySelector('#readerFullscreenButton').click();
      await sleep(120);
      assert(document.body.classList.contains('reader-fullscreen'), 'reader fullscreen class was not enabled');
      assert(getComputedStyle(document.querySelector('.library-rail')).display === 'none', 'library rail still visible in fullscreen');
      keydown('ArrowRight', { code: 'ArrowRight' });
      await sleep(120);
      assert(state.currentPage === 2, 'fullscreen right arrow did not turn page');
      keydown('1', { code: 'Digit1' });
      await sleep(50);
      assert(state.textMode === 'read', 'fullscreen number 1 did not switch to read mode');
      keydown('2', { code: 'Digit2' });
      await sleep(50);
      assert(state.textMode === 'correction', 'fullscreen number 2 did not switch to correction mode');
      keydown('3', { code: 'Digit3' });
      await sleep(50);
      assert(state.textMode === 'blocks', 'fullscreen number 3 did not switch to blocks mode');
      keydown('Escape', { code: 'Escape' });
      await sleep(120);
      assert(!document.body.classList.contains('reader-fullscreen'), 'fullscreen Escape did not exit');
      const immersiveSecondDoc = state.documents.find((doc) => doc.id !== state.currentDocument.id);
      assert(immersiveSecondDoc, 'missing second document for immersive split smoke');
      await enterImmersiveReader();
      await sleep(260);
      assert(document.body.classList.contains('immersive-active'), 'immersive reader did not open');
      await addDocumentToImmersive(immersiveSecondDoc.id, null);
      await sleep(420);
      assert(state.immersive.slots.length === 2, 'immersive reader did not keep two documents');
      assert(document.querySelectorAll('.immersive-pane').length === 2, 'immersive reader did not render two panes');
      assert(new Set(state.immersive.slots.map((slot) => Number(slot.documentId))).size === 2, 'immersive split panes are not different PDFs');
      document.querySelector('#immersiveFullscreenButton')?.click();
      await sleep(160);
      assert(document.body.classList.contains('reader-fullscreen') && document.body.classList.contains('immersive-active'), 'immersive fullscreen did not combine fullscreen and immersive states');
      document.querySelector('#immersiveFullscreenButton')?.click();
      await sleep(160);
      assert(!document.body.classList.contains('reader-fullscreen') && document.body.classList.contains('immersive-active'), 'immersive fullscreen exit closed the wrong mode');
      exitImmersiveReader();
      await sleep(100);
      assert(!document.body.classList.contains('immersive-active'), 'immersive reader did not exit after split smoke');
      const workspaceBefore = document.querySelector('.workspace').getBoundingClientRect();
      document.querySelector('#libraryCollapseButton').click();
      await sleep(80);
      const workspaceCollapsed = document.querySelector('.workspace').getBoundingClientRect();
      assert(document.body.classList.contains('library-collapsed'), 'library rail did not enter collapsed mode');
      assert(workspaceCollapsed.width >= workspaceBefore.width - 1, 'workspace width changed unexpectedly when collapsing library rail');
      document.querySelector('#libraryCollapseButton').click();
      await sleep(80);
      const pdfZoomBefore = state.pdfZoom || 1;
      const pdfFrame = document.querySelector('#pdfFrame');
      const pdfRect = pdfFrame.getBoundingClientRect();
      pdfFrame.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
        clientX: pdfRect.left + pdfRect.width / 2,
        clientY: pdfRect.top + pdfRect.height / 2
      }));
      await sleep(80);
      assert((state.pdfZoom || 1) > pdfZoomBefore, 'PDF preview wheel zoom failed');
      await sleep(260);
      const renderedCanvas = document.querySelector('#pdfCanvas');
      const renderedRect = renderedCanvas.getBoundingClientRect();
      assert(renderedCanvas.width >= renderedRect.width * 1.5, 'PDF preview is not rendered with high-density pixels');
      setTextMode('correction');
      const layer = document.querySelector('#pdfHighlightLayer');
      const captureRect = renderedCanvas.getBoundingClientRect();
      dispatchPointer(layer, 'pointerdown', captureRect.left + captureRect.width * 0.18, captureRect.top + captureRect.height * 0.18, { shiftKey: true });
      dispatchPointer(layer, 'pointermove', captureRect.left + captureRect.width * 0.42, captureRect.top + captureRect.height * 0.3, { shiftKey: true });
      dispatchPointer(layer, 'pointerup', captureRect.left + captureRect.width * 0.42, captureRect.top + captureRect.height * 0.3, { shiftKey: true });
      await sleep(120);
      assert(document.querySelector('.training-capture-box'), 'training capture box did not appear');
      assert(document.querySelectorAll('.training-capture-handle').length >= 8, 'training capture box is missing edge/corner resize handles');
      const captureOkButton = document.querySelector('.training-capture-actions button');
      const captureOkRect = captureOkButton.getBoundingClientRect();
      dispatchPointer(captureOkButton, 'pointerdown', captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      await sleep(20);
      assert(!state.pdfPanDrag, 'training capture confirm button started PDF pan instead of staying clickable');
      dispatchPointer(captureOkButton, 'pointerup', captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      clickAt(captureOkButton, captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      for (let waitIndex = 0; waitIndex < 30 && !state.training.pendingImageDataUrl; waitIndex += 1) {
        await sleep(160);
      }
      assert(state.training.pendingImageDataUrl.startsWith('data:image/png'), 'training capture did not create image data');
      assert(state.training.pendingCaptureMeta?.source?.rect?.width > 0, 'training capture did not record normalized source coordinates');
      assert(state.training.pendingCaptureMeta?.source?.pixelRect?.width > 0, 'training capture did not record high DPI pixel crop metadata');
      const trainingOpenResult = await window.scrutario.training.window.open();
      await sleep(360);
      assert(trainingOpenResult?.ok, 'training window did not open');
      assert(!document.querySelector('#trainingDialog')?.open, 'training should no longer open as an in-page dialog');
      assert(getComputedStyle(document.querySelector('#pdfFrame')).visibility !== 'hidden', 'PDF preview is hidden while training window is open');
      dispatchPointer(layer, 'pointerdown', captureRect.left + captureRect.width * 0.5, captureRect.top + captureRect.height * 0.38, { shiftKey: true, pointerId: 31 });
      dispatchPointer(layer, 'pointermove', captureRect.left + captureRect.width * 0.64, captureRect.top + captureRect.height * 0.48, { shiftKey: true, pointerId: 31 });
      dispatchPointer(layer, 'pointerup', captureRect.left + captureRect.width * 0.64, captureRect.top + captureRect.height * 0.48, { shiftKey: true, pointerId: 31 });
      await sleep(120);
      assert(document.querySelector('.training-capture-box'), 'training capture does not work while training window is open');
      const captureCancelButton = document.querySelectorAll('.training-capture-actions button')[1];
      const captureCancelRect = captureCancelButton.getBoundingClientRect();
      dispatchPointer(captureCancelButton, 'pointerdown', captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2, { pointerId: 32 });
      await sleep(20);
      assert(!state.pdfPanDrag, 'training capture cancel button started PDF pan instead of staying clickable');
      dispatchPointer(captureCancelButton, 'pointerup', captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2, { pointerId: 32 });
      clickAt(captureCancelButton, captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2);
      await sleep(80);
      assert(!document.querySelector('.training-capture-box'), 'training capture cancel button did not remove the capture box');
      const pendingTrainingCapture = await window.scrutario.training.capture.consume();
      assert(pendingTrainingCapture?.imageDataUrl?.startsWith('data:image/png'), 'training capture was not shared with training window');
      const resizer = document.querySelector('#proofreadResizer');
      const pdfPane = document.querySelector('.pdf-pane');
      const beforePaneWidth = pdfPane.getBoundingClientRect().width;
      const resizerRect = resizer.getBoundingClientRect();
      resizer.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: resizerRect.left + 2,
        clientY: resizerRect.top + 24
      }));
      resizer.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: resizerRect.left - 90,
        clientY: resizerRect.top + 24
      }));
      resizer.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: resizerRect.left - 90,
        clientY: resizerRect.top + 24
      }));
      await sleep(120);
      const afterPaneWidth = pdfPane.getBoundingClientRect().width;
      assert(Math.abs(afterPaneWidth - beforePaneWidth) >= 1, 'proofread pane resize failed: ' + JSON.stringify({
        beforePaneWidth,
        afterPaneWidth,
        gridWidth: document.querySelector('.proofread-grid')?.getBoundingClientRect?.().width,
        resizerWidth: resizerRect.width,
        immersive: document.body.classList.contains('immersive-active'),
        gridHidden: document.querySelector('.proofread-grid')?.hidden
      }));

      return {
        ok: true,
        regions: regions().length,
        profiles: state.scanRulesEditing.profiles.length,
        ruleZoom: state.ruleZoom,
        pdfZoom: state.pdfZoom,
        previewPage: state.rulePreviewPage
      };
    })();
  `, true);
    if (trainingWindow && !trainingWindow.isDestroyed()) {
        result.trainingWindow = await trainingWindow.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const assert = (condition, message) => {
          if (!condition) throw new Error(message);
        };
        const appRegion = (selector) => {
          const element = document.querySelector(selector);
          assert(element, 'missing training drag audit target: ' + selector);
          const style = getComputedStyle(element);
          return style.getPropertyValue('-webkit-app-region') || style.webkitAppRegion || '';
        };
        assert(appRegion('.app-header') === 'drag', 'training header is not a window drag region');
        assert(appRegion('.header-actions button') === 'no-drag', 'training header controls should not drag the window');
        const imageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZl2qQAAAABJRU5ErkJggg==';
        const dataset = await window.scrutario.training.datasets.create('training-image-menu-test');
        await window.scrutario.training.samples.upsert({
          datasetId: dataset.id,
          sample: {
            id: 'context-menu-sample',
            imageDataUrl,
            text: 'test',
            useForTraining: true
          }
        });
        await selectDataset(dataset.id);
        await sleep(180);
        const imageBox = document.querySelector('.sample-image.has-image');
        assert(imageBox, 'training sample image was not rendered');
        const rect = imageBox.getBoundingClientRect();
        imageBox.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect.left + 16,
          clientY: rect.top + 16
        }));
        await sleep(80);
        assert(!document.querySelector('#imageMenu')?.hidden, 'training image context menu did not open');
        document.querySelector('#imageMenu [data-action="clear"]').click();
        let sample = null;
        for (let waitIndex = 0; waitIndex < 16; waitIndex += 1) {
          await sleep(120);
          const refreshed = await window.scrutario.training.datasets.get(dataset.id);
          sample = refreshed.samples.find((item) => item.id === 'context-menu-sample');
          if (sample && !sample.imageFile && !sample.imageUrl) break;
        }
        assert(sample && !sample.imageFile && !sample.imageUrl, 'training sample image was not cleared');
        return { ok: true };
      })();
    `, true);
        trainingWindow.close();
    }
    return result;
}
async function runMainWindowChromeSmoke() {
    const before = mainWindow.getContentBounds();
    await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const strip = document.querySelector('#windowDragStrip');
      if (!strip) throw new Error('missing top drag strip');
      const rect = strip.getBoundingClientRect();
      const x = Math.max(8, Math.min(rect.left + 180, rect.right - 12));
      const y = Math.max(rect.top + 6, Math.min(rect.top + 14, rect.bottom - 6));
      const eventInit = (type, screenX, screenY, buttons) => ({
        bubbles: true,
        cancelable: true,
        pointerId: 91,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
        screenX,
        screenY
      });
      strip.dispatchEvent(new PointerEvent('pointerdown', eventInit('pointerdown', 900, 500, 1)));
      window.dispatchEvent(new PointerEvent('pointermove', eventInit('pointermove', 928, 516, 1)));
      window.dispatchEvent(new PointerEvent('pointerup', eventInit('pointerup', 928, 516, 0)));
      await new Promise((resolve) => setTimeout(resolve, 180));
      const themeButton = document.querySelector('#themeToggleButton');
      if (!themeButton) throw new Error('missing theme toggle button');
      const themeRect = themeButton.getBoundingClientRect();
      if (themeRect.bottom > window.innerHeight - 2 || themeRect.top < 2) {
        throw new Error('theme toggle is clipped outside the visible window: ' + JSON.stringify({
          top: Math.round(themeRect.top),
          bottom: Math.round(themeRect.bottom),
          height: window.innerHeight
        }));
      }
      return {
        stripRect: {
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom)
        },
        themeRect: {
          top: Math.round(themeRect.top),
          bottom: Math.round(themeRect.bottom)
        }
      };
    })();
  `, true);
    await new Promise((resolve) => setTimeout(resolve, 140));
    const after = mainWindow.getContentBounds();
    const moved = Math.abs(after.x - before.x) >= 8 || Math.abs(after.y - before.y) >= 8;
    mainWindow.setContentBounds(before, false);
    if (!moved) {
        throw new Error(`top window strip drag did not move the main window: ${JSON.stringify({ before, after })}`);
    }
    const attemptedFullscreenDrag = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      if (!state.currentDocument) return false;
      const strip = document.querySelector('#windowDragStrip');
      if (!strip) throw new Error('missing fullscreen drag strip');
      await enterReaderFullscreen();
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (!document.body.classList.contains('reader-fullscreen')) throw new Error('reader fullscreen class missing before drag');
      const rect = strip.getBoundingClientRect();
      const x = Math.max(8, Math.min(rect.left + 180, rect.right - 12));
      const y = Math.max(rect.top + 6, Math.min(rect.top + 14, rect.bottom - 6));
      const eventInit = (screenX, screenY, buttons) => ({
        bubbles: true,
        cancelable: true,
        pointerId: 92,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
        screenX,
        screenY
      });
      strip.dispatchEvent(new PointerEvent('pointerdown', eventInit(900, 500, 1)));
      window.dispatchEvent(new PointerEvent('pointermove', eventInit(930, 520, 1)));
      window.dispatchEvent(new PointerEvent('pointerup', eventInit(930, 520, 0)));
      await new Promise((resolve) => setTimeout(resolve, 120));
      await exitReaderFullscreen();
      return true;
    })();
  `, true);
    await new Promise((resolve) => setTimeout(resolve, 140));
    const fullscreenDragAfter = mainWindow.getContentBounds();
    const fullscreenMoved = Math.abs(fullscreenDragAfter.x - before.x) >= 8 || Math.abs(fullscreenDragAfter.y - before.y) >= 8;
    mainWindow.setContentBounds(before, false);
    if (attemptedFullscreenDrag && !fullscreenMoved) {
        throw new Error(`fullscreen drag strip did not move the main window: ${JSON.stringify({ before, fullscreenDragAfter })}`);
    }
    return {
        ok: true,
        before: { x: before.x, y: before.y },
        after: { x: after.x, y: after.y },
        fullscreenAfter: { x: fullscreenDragAfter.x, y: fullscreenDragAfter.y }
    };
}
async function runDetachedImportWizardSmoke() {
    await mainWindow.webContents.executeJavaScript(`
    window.__scrutarioImportWizardSmokePromise = window.scrutario.importWizard.show({
      files: ['D:/scrutario-smoke/import-sample.pdf'],
      metadata: { title: 'import sample' },
      autoOcr: true
    });
    true;
  `, true);
    let wizardWindow = null;
    for (let index = 0; index < 24; index += 1) {
        wizardWindow = BrowserWindow.getAllWindows()
            .find((win) => {
            const id = safeWindowWebContentsId(win);
            return id !== null && win !== mainWindow && win !== trainingWindow && importWizardSessions.has(id);
        });
        if (wizardWindow && wizardWindow.isVisible())
            break;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!wizardWindow || wizardWindow.isDestroyed()) {
        throw new Error('detached import wizard window was not created');
    }
    const bounds = wizardWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const workArea = display.workArea || display.bounds;
    if (bounds.x < workArea.x
        || bounds.y < workArea.y
        || bounds.x + bounds.width > workArea.x + workArea.width
        || bounds.y + bounds.height > workArea.y + workArea.height) {
        throw new Error(`detached import wizard is not inside the visible screen: ${JSON.stringify({ bounds, workArea })}`);
    }
    const legacyOpen = await mainWindow.webContents.executeJavaScript('Boolean(document.querySelector("#importDialog")?.open)', true);
    if (legacyOpen)
        throw new Error('legacy in-page import dialog opened instead of detached import wizard');
    const wizardId = safeWindowWebContentsId(wizardWindow);
    const settle = wizardId === null ? null : importWizardSessions.get(wizardId);
    if (typeof settle !== 'function')
        throw new Error('detached import wizard session was not registered');
    settle({ id: 'cancel' });
    const result = await Promise.race([
        mainWindow.webContents.executeJavaScript('window.__scrutarioImportWizardSmokePromise', true),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('detached import wizard response timed out')), 2500))
    ]);
    if (result?.id !== 'cancel')
        throw new Error(`detached import wizard returned wrong result: ${JSON.stringify(result)}`);
    return {
        ok: true,
        bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    };
}
async function runDetachedImportFlowSmoke() {
    const importFlowFile = process.env.SCRUTARIO_SMOKE_IMPORT_FLOW_FILE || 'D:/scrutario-smoke/import-flow-sample.pdf';
    console.log('[smoke-ui] detached import flow start');
    await mainWindow.webContents.executeJavaScript(`
    window.__scrutarioImportFlowSmokePromise = window.scrutario.importFlow.show({
      files: [${JSON.stringify(importFlowFile)}],
      metadata: { title: 'import flow sample' },
      autoOcr: true
    });
    true;
  `, true);
    let flowWindow = null;
    for (let index = 0; index < 30; index += 1) {
        flowWindow = BrowserWindow.getAllWindows()
            .find((win) => {
            const id = safeWindowWebContentsId(win);
            return id !== null && win !== mainWindow && win !== trainingWindow && importFlowSessions.has(id);
        });
        if (flowWindow && flowWindow.isVisible())
            break;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!flowWindow || flowWindow.isDestroyed()) {
        throw new Error('detached import flow window was not created');
    }
    const bounds = flowWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    const workArea = display.workArea || display.bounds;
    if (bounds.x < workArea.x
        || bounds.y < workArea.y
        || bounds.x + bounds.width > workArea.x + workArea.width
        || bounds.y + bounds.height > workArea.y + workArea.height) {
        throw new Error(`detached import flow is not inside the visible screen: ${JSON.stringify({ bounds, workArea })}`);
    }
    const mainLegacyOpen = await mainWindow.webContents.executeJavaScript(`
    Boolean(document.querySelector("#importDialog")?.open)
      || Boolean(document.querySelector("#scanRulesDialog")?.open)
      || Boolean(document.querySelector("#ocrProfileDialog")?.open)
  `, true);
    if (mainLegacyOpen)
        throw new Error('import flow leaked wizard steps back into the main window');
    let childIsFlow = false;
    for (let index = 0; index < 30; index += 1) {
        childIsFlow = await flowWindow.webContents.executeJavaScript(`
      Boolean(document.body.classList.contains('import-flow-child'))
        && Boolean(document.querySelector('#importDialog')?.open)
    `, true);
        if (childIsFlow)
            break;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!childIsFlow)
        throw new Error('detached import flow did not host the import step in the child window');
    console.log('[smoke-ui] detached import flow metadata step ready');
    const scanRulesOpen = await flowWindow.webContents.executeJavaScript(`
    (async () => {
      document.querySelector('#importDialog')?.close();
      if (!state.currentDocument && Array.isArray(state.documents) && state.documents[0]?.id) {
        await selectDocument(state.documents[0].id, 1, 'reader');
      }
      state.pendingImportDocumentIds = state.currentDocument?.id ? [state.currentDocument.id] : [];
      openScanRulesDialog({
        initialRules: typeof smartDefaultScanRules === 'function' ? smartDefaultScanRules() : { enabled: true },
        afterSave: 'ocr'
      });
      for (let index = 0; index < 80; index += 1) {
        if (document.querySelector('#scanRulesDialog')?.open) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    })();
  `, true);
    if (!scanRulesOpen)
        throw new Error('detached import flow did not continue to the scan-rules step');
    console.log('[smoke-ui] detached import flow scan rules ready');
    const mainAfterRulesOpen = await mainWindow.webContents.executeJavaScript(`
    Boolean(document.querySelector("#importDialog")?.open)
      || Boolean(document.querySelector("#scanRulesDialog")?.open)
      || Boolean(document.querySelector("#ocrProfileDialog")?.open)
  `, true);
    if (mainAfterRulesOpen)
        throw new Error('scan-rules step leaked back into the main window');
    const profileOpen = await flowWindow.webContents.executeJavaScript(`
    (async () => {
      document.querySelector('#scanRulesDialog')?.close();
      if (!state.currentDocument && Array.isArray(state.documents) && state.documents[0]?.id) {
        await selectDocument(state.documents[0].id, 1, 'reader');
      }
      const documentId = state.currentDocument?.id || state.pendingImportDocumentIds?.[0] || 0;
      await openOcrProfileDialog({ documentIds: documentId ? [documentId] : [] });
      for (let index = 0; index < 80; index += 1) {
        if (document.querySelector('#ocrProfileDialog')?.open) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    })();
  `, true);
    if (!profileOpen)
        throw new Error('detached import flow did not continue to the OCR profile step');
    console.log('[smoke-ui] detached import flow profile ready');
    const mainAfterProfileOpen = await mainWindow.webContents.executeJavaScript(`
    Boolean(document.querySelector("#importDialog")?.open)
      || Boolean(document.querySelector("#scanRulesDialog")?.open)
      || Boolean(document.querySelector("#ocrProfileDialog")?.open)
  `, true);
    if (mainAfterProfileOpen)
        throw new Error('OCR profile step leaked back into the main window');
    const flowId = safeWindowWebContentsId(flowWindow);
    const settle = flowId === null ? null : importFlowSessions.get(flowId);
    if (typeof settle !== 'function')
        throw new Error('detached import flow session was not registered');
    settle({ id: 'cancel' });
    if (!flowWindow.isDestroyed())
        flowWindow.close();
    const result = await Promise.race([
        mainWindow.webContents.executeJavaScript('window.__scrutarioImportFlowSmokePromise', true),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('detached import flow response timed out')), 2500))
    ]);
    if (result?.id !== 'cancel')
        throw new Error(`detached import flow returned wrong result: ${JSON.stringify(result)}`);
    console.log('[smoke-ui] detached import flow done');
    return {
        ok: true,
        bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
        scanRulesOpen,
        profileOpen
    };
}
async function runNativeRuleMouseSmoke() {
    const initialPayload = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      try {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        setActivePage('reader');
        await sleep(150);
        openScanRulesDialog({
          initialRules: {
            enabled: true,
            defaultProfile: {
              id: '__default__',
              name: 'Default',
              action: 'scan',
              scope: 'all',
              direction: 'horizontal-ltr',
              regions: []
            },
            profiles: [{
              id: 'native-profile',
              name: 'Native mouse rule',
              action: 'scan',
              scope: 'all',
              direction: 'vertical-rtl',
              autoOrder: false,
              regions: [{
                id: 'native-region',
                type: 'include',
                x: 0.22,
                y: 0.22,
                width: 0.18,
                height: 0.16,
                order: 1,
                layer: 1,
                direction: 'vertical-rtl'
              }]
            }]
          }
        });
        await sleep(240);
        const box = document.querySelector('[data-region-id="native-region"]');
        const canvas = document.querySelector('#ruleCanvas');
        if (!box || !canvas) throw new Error('native smoke setup failed');
        const boxRect = box.getBoundingClientRect();
        const canvasRect = canvas.getBoundingClientRect();
        return {
          ok: true,
          rightClickX: Math.round(boxRect.left + Math.max(6, Math.min(18, boxRect.width / 2))),
          rightClickY: Math.round(boxRect.top + Math.max(6, Math.min(18, boxRect.height / 2))),
          canvasX: Math.round(canvasRect.left + canvasRect.width / 2),
          canvasY: Math.round(canvasRect.top + canvasRect.height / 2)
        };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
    if (!initialPayload?.ok) {
        throw new Error(`native setup failed: ${initialPayload?.error || 'unknown'}`);
    }
    const initial = initialPayload;
    mainWindow.webContents.sendInputEvent({
        type: 'mouseDown',
        x: initial.rightClickX,
        y: initial.rightClickY,
        button: 'right',
        clickCount: 1
    });
    mainWindow.webContents.sendInputEvent({
        type: 'mouseUp',
        x: initial.rightClickX,
        y: initial.rightClickY,
        button: 'right',
        clickCount: 1
    });
    await wait(180);
    const menuPayload = await mainWindow.webContents.executeJavaScript(`
    (() => {
      try {
        const menu = document.querySelector('#scanRegionContextMenu');
        if (!menu || menu.hidden) throw new Error('native right-click did not open region menu');
        const rect = menu.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 120) throw new Error('native right-click menu has no visible size');
        const topElement = document.elementFromPoint(rect.left + 10, rect.top + 10);
        if (!menu.contains(topElement)) throw new Error('native right-click menu is covered by another layer');
        const zIndex = Number.parseInt(getComputedStyle(menu).zIndex, 10);
        if (!Number.isFinite(zIndex) || zIndex < 10000) throw new Error('native right-click menu z-index is below modal surface');
        const hasDirection = Boolean(menu.querySelector('select'));
        const labels = [...menu.querySelectorAll('button')].map((button) => button.textContent.trim());
        if (!hasDirection || !labels.includes('删除识别区') || !labels.includes('复制框')) {
          throw new Error('native right-click menu missing rule actions');
        }
        closeScanRegionContextMenu();
        return { ok: true, visible: true, width: Math.round(rect.width), height: Math.round(rect.height), zIndex, labels };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
    if (!menuPayload?.ok) {
        throw new Error(`native right-click failed: ${menuPayload?.error || 'unknown'}`);
    }
    const menuResult = menuPayload;
    mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: initial.canvasX, y: initial.canvasY });
    for (let index = 0; index < 30; index += 1) {
        mainWindow.webContents.sendInputEvent({
            type: 'mouseWheel',
            x: initial.canvasX,
            y: initial.canvasY,
            deltaY: 220,
            deltaX: 0
        });
        await wait(35);
    }
    await wait(100);
    const drawPoint = await mainWindow.webContents.executeJavaScript(`
    (() => {
      const canvas = document.querySelector('#ruleCanvas');
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2 + 28),
        y: Math.round(rect.top + rect.height / 2 + 28),
        zoom: state.ruleZoom
      };
    })();
  `, true);
    mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: drawPoint.x, y: drawPoint.y });
    mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: drawPoint.x, y: drawPoint.y, button: 'left', clickCount: 1 });
    mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: drawPoint.x + 5, y: drawPoint.y + 5 });
    mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: drawPoint.x + 5, y: drawPoint.y + 5, button: 'left', clickCount: 1 });
    await wait(180);
    const precisionPayload = await mainWindow.webContents.executeJavaScript(`
    (() => {
      try {
        const profile = getActiveScanProfile();
        const region = profile.regions.at(-1);
        if (!region || region.id === 'native-region') throw new Error('native fine draw did not create a region');
        if (region.width >= 0.01 || region.height >= 0.01) {
          throw new Error('native fine draw region is still too coarse: zoom=' + state.ruleZoom + ', width=' + region.width + ', height=' + region.height);
        }
        const box = document.querySelector('[data-region-id="' + region.id + '"]');
        const rect = box.getBoundingClientRect();
        if (rect.width > 34 || rect.height > 34) {
          throw new Error('native fine draw box renders too large after zoom');
        }
        document.querySelector('#scanRulesDialog')?.close();
        return {
          ok: true,
          zoom: state.ruleZoom,
          regionWidth: region.width,
          regionHeight: region.height,
          boxWidth: Math.round(rect.width),
          boxHeight: Math.round(rect.height)
        };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
    if (!precisionPayload?.ok) {
        throw new Error(`native precision failed: ${precisionPayload?.error || 'unknown'}`);
    }
    const precisionResult = precisionPayload;
    return {
        ok: true,
        menu: menuResult,
        precision: precisionResult
    };
}
function startupPageUrl(title = 'Scrutario 正在启动', message = '正在准备本地资料库和能力目录，请稍候') {
    const iconSrc = resolveStartupIconDataUri();
    const splashMarkup = resolveStartupAnimationSvgMarkup();
    const splashVisual = splashMarkup
        ? `<div class="startup-animation" aria-hidden="true">${splashMarkup}</div>`
        : `<img class="startup-fallback-icon" src="${iconSrc}" alt="">`;
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <title>Scrutario</title>
    <style>
      body{margin:0;width:100vw;height:100vh;display:grid;place-items:center;background:#eef2f7;color:#111827;font-family:"Microsoft YaHei",system-ui,sans-serif}
      main{width:min(520px,calc(100vw - 48px));display:grid;gap:18px;justify-items:center;padding:34px;border:1px solid #d8e0eb;border-radius:14px;background:#fff;box-shadow:0 22px 54px rgba(15,23,42,.12)}
      .startup-animation{width:86px;height:86px;display:grid;place-items:center}
      .startup-animation svg{width:86px;height:86px;display:block}
      .startup-fallback-icon{width:58px;height:58px;border-radius:12px}
      h1{margin:0;font-size:22px}
      p{margin:0;color:#64748b;line-height:1.7;text-align:center}
      .bar{width:220px;height:4px;overflow:hidden;border-radius:999px;background:#dbe5f1}
      .bar span{display:block;width:42%;height:100%;border-radius:999px;background:#1d6fce;animation:move 1.1s ease-in-out infinite}
      @keyframes move{0%{transform:translateX(-110%)}100%{transform:translateX(250%)}}
    </style></head><body><main>${splashVisual}<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><div class="bar"><span></span></div></main></body></html>`;
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]);
}
function loadMainWindow() {
    if (!mainWindow || mainWindow.isDestroyed())
        return;
    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}
function applyNativeTheme(theme = 'light') {
    const dark = theme === 'dark';
    const overlay = {
        color: dark ? '#0b111c' : '#f4f7fb',
        symbolColor: dark ? '#e8eef7' : '#0e1726',
        height: 32
    };
    nativeTheme.themeSource = dark ? 'dark' : 'light';
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win || win.isDestroyed())
            continue;
        win.setBackgroundColor(dark ? '#0b111c' : '#f4f5f7');
        if (typeof win.setTitleBarOverlay === 'function') {
            try {
                win.setTitleBarOverlay(overlay);
            }
            catch {
                // Frameless windows do not enable Electron's titlebar overlay.
            }
        }
    }
}
function normalizeWindowFrameBounds(win) {
    if (!win || win.isDestroyed())
        return;
    try {
        const bounds = win.getContentBounds();
        win.setContentBounds({
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height)
        }, false);
    }
    catch {
        // Best-effort guard against Windows non-client frame rounding.
    }
}
function createWindow(options = {}) {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 1160,
        minHeight: 700,
        backgroundColor: '#f4f5f7',
        title: 'Scrutario',
        icon: resolveAppIconPath(),
        titleBarStyle: 'hidden',
        thickFrame: true,
        titleBarOverlay: {
            color: '#f4f7fb',
            symbolColor: '#0e1726',
            height: 32
        },
        show: false,
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    mainWindow.once('ready-to-show', () => {
        if (!mainWindow || mainWindow.isDestroyed())
            return;
        normalizeWindowFrameBounds(mainWindow);
        if (!isSmokeRun || shouldShowSmokeWindow) {
            mainWindow.show();
            mainWindow.focus();
        }
    });
    if (options.deferLoad) {
        startupWindowLoadPromise = new Promise((resolve) => {
            let settled = false;
            const finish = (loaded) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.off('did-finish-load', onFinish);
                    mainWindow.webContents.off('did-fail-load', onFail);
                    if (!isSmokeRun || shouldShowSmokeWindow) {
                        mainWindow.show();
                        mainWindow.focus();
                    }
                }
                resolve(loaded);
            };
            const onFinish = () => finish(true);
            const onFail = () => finish(false);
            const timer = setTimeout(() => finish(false), 1200);
            timer.unref?.();
            mainWindow.webContents.once('did-finish-load', onFinish);
            mainWindow.webContents.once('did-fail-load', onFail);
        });
        mainWindow.loadURL(startupPageUrl()).catch((error) => {
            logError('startup_page_load_failed', error).catch(() => { });
        });
        return;
    }
    loadMainWindow();
    if (isSmokeRun) {
        mainWindow.webContents.once('did-finish-load', async () => {
            let smokeStep = 'start';
            try {
                smokeStep = 'title';
                const title = await mainWindow.webContents.executeJavaScript('document.title');
                const payload = { ok: true, title };
                if (process.env.SCRUTARIO_SMOKE_LARGE_PDF) {
                    smokeStep = 'largePdfUi';
                    payload.largePdfUi = await runLargePdfUiResponsivenessSmoke(process.env.SCRUTARIO_SMOKE_LARGE_PDF);
                }
                if (process.env.SCRUTARIO_SMOKE_UI_INTERACTIONS === '1') {
                    smokeStep = 'uiInteractions';
                    payload.uiInteractions = await runUiInteractionSmoke();
                    smokeStep = 'windowChrome';
                    payload.windowChrome = await runMainWindowChromeSmoke();
                    smokeStep = 'detachedImportWizard';
                    payload.detachedImportWizard = await runDetachedImportWizardSmoke();
                    smokeStep = 'detachedImportFlow';
                    payload.detachedImportFlow = await runDetachedImportFlowSmoke();
                    smokeStep = 'nativeRuleMouse';
                    payload.nativeRuleMouse = await runNativeRuleMouseSmoke();
                }
                smokeStep = 'screenshots';
                const screenshots = await captureUiScreenshots();
                if (screenshots.length) {
                    payload.screenshots = screenshots;
                }
                if (process.env.SCRUTARIO_SMOKE_PDF) {
                    smokeStep = 'pdf';
                    const pages = await extractTextFromPdf(process.env.SCRUTARIO_SMOKE_PDF);
                    if (process.env.SCRUTARIO_SMOKE_PDF_EXPECT && !pages.join('\n').includes(process.env.SCRUTARIO_SMOKE_PDF_EXPECT)) {
                        throw new Error('Packaged PDF extraction smoke check did not find expected text.');
                    }
                    payload.pdfPages = pages.length;
                    payload.pdfSample = (pages[0] || '').slice(0, 40);
                }
                if (process.env.SCRUTARIO_SMOKE_IMAGE_INPUT && process.env.SCRUTARIO_SMOKE_IMAGE_OUTPUT) {
                    smokeStep = 'imagePdf';
                    const imageInputs = process.env.SCRUTARIO_SMOKE_IMAGE_INPUT.split(path.delimiter).filter(Boolean);
                    payload.imagePdf = await convertImagesToPdf(imageInputs, process.env.SCRUTARIO_SMOKE_IMAGE_OUTPUT);
                }
                if (process.env.SCRUTARIO_SMOKE_IMAGE_INPUT && process.env.SCRUTARIO_SMOKE_IMAGE_AUTO === '1') {
                    smokeStep = 'imagePdfAuto';
                    const imageInputs = process.env.SCRUTARIO_SMOKE_IMAGE_INPUT.split(path.delimiter).filter(Boolean);
                    payload.imagePdfAuto = await mainWindow.webContents.executeJavaScript(`
            window.scrutario.images.convertToPdf(${JSON.stringify(imageInputs)}, '', { auto: true })
          `);
                }
                if (process.env.SCRUTARIO_SMOKE_OCR_PDF) {
                    smokeStep = 'ocrPdf';
                    const pages = await ocrService.ocrPdf(process.env.SCRUTARIO_SMOKE_OCR_PDF, { extractionMode: 'fullPage' });
                    const text = pages.map(pageText).join('\n');
                    if (process.env.SCRUTARIO_SMOKE_OCR_EXPECT && !text.includes(process.env.SCRUTARIO_SMOKE_OCR_EXPECT)) {
                        throw new Error('Packaged OCR smoke check did not find expected text.');
                    }
                    payload.ocrPages = pages.length;
                    payload.ocrSample = pageText(pages[0]).slice(0, 40);
                    payload.ocrBlocks = Array.isArray(pages[0]?.blocks) ? pages[0].blocks.length : 0;
                    await ocrService.shutdown();
                }
                await writeSmokeResult(payload);
                console.log(JSON.stringify(payload));
                app.quit();
            }
            catch (error) {
                await writeSmokeResult({ ok: false, step: smokeStep, error: error.message, stack: error.stack });
                console.error(error);
                app.exit(1);
            }
        });
    }
}
function waitForStartupWindowPaint(timeoutMs = 1200) {
    if (!mainWindow || mainWindow.isDestroyed())
        return Promise.resolve();
    const startupLoaded = Promise.race([
        startupWindowLoadPromise,
        new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), timeoutMs);
            timer.unref?.();
        })
    ]);
    return startupLoaded.then(() => new Promise((resolve) => {
        if (mainWindow && !mainWindow.isDestroyed() && (!isSmokeRun || shouldShowSmokeWindow)) {
            if (!mainWindow.isVisible())
                mainWindow.show();
            if (mainWindow.isVisible())
                mainWindow.focus();
        }
        setTimeout(resolve, 250);
    }));
}
function openTrainingWindow() {
    if (trainingWindow && !trainingWindow.isDestroyed()) {
        if (trainingWindow.isMinimized())
            trainingWindow.restore();
        trainingWindow.show();
        trainingWindow.focus();
        return { ok: true, reused: true };
    }
    trainingWindow = new BrowserWindow({
        width: 1180,
        height: 760,
        minWidth: 760,
        minHeight: 500,
        backgroundColor: '#f4f5f7',
        title: '训练与数据集',
        icon: resolveAppIconPath(),
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#f4f7fb',
            symbolColor: '#0e1726',
            height: 32
        },
        show: false,
        frame: true,
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    trainingWindow.loadFile(path.join(__dirname, '..', 'renderer', 'training-window.html'));
    trainingWindow.once('ready-to-show', () => {
        if (!trainingWindow || trainingWindow.isDestroyed())
            return;
        normalizeWindowFrameBounds(trainingWindow);
        trainingWindow.show();
        trainingWindow.focus();
    });
    trainingWindow.on('closed', () => {
        trainingWindow = null;
    });
    return { ok: true, reused: false };
}
function dialogParentWindow(event) {
    return BrowserWindow.fromWebContents(event?.sender) || mainWindow;
}
const appDialogSessions = new Map();
const importWizardSessions = new Map();
const importFlowSessions = new Map();
const importFlowPayloads = new Map();
function safeWindowWebContents(win) {
    try {
        if (!win || win.isDestroyed())
            return null;
        const contents = win.webContents;
        if (!contents || contents.isDestroyed?.())
            return null;
        return contents;
    }
    catch {
        return null;
    }
}
function safeWindowWebContentsId(win) {
    return safeWindowWebContents(win)?.id ?? null;
}
function closeWindowSafely(win) {
    try {
        if (win && !win.isDestroyed())
            win.close();
    }
    catch {
        // The native window can already be gone during app shutdown or smoke cleanup.
    }
}
function normalizeDialogButtons(buttons = []) {
    const normalized = Array.isArray(buttons) ? buttons : [];
    const usable = normalized
        .map((button, index) => ({
        id: String(button?.id || (index === 0 ? 'ok' : `button-${index}`)),
        label: String(button?.label || (index === 0 ? '确定' : '取消')),
        role: String(button?.role || (index === 0 ? 'primary' : 'secondary'))
    }))
        .filter((button) => button.label.trim());
    return usable.length ? usable : [
        { id: 'cancel', label: '取消', role: 'secondary' },
        { id: 'ok', label: '确定', role: 'primary' }
    ];
}
function appDialogUrl(options = {}) {
    const buttons = normalizeDialogButtons(options.buttons);
    const buttonMarkup = buttons.map((button) => (`<button type="button" data-id="${escapeHtml(button.id)}" class="${button.role === 'primary' ? 'primary' : button.role === 'danger' ? 'danger' : ''}">${escapeHtml(button.label)}</button>`)).join('');
    const title = escapeHtml(options.title || '提示');
    const message = escapeHtml(options.message || '').replace(/\n/g, '<br>');
    const detail = escapeHtml(options.detail || '').replace(/\n/g, '<br>');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <title>${title}</title>
    <style>
      :root{color-scheme:light dark}
      *{box-sizing:border-box}
      html,body{width:100%;height:100%;margin:0;overflow:hidden}
      body{font-family:"Microsoft YaHei",system-ui,sans-serif;background:#f4f7fb;color:#0f172a}
      main{height:100%;display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:14px;padding:22px}
      header{min-width:0}
      h1{margin:0;font-size:21px;line-height:1.35;font-weight:800;letter-spacing:0}
      .message{min-width:0;overflow:auto;padding:16px;border:1px solid #dbe5f1;border-radius:8px;background:#fff;box-shadow:0 8px 24px rgba(15,23,42,.08)}
      .message p{margin:0;color:#334155;font-size:15px;line-height:1.8;overflow-wrap:anywhere;word-break:break-word}
      .detail{margin-top:10px;color:#64748b;font-size:13px}
      footer{display:flex;justify-content:flex-end;gap:10px}
      button{min-width:86px;height:38px;padding:0 16px;border:1px solid #cbd7e6;border-radius:6px;background:#fff;color:#172033;font:inherit;font-weight:700;cursor:pointer}
      button:hover{background:#f1f5f9}
      button.primary{border-color:#1d6fce;background:#1d6fce;color:#fff}
      button.primary:hover{background:#185eb0}
      button.danger{border-color:#ef4444;background:#fff5f5;color:#b91c1c}
      button.danger:hover{background:#fee2e2}
      @media (prefers-color-scheme:dark){
        body{background:#111827;color:#e5edf7}
        .message{border-color:#263449;background:#172033;box-shadow:none}
        .message p{color:#d6e0ee}
        .detail{color:#91a2ba}
        button{border-color:#33445c;background:#172033;color:#e5edf7}
        button:hover{background:#1f2b3d}
      }
    </style></head><body>
    <main>
      <header><h1>${title}</h1></header>
      <section class="message"><p>${message || '请确认操作'}</p>${detail ? `<p class="detail">${detail}</p>` : ''}</section>
      <footer>${buttonMarkup}</footer>
    </main>
    <script>
      const respond = (id) => window.scrutario?.dialogs?.respond?.({ id });
      document.querySelectorAll('button[data-id]').forEach((button) => button.addEventListener('click', () => respond(button.dataset.id)));
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') respond(${JSON.stringify(String(options.cancelId || buttons[0]?.id || 'cancel'))});
        if (event.key === 'Enter') respond(${JSON.stringify(String(options.defaultId || buttons.find((button) => button.role === 'primary')?.id || buttons[buttons.length - 1]?.id || 'ok'))});
      });
    </script></body></html>`;
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
function centerWindowOnCurrentScreen(win, width, height) {
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor) || screen.getPrimaryDisplay();
    const bounds = display.workArea || display.bounds;
    win.setBounds({
        width,
        height,
        x: Math.round(bounds.x + Math.max(0, (bounds.width - width) / 2)),
        y: Math.round(bounds.y + Math.max(0, (bounds.height - height) / 2))
    }, false);
}
async function showAppDialog(event, options = {}) {
    const buttons = normalizeDialogButtons(options.buttons);
    const width = Math.max(420, Math.min(720, Number(options.width || 540)));
    const height = Math.max(230, Math.min(520, Number(options.height || 300)));
    return new Promise((resolve) => {
        const win = new BrowserWindow({
            width,
            height,
            minWidth: 380,
            minHeight: 220,
            resizable: true,
            minimizable: false,
            maximizable: false,
            show: false,
            title: String(options.title || 'Scrutario'),
            icon: resolveAppIconPath(),
            backgroundColor: '#f4f7fb',
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false
            }
        });
        const childWebContents = safeWindowWebContents(win);
        if (!childWebContents) {
            closeWindowSafely(win);
            resolve({ id: options.cancelId || buttons[0]?.id || 'cancel' });
            return;
        }
        const webContentsId = childWebContents.id;
        let settled = false;
        let revealed = false;
        const reveal = () => {
            if (revealed || win.isDestroyed())
                return;
            revealed = true;
            centerWindowOnCurrentScreen(win, width, height);
            win.show();
            win.focus();
        };
        const settle = (id) => {
            if (settled)
                return;
            settled = true;
            appDialogSessions.delete(webContentsId);
            closeWindowSafely(win);
            resolve({ id: id || options.cancelId || buttons[0]?.id || 'cancel' });
        };
        appDialogSessions.set(webContentsId, settle);
        if (isSmokeRun && options.smokeAutoResolveId) {
            setTimeout(() => settle(options.smokeAutoResolveId), 250).unref?.();
        }
        win.once('ready-to-show', reveal);
        childWebContents.once('did-finish-load', () => setTimeout(reveal, 30));
        setTimeout(reveal, 800).unref?.();
        win.once('closed', () => settle(options.cancelId || buttons[0]?.id || 'cancel'));
        win.loadURL(appDialogUrl({ ...options, buttons })).catch(() => settle(options.cancelId || buttons[0]?.id || 'cancel'));
    });
}
function normalizeImportWizardPayload(payload = {}) {
    const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
    return {
        id: String(payload.id || 'cancel'),
        autoOcr: payload.autoOcr !== false,
        metadata: {
            title: String(metadata.title || '').trim(),
            author: String(metadata.author || '').trim(),
            dynasty: String(metadata.dynasty || '').trim(),
            version: String(metadata.version || '').trim(),
            tags: String(metadata.tags || '').trim(),
            remarks: String(metadata.remarks || '').trim()
        }
    };
}
function importWizardUrl(options = {}) {
    const files = Array.isArray(options.files) ? options.files.map((file) => String(file || '')).filter(Boolean) : [];
    const metadata = options.metadata && typeof options.metadata === 'object' ? options.metadata : {};
    const titleValue = escapeHtml(metadata.title || '');
    const autoOcr = options.autoOcr !== false;
    const summary = files.length === 1
        ? `已选择：${files[0]}`
        : `已选择 ${files.length} 个文件，导入时会自动跳过重复资料`;
    const fileList = files.slice(0, 8).map((file) => `<li>${escapeHtml(file)}</li>`).join('');
    const moreFiles = files.length > 8 ? `<li>还有 ${files.length - 8} 个文件</li>` : '';
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <title>Scrutario 导入资料</title>
    <style>
      *{box-sizing:border-box}
      html,body{width:100%;height:100%;margin:0;overflow:hidden}
      body{font-family:"Microsoft YaHei",system-ui,sans-serif;background:#f4f7fb;color:#0f172a}
      main{height:100%;display:grid;grid-template-rows:auto auto minmax(0,1fr) auto;gap:14px;padding:20px}
      header{display:grid;gap:6px}
      h1{margin:0;font-size:24px;line-height:1.25;font-weight:900}
      p{margin:0;color:#64748b;line-height:1.6}
      .summary{min-height:44px;border:1px solid #d8e2ef;border-radius:8px;background:#fff;padding:12px 14px;color:#334155;font-weight:700;line-height:1.5;overflow-wrap:anywhere;word-break:break-word}
      .content{min-height:0;overflow:auto;border:1px solid #d8e2ef;border-radius:8px;background:#fff;padding:14px;box-shadow:0 8px 24px rgba(15,23,42,.08)}
      ul{margin:8px 0 14px;padding-left:18px;color:#64748b;font-size:12px;line-height:1.55;word-break:break-all}
      form{display:grid;gap:12px}
      label{display:grid;gap:6px;color:#1e293b;font-weight:800}
      input,textarea{width:100%;border:1px solid #cbd7e6;border-radius:6px;background:#fff;color:#0f172a;font:inherit;padding:10px 11px}
      textarea{resize:vertical;min-height:72px}
      .grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
      .check{display:flex;align-items:center;gap:8px;font-weight:800}
      .check input{width:16px;height:16px}
      footer{display:flex;justify-content:flex-end;gap:10px}
      button{min-width:90px;height:40px;padding:0 16px;border:1px solid #cbd7e6;border-radius:6px;background:#fff;color:#172033;font:inherit;font-weight:800;cursor:pointer}
      button:hover{background:#f1f5f9}
      button.primary{border-color:#1d6fce;background:#1d6fce;color:#fff}
      button.primary:hover{background:#185eb0}
      @media (prefers-color-scheme:dark){
        body{background:#0b111c;color:#e8eef7}
        p,ul{color:#91a2b8}
        .summary,.content,input,textarea,button{border-color:#263548;background:#121c2a;color:#e8eef7}
        label{color:#e8eef7}
        button:hover{background:#172231}
        button.primary{background:#5aa2ff;color:#06101f}
      }
    </style></head><body>
    <main>
      <header>
        <h1>导入资料</h1>
        <p>填写资料信息后进入扫描规则，只有最后确认 OCR 方案才会开始识别</p>
      </header>
      <section class="summary">${escapeHtml(summary)}</section>
      <section class="content">
        <ul>${fileList}${moreFiles}</ul>
        <form id="form">
          <label>书名<input id="title" autocomplete="off" value="${titleValue}"></label>
          <div class="grid">
            <label>作者<input id="author" autocomplete="off" value="${escapeHtml(metadata.author || '')}"></label>
            <label>朝代<input id="dynasty" autocomplete="off" value="${escapeHtml(metadata.dynasty || '')}"></label>
          </div>
          <div class="grid">
            <label>版本<input id="version" autocomplete="off" value="${escapeHtml(metadata.version || '')}"></label>
            <label>标签<input id="tags" autocomplete="off" value="${escapeHtml(metadata.tags || '')}"></label>
          </div>
          <label>备注<textarea id="remarks">${escapeHtml(metadata.remarks || '')}</textarea></label>
          <label class="check"><input id="autoOcr" type="checkbox"${autoOcr ? ' checked' : ''}>导入后继续配置 OCR</label>
        </form>
      </section>
      <footer>
        <button id="cancel" type="button">关闭</button>
        <button id="next" type="button" class="primary">下一步</button>
      </footer>
    </main>
    <script>
      const value = (id) => document.getElementById(id).value || '';
      const respond = (payload) => window.scrutario?.importWizard?.respond?.(payload);
      const submit = () => respond({
        id: 'next',
        autoOcr: document.getElementById('autoOcr').checked,
        metadata: {
          title: value('title'),
          author: value('author'),
          dynasty: value('dynasty'),
          version: value('version'),
          tags: value('tags'),
          remarks: value('remarks')
        }
      });
      document.getElementById('cancel').addEventListener('click', () => respond({ id: 'cancel' }));
      document.getElementById('next').addEventListener('click', submit);
      document.getElementById('form').addEventListener('submit', (event) => { event.preventDefault(); submit(); });
      window.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') respond({ id: 'cancel' });
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) submit();
      });
      requestAnimationFrame(() => document.getElementById('title')?.focus());
    </script></body></html>`;
    return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
async function showImportWizardWindow(event, options = {}) {
    const width = Math.max(560, Math.min(760, Number(options.width || 640)));
    const height = Math.max(560, Math.min(760, Number(options.height || 680)));
    return new Promise((resolve) => {
        const win = new BrowserWindow({
            width,
            height,
            minWidth: 520,
            minHeight: 520,
            resizable: true,
            minimizable: true,
            maximizable: false,
            show: false,
            title: 'Scrutario - 导入资料',
            icon: resolveAppIconPath(),
            backgroundColor: '#f4f7fb',
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false
            }
        });
        const childWebContents = safeWindowWebContents(win);
        if (!childWebContents) {
            closeWindowSafely(win);
            resolve(normalizeImportWizardPayload({ id: 'cancel' }));
            return;
        }
        const webContentsId = childWebContents.id;
        let settled = false;
        let revealed = false;
        const reveal = () => {
            if (revealed || win.isDestroyed())
                return;
            revealed = true;
            centerWindowOnCurrentScreen(win, width, height);
            win.show();
            win.focus();
        };
        const settle = (payload = {}) => {
            if (settled)
                return;
            settled = true;
            importWizardSessions.delete(webContentsId);
            closeWindowSafely(win);
            resolve(normalizeImportWizardPayload(payload));
        };
        importWizardSessions.set(webContentsId, settle);
        if (isSmokeRun && options.smokeAutoResolve) {
            setTimeout(() => settle(options.smokeAutoResolve), 250).unref?.();
        }
        win.once('ready-to-show', reveal);
        childWebContents.once('did-finish-load', () => setTimeout(reveal, 30));
        setTimeout(reveal, 800).unref?.();
        win.once('closed', () => settle({ id: 'cancel' }));
        win.loadURL(importWizardUrl(options)).catch(() => settle({ id: 'cancel' }));
    });
}
function normalizeImportFlowPayload(options = {}) {
    const files = Array.isArray(options.files)
        ? options.files.map((file) => String(file || '')).filter(Boolean)
        : [];
    const metadata = options.metadata && typeof options.metadata === 'object' ? options.metadata : {};
    return {
        files,
        autoOcr: options.autoOcr !== false,
        metadata: {
            title: String(metadata.title || '').trim(),
            author: String(metadata.author || '').trim(),
            dynasty: String(metadata.dynasty || '').trim(),
            version: String(metadata.version || '').trim(),
            tags: String(metadata.tags || '').trim(),
            remarks: String(metadata.remarks || '').trim()
        }
    };
}
function normalizeImportFlowResult(payload = {}) {
    return {
        id: String(payload.id || 'cancel'),
        documentIds: Array.isArray(payload.documentIds) ? payload.documentIds.map(Number).filter(Boolean) : [],
        selectedDocumentId: Number(payload.selectedDocumentId || 0) || 0
    };
}
async function showImportFlowWindow(event, options = {}) {
    const width = Math.max(980, Math.min(1360, Number(options.width || 1180)));
    const height = Math.max(680, Math.min(920, Number(options.height || 780)));
    return new Promise((resolve) => {
        const win = new BrowserWindow({
            width,
            height,
            minWidth: 960,
            minHeight: 640,
            resizable: true,
            minimizable: true,
            maximizable: true,
            show: false,
            title: 'Scrutario - OCR 配置',
            icon: resolveAppIconPath(),
            backgroundColor: '#f4f7fb',
            webPreferences: {
                preload: path.join(__dirname, '..', 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false
            }
        });
        const childWebContents = safeWindowWebContents(win);
        if (!childWebContents) {
            closeWindowSafely(win);
            resolve(normalizeImportFlowResult({ id: 'cancel' }));
            return;
        }
        const webContentsId = childWebContents.id;
        let settled = false;
        let revealed = false;
        const reveal = () => {
            if (revealed || win.isDestroyed())
                return;
            revealed = true;
            centerWindowOnCurrentScreen(win, width, height);
            win.show();
            win.focus();
        };
        const settle = (payload = {}) => {
            if (settled)
                return;
            settled = true;
            importFlowSessions.delete(webContentsId);
            importFlowPayloads.delete(webContentsId);
            closeWindowSafely(win);
            resolve(normalizeImportFlowResult(payload));
        };
        importFlowSessions.set(webContentsId, settle);
        importFlowPayloads.set(webContentsId, normalizeImportFlowPayload(options));
        if (isSmokeRun && options.smokeAutoResolve) {
            setTimeout(() => settle(options.smokeAutoResolve), 250).unref?.();
        }
        win.once('ready-to-show', reveal);
        childWebContents.once('did-finish-load', () => setTimeout(reveal, 30));
        setTimeout(reveal, 800).unref?.();
        win.once('closed', () => settle({ id: 'cancel' }));
        win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
            query: { importFlow: '1' }
        }).catch(() => settle({ id: 'cancel' }));
    });
}
function dragPoint(payload = {}) {
    const screenX = Number(payload.screenX);
    const screenY = Number(payload.screenY);
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY))
        return null;
    return { screenX, screenY };
}
function draggableWindowFromEvent(event) {
    const win = BrowserWindow.fromWebContents(event?.sender);
    if (!win || win.isDestroyed())
        return null;
    if (win !== mainWindow && win !== trainingWindow)
        return null;
    return win;
}
function beginWindowDrag(event, payload = {}) {
    const win = draggableWindowFromEvent(event);
    const point = dragPoint(payload);
    if (!win || !point)
        return;
    if (win.isFullScreen())
        win.setFullScreen(false);
    if (win.isMaximized())
        win.unmaximize();
    const [startX, startY] = win.getPosition();
    const [startWidth, startHeight] = win.getSize();
    const [startContentWidth, startContentHeight] = win.getContentSize();
    const startContentBounds = win.getContentBounds();
    windowDragSessions.set(event.sender.id, {
        windowId: win.id,
        startX,
        startY,
        startWidth,
        startHeight,
        startContentWidth,
        startContentHeight,
        startContentBounds,
        startMouseX: point.screenX,
        startMouseY: point.screenY,
        lastMoveAt: 0
    });
}
function moveWindowDrag(event, payload = {}) {
    const win = draggableWindowFromEvent(event);
    const point = dragPoint(payload);
    const session = windowDragSessions.get(event.sender.id);
    if (!win || !point || !session || session.windowId !== win.id)
        return;
    const now = Date.now();
    if (now - Number(session.lastMoveAt || 0) < 8)
        return;
    session.lastMoveAt = now;
    win.setBounds({
        x: Math.round(session.startX + point.screenX - session.startMouseX),
        y: Math.round(session.startY + point.screenY - session.startMouseY),
        width: Math.round(session.startWidth),
        height: Math.round(session.startHeight)
    }, false);
}
function endWindowDrag(event) {
    const session = windowDragSessions.get(event.sender.id);
    const win = BrowserWindow.fromWebContents(event?.sender);
    if (session && win && !win.isDestroyed() && session.windowId === win.id) {
        const [x, y] = win.getPosition();
        win.setBounds({
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(session.startWidth),
            height: Math.round(session.startHeight)
        }, false);
    }
    windowDragSessions.delete(event.sender.id);
}
async function initialize() {
    const userData = app.getPath('userData');
    await fs.mkdir(userData, { recursive: true });
    await initLog();
    await fs.writeFile(path.join(userData, APP_DATA_MARKER), 'Scrutario data root\n', 'utf8');
    const rootDir = path.join(app.getPath('userData'), 'lib');
    library = new LibraryDatabase(rootDir);
    ocrPackageManager = new OcrPackageManager(userData, {
        bundledPackagesDir: resolveBundledOcrPackagesDir(),
        installBundledPackages: app.isPackaged && process.env.SCRUTARIO_DISABLE_BUNDLED_OCR !== '1'
    });
    await ocrPackageManager.init();
    documentConverterManager = new DocumentConverterManager(userData, {
        bundledPackageDir: resolveBundledDocumentConverterPackageDir(),
        installBundledPackage: app.isPackaged && process.env.SCRUTARIO_DISABLE_BUNDLED_CONVERTER !== '1'
    });
    await documentConverterManager.init();
    trainingManager = new TrainingManager(userData, {
        bundledPackageDir: resolveBundledTrainingPackageDir(),
        installBundledPackage: app.isPackaged && process.env.SCRUTARIO_DISABLE_BUNDLED_TRAINING !== '1'
    });
    await trainingManager.init();
    await ensureCurrentPackageVersionMeta();
    ocrService = new OcrRouterService(ocrPackageManager);
    await library.init();
    const recovered = await library.recoverInterruptedOcrTasks();
    if (recovered?.recovered) {
        await logInfo('ocr_recovered_interrupted_tasks', recovered);
    }
}
function scheduleSearchIndexMaintenance() {
    if (!library?.searchIndexRebuildPending)
        return;
    setTimeout(async () => {
        if (!library || appIsQuitting)
            return;
        let lastLogged = 0;
        try {
            await logInfo('search_index_rebuild_start');
            const result = await library.rebuildSearchIndexBatched({
                progress: ({ processed, total }) => {
                    const now = Date.now();
                    if (now - lastLogged < 10000 && processed < total)
                        return;
                    lastLogged = now;
                    logInfo('search_index_rebuild_progress', { processed, total });
                },
                shouldCancel: () => appIsQuitting
            });
            await logInfo('search_index_rebuild_done', result);
        }
        catch (error) {
            await logError('search_index_rebuild_failed', error);
        }
    }, 1500).unref?.();
}
function hasUsefulText(pages) {
    const textLength = pages.reduce((sum, page) => sum + pageText(page).replace(/\s/g, '').length, 0);
    return textLength >= Math.max(8, pages.length * 2);
}
function pageText(page) {
    if (page && typeof page === 'object')
        return String(page.text || page.ocr_text || '');
    return String(page || '');
}
function isSupportedImagePath(filePath) {
    return /\.(png|jpe?g|jfif|bmp|gif|webp|tiff?|avif|heic|heif)$/i.test(String(filePath || ''));
}
function naturalFileSort(a, b) {
    return String(a).localeCompare(String(b), 'zh-Hans-CN', {
        numeric: true,
        sensitivity: 'base'
    });
}
async function convertImagesToPdf(imagePaths = [], outputPath) {
    const files = [...new Set(imagePaths.map((item) => String(item || '').trim()).filter(isSupportedImagePath))]
        .sort(naturalFileSort);
    if (!files.length) {
        throw new Error('请选择 PNG、JPG、BMP、GIF 或 WebP 图片');
    }
    if (!outputPath || path.extname(outputPath).toLowerCase() !== '.pdf') {
        throw new Error('输出文件必须是 PDF');
    }
    const pdf = await PDFDocument.create();
    for (const filePath of files) {
        const ext = path.extname(filePath).toLowerCase();
        const sourceBytes = await fs.readFile(filePath);
        let image;
        if (ext === '.jpg' || ext === '.jpeg') {
            image = await pdf.embedJpg(sourceBytes);
        }
        else if (ext === '.png') {
            image = await pdf.embedPng(sourceBytes);
        }
        else {
            const decoded = nativeImage.createFromPath(filePath);
            if (decoded.isEmpty()) {
                throw new Error(`图片无法读取：${path.basename(filePath)}`);
            }
            image = await pdf.embedPng(decoded.toPNG());
        }
        const maxPageSide = 1800;
        const scale = Math.min(1, maxPageSide / Math.max(image.width, image.height));
        const width = Math.max(1, image.width * scale);
        const height = Math.max(1, image.height * scale);
        const page = pdf.addPage([width, height]);
        page.drawImage(image, { x: 0, y: 0, width, height });
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const bytes = await pdf.save({ useObjectStreams: true });
    await fs.writeFile(outputPath, Buffer.from(bytes));
    return {
        pdfPath: outputPath,
        pageCount: files.length
    };
}
async function cleanupAutoGeneratedImagePdf(filePath) {
    const targetPath = path.resolve(String(filePath || ''));
    const importDir = path.resolve(path.join(app.getPath('userData'), 'tmp', 'img-pdf'));
    if (!targetPath.startsWith(`${importDir}${path.sep}`))
        return;
    await fs.rm(targetPath, { force: true }).catch(() => { });
}
function sendOcrProgress(payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ocr:progress', payload);
    }
}
function sendOcrPackageProgress(payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ocrPackage:progress', payload);
    }
}
function sendDocumentConverterProgress(payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('documentConverter:progress', payload);
    }
}
function sendTrainingProgress(payload) {
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
            win.webContents.send('training:progress', payload);
        }
    }
}
function sendDocumentImportProgress(payload) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('documentImport:progress', payload);
    }
}
function createOcrControl(documentId) {
    if (ocrControls.has(documentId)) {
        throw new Error('这份资料已有 OCR 任务正在运行');
    }
    const control = {
        state: 'running',
        waiters: [],
        shouldCancel() {
            return this.state === 'cancelled';
        },
        async waitIfPaused() {
            while (this.state === 'paused') {
                await new Promise((resolve) => this.waiters.push(resolve));
            }
        },
        setState(nextState) {
            this.state = nextState;
            const waiters = this.waiters.splice(0);
            for (const resolve of waiters)
                resolve();
        }
    };
    ocrControls.set(documentId, control);
    return control;
}
function getOcrControl(documentId) {
    return ocrControls.get(Number(documentId));
}
function queuedOcrJob(documentId) {
    const id = Number(documentId);
    return ocrQueue.find((job) => job.documentId === id) || null;
}
function runOcrQueue() {
    if (appIsQuitting)
        return;
    if (ocrQueuePumpScheduled)
        return;
    ocrQueuePumpScheduled = true;
    queueMicrotask(() => {
        ocrQueuePumpScheduled = false;
        if (appIsQuitting)
            return;
        while (ocrQueue.length && ocrControls.size < OCR_MAX_CONCURRENCY) {
            const job = ocrQueue.shift();
            runOcrForDocument(job.documentId, job.options)
                .catch((error) => logError('ocr_queue_job_failed', error, { documentId: job.documentId }))
                .finally(() => runOcrQueue());
        }
    });
}
async function enqueueOcrForDocument(documentId, options = {}) {
    if (appIsQuitting) {
        throw new Error('应用正在退出，不能启动新的 OCR 任务');
    }
    const id = Number(documentId);
    if (!Number.isInteger(id) || id < 1) {
        throw new Error('资料编号无效');
    }
    if (ocrControls.has(id) || queuedOcrJob(id)) {
        throw new Error('这份资料已经有 OCR 任务正在运行或等待运行');
    }
    await library.setDocumentStatus(id, 'ocr_queued');
    await logInfo('ocr_enqueue', {
        documentId: id,
        packageId: options.packageId || '',
        profileId: options.profileId || '',
        profileName: options.profileName || '',
        pageRanges: options.pageRanges || ''
    });
    sendOcrProgress({
        documentId: id,
        stage: 'ocr_queued',
        message: ocrControls.size >= OCR_MAX_CONCURRENCY
            ? `已加入 OCR 后台队列，当前 ${ocrControls.size}/${OCR_MAX_CONCURRENCY} 个任务运行中`
            : '已加入 OCR 后台队列，准备开始'
    });
    ocrQueue.push({ documentId: id, options });
    runOcrQueue();
    return library.getDocument(id);
}
async function markOcrErrors(documentId, errors = []) {
    for (const error of errors) {
        if (Array.isArray(error.pageNumbers) && error.pageNumbers.length) {
            await library.markOcrPages(documentId, error.pageNumbers, 'failed', error.message);
        }
        else {
            await library.markOcrPageRange(documentId, error.startPage, error.pageCount, 'failed', error.message);
        }
    }
}
function successfulOcrPageCount(documentId) {
    const row = library.get(`
    SELECT COUNT(*) AS count
    FROM pages
    WHERE document_id = ?
      AND (
        LENGTH(TRIM(COALESCE(ocr_text, ''))) > 0
        OR LENGTH(TRIM(COALESCE(corrected_text, ''))) > 0
        OR ocr_status IN ('ready', 'done', 'skipped')
      );
  `, [documentId]);
    return Number(row?.count || 0);
}
async function markMissingPagesAfterOcrFailure(documentId, pageCount, errorMessage) {
    const total = Number(pageCount || 0);
    if (!Number.isInteger(total) || total < 1)
        return [];
    const rows = library.all('SELECT page_number FROM pages WHERE document_id = ?;', [documentId]);
    const existing = new Set(rows.map((row) => Number(row.page_number)));
    const missing = [];
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
        if (!existing.has(pageNumber))
            missing.push(pageNumber);
    }
    if (missing.length) {
        await library.markOcrPages(documentId, missing, 'failed', errorMessage || 'OCR 任务中断，页面未完成');
    }
    return missing;
}
async function markSkippedByPageMap(documentId, pageMap = [], totalPages = 0) {
    const total = Number(totalPages || 0);
    if (!total || !Array.isArray(pageMap) || !pageMap.length)
        return;
    const scanned = new Set(pageMap.map((pageNumber) => Number(pageNumber)));
    const skipped = [];
    for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
        if (!scanned.has(pageNumber))
            skipped.push(pageNumber);
    }
    if (skipped.length) {
        await library.markOcrPages(documentId, skipped, 'skipped', '扫描规则已跳过');
    }
}
function shouldPersistOcrCheckpoint(documentId, lastPage = 0, force = false) {
    const id = Number(documentId);
    const now = Date.now();
    const state = ocrPersistState.get(id) || { lastPage: 0, lastPersistAt: 0 };
    const pageDelta = Math.abs(Number(lastPage || 0) - Number(state.lastPage || 0));
    const timeDelta = now - Number(state.lastPersistAt || 0);
    const shouldPersist = force
        || !state.lastPersistAt
        || pageDelta >= OCR_CHECKPOINT_PERSIST_PAGES
        || timeDelta >= OCR_CHECKPOINT_PERSIST_MS;
    if (shouldPersist) {
        ocrPersistState.set(id, { lastPage: Number(lastPage || 0), lastPersistAt: now });
    }
    return shouldPersist;
}
function buildEffectiveScanRules(doc, options = {}) {
    const baseRules = normalizeScanRules(doc.scan_rules || {});
    if (!options.pageRanges && !options.scanRegions)
        return doc.scan_rules || null;
    const overrideProfile = {
        id: `adhoc-${Date.now()}`,
        name: '本次 OCR 范围',
        action: 'scan',
        scope: options.pageRanges ? 'range' : 'all',
        ranges: String(options.pageRanges || ''),
        direction: baseRules.direction || 'horizontal-ltr-ttb',
        autoOrder: baseRules.autoOrder !== false,
        regions: Array.isArray(options.scanRegions) ? options.scanRegions : []
    };
    return {
        ...baseRules,
        enabled: true,
        limitRanges: options.pageRanges ? String(options.pageRanges || '') : baseRules.limitRanges || '',
        profiles: Array.isArray(options.scanRegions) && options.scanRegions.length
            ? [...(baseRules.profiles || []), overrideProfile]
            : (baseRules.profiles || [])
    };
}
function resolveWritingDirection(options = {}, scanRules = null) {
    if (scanRules?.enabled) {
        const normalized = normalizeScanRules(scanRules);
        const profile = Array.isArray(normalized.profiles) ? normalized.profiles[0] : null;
        return profile?.direction || normalized.direction || options.writingDirection || 'horizontal-ltr-ttb';
    }
    return options.writingDirection || 'horizontal-ltr-ttb';
}
function hasCjkText(value) {
    return /[\u3400-\u9fff\uf900-\ufaff]/.test(String(value || ''));
}
function shouldExpectCjkForDocument(doc = {}, scanRules = null, options = {}) {
    if (options.expectCjk === true)
        return true;
    const direction = resolveWritingDirection(options, scanRules);
    if (String(direction || '').startsWith('vertical'))
        return true;
    return [
        doc.title,
        doc.author,
        doc.version,
        doc.original_path,
        doc.stored_pdf_path,
        doc.file_type
    ].some(hasCjkText);
}
function normalizeManualRegion(region = {}) {
    const x = Math.max(0, Math.min(0.99, Number(region.x || 0)));
    const y = Math.max(0, Math.min(0.99, Number(region.y || 0)));
    const width = Math.max(0.01, Math.min(1 - x, Number(region.width || 0.01)));
    const height = Math.max(0.01, Math.min(1 - y, Number(region.height || 0.01)));
    return {
        id: `manual-${Date.now()}`,
        type: 'include',
        label: '局部识别',
        order: 1,
        x,
        y,
        width,
        height
    };
}
function averageScore(blocks = []) {
    const scores = (Array.isArray(blocks) ? blocks : [])
        .map((block) => Number(block?.score))
        .filter((score) => Number.isFinite(score));
    if (!scores.length)
        return null;
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}
function escapePreviewHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
function buildTextPreviewHtml(pages = [], title = '') {
    const safePages = Array.isArray(pages) && pages.length ? pages : [''];
    const pageItems = safePages.map((pageText, index) => `
    <section class="page">
      <header>
        <strong>${escapePreviewHtml(title || 'Imported document')}</strong>
        <span>${index + 1} / ${safePages.length}</span>
      </header>
      <main>${escapePreviewHtml(pageText).replace(/\n/g, '<br>')}</main>
    </section>
  `).join('\n');
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>
    @page { size: A4; margin: 18mm 16mm; }
    body { margin: 0; font-family: "Microsoft YaHei", "SimSun", "Noto Sans CJK SC", sans-serif; color: #111827; background: #fff; }
    .page { page-break-after: always; min-height: 250mm; }
    .page:last-child { page-break-after: auto; }
    header { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 18px; color: #475569; font-size: 11pt; }
    strong { color: #111827; font-weight: 700; }
    main { font-size: 14pt; line-height: 1.85; white-space: normal; word-break: break-word; }
  </style>
</head>
<body>${pageItems}</body>
</html>`;
}
async function writeDocumentTextPagesPdf({ pages = [], outputPath, title = '' } = {}) {
    if (!outputPath)
        throw new Error('缺少文档预览 PDF 输出路径');
    const pdfWindow = new BrowserWindow({
        show: false,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    try {
        await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildTextPreviewHtml(pages, title))}`);
        const data = await pdfWindow.webContents.printToPDF({
            printBackground: true,
            pageSize: 'A4',
            margins: {
                marginType: 'custom',
                top: 32,
                bottom: 32,
                left: 28,
                right: 28
            }
        });
        await fs.mkdir(path.dirname(outputPath), { recursive: true });
        await fs.writeFile(outputPath, data);
    }
    finally {
        if (!pdfWindow.isDestroyed())
            pdfWindow.destroy();
    }
    return outputPath;
}
async function writeSearchablePdf(filePath, doc, pages) {
    const pdfWindow = new BrowserWindow({
        show: false,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    try {
        const html = buildExportHtml(doc, pages);
        await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const data = await pdfWindow.webContents.printToPDF({
            printBackground: true,
            pageSize: 'A4',
            margins: {
                marginType: 'custom',
                top: 32,
                bottom: 32,
                left: 28,
                right: 28
            }
        });
        await fs.writeFile(filePath, data);
    }
    finally {
        if (!pdfWindow.isDestroyed())
            pdfWindow.destroy();
    }
}
async function resolveOcrProfileOptions(payload = {}) {
    const packageId = String(payload.packageId || payload.ocrPackageId || '').trim();
    if (!packageId)
        return {};
    if (trainingManager && isTrainedOcrPackageId(packageId)) {
        return trainingManager.resolveTrainedOcrProfileOptions(packageId, payload.profileId || payload.ocrProfileId || '', payload.ocrMode || payload.mode || 'balanced', ocrPackageManager);
    }
    const replacementOptions = trainingManager
        ? await trainingManager.resolveReplacementForBasePackage(packageId, payload.ocrMode || payload.mode || 'balanced', ocrPackageManager)
        : null;
    if (replacementOptions)
        return replacementOptions;
    const info = await ocrPackageManager.getInstalledInfo(packageId);
    if (!info.installed || !info.canActivate) {
        throw new Error('请先下载安装所选 OCR 识别能力');
    }
    return ocrPackageManager.resolveProfileOptions(packageId, payload.profileId || payload.ocrProfileId || '', payload.ocrMode || payload.mode || 'balanced');
}
async function resolveOcrQualityFallbackOptions(options = {}, scanRules = null) {
    const selectedPackageId = String(options.packageId || '').trim();
    if (!ocrPackageManager || !selectedPackageId || selectedPackageId === 'paddle-ppocrv5')
        return {};
    const direction = resolveWritingDirection(options, scanRules);
    const expectCjk = options.expectCjk === true || String(direction || '').startsWith('vertical');
    if (!expectCjk)
        return {};
    const minScoreByPackage = {
        'cnocr-doc': 0.35,
        tesseract5: 0.35,
        'kraken-htr': 0.05
    };
    const minCjkCharsByPackage = {
        tesseract5: 10
    };
    const minCjkRatioByPackage = {
        tesseract5: 0.35
    };
    const qualityPolicy = {
        expectCjk,
        minCjkChars: minCjkCharsByPackage[selectedPackageId] ?? 6,
        minCjkRatio: minCjkRatioByPackage[selectedPackageId] ?? 0.18,
        minScore: minScoreByPackage[selectedPackageId] ?? 0.08,
        maxConsecutiveLowQualityPages: selectedPackageId === 'kraken-htr' ? 4 : 8,
        abortMessage: selectedPackageId === 'kraken-htr'
            ? 'Kraken 当前模型连续多页没有得到可用中文结果'
            : '当前 OCR 模型连续多页没有得到可用中文结果'
    };
    const paddleInfo = await ocrPackageManager.getInstalledInfo('paddle-ppocrv5').catch(() => null);
    if (!paddleInfo?.installed || !paddleInfo?.canActivate) {
        return { qualityPolicy };
    }
    const fallback = ocrPackageManager.resolveProfileOptions('paddle-ppocrv5', '', options.ocrMode === 'efficiency' ? 'balanced' : 'precision');
    return {
        qualityPolicy,
        fallbackPackageId: fallback.packageId,
        fallbackProfile: fallback.profile || {},
        fallbackDpi: fallback.dpi || 280,
        fallbackWritingDirection: direction || fallback.writingDirection || 'horizontal-ltr',
        fallbackQuality: qualityPolicy
    };
}
async function runOcrForRegion(payload = {}) {
    const documentId = Number(payload.documentId);
    const pageNumber = Number(payload.pageNumber);
    const doc = await library.getDocument(documentId);
    if (!doc || !doc.stored_pdf_path) {
        throw new Error('没有可识别的 PDF');
    }
    if (!Number.isInteger(pageNumber) || pageNumber < 1) {
        throw new Error('页码无效');
    }
    if (ocrControls.has(documentId)) {
        throw new Error('这份资料已有 OCR 任务正在运行');
    }
    const region = normalizeManualRegion(payload.region || {});
    const scanRules = {
        ...(doc.scan_rules || {}),
        enabled: true,
        scope: 'range',
        ranges: String(pageNumber),
        regions: [region]
    };
    const pages = await ocrService.ocrPdf(doc.stored_pdf_path, {
        extractionMode: 'fullPage',
        parser: 'multi_para',
        angle: true,
        maxSideLen: 1600,
        scanRules
    }, (progress) => {
        sendOcrProgress({ documentId, ...progress, message: progress.message || '局部识别中' });
    });
    const page = pages[pageNumber - 1] || {};
    const text = cleanDisplayText(pageText(page));
    if (!text) {
        throw new Error('框选区域没有识别到文本');
    }
    return {
        text,
        block: {
            index: 0,
            text,
            end: '\n',
            score: averageScore(page.blocks),
            bounds: {
                x: Math.round(region.x * 1000),
                y: Math.round(region.y * 1000),
                width: Math.round(region.width * 1000),
                height: Math.round(region.height * 1000)
            },
            pageWidth: 1000,
            pageHeight: 1000
        }
    };
}
async function runOcrForDocument(documentId, options = {}) {
    documentId = Number(documentId);
    const control = createOcrControl(documentId);
    try {
        const doc = await library.getDocument(documentId);
        if (!doc || !doc.stored_pdf_path) {
            throw new Error('没有可识别的 PDF');
        }
        await library.setDocumentStatus(documentId, 'ocr_running');
        ocrPersistState.set(documentId, { lastPage: 0, lastPersistAt: 0 });
        await logInfo('ocr_start', {
            documentId,
            packageId: options.packageId || '',
            profileId: options.profileId || '',
            profileName: options.profileName || '',
            maxSideLen: options.maxSideLen || '',
            chunkMaxPages: options.chunkMaxPages || ''
        });
        sendOcrProgress({ documentId, stage: 'ocr_start', message: '开始 OCR' });
        const effectiveScanRules = buildEffectiveScanRules(doc, options);
        const scanRulesEnabled = Boolean(effectiveScanRules?.enabled);
        const mergePages = Boolean(options.mergePages || options.pageRanges);
        const expectCjk = shouldExpectCjkForDocument(doc, effectiveScanRules, options);
        const qualityFallbackOptions = await resolveOcrQualityFallbackOptions({ ...options, expectCjk }, effectiveScanRules);
        if (qualityFallbackOptions.fallbackPackageId) {
            await logInfo('ocr_quality_fallback_enabled', {
                documentId,
                packageId: options.packageId || '',
                fallbackPackageId: qualityFallbackOptions.fallbackPackageId,
                direction: resolveWritingDirection(options, effectiveScanRules)
            });
        }
        const pages = await ocrService.ocrPdf(doc.stored_pdf_path, {
            ...options,
            ...qualityFallbackOptions,
            forceChunk: true,
            chunkMaxPages: positiveInteger(options.chunkMaxPages, 2),
            chunkDelayMs: Number.isFinite(Number(options.chunkDelayMs)) ? Number(options.chunkDelayMs) : 80,
            shouldCancel: () => control.shouldCancel(),
            waitIfPaused: () => control.waitIfPaused(),
            scanRules: effectiveScanRules,
            writingDirection: resolveWritingDirection(options, effectiveScanRules),
            onPageDone: scanRulesEnabled
                ? async (page) => {
                    const pageNumbers = page.pageNumbers || [];
                    const lastPage = pageNumbers[pageNumbers.length - 1] || page.startPage;
                    const processed = Number(page.processedSelected || 0) || lastPage;
                    const total = Number(page.selectedTotal || 0) || doc.page_count || 0;
                    const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
                    await library.upsertSpecificPages(documentId, pageNumbers, page.pages || [], '', {
                        durationMs: page.durationMs,
                        persist,
                        preserveExistingOnEmpty: true
                    });
                    sendOcrProgress({
                        documentId,
                        stage: 'ocr_checkpoint',
                        processed,
                        total,
                        pageNumbers,
                        startPage: pageNumbers[0] || page.startPage,
                        endPage: lastPage,
                        message: `已写入第 ${lastPage} 页`
                    });
                }
                : async (page) => {
                    const lastPage = page.startPage + page.pageCount - 1;
                    const processed = Number(page.processedSelected || 0) || lastPage;
                    const total = Number(page.selectedTotal || 0) || doc.page_count || 0;
                    const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
                    await library.upsertPageBatch(documentId, page.startPage, page.pages || [], '', {
                        durationMs: page.durationMs,
                        persist,
                        preserveExistingOnEmpty: true
                    });
                    sendOcrProgress({
                        documentId,
                        stage: 'ocr_checkpoint',
                        processed,
                        total,
                        pageNumbers: page.pageNumbers || [page.startPage],
                        startPage: page.startPage,
                        endPage: lastPage,
                        message: `已写入第 ${lastPage} 页`
                    });
                },
            onChunkDone: scanRulesEnabled
                ? async (chunk) => {
                    const lastPage = (chunk.pageNumbers || [])[chunk.pageNumbers.length - 1] || chunk.startPage + chunk.pageCount - 1;
                    const processed = Number(chunk.processedSelected || 0) || lastPage;
                    const total = Number(chunk.selectedTotal || 0) || doc.page_count || 0;
                    const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
                    await library.upsertSpecificPages(documentId, chunk.pageNumbers || [], chunk.pages || [], '', {
                        durationMs: chunk.durationMs,
                        persist,
                        preserveExistingOnEmpty: true
                    });
                    sendOcrProgress({
                        documentId,
                        stage: 'ocr_checkpoint',
                        processed,
                        total,
                        pageNumbers: chunk.pageNumbers || [],
                        startPage: (chunk.pageNumbers || [])[0] || chunk.startPage,
                        endPage: lastPage,
                        message: `已保存到第 ${lastPage} 页`
                    });
                    await logInfo('ocr_checkpoint', {
                        documentId,
                        startPage: (chunk.pageNumbers || [])[0] || chunk.startPage,
                        endPage: lastPage,
                        pageNumbers: chunk.pageNumbers || [],
                        durationMs: chunk.durationMs || 0,
                        persisted: persist
                    });
                }
                : async (chunk) => {
                    const lastPage = chunk.startPage + chunk.pageCount - 1;
                    const processed = Number(chunk.processedSelected || 0) || lastPage;
                    const total = Number(chunk.selectedTotal || 0) || doc.page_count || 0;
                    const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
                    await library.upsertPageBatch(documentId, chunk.startPage, chunk.pages || [], '', {
                        durationMs: chunk.durationMs,
                        persist,
                        preserveExistingOnEmpty: true
                    });
                    sendOcrProgress({
                        documentId,
                        stage: 'ocr_checkpoint',
                        processed,
                        total,
                        pageNumbers: [],
                        startPage: chunk.startPage,
                        endPage: lastPage,
                        message: `已保存到第 ${lastPage} 页`
                    });
                    await logInfo('ocr_checkpoint', {
                        documentId,
                        startPage: chunk.startPage,
                        endPage: lastPage,
                        durationMs: chunk.durationMs || 0,
                        persisted: persist
                    });
                },
            onChunkError: scanRulesEnabled
                ? async (chunk) => {
                    await library.markOcrPages(documentId, chunk.pageNumbers || [], 'failed', chunk.error?.message || 'OCR 分段失败');
                    await logError('ocr_chunk_failed', chunk.error, {
                        documentId,
                        pageNumbers: chunk.pageNumbers || []
                    });
                }
                : async (chunk) => {
                    await library.markOcrPageRange(documentId, chunk.startPage, chunk.pageCount, 'failed', chunk.error?.message || 'OCR 分段失败');
                    await logError('ocr_chunk_failed', chunk.error, {
                        documentId,
                        startPage: chunk.startPage,
                        pageCount: chunk.pageCount
                    });
                }
        }, (progress) => {
            sendOcrProgress({ documentId, ...progress });
        });
        const errors = Array.isArray(pages.ocrErrors) ? pages.ocrErrors : [];
        if (scanRulesEnabled && Array.isArray(pages.pageMap) && !options.pageRanges && !options.scanRegions) {
            await markSkippedByPageMap(documentId, pages.pageMap, pages.totalPages || doc.page_count);
        }
        await markOcrErrors(documentId, errors);
        const remainingIssues = await library.getOcrIssues(documentId);
        await library.setDocumentStatus(documentId, remainingIssues.length ? 'ocr_partial' : 'ready');
        await logInfo('ocr_done', {
            documentId,
            status: remainingIssues.length ? 'ocr_partial' : 'ready',
            errors: errors.length,
            remainingIssues: remainingIssues.length
        });
        const completedTotal = Array.isArray(pages.pageMap) && pages.pageMap.length
            ? pages.pageMap.length
            : (doc.page_count || pages.length);
        sendOcrProgress({
            documentId,
            stage: errors.length ? 'ocr_partial' : 'ocr_done',
            processed: completedTotal,
            total: completedTotal,
            originalTotal: doc.page_count || pages.totalPages || pages.length,
            message: errors.length ? `OCR 完成，${errors.length} 个分段失败` : 'OCR 完成'
        });
        return library.getDocument(documentId);
    }
    catch (error) {
        const cancelled = control.shouldCancel();
        const doc = await library.getDocument(documentId).catch(() => null);
        let failedPages = [];
        if (!cancelled) {
            failedPages = await markMissingPagesAfterOcrFailure(documentId, doc?.page_count || 0, error.message);
        }
        const successCount = successfulOcrPageCount(documentId);
        const nextStatus = cancelled
            ? 'ocr_cancelled'
            : successCount > 0 ? 'ocr_partial' : 'ocr_failed';
        await library.setDocumentStatus(documentId, nextStatus);
        await logError(nextStatus, error, {
            documentId,
            successCount,
            failedPages: failedPages.slice(0, 100),
            failedPageCount: failedPages.length
        });
        sendOcrProgress({
            documentId,
            stage: nextStatus,
            processed: successCount,
            total: doc?.page_count || 0,
            message: nextStatus === 'ocr_partial'
                ? `OCR 部分完成，${failedPages.length || '部分'}页失败，可重试问题页`
                : error.message
        });
        throw error;
    }
    finally {
        ocrControls.delete(documentId);
        ocrPersistState.delete(documentId);
    }
}
if (gotSingleInstanceLock) {
    app.whenReady().then(async () => {
        Menu.setApplicationMenu(null);
        if (isFirstLaunchSmoke) {
            const startedAt = Date.now();
            createWindow({ deferLoad: true });
            await waitForStartupWindowPaint(2000);
            const startupVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
            const startupUrl = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : '';
            if (!startupVisible) {
                throw new Error('first launch smoke: startup window was not visible before initialization');
            }
            await initialize();
            const mainLoadPromise = new Promise((resolve) => {
                if (!mainWindow || mainWindow.isDestroyed())
                    return resolve(false);
                const finish = (ok) => {
                    clearTimeout(timer);
                    mainWindow?.webContents?.off('did-finish-load', onFinish);
                    mainWindow?.webContents?.off('did-fail-load', onFail);
                    resolve(ok);
                };
                const onFinish = () => finish(true);
                const onFail = () => finish(false);
                const timer = setTimeout(() => finish(false), 8000);
                timer.unref?.();
                mainWindow.webContents.once('did-finish-load', onFinish);
                mainWindow.webContents.once('did-fail-load', onFail);
            });
            loadMainWindow();
            const mainLoaded = await mainLoadPromise;
            const finalVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
            await writeSmokeResult({
                ok: startupVisible && mainLoaded && finalVisible,
                startupVisible,
                startupUrl: startupUrl.slice(0, 80),
                mainLoaded,
                finalVisible,
                elapsedMs: Date.now() - startedAt,
                userData: app.getPath('userData')
            });
            console.log(JSON.stringify({ ok: startupVisible && mainLoaded && finalVisible, startupVisible, mainLoaded, finalVisible }));
            app.quit();
        }
        else if (isSmokeRun) {
            await initialize();
            createWindow();
            scheduleSearchIndexMaintenance();
        }
        else {
            createWindow({ deferLoad: true });
            await waitForStartupWindowPaint();
            try {
                await initialize();
                loadMainWindow();
                scheduleSearchIndexMaintenance();
                maybeAutoCheckForUpdates();
            }
            catch (error) {
                await logError('app_initialize_failed', error).catch(() => { });
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.loadURL(startupPageUrl('Scrutario 启动失败', error.message || '初始化本地资料库失败'));
                }
            }
        }
        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0)
                createWindow();
        });
    });
}
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin')
        app.quit();
});
let quitAfterOcrShutdown = false;
async function shutdownBackgroundWorkForQuit() {
    appIsQuitting = true;
    const runningIds = [...ocrControls.keys()];
    const queuedJobs = ocrQueue.splice(0);
    for (const [documentId, control] of ocrControls.entries()) {
        control.setState('cancelled');
        sendOcrProgress({ documentId, stage: 'ocr_cancel_requested', message: '应用退出，正在停止 OCR' });
    }
    for (const job of queuedJobs) {
        await library?.setDocumentStatus(job.documentId, 'ocr_cancelled').catch(() => { });
        sendOcrProgress({ documentId: job.documentId, stage: 'ocr_cancelled', message: '应用退出，已取消等待中的 OCR' });
    }
    await logInfo('app_quit_background_shutdown', {
        runningOcrTasks: runningIds,
        queuedOcrTasks: queuedJobs.map((job) => job.documentId)
    });
    await ocrService?.shutdown().catch((error) => logError('ocr_service_shutdown_failed', error));
}
app.on('before-quit', (event) => {
    if (quitAfterOcrShutdown)
        return;
    event.preventDefault();
    quitAfterOcrShutdown = true;
    shutdownBackgroundWorkForQuit().finally(() => app.quit());
});
ipcMain.handle('documents:list', async () => library.listDocuments());
ipcMain.handle('documents:get', async (_event, id) => library.getDocument(id));
ipcMain.handle('documents:getOcrIssues', async (_event, documentId) => library.getOcrIssues(documentId));
ipcMain.handle('bookmarks:list', async (_event, query = '') => library.listBookmarks(query));
ipcMain.handle('bookmarks:create', async (_event, payload = {}) => {
    const result = await library.createBookmark(payload);
    await logInfo('bookmark_create', { bookmarkId: result?.id, documentId: result?.document_id, pageNumber: result?.page_number });
    return result;
});
ipcMain.handle('bookmarks:update', async (_event, bookmarkId, payload = {}) => {
    const result = await library.updateBookmark(bookmarkId, payload);
    await logInfo('bookmark_update', { bookmarkId: result?.id, documentId: result?.document_id, pageNumber: result?.page_number });
    return result;
});
ipcMain.handle('bookmarks:duplicate', async (_event, bookmarkId) => {
    const result = await library.duplicateBookmark(bookmarkId);
    await logInfo('bookmark_duplicate', { sourceBookmarkId: bookmarkId, bookmarkId: result?.id });
    return result;
});
ipcMain.handle('bookmarks:delete', async (_event, bookmarkId) => {
    const result = await library.deleteBookmark(bookmarkId);
    await logInfo('bookmark_delete', { bookmarkId, result });
    return result;
});
ipcMain.handle('app:getPaths', async () => ({
    userData: app.getPath('userData'),
    library: library?.rootDir || '',
    pdf: library?.pdfDir || '',
    ocrPackages: ocrPackageManager?.rootDir || '',
    ocrDownloads: ocrPackageManager?.downloadDir || '',
    ocrRuntimes: ocrPackageManager?.runtimeDir || '',
    documentConverters: documentConverterManager?.rootDir || '',
    documentConverterDownloads: documentConverterManager?.downloadDir || '',
    training: trainingManager?.rootDir || '',
    trainingDatasets: trainingManager?.datasetDir || '',
    trainingPackages: trainingManager?.packageDir || '',
    trainingDownloads: trainingManager?.downloadDir || '',
    trainingModels: trainingManager?.modelDir || '',
    trainingBackups: trainingManager?.backupDir || '',
    updates: path.dirname(updateConfigPath()),
    temp: path.join(app.getPath('userData'), 'temp'),
    log: logPath,
    logs: logPath ? path.dirname(logPath) : path.join(app.getPath('userData'), 'logs')
}));
ipcMain.handle('logs:list', async () => listLogFiles());
ipcMain.handle('logs:clearOld', async () => clearOldLogFiles());
ipcMain.handle('appDialog:show', async (event, options = {}) => showAppDialog(event, options));
ipcMain.on('appDialog:response', (event, payload = {}) => {
    const settle = appDialogSessions.get(event.sender.id);
    if (settle)
        settle(payload.id);
});
ipcMain.handle('importWizard:show', async (event, options = {}) => showImportWizardWindow(event, options));
ipcMain.on('importWizard:response', (event, payload = {}) => {
    const settle = importWizardSessions.get(event.sender.id);
    if (settle)
        settle(payload);
});
ipcMain.handle('importFlow:show', async (event, options = {}) => showImportFlowWindow(event, options));
ipcMain.handle('importFlow:getStartPayload', async (event) => {
    return importFlowPayloads.get(event.sender.id) || normalizeImportFlowPayload();
});
ipcMain.on('importFlow:finish', (event, payload = {}) => {
    const settle = importFlowSessions.get(event.sender.id);
    if (settle)
        settle(payload);
});
ipcMain.handle('app:openPath', async (_event, targetPath) => {
    const resolved = path.resolve(String(targetPath || ''));
    if (!resolved)
        return { ok: false };
    await logInfo('open_path', { path: resolved });
    const result = await shell.openPath(resolved);
    if (result)
        throw new Error(`无法打开路径：${result}`);
    return { ok: true };
});
ipcMain.handle('app:showInFolder', async (_event, targetPath) => {
    const resolved = path.resolve(String(targetPath || ''));
    await logInfo('show_in_folder', { path: resolved });
    shell.showItemInFolder(resolved);
    return { ok: true };
});
ipcMain.handle('appUpdates:get', async () => appUpdateSnapshot());
ipcMain.handle('appUpdates:saveConfig', async (_event, config = {}) => {
    const saved = await saveUpdateConfig(config);
    await configureAutoUpdaterFeed(saved);
    return appUpdateSnapshot();
});
ipcMain.handle('appUpdates:check', async (_event, options = {}) => checkForAppUpdates(options));
ipcMain.handle('appUpdates:download', async () => downloadAppUpdate());
ipcMain.handle('appUpdates:cancel', async () => cancelAppUpdateDownload());
ipcMain.handle('appUpdates:install', async () => installDownloadedAppUpdate());
ipcMain.handle('appUpdates:checkAll', async (_event, options = {}) => checkAllUpdates(options));
ipcMain.handle('appearance:setTheme', async (_event, theme) => {
    applyNativeTheme(theme === 'dark' ? 'dark' : 'light');
    return { ok: true };
});
ipcMain.on('windowDrag:start', beginWindowDrag);
ipcMain.on('windowDrag:move', moveWindowDrag);
ipcMain.on('windowDrag:end', endWindowDrag);
ipcMain.handle('appUpdates:skip', async (_event, payload = {}) => skipUpdateVersion(payload.updateId, payload.version));
ipcMain.handle('appUpdates:installCapability', async (_event, updateId) => installCapabilityUpdate(updateId));
ipcMain.handle('documents:updateMetadata', async (_event, payload) => {
    const result = await library.updateDocumentMetadata(payload.documentId, payload.metadata || {});
    await logInfo('document_metadata_update', { documentId: payload.documentId });
    return result;
});
ipcMain.handle('documents:delete', async (_event, documentId) => {
    const result = await library.deleteDocument(documentId);
    await logInfo('document_delete', { documentId, result });
    return result;
});
ipcMain.handle('documents:deleteMany', async (_event, documentIds = []) => {
    const ids = [...new Set((Array.isArray(documentIds) ? documentIds : []).map(Number).filter(Boolean))];
    const results = [];
    for (const id of ids) {
        results.push(await library.deleteDocument(id));
    }
    await logInfo('document_delete_many', { ids, deleted: results.filter((item) => item.deleted).length });
    return { deleted: results.filter((item) => item.deleted).length, results };
});
ipcMain.handle('ocrPackages:list', async () => {
    const packages = await ocrPackageManager.list();
    const trainedPackages = trainingManager
        ? await trainingManager.listOcrCapabilities((basePackageId) => ocrPackageManager.getInstalledInfo(basePackageId))
        : [];
    return [...packages, ...trainedPackages];
});
async function installOcrPackagePreferred(packageId, progress) {
    let releaseEntry = null;
    try {
        progress?.({ stage: 'ocr_package_release_check', percent: 0, message: '正在检查 GitHub Release 离线包' });
        releaseEntry = await findReleaseCapabilityPackage('ocr', packageId);
    }
    catch (error) {
        await logInfo('ocr_package_release_check_failed_fallback_online', { packageId, error: error?.message || String(error) }).catch(() => { });
        progress?.({ stage: 'ocr_package_release_unavailable', message: '未找到可用 Release 离线包，自动切换在线安装' });
    }
    if (releaseEntry) {
        try {
            await logInfo('ocr_package_install_release_start', { packageId, version: releaseEntry.version, assetName: releaseEntry.assetName });
            const result = await ocrPackageManager.installFromReleasePackage(packageId, releaseEntry, progress);
            const info = await ocrPackageManager.getInstalledInfo(packageId);
            await writePackageUpdateMeta(info.packageDir, {
                kind: 'ocr',
                id: packageId,
                version: releaseEntry.version,
                source: 'github-release',
                releaseTag: releaseEntry.releaseTag,
                assetName: releaseEntry.assetName
            });
            await logInfo('ocr_package_install_release_done', { packageId, version: releaseEntry.version, assetName: releaseEntry.assetName });
            return result;
        }
        catch (error) {
            await logError('ocr_package_install_release_failed', error, { packageId, version: releaseEntry.version, assetName: releaseEntry.assetName });
            throw error;
        }
    }
    progress?.({ stage: 'ocr_package_online_install', message: 'Release 中没有对应离线包，自动切换在线安装' });
    return ocrPackageManager.install(packageId, progress);
}
ipcMain.handle('ocrPackages:install', async (_event, packageId) => {
    await logInfo('ocr_package_install_start', { packageId });
    try {
        const result = await installOcrPackagePreferred(packageId, (progress) => sendOcrPackageProgress({ packageId, ...progress }));
        await logInfo('ocr_package_install_done', { packageId });
        return result;
    }
    catch (error) {
        await logError('ocr_package_install_failed', error, { packageId });
        throw error;
    }
});
ipcMain.handle('ocrPackages:pause', async () => {
    const result = await ocrPackageManager.pauseOperation();
    await logInfo('ocr_package_operation_pause', result).catch(() => { });
    sendOcrPackageProgress({ stage: 'ocr_package_paused', message: '能力包任务已暂停' });
    return result;
});
ipcMain.handle('ocrPackages:cancel', async () => {
    const result = await ocrPackageManager.cancelOperation();
    await logInfo('ocr_package_operation_cancel', result).catch(() => { });
    sendOcrPackageProgress({ stage: 'ocr_package_cancelled', message: '能力包任务已取消' });
    return result;
});
ipcMain.handle('ocrPackages:activate', async (_event, packageId) => {
    const result = await ocrPackageManager.activate(packageId);
    await logInfo('ocr_package_activate', { packageId });
    return result;
});
ipcMain.handle('ocrPackages:selfTest', async (_event, packageId) => {
    await logInfo('ocr_package_self_test_start', { packageId });
    try {
        const test = await ocrPackageManager.selfTest(packageId, (progress) => sendOcrPackageProgress({ packageId, ...progress }));
        await logInfo('ocr_package_self_test_done', { packageId, ok: test.ok });
        return ocrPackageManager.list();
    }
    catch (error) {
        await logError('ocr_package_self_test_failed', error, { packageId });
        throw error;
    }
});
ipcMain.handle('ocrPackages:importOffline', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入离线 OCR 能力包',
        filters: [
            { name: 'Scrutario OCR package', extensions: ['socr'] },
            { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const sourcePath = result.filePaths[0];
    await logInfo('ocr_package_import_offline_start', { sourcePath });
    try {
        const packages = await ocrPackageManager.importOfflinePackage(sourcePath, (progress) => {
            sendOcrPackageProgress({ packageId: 'offline', ...progress });
        });
        await logInfo('ocr_package_import_offline_done', { sourcePath });
        return packages;
    }
    catch (error) {
        await logError('ocr_package_import_offline_failed', error, { sourcePath });
        throw error;
    }
});
ipcMain.handle('ocrPackages:exportOffline', async (_event, packageId) => {
    const capability = ocrPackageManager.getCapability(packageId);
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出离线 OCR 能力包',
        defaultPath: `${safeFileStem(capability.id || capability.name)}.socr`,
        filters: [
            { name: 'Scrutario OCR package', extensions: ['socr'] }
        ]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('ocr_package_export_offline_start', { packageId, targetPath: result.filePath });
    try {
        const exported = await ocrPackageManager.exportOfflinePackage(packageId, result.filePath, (progress) => {
            sendOcrPackageProgress({ packageId, ...progress });
        });
        await logInfo('ocr_package_export_offline_done', { packageId, targetPath: exported.path });
        return exported;
    }
    catch (error) {
        await logError('ocr_package_export_offline_failed', error, { packageId, targetPath: result.filePath });
        throw error;
    }
});
ipcMain.handle('ocrPackages:remove', async (_event, packageId) => {
    const result = await ocrPackageManager.remove(packageId);
    await logInfo('ocr_package_remove', { packageId });
    return result;
});
ipcMain.handle('ocrPackages:clearCache', async () => {
    const result = await ocrPackageManager.clearDownloadCache();
    await logInfo('ocr_package_cache_clear');
    return result;
});
ipcMain.handle('documentConverters:list', async () => {
    return documentConverterManager.list();
});
ipcMain.handle('documentConverters:install', async () => {
    await logInfo('document_converter_install_start');
    try {
        const result = await documentConverterManager.install((progress) => sendDocumentConverterProgress(progress));
        await logInfo('document_converter_install_done');
        return result;
    }
    catch (error) {
        await logError('document_converter_install_failed', error);
        throw error;
    }
});
ipcMain.handle('documentConverters:importOffline', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入离线文档转换能力包',
        filters: [
            { name: 'Scrutario converter package', extensions: ['sconv'] },
            { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const sourcePath = result.filePaths[0];
    await logInfo('document_converter_import_offline_start', { sourcePath });
    try {
        const packages = await documentConverterManager.importOfflinePackage(sourcePath, (progress) => {
            sendDocumentConverterProgress(progress);
        });
        await logInfo('document_converter_import_offline_done', { sourcePath });
        return packages;
    }
    catch (error) {
        await logError('document_converter_import_offline_failed', error, { sourcePath });
        throw error;
    }
});
ipcMain.handle('documentConverters:exportOffline', async () => {
    const [info] = await documentConverterManager.list();
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出离线文档转换能力包',
        defaultPath: 'converter.sconv',
        filters: [
            { name: 'Scrutario converter package', extensions: ['sconv'] }
        ]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('document_converter_export_offline_start', { targetPath: result.filePath });
    try {
        const exported = await documentConverterManager.exportOfflinePackage(result.filePath, (progress) => {
            sendDocumentConverterProgress(progress);
        });
        await logInfo('document_converter_export_offline_done', { targetPath: exported.path });
        return exported;
    }
    catch (error) {
        await logError('document_converter_export_offline_failed', error, { targetPath: result.filePath });
        throw error;
    }
});
ipcMain.handle('documentConverters:remove', async () => {
    const result = await documentConverterManager.remove();
    await logInfo('document_converter_remove');
    return result;
});
ipcMain.handle('documentConverters:clearCache', async () => {
    const result = await documentConverterManager.clearDownloadCache();
    await logInfo('document_converter_cache_clear');
    return result;
});
ipcMain.handle('training:paths', async () => ({
    root: trainingManager?.rootDir || '',
    datasets: trainingManager?.datasetDir || '',
    packages: trainingManager?.packageDir || '',
    downloads: trainingManager?.downloadDir || '',
    models: trainingManager?.modelDir || '',
    backups: trainingManager?.backupDir || ''
}));
ipcMain.handle('training:window:open', async () => openTrainingWindow());
ipcMain.handle('training:capture:set', async (_event, payload = {}) => {
    if (!payload?.imageDataUrl)
        return { ok: false };
    pendingTrainingCapture = {
        ...payload,
        createdAt: new Date().toISOString()
    };
    return { ok: true };
});
ipcMain.handle('training:capture:consume', async () => {
    const payload = pendingTrainingCapture;
    pendingTrainingCapture = null;
    return payload || null;
});
ipcMain.handle('training:copyImageToClipboard', async (_event, dataUrl, meta = {}) => {
    const image = nativeImage.createFromDataURL(String(dataUrl || ''));
    if (image.isEmpty())
        throw new Error('截图为空，无法复制到剪贴板');
    clipboard.writeImage(image);
    pendingTrainingCapture = {
        imageDataUrl: String(dataUrl || ''),
        ...(meta && typeof meta === 'object' ? meta : {}),
        createdAt: new Date().toISOString()
    };
    await logInfo('training_capture_clipboard', { size: image.getSize() });
    return { ok: true, size: image.getSize() };
});
ipcMain.handle('training:datasets:list', async () => trainingManager.listDatasets());
ipcMain.handle('training:datasets:get', async (_event, datasetId) => trainingManager.getDataset(datasetId));
ipcMain.handle('training:datasets:create', async (_event, name) => {
    const dataset = await trainingManager.createDataset(name);
    await logInfo('training_dataset_create', { datasetId: dataset.id, name: dataset.name });
    return dataset;
});
ipcMain.handle('training:datasets:updateMeta', async (_event, payload = {}) => {
    const dataset = await trainingManager.saveDatasetMeta(payload.datasetId, payload);
    await logInfo('training_dataset_update_meta', { datasetId: dataset.id, name: dataset.name });
    return dataset;
});
ipcMain.handle('training:samples:upsert', async (_event, payload = {}) => {
    const dataset = await trainingManager.upsertSample(payload.datasetId, payload.sample || {});
    await logInfo('training_sample_upsert', { datasetId: dataset.id, sampleCount: dataset.samples.length });
    return dataset;
});
ipcMain.handle('training:samples:delete', async (_event, payload = {}) => {
    const dataset = await trainingManager.deleteSample(payload.datasetId, payload.sampleId);
    await logInfo('training_sample_delete', { datasetId: dataset.id, sampleId: payload.sampleId });
    return dataset;
});
ipcMain.handle('training:samples:clearImage', async (_event, payload = {}) => {
    const dataset = await trainingManager.clearSampleImage(payload.datasetId, payload.sampleId);
    await logInfo('training_sample_clear_image', { datasetId: dataset.id, sampleId: payload.sampleId });
    return dataset;
});
ipcMain.handle('training:datasets:export', async (_event, datasetId) => {
    const dataset = await trainingManager.getDataset(datasetId);
    const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
        title: '导出训练集',
        defaultPath: `${safeTrainingFileStem(dataset.name || 'dataset')}.sdata`,
        filters: [{ name: 'Scrutario dataset', extensions: ['sdata'] }]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('training_dataset_export_start', { datasetId, targetPath: result.filePath });
    try {
        const exported = await trainingManager.exportDataset(datasetId, result.filePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_dataset_export_done', { datasetId, targetPath: exported.path });
        return exported;
    }
    catch (error) {
        await logError('training_dataset_export_failed', error, { datasetId, targetPath: result.filePath });
        throw error;
    }
});
ipcMain.handle('training:datasets:import', async (_event) => {
    const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
        title: '导入训练集',
        filters: [
            { name: 'Scrutario dataset', extensions: ['sdata'] },
            { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const sourcePath = result.filePaths[0];
    await logInfo('training_dataset_import_start', { sourcePath });
    try {
        const dataset = await trainingManager.importDataset(sourcePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_dataset_import_done', { datasetId: dataset.id });
        return dataset;
    }
    catch (error) {
        await logError('training_dataset_import_failed', error, { sourcePath });
        throw error;
    }
});
ipcMain.handle('training:packages:list', async () => trainingManager.listTrainingPackages());
ipcMain.handle('training:packages:importOffline', async (_event) => {
    const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
        title: '导入离线训练能力包',
        filters: [
            { name: 'Scrutario training runtime', extensions: ['strain'] },
            { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const sourcePath = result.filePaths[0];
    await logInfo('training_package_import_start', { sourcePath });
    try {
        const packages = await trainingManager.importTrainingPackage(sourcePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_package_import_done', { sourcePath });
        return packages;
    }
    catch (error) {
        await logError('training_package_import_failed', error, { sourcePath });
        throw error;
    }
});
ipcMain.handle('training:packages:install', async () => {
    await logInfo('training_package_install_start');
    try {
        const packages = await trainingManager.installTrainingPackage((progress) => sendTrainingProgress(progress));
        await logInfo('training_package_install_done');
        return packages;
    }
    catch (error) {
        await logError('training_package_install_failed', error);
        throw error;
    }
});
ipcMain.handle('training:packages:exportOffline', async (_event) => {
    const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
        title: '导出离线训练能力包',
        defaultPath: 'ocr_train.strain',
        filters: [{ name: 'Scrutario training runtime', extensions: ['strain'] }]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('training_package_export_start', { targetPath: result.filePath });
    try {
        const exported = await trainingManager.exportTrainingPackage(result.filePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_package_export_done', { targetPath: exported.path });
        return exported;
    }
    catch (error) {
        await logError('training_package_export_failed', error, { targetPath: result.filePath });
        throw error;
    }
});
ipcMain.handle('training:packages:selfTest', async () => {
    await logInfo('training_package_self_test_start');
    try {
        const result = await trainingManager.selfTest((progress) => sendTrainingProgress(progress));
        await logInfo('training_package_self_test_done');
        return result;
    }
    catch (error) {
        await logError('training_package_self_test_failed', error);
        throw error;
    }
});
ipcMain.handle('training:packages:remove', async () => {
    const result = await trainingManager.removeTrainingPackage();
    await logInfo('training_package_remove');
    return result;
});
ipcMain.handle('training:packages:clearCache', async () => {
    const result = await trainingManager.clearDownloadCache();
    await logInfo('training_package_cache_clear');
    return result;
});
ipcMain.handle('training:tasks:list', async () => trainingManager.listTasks());
ipcMain.handle('training:models:list', async () => trainingManager.listModels());
ipcMain.handle('training:tasks:start', async (_event, payload = {}) => {
    const trainingKind = String(payload.trainingKind || '').toLowerCase();
    const requestedBaseModel = String(payload.baseModelId || '').trim();
    if (['tesseract-finetune', 'tesseract-fine-tune'].includes(trainingKind)
        || (['finetune', 'fine-tune', 'weight'].includes(trainingKind) && requestedBaseModel === 'tesseract5')) {
        const tesseractInfo = await ocrPackageManager.getInstalledInfo('tesseract5');
        if (!tesseractInfo.installed || !tesseractInfo.canActivate) {
            throw new Error('请先安装并自检 Tesseract 识别能力，再进行模型微调');
        }
        payload.trainingKind = 'tesseract-finetune';
        payload.baseModelId = 'tesseract5';
        payload.tesseractPackageDir = tesseractInfo.packageDir;
        payload.tesseractPythonPath = tesseractInfo.pythonPath;
        payload.tesseractPath = path.join(tesseractInfo.packageDir, 'mingw64', 'bin', 'tesseract.exe');
        payload.tesseractLstmtrainingPath = path.join(tesseractInfo.packageDir, 'mingw64', 'bin', 'lstmtraining.exe');
        payload.tesseractCombinePath = path.join(tesseractInfo.packageDir, 'mingw64', 'bin', 'combine_tessdata.exe');
    }
    else if (['kraken-finetune', 'finetune', 'fine-tune', 'weight'].includes(trainingKind)) {
        const krakenInfo = await ocrPackageManager.getInstalledInfo('kraken-htr');
        if (!krakenInfo.installed || !krakenInfo.canActivate) {
            throw new Error('请先安装并自检 Kraken 识别能力，再进行模型微调');
        }
        payload.trainingKind = 'kraken-finetune';
        payload.baseModelId = 'kraken-htr';
        payload.krakenPackageDir = krakenInfo.packageDir;
        payload.krakenPythonPath = krakenInfo.pythonPath;
        payload.krakenKetosPath = path.join(krakenInfo.packageDir, '.venv', 'Scripts', 'ketos.exe');
        const krakenBaseModelPath = path.join(krakenInfo.packageDir, 'models', 'catmus-medieval.mlmodel');
        payload.krakenBaseModelPath = fsSync.existsSync(krakenBaseModelPath) ? krakenBaseModelPath : '';
    }
    if (payload.action === 'save-as') {
        const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
            title: '另存为训练模型能力包',
            defaultPath: `${safeTrainingFileStem(payload.modelName || 'model')}.smodel`,
            filters: [{ name: 'Scrutario trained model', extensions: ['smodel'] }]
        });
        if (result.canceled || !result.filePath)
            return null;
        payload.saveAsPath = result.filePath;
    }
    await logInfo('training_task_start', { datasetId: payload.datasetId, action: payload.action, saveAsPath: payload.saveAsPath || '' });
    try {
        const task = await trainingManager.startTraining(payload, (progress) => sendTrainingProgress(progress));
        await logInfo('training_task_queued', { taskId: task.id });
        return task;
    }
    catch (error) {
        await logError('training_task_start_failed', error, { datasetId: payload.datasetId });
        throw error;
    }
});
ipcMain.handle('training:tasks:cancel', async () => {
    const task = await trainingManager.cancelTraining();
    await logInfo('training_task_cancel_requested', { taskId: task?.id });
    return task;
});
ipcMain.handle('training:models:export', async (_event, modelId) => {
    const models = await trainingManager.listModels();
    const model = models.find((item) => item.id === modelId) || {};
    const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
        title: '导出训练模型能力包',
        defaultPath: `${safeTrainingFileStem(model.name || 'model')}.smodel`,
        filters: [{ name: 'Scrutario trained model', extensions: ['smodel'] }]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('training_model_export_start', { modelId, targetPath: result.filePath });
    try {
        const exported = await trainingManager.exportTrainedModel(modelId, result.filePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_model_export_done', { modelId, targetPath: exported.path });
        return exported;
    }
    catch (error) {
        await logError('training_model_export_failed', error, { modelId, targetPath: result.filePath });
        throw error;
    }
});
ipcMain.handle('training:models:import', async (_event) => {
    const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
        title: '导入训练模型能力包',
        filters: [
            { name: 'Scrutario trained model', extensions: ['smodel'] },
            { name: '所有文件', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const sourcePath = result.filePaths[0];
    await logInfo('training_model_import_start', { sourcePath });
    try {
        const model = await trainingManager.importTrainedModel(sourcePath, (progress) => sendTrainingProgress(progress));
        await logInfo('training_model_import_done', { modelId: model.id });
        return model;
    }
    catch (error) {
        await logError('training_model_import_failed', error, { sourcePath });
        throw error;
    }
});
ipcMain.handle('training:models:backup', async (_event, modelId) => {
    const backupId = await trainingManager.backupModel(modelId, 'manual');
    await logInfo('training_model_backup', { modelId, backupId });
    return { ok: true, backupId, backups: await trainingManager.listBackups() };
});
ipcMain.handle('training:models:update', async (_event, modelId, patch = {}) => {
    const model = await trainingManager.updateModel(modelId, patch || {});
    await logInfo('training_model_update', { modelId: model.id });
    return model;
});
ipcMain.handle('training:models:duplicate', async (_event, modelId, reason = 'backup') => {
    const model = await trainingManager.duplicateModel(modelId, reason || 'backup');
    await logInfo('training_model_duplicate', { sourceModelId: modelId, modelId: model.id, reason });
    return model;
});
ipcMain.handle('training:models:enableForOcr', async (_event, modelId) => {
    const model = await trainingManager.enableModelForOcr(modelId);
    await logInfo('training_model_enable_for_ocr', { modelId: model.id });
    return model;
});
ipcMain.handle('training:models:remove', async (_event, modelId) => {
    const models = await trainingManager.removeTrainedModel(modelId);
    await logInfo('training_model_remove', { modelId });
    return models;
});
ipcMain.handle('training:backups:list', async () => trainingManager.listBackups());
ipcMain.handle('training:backups:restore', async (_event, backupId) => {
    const result = await trainingManager.restoreBackup(backupId);
    await logInfo('training_backup_restore', result);
    return result;
});
ipcMain.handle('documents:updateScanRules', async (_event, payload) => {
    const result = await library.updateScanRules(payload.documentId, payload.scanRules || {});
    await logInfo('document_scan_rules_update', {
        documentId: payload.documentId,
        enabled: Boolean(payload.scanRules?.enabled),
        profileCount: Array.isArray(payload.scanRules?.profiles) ? payload.scanRules.profiles.length : 0
    });
    return result;
});
ipcMain.handle('scanRules:exportTemplate', async (_event, scanRules = {}) => {
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '另存为扫描规则模板',
        defaultPath: 'rules.srule',
        filters: [{ name: 'Scrutario rules', extensions: ['srule'] }]
    });
    if (result.canceled || !result.filePath)
        return null;
    const filePath = result.filePath.toLowerCase().endsWith('.srule') ? result.filePath : `${result.filePath}.srule`;
    await fs.writeFile(filePath, `${JSON.stringify(buildScanRuleTemplate(scanRules), null, 2)}\n`, 'utf8');
    await logInfo('scan_rule_template_export', { filePath });
    return { filePath };
});
ipcMain.handle('scanRules:importTemplate', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入扫描规则模板',
        filters: [{ name: 'Scrutario rules', extensions: ['srule'] }],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths?.[0])
        return null;
    const filePath = result.filePaths[0];
    const payload = JSON.parse(await fs.readFile(filePath, 'utf8'));
    const scanRules = parseScanRuleTemplate(payload);
    await logInfo('scan_rule_template_import', { filePath });
    return scanRules;
});
ipcMain.handle('documents:openPdfDialog', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入资料',
        filters: [
            { name: 'PDF、图片或常见文档', extensions: [...new Set([...supportedImportExtensions(), 'png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'])] },
            { name: 'PDF', extensions: ['pdf'] },
            { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'] },
            { name: '文档', extensions: supportedImportExtensions().filter((extension) => extension !== 'pdf') }
        ],
        properties: ['openFile', 'multiSelections']
    });
    if (result.canceled)
        return [];
    return result.filePaths;
});
ipcMain.handle('images:convertToPdf', async (_event, imagePaths = [], requestedOutputPath = '', options = {}) => {
    let files = Array.isArray(imagePaths) ? imagePaths.filter(Boolean) : [];
    if (!files.length) {
        const openResult = await dialog.showOpenDialog(mainWindow, {
            title: '选择要合成为 PDF 的图片',
            filters: [
                { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'] }
            ],
            properties: ['openFile', 'multiSelections']
        });
        if (openResult.canceled)
            return null;
        files = openResult.filePaths;
    }
    let outputPath = String(requestedOutputPath || '').trim();
    if (!outputPath) {
        const firstName = files[0] ? path.basename(files[0], path.extname(files[0])) : '图片资料';
        if (options?.auto) {
            const importDir = path.join(app.getPath('userData'), 'tmp', 'img-pdf');
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            outputPath = path.join(importDir, `${firstName}-${stamp}.pdf`);
        }
        else {
            const saveResult = await dialog.showSaveDialog(mainWindow, {
                title: '保存图片 PDF',
                defaultPath: path.join(app.getPath('documents'), `${firstName}.pdf`),
                filters: [{ name: 'PDF', extensions: ['pdf'] }]
            });
            if (saveResult.canceled || !saveResult.filePath)
                return null;
            outputPath = saveResult.filePath;
        }
    }
    outputPath = path.extname(outputPath).toLowerCase() === '.pdf' ? outputPath : `${outputPath}.pdf`;
    await logInfo('images_to_pdf_start', { count: files.length, outputPath, auto: Boolean(options?.auto) });
    const result = await convertImagesToPdf(files, outputPath);
    await logInfo('images_to_pdf_done', result);
    return result;
});
ipcMain.handle('documents:importPdf', async (_event, payload) => {
    const files = payload?.files || [];
    const metadata = payload?.metadata || {};
    const autoOcr = payload?.autoOcr !== false;
    const ocrOptions = payload?.ocrOptions || {};
    const imported = [];
    const totalFiles = Math.max(1, files.length);
    const emitImportProgress = (fileIndex, stagePercent, message, extra = {}) => {
        const currentFile = files[fileIndex] || '';
        const percent = Math.max(0, Math.min(100, Math.round(((fileIndex + Math.max(0, Math.min(100, stagePercent)) / 100) / totalFiles) * 100)));
        sendDocumentImportProgress({
            stage: extra.stage || 'document_import_running',
            fileIndex,
            fileNumber: Math.min(fileIndex + 1, totalFiles),
            totalFiles,
            currentFile,
            percent,
            message,
            ...extra
        });
    };
    if (!files.length) {
        sendDocumentImportProgress({ stage: 'document_import_done', percent: 100, message: '没有选择需要导入的文件' });
        return imported;
    }
    sendDocumentImportProgress({ stage: 'document_import_start', percent: 0, totalFiles, message: '开始导入资料' });
    for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
        const filePath = files[fileIndex];
        await logInfo('document_import_start', { filePath });
        let identity;
        try {
            emitImportProgress(fileIndex, 6, '正在计算文件指纹，避免重复导入', { stage: 'document_import_hash' });
            identity = await fileIdentity(filePath);
        }
        catch (error) {
            await logError('document_import_hash_failed', error, { filePath });
            imported.push({ error: `无法读取文件指纹：${error.message}`, filePath });
            emitImportProgress(fileIndex, 100, '文件指纹读取失败，已跳过', { stage: 'document_import_file_failed' });
            await cleanupAutoGeneratedImagePdf(filePath);
            continue;
        }
        emitImportProgress(fileIndex, 14, '正在检查是否已经导入过该资料', { stage: 'document_import_duplicate_check' });
        const existing = await library.findDocumentByFileIdentity(identity, filePath);
        if (existing) {
            await logInfo('document_import_duplicate', {
                filePath,
                existingId: existing.id,
                fileHash: identity.fileHash
            });
            imported.push({
                id: existing.id,
                title: existing.title,
                duplicate: true
            });
            emitImportProgress(fileIndex, 100, '检测到重复资料，已跳过导入', { stage: 'document_import_duplicate' });
            await cleanupAutoGeneratedImagePdf(filePath);
            continue;
        }
        let prepared;
        try {
            const importMode = payload?.documentImportMode || payload?.importMode || '';
            emitImportProgress(fileIndex, 20, importMode === 'layout-pdf' ? '正在把特殊格式转换为 PDF' : '正在准备 PDF 导入', {
                stage: 'document_import_prepare'
            });
            prepared = await prepareImportedDocument(filePath, {
                tempRoot: path.join(app.getPath('userData'), 'tmp', 'import'),
                importMode,
                converterTools: importMode === 'layout-pdf'
                    ? {
                        ...(await documentConverterManager.getToolPaths()),
                        createPdfFromTextPages: writeDocumentTextPagesPdf
                    }
                    : {},
                progress: (progress) => {
                    const localPercent = Number(progress?.percent);
                    const mapped = Number.isFinite(localPercent)
                        ? Math.max(20, Math.min(72, 20 + Math.round(localPercent * 0.52)))
                        : 38;
                    emitImportProgress(fileIndex, mapped, progress?.message || '正在准备导入文件', {
                        ...progress,
                        stage: progress?.stage || 'document_import_prepare_progress'
                    });
                }
            });
        }
        catch (error) {
            await logError('document_import_prepare_failed', error, { filePath });
            imported.push({ error: error.message, filePath });
            emitImportProgress(fileIndex, 100, '导入文件解析失败，已跳过', { stage: 'document_import_file_failed' });
            await cleanupAutoGeneratedImagePdf(filePath);
            continue;
        }
        emitImportProgress(fileIndex, 74, '正在写入资料库', { stage: 'document_import_store' });
        const documentId = await library.createDocument(metadata, filePath, identity);
        await library.setStoredPdf(documentId, prepared.pdfPath);
        await library.setDocumentImportMode(documentId, prepared.importMode || '');
        try {
            if (Array.isArray(prepared.pages)) {
                emitImportProgress(fileIndex, 84, '正在写入页面文字和检索底稿', { stage: 'document_import_pages' });
                await library.replacePages(documentId, prepared.pages);
            }
            else {
                emitImportProgress(fileIndex, 80, '正在后台解析 PDF 文字层', { stage: 'document_import_pdf_text' });
                const pages = await extractTextFromPdf(filePath, {
                    autoSkipScanned: true,
                    scanProbeThresholdPages: 300,
                    probePageCount: 5,
                    progress: (progress) => {
                        const total = Math.max(1, Number(progress?.total || 0));
                        const processed = Math.max(0, Number(progress?.processed || 0));
                        const mapped = total ? Math.min(92, 80 + Math.round((processed / total) * 12)) : 82;
                        emitImportProgress(fileIndex, mapped, progress?.message || '正在后台解析 PDF 文字层', {
                            ...progress,
                            stage: progress?.stage || 'document_import_pdf_text'
                        });
                    }
                });
                emitImportProgress(fileIndex, 92, '正在写入页面文字和检索底稿', { stage: 'document_import_pages' });
                await library.replacePages(documentId, pages);
                if (autoOcr && prepared.needsOcr && !hasUsefulText(pages)) {
                    await enqueueOcrForDocument(documentId, {
                        extractionMode: ocrOptions.extractionMode || 'fullPage',
                        parser: ocrOptions.parser || 'multi_para',
                        angle: ocrOptions.angle !== false,
                        maxSideLen: ocrOptions.maxSideLen || 1600
                    });
                }
            }
        }
        catch (error) {
            await logError('document_import_failed', error, { filePath, documentId });
            await library.replacePages(documentId, ['']);
            await library.setDocumentStatus(documentId, 'ocr_failed');
            imported.push({ id: documentId, error: error.message });
            emitImportProgress(fileIndex, 100, '资料写入失败，已记录问题状态', { stage: 'document_import_file_failed' });
            await cleanupAutoGeneratedImagePdf(filePath);
            await prepared.cleanup?.();
            continue;
        }
        imported.push({ id: documentId, needsOcr: Boolean(prepared.needsOcr) });
        await logInfo('document_import_done', { filePath, documentId });
        emitImportProgress(fileIndex, 100, '当前资料导入完成', { stage: 'document_import_file_done', documentId });
        await cleanupAutoGeneratedImagePdf(filePath);
        await prepared.cleanup?.();
    }
    const hasError = imported.some((item) => item.error);
    sendDocumentImportProgress({
        stage: hasError ? 'document_import_failed' : 'document_import_done',
        percent: 100,
        totalFiles,
        message: hasError ? '导入完成，部分文件失败' : '导入完成'
    });
    return imported;
});
ipcMain.handle('documents:runOcr', async (_event, payload) => {
    const profileOptions = await resolveOcrProfileOptions(payload || {});
    return enqueueOcrForDocument(payload.documentId, {
        extractionMode: payload.extractionMode || 'fullPage',
        parser: payload.parser || 'multi_para',
        angle: payload.angle !== false,
        maxSideLen: profileOptions.maxSideLen || payload.maxSideLen || 1600,
        chunkMaxPages: profileOptions.chunkMaxPages || payload.chunkMaxPages,
        chunkDelayMs: profileOptions.chunkDelayMs || payload.chunkDelayMs,
        chunkConcurrency: profileOptions.chunkConcurrency || payload.chunkConcurrency,
        dpi: profileOptions.dpi || payload.dpi,
        writingDirection: profileOptions.writingDirection || payload.writingDirection,
        profile: profileOptions.profile || {},
        packageId: profileOptions.packageId || '',
        profileId: profileOptions.profileId || '',
        profileName: profileOptions.profileName || '',
        ocrMode: profileOptions.ocrMode || payload.ocrMode || payload.mode || '',
        pageRanges: payload.pageRanges || '',
        mergePages: Boolean(payload.mergePages),
        scanRegions: payload.scanRegions
    });
});
ipcMain.handle('documents:ocrRegion', async (_event, payload) => runOcrForRegion(payload));
ipcMain.handle('documents:pauseOcr', async (_event, documentId) => {
    const control = getOcrControl(documentId);
    if (!control)
        throw new Error('没有正在运行的 OCR 任务');
    control.setState('paused');
    await logInfo('ocr_pause', { documentId: Number(documentId) });
    sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_paused', message: 'OCR 已暂停，当前分段结束后生效' });
    return { ok: true };
});
ipcMain.handle('documents:resumeOcr', async (_event, documentId) => {
    const control = getOcrControl(documentId);
    if (!control)
        throw new Error('没有正在运行的 OCR 任务');
    control.setState('running');
    await logInfo('ocr_resume', { documentId: Number(documentId) });
    sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_resumed', message: 'OCR 已继续' });
    return { ok: true };
});
ipcMain.handle('documents:cancelOcr', async (_event, documentId) => {
    const control = getOcrControl(documentId);
    if (!control) {
        const queuedIndex = ocrQueue.findIndex((job) => job.documentId === Number(documentId));
        if (queuedIndex >= 0) {
            ocrQueue.splice(queuedIndex, 1);
            await library.setDocumentStatus(Number(documentId), 'ocr_cancelled');
            await logInfo('ocr_cancel_queued', { documentId: Number(documentId) });
            sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_cancelled', message: '已取消等待中的 OCR 任务' });
            return { ok: true };
        }
        throw new Error('没有正在运行的 OCR 任务');
    }
    control.setState('cancelled');
    await logInfo('ocr_cancel_requested', { documentId: Number(documentId) });
    sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_cancel_requested', message: '已请求取消 OCR，当前分段结束后生效' });
    return { ok: true };
});
ipcMain.handle('documents:importTextFile', async (_event, documentId) => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入 OCR 文本',
        filters: [
            { name: 'Text', extensions: ['txt', 'md'] },
            { name: 'All Files', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths[0])
        return null;
    const text = await fs.readFile(result.filePaths[0], 'utf8');
    await library.importPlainText(documentId, text);
    await logInfo('document_text_import', { documentId, filePath: result.filePaths[0] });
    return library.getDocument(documentId);
});
ipcMain.handle('documents:exportText', async (_event, documentId) => {
    const doc = await library.getDocument(documentId);
    if (!doc) {
        throw new Error('请先选择一份资料');
    }
    const pages = await library.getDocumentPages(documentId);
    if (!pages.length) {
        throw new Error('这份资料还没有可导出的文本');
    }
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出全文',
        defaultPath: `${safeFileStem(doc.title)}.txt`,
        filters: [
            { name: '纯文本', extensions: ['txt'] },
            { name: 'Markdown', extensions: ['md'] },
            { name: 'HTML', extensions: ['html'] },
            { name: '可搜索 PDF', extensions: ['pdf'] },
            { name: 'All Files', extensions: ['*'] }
        ]
    });
    if (result.canceled || !result.filePath)
        return null;
    const format = resolveExportFormat(result.filePath);
    if (format === 'html') {
        await fs.writeFile(result.filePath, buildExportHtml(doc, pages), 'utf8');
    }
    else if (format === 'markdown') {
        await fs.writeFile(result.filePath, buildExportMarkdown(doc, pages), 'utf8');
    }
    else if (format === 'pdf') {
        await writeSearchablePdf(result.filePath, doc, pages);
    }
    else {
        await fs.writeFile(result.filePath, buildExportText(doc, pages), 'utf8');
    }
    await logInfo('document_text_export', {
        documentId,
        filePath: result.filePath,
        pageCount: pages.length,
        format
    });
    return { filePath: result.filePath, pageCount: pages.length, format };
});
ipcMain.handle('libraryPackage:export', async () => {
    const result = await dialog.showSaveDialog(mainWindow, {
        title: '导出资料包',
        defaultPath: 'library.slib',
        filters: [
            { name: 'Scrutario library', extensions: ['slib'] },
            { name: 'All Files', extensions: ['*'] }
        ]
    });
    if (result.canceled || !result.filePath)
        return null;
    await logInfo('library_package_export_start', { filePath: result.filePath });
    try {
        const exported = await exportLibraryPackage(library, result.filePath);
        await logInfo('library_package_export_done', exported);
        return exported;
    }
    catch (error) {
        await logError('library_package_export_failed', error, { filePath: result.filePath });
        throw error;
    }
});
ipcMain.handle('libraryPackage:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        title: '导入资料包',
        filters: [
            { name: 'Scrutario library', extensions: ['slib'] },
            { name: 'All Files', extensions: ['*'] }
        ],
        properties: ['openFile']
    });
    if (result.canceled || !result.filePaths[0])
        return null;
    const filePath = result.filePaths[0];
    await logInfo('library_package_import_start', { filePath });
    try {
        const imported = await importLibraryPackage(library, filePath);
        await logInfo('library_package_import_done', imported);
        return imported;
    }
    catch (error) {
        await logError('library_package_import_failed', error, { filePath });
        throw error;
    }
});
ipcMain.handle('pages:get', async (_event, payload) => {
    return library.getPage(payload.documentId, payload.pageNumber);
});
ipcMain.handle('pages:saveCorrection', async (_event, payload) => {
    const page = await library.updatePageCorrection(payload.documentId, payload.pageNumber, payload.correctedText);
    await appendCorrectionTrainingSample(payload.documentId, payload.pageNumber, page)
        .catch((error) => logError('training_sample_append_failed', error, {
        documentId: payload.documentId,
        pageNumber: payload.pageNumber
    }));
    return page;
});
ipcMain.handle('pages:updateOcrBlocks', async (_event, payload) => {
    return library.updatePageOcrBlocks(payload.documentId, payload.pageNumber, payload.ocrBlocks || []);
});
ipcMain.handle('search:query', async (_event, payload) => {
    return library.search(payload.query, {
        limit: payload.limit || 80,
        mode: payload.mode || 'fuzzy',
        documentIds: payload.documentIds || []
    });
});
