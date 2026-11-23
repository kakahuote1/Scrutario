const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');
const packageJson = require('../package.json');
const artifactName = 'Scrutario_Setup.exe';
const capabilityManifestName = 'scrutario-update.json';

const capabilityAssets = [
  {
    kind: 'ocr',
    id: 'umi-paddle',
    name: 'Umi Paddle 高精度',
    fileName: 'umi_paddle.socr'
  },
  {
    kind: 'converter',
    id: 'document-layout-suite',
    name: '文档转换能力',
    fileName: 'doc_converter.sconv'
  },
  {
    kind: 'training',
    id: 'paddleocr-rec-training',
    name: 'PaddleOCR 文字识别训练环境',
    fileName: 'paddleocr_train.strain'
  }
];

function q(value) {
  return String(value).replace(/'/g, "''");
}

async function fileInfo(filePath) {
  const buffer = await fs.readFile(filePath);
  const stat = await fs.stat(filePath);
  return {
    size: stat.size,
    sha512: crypto.createHash('sha512').update(buffer).digest('base64')
  };
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function findCapabilityAsset(fileName) {
  const candidates = [
    path.join(distDir, fileName),
    path.join(distDir, 'packages', fileName)
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return '';
}

async function main() {
  const artifactPath = path.join(distDir, artifactName);
  if (!(await exists(artifactPath))) {
    throw new Error(`Missing Windows installer: ${artifactPath}`);
  }

  const installer = await fileInfo(artifactPath);
  const blockMapPath = `${artifactPath}.blockmap`;
  const blockMapSize = (await exists(blockMapPath)) ? (await fs.stat(blockMapPath)).size : 0;
  const releaseDate = new Date().toISOString();

  const lines = [
    `version: ${packageJson.version}`,
    'files:',
    `  - url: ${artifactName}`,
    `    sha512: ${installer.sha512}`,
    `    size: ${installer.size}`
  ];
  if (blockMapSize > 0) {
    lines.push(`    blockMapSize: ${blockMapSize}`);
  }
  lines.push(
    `path: ${artifactName}`,
    `sha512: ${installer.sha512}`,
    `releaseDate: '${q(releaseDate)}'`,
    ''
  );

  await fs.writeFile(path.join(distDir, 'latest.yml'), lines.join('\n'), 'utf8');
  console.log(`Wrote dist/latest.yml for Scrutario ${packageJson.version}.`);

  const packages = [];
  for (const item of capabilityAssets) {
    const assetPath = await findCapabilityAsset(item.fileName);
    if (!assetPath) continue;
    const info = await fileInfo(assetPath);
    packages.push({
      kind: item.kind,
      id: item.id,
      name: item.name,
      version: packageJson.version,
      asset: item.fileName,
      size: info.size,
      sha512: info.sha512
    });
  }

  await fs.writeFile(path.join(distDir, capabilityManifestName), `${JSON.stringify({
    format: 'scrutario.update-manifest',
    version: packageJson.version,
    generatedAt: releaseDate,
    packages
  }, null, 2)}\n`, 'utf8');
  console.log(`Wrote dist/${capabilityManifestName} with ${packages.length} capability package entries.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
