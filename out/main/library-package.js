"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PACKAGE_VERSION = exports.PACKAGE_EXTENSION = exports.PACKAGE_FORMAT = void 0;
exports.exportLibraryPackage = exportLibraryPackage;
exports.importLibraryPackage = importLibraryPackage;
const node_child_process_1 = require("node:child_process");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const { getSevenZipPath } = require('./ocr-packages');
exports.PACKAGE_FORMAT = 'scrutario.library';
exports.PACKAGE_EXTENSION = '.slib';
exports.PACKAGE_VERSION = 1;
const MANIFEST_FILE = 'm.json';
const DB_FILE = 'db.sqlite';
const DOCUMENT_DIR = 'doc';
async function pathExists(filePath) {
    return promises_1.default.access(filePath).then(() => true, () => false);
}
function runProcess(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = (0, node_child_process_1.spawn)(command, args, {
            ...options,
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe']
        });
        let stderr = '';
        child.stderr?.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0)
                resolve();
            else
                reject(new Error(stderr || `资料包处理进程退出码 ${code}`));
        });
    });
}
async function makeTempDir(prefix, rootDir = '') {
    const base = rootDir ? node_path_1.default.join(rootDir, '..', 'temp', 'packages') : node_os_1.default.tmpdir();
    await promises_1.default.mkdir(base, { recursive: true });
    return promises_1.default.mkdtemp(node_path_1.default.join(base, prefix));
}
async function copyPdfDirectory(library, stagingDir) {
    const sourcePdfDir = library.pdfDir;
    const targetPdfDir = node_path_1.default.join(stagingDir, DOCUMENT_DIR);
    await promises_1.default.mkdir(targetPdfDir, { recursive: true });
    if (!(await pathExists(sourcePdfDir)))
        return;
    const entries = await promises_1.default.readdir(sourcePdfDir, { withFileTypes: true });
    for (const entry of entries) {
        if (!entry.isFile() || node_path_1.default.extname(entry.name).toLowerCase() !== '.pdf')
            continue;
        await promises_1.default.copyFile(node_path_1.default.join(sourcePdfDir, entry.name), node_path_1.default.join(targetPdfDir, entry.name));
    }
}
async function writeManifest(library, stagingDir) {
    const documents = await library.listDocuments();
    const manifest = {
        format: exports.PACKAGE_FORMAT,
        version: exports.PACKAGE_VERSION,
        createdAt: new Date().toISOString(),
        documentCount: documents.length,
        documents: documents.map((documentItem) => ({
            id: documentItem.id,
            title: documentItem.title,
            author: documentItem.author,
            version: documentItem.version,
            status: documentItem.status,
            pageCount: documentItem.page_count,
            fileHash: documentItem.file_hash,
            pdf: documentItem.stored_pdf_path ? `${DOCUMENT_DIR}/${documentItem.id}.pdf` : ''
        }))
    };
    await promises_1.default.writeFile(node_path_1.default.join(stagingDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return manifest;
}
async function exportLibraryPackage(library, packagePath) {
    const outputPath = node_path_1.default.resolve(String(packagePath || '').toLowerCase().endsWith(exports.PACKAGE_EXTENSION) ? packagePath : `${packagePath}${exports.PACKAGE_EXTENSION}`);
    const stagingDir = await makeTempDir('slib-export-', library.rootDir);
    try {
        await promises_1.default.mkdir(node_path_1.default.dirname(outputPath), { recursive: true });
        await promises_1.default.copyFile(library.dbPath, node_path_1.default.join(stagingDir, DB_FILE));
        await copyPdfDirectory(library, stagingDir);
        const manifest = await writeManifest(library, stagingDir);
        await promises_1.default.rm(outputPath, { force: true }).catch(() => { });
        const sevenZipPath = getSevenZipPath();
        if (!(await pathExists(sevenZipPath))) {
            throw new Error(`资料包压缩工具缺失：${sevenZipPath}`);
        }
        await runProcess(sevenZipPath, [
            'a',
            '-t7z',
            '-y',
            '-mx=5',
            '-mmt=1',
            outputPath,
            MANIFEST_FILE,
            DB_FILE,
            DOCUMENT_DIR
        ], { cwd: stagingDir });
        return {
            filePath: outputPath,
            documentCount: manifest.documentCount,
            format: exports.PACKAGE_FORMAT,
            version: exports.PACKAGE_VERSION
        };
    }
    finally {
        await promises_1.default.rm(stagingDir, { recursive: true, force: true }).catch(() => { });
    }
}
async function readManifest(extractDir) {
    const manifestPath = node_path_1.default.join(extractDir, MANIFEST_FILE);
    if (!(await pathExists(manifestPath))) {
        throw new Error('资料包缺少 m.json');
    }
    const manifest = JSON.parse(await promises_1.default.readFile(manifestPath, 'utf8'));
    if (manifest.format !== exports.PACKAGE_FORMAT || Number(manifest.version) !== exports.PACKAGE_VERSION) {
        throw new Error('资料包格式不兼容');
    }
    return manifest;
}
async function importLibraryPackage(library, packagePath) {
    const inputPath = node_path_1.default.resolve(packagePath);
    if (!(await pathExists(inputPath))) {
        throw new Error('资料包文件不存在');
    }
    const extractDir = await makeTempDir('slib-import-', library.rootDir);
    try {
        const sevenZipPath = getSevenZipPath();
        if (!(await pathExists(sevenZipPath))) {
            throw new Error(`资料包解压工具缺失：${sevenZipPath}`);
        }
        await runProcess(sevenZipPath, ['x', '-y', inputPath, `-o${extractDir}`]);
        const manifest = await readManifest(extractDir);
        const result = await library.importFromSnapshot(extractDir);
        return {
            ...result,
            filePath: inputPath,
            format: manifest.format,
            version: manifest.version
        };
    }
    finally {
        await promises_1.default.rm(extractDir, { recursive: true, force: true }).catch(() => { });
    }
}
