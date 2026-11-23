"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.QUICK_CHUNK_SIZE = void 0;
exports.hashFileSha256 = hashFileSha256;
exports.quickHashFile = quickHashFile;
exports.fileIdentity = fileIdentity;
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_fs_1 = __importDefault(require("node:fs"));
const promises_1 = __importDefault(require("node:fs/promises"));
exports.QUICK_CHUNK_SIZE = 1024 * 1024;
function uniqueNumbers(values) {
    return [...new Set(values.map((value) => Math.max(0, Math.floor(value))))];
}
async function hashFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = node_crypto_1.default.createHash('sha256');
        const stream = node_fs_1.default.createReadStream(filePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}
async function quickHashFile(filePath) {
    const stat = await promises_1.default.stat(filePath);
    const hash = node_crypto_1.default.createHash('sha256');
    hash.update(`size:${stat.size};`);
    if (!stat.size) {
        return { fileSize: 0, quickHash: hash.digest('hex') };
    }
    const chunkLength = Math.min(exports.QUICK_CHUNK_SIZE, stat.size);
    const offsets = stat.size <= exports.QUICK_CHUNK_SIZE * 3
        ? [0]
        : uniqueNumbers([
            0,
            (stat.size - chunkLength) / 2,
            stat.size - chunkLength
        ]);
    const handle = await promises_1.default.open(filePath, 'r');
    try {
        for (const offset of offsets) {
            const buffer = Buffer.alloc(chunkLength);
            const { bytesRead } = await handle.read(buffer, 0, chunkLength, offset);
            hash.update(`offset:${offset};`);
            hash.update(buffer.subarray(0, bytesRead));
        }
    }
    finally {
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
