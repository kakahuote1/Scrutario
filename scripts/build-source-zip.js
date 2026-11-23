const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { path7za } = require('7zip-bin');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const outputPath = path.join(distDir, 'Scrutario_Source_v0.1.zip');
const listPath = path.join(root, 'tmp', 'scrutario-source-files.txt');

const includedRootDirs = new Set([
  'assets',
  'build',
  'media',
  'scripts',
  'src',
  'third-party-licenses'
]);

const includedRootFiles = new Set([
  '.gitattributes',
  '.gitignore',
  'AGENTS.md',
  'LICENSE',
  'README.md',
  'package-lock.json',
  'package.json',
  'tsconfig.build.json',
  'tsconfig.json'
]);

const excludedDirNames = new Set(['__pycache__']);
const excludedExtensions = new Set(['.pyc', '.pyo', '.exe']);

function normalizeRelative(filePath) {
  return filePath.split(path.sep).join('/');
}

function isGeneratedJs(relativePath) {
  return (
    /^src\/main\/.+\.js$/i.test(relativePath) ||
    /^src\/renderer\/.+\.js$/i.test(relativePath) ||
    relativePath === 'src/preload.js'
  );
}

async function walk(dir, base = '') {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = base ? path.join(base, entry.name) : entry.name;
    const normalized = normalizeRelative(relative);
    if (entry.isDirectory()) {
      if (!base && !includedRootDirs.has(entry.name)) continue;
      if (excludedDirNames.has(entry.name)) continue;
      files.push(...await walk(path.join(dir, entry.name), relative));
    } else if (entry.isFile()) {
      if (!base && !includedRootFiles.has(entry.name)) continue;
      if (isGeneratedJs(normalized)) continue;
      if (excludedExtensions.has(path.extname(entry.name).toLowerCase())) continue;
      files.push(normalized);
    }
  }
  return files;
}

function run7z(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(path7za, args, {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr || stdout || `7z exited with ${code}`));
    });
  });
}

async function main() {
  await fs.mkdir(distDir, { recursive: true });
  await fs.mkdir(path.dirname(listPath), { recursive: true });
  await fs.rm(outputPath, { force: true });
  const files = (await walk(root)).sort((a, b) => a.localeCompare(b));
  await fs.writeFile(listPath, files.join('\n'), 'utf8');
  await run7z(['a', '-tzip', '-mx=7', '-mmt=1', '-bso0', '-bse1', outputPath, `@${listPath}`]);
  console.log(JSON.stringify({ ok: true, outputPath, files: files.length }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
