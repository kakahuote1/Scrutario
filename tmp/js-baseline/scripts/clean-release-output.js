const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const unpackedDir = path.join(root, 'dist', 'win-unpacked');
const dataDir = path.join(unpackedDir, 'data');
const marker = path.join(dataDir, '.scrutario-owned');

async function exists(filePath) {
  return fs.access(filePath).then(() => true, () => false);
}

async function removeManagedDataDir() {
  if (!(await exists(dataDir))) return false;
  if (!(await exists(marker))) {
    throw new Error(`Refusing to remove unmarked data directory: ${dataDir}`);
  }
  await fs.rm(dataDir, { recursive: true, force: true });
  return true;
}

async function main() {
  const removedData = await removeManagedDataDir();
  const forbidden = [
    dataDir,
    path.join(unpackedDir, 'data-dev'),
    path.join(unpackedDir, 'logs'),
    path.join(unpackedDir, 'cache'),
    path.join(unpackedDir, 'tmp')
  ];
  const leftovers = [];
  for (const item of forbidden) {
    if (await exists(item)) leftovers.push(item);
  }
  if (leftovers.length) {
    throw new Error(`Release output still contains runtime data: ${leftovers.join(', ')}`);
  }
  console.log(JSON.stringify({ ok: true, removedData }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
