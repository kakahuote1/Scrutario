const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');

const QUICK_CHUNK_SIZE = 1024 * 1024;

function uniqueNumbers(values) {
  return [...new Set(values.map((value) => Math.max(0, Math.floor(value))))];
}

async function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function quickHashFile(filePath) {
  const stat = await fsp.stat(filePath);
  const hash = crypto.createHash('sha256');
  hash.update(`size:${stat.size};`);

  if (!stat.size) {
    return { fileSize: 0, quickHash: hash.digest('hex') };
  }

  const chunkLength = Math.min(QUICK_CHUNK_SIZE, stat.size);
  const offsets = stat.size <= QUICK_CHUNK_SIZE * 3
    ? [0]
    : uniqueNumbers([
      0,
      (stat.size - chunkLength) / 2,
      stat.size - chunkLength
    ]);

  const handle = await fsp.open(filePath, 'r');
  try {
    for (const offset of offsets) {
      const buffer = Buffer.alloc(chunkLength);
      const { bytesRead } = await handle.read(buffer, 0, chunkLength, offset);
      hash.update(`offset:${offset};`);
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }

  return {
    fileSize: stat.size,
    quickHash: hash.digest('hex')
  };
}

async function fileIdentity(filePath) {
  const quick = await quickHashFile(filePath);
  const fileHash = await hashFileSha256(filePath);
  return {
    ...quick,
    fileHash,
    hashAlgorithm: 'sha256'
  };
}

module.exports = {
  QUICK_CHUNK_SIZE,
  fileIdentity,
  hashFileSha256,
  quickHashFile
};
