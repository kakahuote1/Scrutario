import { spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { getSevenZipPath } = require('./ocr-packages') as { getSevenZipPath: () => string };

export const PACKAGE_FORMAT = 'scrutario.library';
export const PACKAGE_EXTENSION = '.slib';
export const PACKAGE_VERSION = 1;

const MANIFEST_FILE = 'm.json';
const DB_FILE = 'db.sqlite';
const DOCUMENT_DIR = 'doc';

interface LibraryDocumentSnapshot {
  id: number;
  title?: string;
  author?: string;
  version?: string;
  status?: string;
  page_count?: number;
  file_hash?: string;
  stored_pdf_path?: string;
}

interface LibraryPackageManifestDocument {
  id: number;
  title?: string;
  author?: string;
  version?: string;
  status?: string;
  pageCount?: number;
  fileHash?: string;
  pdf: string;
}

interface LibraryPackageManifest {
  format: typeof PACKAGE_FORMAT;
  version: typeof PACKAGE_VERSION;
  createdAt: string;
  documentCount: number;
  documents: LibraryPackageManifestDocument[];
}

interface LibraryLike {
  rootDir: string;
  dbPath: string;
  pdfDir: string;
  listDocuments(): Promise<LibraryDocumentSnapshot[]>;
  importFromSnapshot(extractDir: string): Promise<Record<string, unknown>>;
}

export interface ExportLibraryPackageResult {
  filePath: string;
  documentCount: number;
  format: typeof PACKAGE_FORMAT;
  version: typeof PACKAGE_VERSION;
}

async function pathExists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(() => true, () => false);
}

function runProcess(command: string, args: string[], options: SpawnOptionsWithoutStdio = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `资料包处理进程退出码 ${code}`));
    });
  });
}

async function makeTempDir(prefix: string, rootDir = ''): Promise<string> {
  const base = rootDir ? path.join(rootDir, '..', 'temp', 'packages') : os.tmpdir();
  await fs.mkdir(base, { recursive: true });
  return fs.mkdtemp(path.join(base, prefix));
}

async function copyPdfDirectory(library: LibraryLike, stagingDir: string): Promise<void> {
  const sourcePdfDir = library.pdfDir;
  const targetPdfDir = path.join(stagingDir, DOCUMENT_DIR);
  await fs.mkdir(targetPdfDir, { recursive: true });
  if (!(await pathExists(sourcePdfDir))) return;

  const entries = await fs.readdir(sourcePdfDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.pdf') continue;
    await fs.copyFile(path.join(sourcePdfDir, entry.name), path.join(targetPdfDir, entry.name));
  }
}

async function writeManifest(library: LibraryLike, stagingDir: string): Promise<LibraryPackageManifest> {
  const documents = await library.listDocuments();
  const manifest: LibraryPackageManifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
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
  await fs.writeFile(path.join(stagingDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

export async function exportLibraryPackage(library: LibraryLike, packagePath: string): Promise<ExportLibraryPackageResult> {
  const outputPath = path.resolve(String(packagePath || '').toLowerCase().endsWith(PACKAGE_EXTENSION) ? packagePath : `${packagePath}${PACKAGE_EXTENSION}`);
  const stagingDir = await makeTempDir('slib-export-', library.rootDir);
  try {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.copyFile(library.dbPath, path.join(stagingDir, DB_FILE));
    await copyPdfDirectory(library, stagingDir);
    const manifest = await writeManifest(library, stagingDir);
    await fs.rm(outputPath, { force: true }).catch(() => {});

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
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function readManifest(extractDir: string): Promise<LibraryPackageManifest> {
  const manifestPath = path.join(extractDir, MANIFEST_FILE);
  if (!(await pathExists(manifestPath))) {
    throw new Error('资料包缺少 m.json');
  }
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as LibraryPackageManifest;
  if (manifest.format !== PACKAGE_FORMAT || Number(manifest.version) !== PACKAGE_VERSION) {
    throw new Error('资料包格式不兼容');
  }
  return manifest;
}

export async function importLibraryPackage(library: LibraryLike, packagePath: string): Promise<Record<string, unknown>> {
  const inputPath = path.resolve(packagePath);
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
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true }).catch(() => {});
  }
}
