import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';

export const QUICK_CHUNK_SIZE = 1024 * 1024;

export interface QuickFileIdentity {
  fileSize: number;
  quickHash: string;
}

export interface FileIdentity extends QuickFileIdentity {
  fileHash: string;
  hashAlgorithm: 'sha256';
}

function uniqueNumbers(values: number[]): number[] {
  return [...new Set(values.map((value) => Math.max(0, Math.floor(value))))];
}

export async function hashFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function quickHashFile(filePath: string): Promise<QuickFileIdentity> {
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

export async function fileIdentity(filePath: string): Promise<FileIdentity> {
  const quick = await quickHashFile(filePath);
  const fileHash = await hashFileSha256(filePath);
  return {
    ...quick,
    fileHash,
    hashAlgorithm: 'sha256'
  };
}
