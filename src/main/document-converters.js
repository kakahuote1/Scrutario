"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { getSevenZipPath, hashFile } = require('./ocr-packages');
const MARKER_FILE = '.scrutario-conv';
const OFFLINE_PACKAGE_FORMAT = 'scrutario.conv';
const OFFLINE_PACKAGE_EXTENSION = '.sconv';
const OFFLINE_PACKAGE_VERSION = 1;
const OFFLINE_MANIFEST_FILE = 'm.json';
const OFFLINE_PAYLOAD_DIR = 'p';
const BUILTIN_MANIFEST_FILE = 'manifest.json';
const BUILTIN_ENGINE = 'builtin-text-pdf';
const DOWNLOAD_TIMEOUT_MS = 2 * 60 * 1000;
const TEMP_DIR_PREFIXES = ['.offline-export-', '.offline-import-', '.installing-', '.old-'];
const CAPABILITY = {
    id: 'document-layout-suite',
    name: '文档排版转换套件',
    description: '把 Word、EPUB、HTML、RTF、Markdown 等常见文献格式转换为 PDF，再进入正常 OCR 流程',
    version: 'libreoffice-25.8.4-pandoc-3.9.0.2',
    tools: ['LibreOffice', 'Pandoc'],
    officialSources: [
        {
            id: 'libreoffice',
            name: 'LibreOffice 25.8.4 Windows x64',
            fileName: 'LibreOffice_25.8.4_Win_x86-64.msi',
            url: process.env.SCRUTARIO_LIBREOFFICE_PACKAGE_URL
                || 'https://www.libreoffice.org/donate/dl/win-x86_64/25.8.4/en-US/LibreOffice_25.8.4_Win_x86-64.msi',
            cnUrl: process.env.SCRUTARIO_LIBREOFFICE_PACKAGE_CN_URL
                || 'https://mirrors.tuna.tsinghua.edu.cn/tdf/libreoffice/stable/25.8.4/win/x86_64/LibreOffice_25.8.4_Win_x86-64.msi',
            minBytes: 250 * 1024 * 1024
        },
        {
            id: 'pandoc',
            name: 'Pandoc 3.9.0.2 Windows x64',
            fileName: 'pandoc-3.9.0.2-windows-x86_64.zip',
            url: process.env.SCRUTARIO_PANDOC_PACKAGE_URL
                || 'https://github.com/jgm/pandoc/releases/download/3.9.0.2/pandoc-3.9.0.2-windows-x86_64.zip',
            cnUrl: process.env.SCRUTARIO_PANDOC_PACKAGE_CN_URL
                || 'https://sourceforge.net/projects/pandoc.mirror/files/3.9.0.2/pandoc-3.9.0.2-windows-x86_64.zip/download',
            minBytes: 30 * 1024 * 1024
        }
    ]
};
function isInsideDirectory(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}
async function pathExists(filePath) {
    return fs.access(filePath).then(() => true, () => false);
}
function findExecutableOnPath(names = []) {
    const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of pathEntries) {
        for (const name of names) {
            const candidate = path.join(dir, name);
            if (fsSync.existsSync(candidate))
                return candidate;
        }
    }
    return '';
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
function runProcess(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            ...options,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        let timer = null;
        if (options.timeoutMs) {
            timer = setTimeout(() => {
                child.kill();
                reject(new Error(`进程超时：${command}`));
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
            if (timer)
                clearTimeout(timer);
            reject(error);
        });
        child.on('close', (code) => {
            if (timer)
                clearTimeout(timer);
            if (code === 0)
                resolve({ stdout, stderr });
            else
                reject(new Error((stderr || stdout || `进程退出码 ${code}`).slice(0, 3000)));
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
function shouldSkipExportEntry(relativePath) {
    const rel = relativePath.replace(/\\/g, '/');
    if (/^(?:help|readmes)(?:\/|$)/i.test(rel))
        return true;
    if (/^share\/extensions(?:\/|$)/i.test(rel))
        return true;
    if (/^LibreOffice_.*\.msi$/i.test(rel))
        return true;
    if (/^CREDITS\.fodt$/i.test(rel))
        return true;
    if (/^LibreOffice\/(?:help|readmes)(?:\/|$)/i.test(rel))
        return true;
    if (/^LibreOffice\/share\/extensions(?:\/|$)/i.test(rel))
        return true;
    if (/^LibreOffice\/LibreOffice_.*\.msi$/i.test(rel))
        return true;
    if (/^LibreOffice\/CREDITS\.fodt$/i.test(rel))
        return true;
    return false;
}
async function summarizeDirectory(rootDir, relativeDir = '') {
    const entries = await fs.readdir(path.join(rootDir, relativeDir), { withFileTypes: true }).catch(() => []);
    let files = 0;
    let bytes = 0;
    for (const entry of entries) {
        const relativePath = path.join(relativeDir, entry.name);
        if (shouldSkipExportEntry(relativePath))
            continue;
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
    let linkedFiles = 0;
    let linkedBytes = 0;
    const startPercent = Number(options.startPercent || 0);
    const endPercent = Number(options.endPercent || 100);
    const stage = options.stage || 'converter_prepare';
    const message = options.message || '正在准备能力包文件';
    let lastPercent = -1;
    async function walk(relativeDir = '') {
        const sourceRoot = path.join(sourceDir, relativeDir);
        const targetRoot = path.join(targetDir, relativeDir);
        await fs.mkdir(targetRoot, { recursive: true });
        const entries = await fs.readdir(sourceRoot, { withFileTypes: true });
        for (const entry of entries) {
            const relativePath = path.join(relativeDir, entry.name);
            if (shouldSkipExportEntry(relativePath))
                continue;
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
                linkedFiles += 1;
                linkedBytes += stat.size;
                const base = summary.bytes > 0 ? linkedBytes / summary.bytes : linkedFiles / Math.max(1, summary.files);
                const percent = Math.round(startPercent + base * (endPercent - startPercent));
                if (percent !== lastPercent) {
                    lastPercent = percent;
                    progress?.({ stage, percent, processed: linkedFiles, total: summary.files, message });
                }
            }
        }
    }
    await walk();
    progress?.({ stage, percent: endPercent, processed: linkedFiles, total: summary.files, message });
    return summary;
}
async function validateFile(filePath, descriptor = {}) {
    const stat = await fs.stat(filePath);
    if (descriptor.minBytes && stat.size < descriptor.minBytes) {
        throw new Error(`${descriptor.name || path.basename(filePath)} 下载不完整`);
    }
    if (descriptor.sha256) {
        const digest = await hashFile(filePath);
        if (digest.toLowerCase() !== String(descriptor.sha256).toLowerCase()) {
            throw new Error(`${descriptor.name || path.basename(filePath)} 校验失败`);
        }
    }
}
async function downloadToFile(url, destination, progress, label = '转换能力') {
    if (!url)
        throw new Error('缺少下载地址');
    if (url.startsWith('file://') || /^[A-Za-z]:[\\/]/.test(url)) {
        const sourcePath = url.startsWith('file://')
            ? decodeURIComponent(new URL(url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
            : url;
        await fs.copyFile(sourcePath, destination);
        const stat = await fs.stat(destination);
        progress?.({ stage: 'converter_download', downloaded: stat.size, total: stat.size, message: `${label} 已复制` });
        return;
    }
    const partPath = `${destination}.part`;
    await fs.rm(partPath, { force: true }).catch(() => { });
    const controller = new AbortController();
    let timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    timer.unref?.();
    let response;
    try {
        response = await fetch(url, { signal: controller.signal });
    }
    catch (error) {
        if (controller.signal.aborted)
            throw new Error(`${label} 下载长时间没有数据，请检查网络`);
        throw error;
    }
    if (!response.ok) {
        clearTimeout(timer);
        throw new Error(`${label} 下载失败：HTTP ${response.status}`);
    }
    const total = Number(response.headers.get('content-length') || 0);
    let downloaded = 0;
    const file = fsSync.createWriteStream(partPath);
    try {
        if (!response.body)
            throw new Error(`${label} 下载没有返回数据`);
        for await (const chunk of response.body) {
            clearTimeout(timer);
            timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
            timer.unref?.();
            file.write(Buffer.from(chunk));
            downloaded += chunk.length;
            progress?.({ stage: 'converter_download', downloaded, total, message: total ? `${label} 下载 ${Math.round(downloaded / total * 100)}%` : `${label} 下载中` });
        }
    }
    finally {
        clearTimeout(timer);
        await new Promise((resolve) => file.end(resolve));
    }
    await fs.rename(partPath, destination);
}
function offlineManifest(info) {
    const toPortableToolPath = (toolPath) => {
        if (!toolPath || !info.packageDir)
            return '';
        const relative = path.relative(info.packageDir, toolPath);
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
            return '';
        return relative.replaceAll(path.sep, '/');
    };
    return {
        format: OFFLINE_PACKAGE_FORMAT,
        version: OFFLINE_PACKAGE_VERSION,
        packageId: CAPABILITY.id,
        packageName: CAPABILITY.name,
        packageVersion: '0.1.0',
        capabilityVersion: CAPABILITY.version,
        exportedAt: new Date().toISOString(),
        app: 'Scrutario',
        builtin: Boolean(info.builtin),
        installed: {
            sofficePath: toPortableToolPath(info.sofficePath),
            pandocPath: toPortableToolPath(info.pandocPath)
        }
    };
}
class DocumentConverterManager {
    rootDir;
    downloadDir;
    installing;
    bundledPackageDir;
    installBundledPackage;
    constructor(userDataDir, options = {}) {
        this.rootDir = path.join(userDataDir, 'pkg', 'conv');
        this.downloadDir = path.join(userDataDir, 'cache', 'conv');
        this.installing = false;
        this.bundledPackageDir = options.bundledPackageDir || '';
        this.installBundledPackage = Boolean(options.installBundledPackage);
    }
    async init() {
        await fs.mkdir(this.rootDir, { recursive: true });
        await fs.mkdir(this.downloadDir, { recursive: true });
        await fs.writeFile(path.join(this.rootDir, MARKER_FILE), 'Scrutario document converters\n', 'utf8');
        await fs.writeFile(path.join(this.downloadDir, MARKER_FILE), 'Scrutario converter cache\n', 'utf8');
        await this.cleanupTemporaryDirs();
        if (this.installBundledPackage) {
            await this.installBundledDefault().catch(() => { });
        }
    }
    get packageDir() {
        return path.join(this.rootDir, CAPABILITY.id);
    }
    async findManagedSoffice() {
        return await findFile(this.packageDir, 'soffice.com') || await findFile(this.packageDir, 'soffice.exe');
    }
    async findManagedPandoc() {
        return await findFile(this.packageDir, 'pandoc.exe');
    }
    async readPackageManifest(packageDir = this.packageDir) {
        const text = await fs.readFile(path.join(packageDir, BUILTIN_MANIFEST_FILE), 'utf8').catch(() => '');
        if (!text)
            return null;
        try {
            return JSON.parse(text);
        }
        catch {
            return null;
        }
    }
    async isBuiltinPackageDir(packageDir = this.packageDir) {
        const manifest = await this.readPackageManifest(packageDir);
        return Boolean(manifest && (manifest.engine === BUILTIN_ENGINE || manifest.format === 'scrutario.conv.builtin'));
    }
    async findExternalSoffice() {
        const candidates = [
            process.env.SCRUTARIO_SOFFICE_PATH,
            'D:\\cursor\\tools\\LibreOffice\\program\\soffice.com',
            'D:\\cursor\\tools\\LibreOffice\\program\\soffice.exe',
            findExecutableOnPath(['soffice.com', 'soffice.exe'])
        ].filter(Boolean);
        for (const candidate of candidates) {
            if (await pathExists(candidate))
                return candidate;
        }
        return '';
    }
    async findExternalPandoc() {
        const candidates = [
            process.env.SCRUTARIO_PANDOC_PATH,
            'D:\\cursor\\tools\\pandoc\\pandoc.exe',
            findExecutableOnPath(['pandoc.exe'])
        ].filter(Boolean);
        for (const candidate of candidates) {
            if (await pathExists(candidate))
                return candidate;
        }
        return '';
    }
    async getInstalledInfo() {
        const markerExists = await pathExists(path.join(this.packageDir, MARKER_FILE));
        const builtin = markerExists && await this.isBuiltinPackageDir(this.packageDir);
        const manifest = builtin ? await this.readPackageManifest(this.packageDir) : null;
        const sofficePath = await this.findManagedSoffice();
        const pandocPath = await this.findManagedPandoc();
        const externalSofficePath = sofficePath ? '' : await this.findExternalSoffice();
        const externalPandocPath = pandocPath ? '' : await this.findExternalPandoc();
        const effectiveSofficePath = sofficePath || externalSofficePath;
        const effectivePandocPath = pandocPath || externalPandocPath;
        const managedOffice = Boolean(sofficePath);
        const externalAvailable = !builtin && !managedOffice && Boolean(effectiveSofficePath);
        const installed = Boolean(markerExists && (builtin || managedOffice));
        return {
            ...CAPABILITY,
            version: manifest?.version || CAPABILITY.version,
            tools: builtin ? ['Scrutario Built-in PDF Renderer'] : (pandocPath || externalPandocPath ? CAPABILITY.tools : ['LibreOffice']),
            installed,
            available: Boolean(installed || externalAvailable),
            managed: installed,
            builtin,
            externalAvailable,
            exportable: installed,
            hasDownload: true,
            packageDir: await pathExists(this.packageDir) ? this.packageDir : '',
            sofficePath,
            pandocPath,
            externalSofficePath,
            externalPandocPath,
            effectiveSofficePath,
            effectivePandocPath
        };
    }
    async list() {
        return [await this.getInstalledInfo()];
    }
    async getToolPaths() {
        const info = await this.getInstalledInfo();
        if (info.builtin && !info.effectiveSofficePath) {
            return {
                builtin: true,
                packageDir: info.packageDir,
                managedOnly: true
            };
        }
        return {
            sofficePath: info.effectiveSofficePath || '',
            pandocPath: info.effectivePandocPath || '',
            managedOnly: false
        };
    }
    async installBundledDefault(progress) {
        const info = await this.getInstalledInfo();
        if (info.installed)
            return false;
        if (!this.bundledPackageDir || !(await pathExists(this.bundledPackageDir)))
            return false;
        const stagingDir = path.join(this.rootDir, `.installing-bundled-${Date.now()}`);
        try {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            await fs.mkdir(stagingDir, { recursive: true });
            progress?.({ stage: 'converter_install', percent: 5, message: '正在安装内置文档转换能力' });
            await fs.cp(this.bundledPackageDir, stagingDir, { recursive: true });
            await this.commit(stagingDir);
            progress?.({ stage: 'converter_done', percent: 100, message: '内置文档转换能力已安装' });
            return true;
        }
        catch (error) {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            throw error;
        }
    }
    async copyLocalTools(stagingDir, progress) {
        const soffice = await this.findExternalSoffice();
        const pandoc = await this.findExternalPandoc();
        if (!soffice)
            return false;
        const libreRoot = path.resolve(soffice, '..', '..');
        const pandocRoot = path.dirname(pandoc);
        progress?.({ stage: 'converter_install', percent: 8, message: '检测到本机转换器，正在复制到软件能力目录' });
        await linkOrCopyTree(libreRoot, path.join(stagingDir, 'LibreOffice'), progress, {
            stage: 'converter_install',
            message: '正在准备 LibreOffice 文档转换核心',
            startPercent: 10,
            endPercent: 88
        });
        progress?.({ stage: 'converter_install', percent: 88, message: 'LibreOffice 文档转换核心已准备' });
        if (process.env.SCRUTARIO_INCLUDE_PANDOC_CONVERTER === '1' && pandoc) {
            await linkOrCopyTree(pandocRoot, path.join(stagingDir, 'Pandoc'), progress, {
                stage: 'converter_install',
                message: '正在准备 Pandoc 可选转换器',
                startPercent: 89,
                endPercent: 94
            });
        }
        progress?.({ stage: 'converter_install', percent: 94, message: '本机转换器已准备' });
        return true;
    }
    async installDownloadedTools(stagingDir, progress) {
        const sources = CAPABILITY.officialSources.filter((source) => source.id !== 'pandoc' || process.env.SCRUTARIO_INCLUDE_PANDOC_CONVERTER === '1');
        for (const source of sources) {
            const cachePath = path.join(this.downloadDir, source.fileName);
            const urls = [source.cnUrl, source.url].filter(Boolean);
            if (!(await pathExists(cachePath))) {
                let lastError = null;
                for (const url of urls) {
                    try {
                        progress?.({ stage: 'converter_download', message: `下载 ${source.name}` });
                        await downloadToFile(url, cachePath, progress, source.name);
                        lastError = null;
                        break;
                    }
                    catch (error) {
                        lastError = error;
                        await fs.rm(cachePath, { force: true }).catch(() => { });
                    }
                }
                if (lastError)
                    throw lastError;
            }
            await validateFile(cachePath, source);
            if (source.id === 'libreoffice') {
                const targetDir = path.join(stagingDir, 'LibreOffice');
                await fs.mkdir(targetDir, { recursive: true });
                progress?.({ stage: 'converter_extract', percent: 35, message: '解压 LibreOffice 转换器' });
                await runProcess('msiexec.exe', ['/a', cachePath, '/qn', `TARGETDIR=${targetDir}`], {
                    timeoutMs: 20 * 60 * 1000
                });
            }
            else if (source.id === 'pandoc') {
                const sevenZipPath = getSevenZipPath();
                if (!(await pathExists(sevenZipPath)))
                    throw new Error('缺少解压工具，无法安装 Pandoc');
                progress?.({ stage: 'converter_extract', percent: 75, message: '解压 Pandoc 转换器' });
                const mapProgress = progressMapper(progress, 'converter_extract', '解压 Pandoc 转换器', 75, 92);
                await runProcess(sevenZipPath, ['x', '-y', cachePath, `-o${path.join(stagingDir, 'Pandoc')}`], {
                    timeoutMs: 10 * 60 * 1000,
                    onStdout: mapProgress,
                    onStderr: mapProgress
                });
            }
        }
    }
    async commit(stagingDir) {
        const builtin = await this.isBuiltinPackageDir(stagingDir);
        const soffice = await findFile(stagingDir, 'soffice.com') || await findFile(stagingDir, 'soffice.exe');
        const pandoc = await findFile(stagingDir, 'pandoc.exe');
        if (!builtin && !soffice)
            throw new Error('文档转换能力不完整，缺少 LibreOffice');
        const oldDir = path.join(this.rootDir, `.old-${Date.now()}`);
        if (await pathExists(this.packageDir))
            await fs.rename(this.packageDir, oldDir);
        try {
            await fs.rename(stagingDir, this.packageDir);
            await fs.writeFile(path.join(this.packageDir, MARKER_FILE), CAPABILITY.id, 'utf8');
            await fs.rm(oldDir, { recursive: true, force: true }).catch(() => { });
        }
        catch (error) {
            if (await pathExists(oldDir))
                await fs.rename(oldDir, this.packageDir).catch(() => { });
            throw error;
        }
    }
    async install(progress) {
        if (this.installing)
            throw new Error('文档转换能力正在安装，请等待当前任务完成');
        this.installing = true;
        const stagingDir = path.join(this.rootDir, `.installing-${Date.now()}`);
        try {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            await fs.mkdir(stagingDir, { recursive: true });
            progress?.({ stage: 'converter_start', percent: 0, message: '开始安装文档转换能力' });
            if (await this.installBundledDefault(progress)) {
                await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
                return this.list();
            }
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            await fs.mkdir(stagingDir, { recursive: true });
            if (!(await this.copyLocalTools(stagingDir, progress))) {
                await this.installDownloadedTools(stagingDir, progress);
            }
            await this.commit(stagingDir);
            progress?.({ stage: 'converter_done', percent: 100, message: '文档转换能力已安装' });
            return this.list();
        }
        catch (error) {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            throw error;
        }
        finally {
            this.installing = false;
        }
    }
    async exportOfflinePackage(outputPath, progress) {
        let info = await this.getInstalledInfo();
        if ((!info.installed && info.externalAvailable) || info.builtin) {
            progress?.({
                stage: 'converter_export_upgrade',
                percent: 0,
                message: info.builtin
                    ? '内置快速转换不是完整离线包，正在安装完整文档转换能力'
                    : '检测到本机完整转换器，正在安装到软件能力目录'
            });
            await this.install(progress);
            info = await this.getInstalledInfo();
        }
        if (!info.installed || !info.packageDir)
            throw new Error('请先安装文档转换能力，再导出离线包');
        if (info.builtin)
            throw new Error('当前只有内置快速转换能力，不能导出完整文档转换离线包?请先下载或导入完整转换能力');
        if (!(await pathExists(path.join(info.packageDir, MARKER_FILE)))) {
            throw new Error('文档转换能力缺少安全标记，已停止导出');
        }
        const targetPath = String(outputPath || '').toLowerCase().endsWith(OFFLINE_PACKAGE_EXTENSION) ? outputPath : `${outputPath}${OFFLINE_PACKAGE_EXTENSION}`;
        const stagingDir = path.join(this.rootDir, `.offline-export-${Date.now()}`);
        try {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
            await fs.mkdir(stagingDir, { recursive: true });
            progress?.({ stage: 'converter_export_prepare', percent: 1, message: '正在准备文档转换能力文件' });
            const packageSummary = await linkOrCopyTree(info.packageDir, path.join(stagingDir, OFFLINE_PAYLOAD_DIR), progress, {
                stage: 'converter_export_prepare',
                message: '正在准备文档转换能力文件',
                startPercent: 2,
                endPercent: 18
            });
            await fs.writeFile(path.join(stagingDir, OFFLINE_MANIFEST_FILE), `${JSON.stringify(offlineManifest(info), null, 2)}\n`, 'utf8');
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少打包工具');
            await fs.rm(targetPath, { force: true }).catch(() => { });
            progress?.({ stage: 'converter_export', percent: 20, message: '正在压缩文档转换离线包' });
            const mapProgress = progressMapper(progress, 'converter_export', '正在压缩文档转换离线包', 20, 98);
            const stagingArchive = path.join(stagingDir, `conv${OFFLINE_PACKAGE_EXTENSION}`);
            const compressionLevel = packageSummary.bytes > 800 * 1024 * 1024 ? '-mx=1' : '-mx=5';
            await runProcess(sevenZipPath, ['a', '-t7z', compressionLevel, '-mmt=1', '-bsp1', '-bso0', '-bse1', '-y', stagingArchive, OFFLINE_MANIFEST_FILE, OFFLINE_PAYLOAD_DIR], {
                cwd: stagingDir,
                timeoutMs: 90 * 60 * 1000,
                onStdout: mapProgress,
                onStderr: mapProgress
            });
            await fs.rename(stagingArchive, targetPath).catch(async () => {
                await fs.copyFile(stagingArchive, targetPath);
                await fs.rm(stagingArchive, { force: true }).catch(() => { });
            });
            progress?.({ stage: 'converter_export_done', percent: 100, message: '文档转换离线包已导出' });
            return { ok: true, path: targetPath, packageId: CAPABILITY.id };
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async importOfflinePackage(filePath, progress) {
        const sourcePath = path.resolve(String(filePath || ''));
        if (!(await pathExists(sourcePath)))
            throw new Error('离线文档转换能力包不存在');
        const stagingDir = path.join(this.rootDir, `.offline-import-${Date.now()}`);
        const extractDir = path.join(stagingDir, 'extract');
        try {
            await fs.mkdir(extractDir, { recursive: true });
            const sevenZipPath = getSevenZipPath();
            if (!(await pathExists(sevenZipPath)))
                throw new Error('缺少解包工具');
            progress?.({ stage: 'converter_import', percent: 2, message: '正在解压文档转换离线包' });
            const mapProgress = progressMapper(progress, 'converter_import', '正在解压文档转换离线包', 2, 68);
            await runProcess(sevenZipPath, ['x', '-y', '-bsp1', '-bso0', '-bse1', sourcePath, `-o${extractDir}`], {
                timeoutMs: 90 * 60 * 1000,
                onStdout: mapProgress,
                onStderr: mapProgress
            });
            progress?.({ stage: 'converter_import_verify', percent: 72, message: '正在校验文档转换离线包' });
            const manifest = JSON.parse(await fs.readFile(path.join(extractDir, OFFLINE_MANIFEST_FILE), 'utf8'));
            if (manifest.format !== OFFLINE_PACKAGE_FORMAT || Number(manifest.version) !== OFFLINE_PACKAGE_VERSION) {
                throw new Error('离线文档转换能力包格式不兼容');
            }
            const payloadDir = path.join(extractDir, OFFLINE_PAYLOAD_DIR);
            if (!(await pathExists(payloadDir)))
                throw new Error('离线包缺少转换器文件');
            progress?.({ stage: 'converter_import_commit', percent: 88, message: '正在安装文档转换能力' });
            await this.commit(payloadDir);
            progress?.({ stage: 'converter_import_done', percent: 100, message: '文档转换离线包已导入' });
            return this.list();
        }
        finally {
            await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
        }
    }
    async remove() {
        const marker = path.join(this.packageDir, MARKER_FILE);
        if (!(await pathExists(marker)))
            throw new Error('文档转换能力目录缺少安全标记，已停止删除');
        await fs.rm(this.packageDir, { recursive: true, force: true });
        return this.list();
    }
    async clearDownloadCache() {
        const marker = path.join(this.downloadDir, MARKER_FILE);
        if (!(await pathExists(marker)))
            throw new Error('下载缓存目录缺少安全标记，已停止清理');
        await fs.rm(this.downloadDir, { recursive: true, force: true });
        await fs.mkdir(this.downloadDir, { recursive: true });
        await fs.writeFile(path.join(this.downloadDir, MARKER_FILE), 'Scrutario converter cache\n', 'utf8');
        return { ok: true };
    }
    async cleanupTemporaryDirs() {
        const entries = await fs.readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            if (!TEMP_DIR_PREFIXES.some((prefix) => entry.name.startsWith(prefix)))
                continue;
            await fs.rm(path.join(this.rootDir, entry.name), { recursive: true, force: true }).catch(() => { });
        }
    }
}
module.exports = {
    DocumentConverterManager
};
