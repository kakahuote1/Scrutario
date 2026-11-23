"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { PDFDocument } = require('pdf-lib');
const { cleanTextLine } = require('./text-clean');
const { mapPreparedPagesToOriginal, normalizeScanRules, preparePdfForScanRules } = require('./scan-rules');
const { runPdfWorker } = require('./pdf-worker-host');
let electronApp = null;
try {
    if (process.env.SCRUTARIO_PDF_WORKER_CHILD !== '1') {
        electronApp = require('electron').app;
    }
}
catch {
    electronApp = null;
}
const UMI_PORT_START = 1224;
const UMI_PORT_END = 1234;
const UMI_READY_TIMEOUT_MS = 90000;
const UMI_JOB_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_UMI_UPLOAD_LIMIT = 95 * 1024 * 1024;
const UMI_UPLOAD_LIMIT = positiveInteger(process.env.SCRUTARIO_OCR_UPLOAD_LIMIT_BYTES, DEFAULT_UMI_UPLOAD_LIMIT);
const DEFAULT_CHUNK_MAX_PAGES = 20;
const DEFAULT_CHUNK_TARGET_BYTES = Math.max(1, Math.floor(UMI_UPLOAD_LIMIT * 0.8));
function positiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0)
        return fallback;
    return Math.floor(number);
}
function getDefaultTempRoot() {
    if (electronApp && typeof electronApp.getPath === 'function') {
        try {
            return path.join(electronApp.getPath('userData'), 'temp', 'ocr');
        }
        catch {
            return path.join(os.tmpdir(), 'scrutario-ocr');
        }
    }
    return path.join(os.tmpdir(), 'scrutario-ocr');
}
function isInsideDirectory(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
}
async function makeOcrTempDir(tempRoot = getDefaultTempRoot()) {
    const root = path.resolve(tempRoot);
    await fs.mkdir(root, { recursive: true });
    return fs.mkdtemp(path.join(root, 'pdf-chunks-'));
}
async function cleanupOcrTempDir(tempDir, tempRoot = getDefaultTempRoot()) {
    if (!tempDir)
        return;
    const root = path.resolve(tempRoot);
    const resolved = path.resolve(tempDir);
    if (!isInsideDirectory(root, resolved))
        return;
    await fs.rm(resolved, { recursive: true, force: true });
}
function resolveChunkOptions(options = {}) {
    const forcedPages = positiveInteger(options.forceChunkPages || process.env.SCRUTARIO_OCR_FORCE_CHUNK_PAGES, 0);
    const maxPages = positiveInteger(options.chunkMaxPages || forcedPages || process.env.SCRUTARIO_OCR_CHUNK_MAX_PAGES, DEFAULT_CHUNK_MAX_PAGES);
    const targetBytes = Math.min(UMI_UPLOAD_LIMIT, positiveInteger(options.chunkTargetBytes || process.env.SCRUTARIO_OCR_CHUNK_TARGET_BYTES, DEFAULT_CHUNK_TARGET_BYTES));
    return {
        forceChunk: Boolean(options.forceChunk || forcedPages),
        maxPages,
        targetBytes,
        tempRoot: options.tempRoot || getDefaultTempRoot()
    };
}
function resolveWritingDirectionFromScanRules(scanRules) {
    try {
        const normalized = normalizeScanRules(scanRules || {});
        if (!normalized?.enabled)
            return '';
        if (normalized.direction)
            return normalized.direction;
        const profiles = Array.isArray(normalized.profiles) ? normalized.profiles : [];
        const profile = profiles.find((item) => item?.direction);
        return profile?.direction || '';
    }
    catch {
        return '';
    }
}
async function waitForOcrTurn(options = {}, cancelMessage = 'OCR 已取消') {
    if (typeof options.waitIfPaused === 'function') {
        await options.waitIfPaused();
    }
    if (typeof options.shouldCancel === 'function' && options.shouldCancel()) {
        throw new Error(cancelMessage);
    }
}
async function buildPdfChunk(sourcePdf, pageIndices) {
    const chunkPdf = await PDFDocument.create();
    const copiedPages = await chunkPdf.copyPages(sourcePdf, pageIndices);
    for (const page of copiedPages) {
        chunkPdf.addPage(page);
    }
    const bytes = await chunkPdf.save();
    return Buffer.from(bytes);
}
async function splitPdfIntoChunksLocal(pdfPath, options = {}, progress) {
    const chunkOptions = resolveChunkOptions(options);
    await waitForOcrTurn(options);
    const sourceBytes = await fs.readFile(pdfPath);
    await waitForOcrTurn(options);
    const sourcePdf = await PDFDocument.load(sourceBytes, {
        ignoreEncryption: false,
        updateMetadata: false
    });
    const totalPages = sourcePdf.getPageCount();
    const tempDir = await makeOcrTempDir(chunkOptions.tempRoot);
    const chunks = [];
    progress?.({ stage: 'ocr_temp_dir', tempDir, internal: true });
    try {
        let startIndex = 0;
        while (startIndex < totalPages) {
            await waitForOcrTurn(options);
            let pageCount = Math.min(chunkOptions.maxPages, totalPages - startIndex);
            let chunkBytes = null;
            while (pageCount > 0) {
                const pageIndices = Array.from({ length: pageCount }, (_value, offset) => startIndex + offset);
                chunkBytes = await buildPdfChunk(sourcePdf, pageIndices);
                if (chunkBytes.byteLength <= chunkOptions.targetBytes || pageCount === 1)
                    break;
                pageCount = Math.max(1, Math.floor(pageCount / 2));
            }
            if (!chunkBytes || pageCount < 1) {
                throw new Error('PDF 分块失败?');
            }
            if (chunkBytes.byteLength > UMI_UPLOAD_LIMIT) {
                throw new Error(`PDF 第 ${startIndex + 1} 页单页超过 Umi-OCR 本地接口限制，请先压缩该页图片后再导入?`);
            }
            const chunkPath = path.join(tempDir, `chunk-${String(chunks.length + 1).padStart(4, '0')}.pdf`);
            await fs.writeFile(chunkPath, chunkBytes);
            chunks.push({
                path: chunkPath,
                startPage: startIndex + 1,
                pageCount,
                size: chunkBytes.byteLength
            });
            progress?.({
                stage: 'ocr_splitting',
                processed: startIndex + pageCount,
                total: totalPages,
                message: `PDF 分块 ${startIndex + pageCount}/${totalPages} 页`
            });
            startIndex += pageCount;
            await sleep(0);
        }
        return { tempDir, chunks, totalPages };
    }
    catch (error) {
        await cleanupOcrTempDir(tempDir, chunkOptions.tempRoot);
        throw error;
    }
}
async function splitPdfIntoChunks(pdfPath, options = {}, progress) {
    if (process.env.SCRUTARIO_PDF_WORKER_CHILD === '1' || options.useWorker === false) {
        return splitPdfIntoChunksLocal(pdfPath, options, progress);
    }
    let workerTempDir = '';
    try {
        return await runPdfWorker('splitPdfIntoChunks', {
            pdfPath,
            options: {
                forceChunkPages: options.forceChunkPages,
                chunkMaxPages: options.chunkMaxPages,
                chunkTargetBytes: options.chunkTargetBytes,
                tempRoot: options.tempRoot,
                forceChunk: options.forceChunk,
                useWorker: false
            }
        }, {
            timeoutMs: options.splitTimeoutMs || 15 * 60 * 1000,
            shouldCancel: options.shouldCancel,
            progress: (event) => {
                if (event?.stage === 'ocr_temp_dir' && event.tempDir) {
                    workerTempDir = event.tempDir;
                    return;
                }
                progress?.(event);
            }
        });
    }
    catch (error) {
        if (workerTempDir) {
            await cleanupOcrTempDir(workerTempDir, options.tempRoot || getDefaultTempRoot()).catch(() => { });
        }
        throw error;
    }
}
async function getPdfPageCount(pdfPath, options = {}) {
    if (process.env.SCRUTARIO_PDF_WORKER_CHILD === '1' || options.useWorker === false) {
        const sourceBytes = await fs.readFile(pdfPath);
        const sourcePdf = await PDFDocument.load(sourceBytes, {
            ignoreEncryption: false,
            updateMetadata: false
        });
        return sourcePdf.getPageCount();
    }
    const result = await runPdfWorker('getPdfPageCount', { pdfPath }, {
        timeoutMs: options.timeoutMs || 5 * 60 * 1000,
        shouldCancel: options.shouldCancel
    });
    return Number(result?.pageCount || 0);
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
async function idleBetweenChunks(options = {}) {
    const delay = Math.max(0, Math.min(1000, Number(options.chunkDelayMs || 0)));
    if (delay > 0)
        await sleep(delay);
}
function safeJson(value) {
    if (!value)
        return null;
    if (typeof value === 'object')
        return value;
    try {
        return JSON.parse(value);
    }
    catch {
        return null;
    }
}
function truncateOutput(text, maxLength = 4000) {
    const value = String(text || '');
    if (value.length <= maxLength)
        return value;
    return `${value.slice(0, maxLength)}\n...`;
}
function runProcessCapture(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const { timeoutMs, shouldCancel, onStdoutLine, ...spawnOptions } = options;
        const child = spawn(command, args, {
            ...spawnOptions,
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let stdout = '';
        let stderr = '';
        let stdoutLineBuffer = '';
        let lineError = null;
        let lineTask = Promise.resolve();
        let timer = null;
        let cancelTimer = null;
        let settled = false;
        const cleanup = () => {
            if (timer)
                clearTimeout(timer);
            if (cancelTimer)
                clearInterval(cancelTimer);
            timer = null;
            cancelTimer = null;
        };
        const rejectOnce = (error, killChild = false) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (killChild && !child.killed) {
                child.kill();
            }
            reject(error);
        };
        if (timeoutMs) {
            timer = setTimeout(() => {
                rejectOnce(new Error(`OCR 子进程超时：${path.basename(command)}`), true);
            }, timeoutMs);
        }
        if (typeof shouldCancel === 'function') {
            cancelTimer = setInterval(() => {
                if (shouldCancel()) {
                    rejectOnce(new Error('OCR 已取消?'), true);
                }
            }, 500);
            cancelTimer.unref?.();
        }
        const emitStdoutLine = (line) => {
            if (typeof onStdoutLine !== 'function')
                return;
            lineTask = lineTask
                .then(() => onStdoutLine(line))
                .catch((error) => {
                if (!lineError)
                    lineError = error;
            });
        };
        child.stdout.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            stdout += text;
            if (typeof onStdoutLine === 'function') {
                stdoutLineBuffer += text;
                const lines = stdoutLineBuffer.split(/\r?\n/);
                stdoutLineBuffer = lines.pop() || '';
                for (const line of lines) {
                    if (line.trim())
                        emitStdoutLine(line);
                }
            }
        });
        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString('utf8');
        });
        child.on('error', (error) => {
            rejectOnce(error);
        });
        child.on('close', async (code) => {
            if (settled)
                return;
            settled = true;
            cleanup();
            if (typeof onStdoutLine === 'function' && stdoutLineBuffer.trim()) {
                emitStdoutLine(stdoutLineBuffer);
            }
            await lineTask;
            if (lineError) {
                reject(lineError);
                return;
            }
            if (code === 0)
                resolve({ stdout, stderr });
            else
                reject(new Error(truncateOutput(stderr || stdout || `OCR 子进程退出码 ${code}`)));
        });
    });
}
function textFromOcrBlocks(blocks) {
    if (!Array.isArray(blocks))
        return '';
    const lines = [];
    for (const block of blocks) {
        if (!block || typeof block.text !== 'string')
            continue;
        const line = cleanTextLine(block.text);
        if (line)
            lines.push(line);
    }
    return lines.join('\n');
}
function cjkCharCount(value) {
    const matches = String(value || '').match(/[\u3400-\u9fff\uf900-\ufaff]/g);
    return matches ? matches.length : 0;
}
function averageBlockScore(blocks) {
    const scores = (Array.isArray(blocks) ? blocks : [])
        .map((block) => Number(block?.score))
        .filter((score) => Number.isFinite(score));
    if (!scores.length)
        return null;
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}
function ocrPageText(page = {}) {
    return String(page.text || textFromOcrBlocks(page.blocks || '') || '');
}
function isLowQualityOcrPage(page = {}, quality = {}) {
    const text = ocrPageText(page).replace(/\s+/g, '');
    const blocks = Array.isArray(page.blocks) ? page.blocks : [];
    if (!text || !blocks.length)
        return true;
    const score = averageBlockScore(blocks);
    const minScore = Number.isFinite(Number(quality.minScore)) ? Number(quality.minScore) : 0.08;
    if (score !== null && score <= minScore)
        return true;
    if (quality.expectCjk) {
        const cjk = cjkCharCount(text);
        const minCjk = Number.isFinite(Number(quality.minCjkChars)) ? Number(quality.minCjkChars) : 6;
        const minRatio = Number.isFinite(Number(quality.minCjkRatio)) ? Number(quality.minCjkRatio) : 0.18;
        if (cjk < minCjk || cjk / Math.max(1, text.length) < minRatio)
            return true;
    }
    return false;
}
function markOcrPageQuality(page = {}, quality = {}) {
    const text = ocrPageText(page).replace(/\s+/g, '');
    const blocks = Array.isArray(page.blocks) ? page.blocks : [];
    if (!isLowQualityOcrPage(page, quality)) {
        return {
            ...page,
            status: page.status || 'done',
            error: page.error || ''
        };
    }
    if (!text || !blocks.length) {
        return {
            ...page,
            status: 'empty',
            error: page.error || '当前模型没有识别出文字'
        };
    }
    if (quality.expectCjk) {
        const cjk = cjkCharCount(text);
        return {
            ...page,
            status: 'low_quality',
            error: page.error || `识别结果与当前资料不匹配，中文字符过少：${cjk}/${text.length}`
        };
    }
    return {
        ...page,
        status: 'low_quality',
        error: page.error || '识别结果置信度过低'
    };
}
function mapPreparedProgressEvent(event = {}, pageMap = [], selectedTotal = 0, originalTotal = 0) {
    if (!Array.isArray(pageMap) || !pageMap.length)
        return event;
    const mapPageNumber = (pageNumber) => {
        const index = Number(pageNumber) - 1;
        return Number.isInteger(index) && index >= 0 && index < pageMap.length
            ? pageMap[index]
            : Number(pageNumber);
    };
    const mapped = {
        ...event,
        total: selectedTotal || event.total,
        originalTotal: originalTotal || event.originalTotal
    };
    if (Array.isArray(event.pageNumbers) && event.pageNumbers.length) {
        mapped.pageNumbers = event.pageNumbers.map(mapPageNumber).filter((pageNumber) => Number.isInteger(pageNumber) && pageNumber > 0);
    }
    if (Number.isInteger(Number(event.startPage))) {
        mapped.startPage = mapPageNumber(event.startPage);
    }
    if (Number.isInteger(Number(event.endPage))) {
        mapped.endPage = mapPageNumber(event.endPage);
    }
    return mapped;
}
function blockBounds(box) {
    if (!Array.isArray(box) || box.length < 4)
        return null;
    const points = box
        .filter((point) => Array.isArray(point) && point.length >= 2)
        .map((point) => [Number(point[0]), Number(point[1])])
        .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
    if (points.length < 4)
        return null;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    return {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys)
    };
}
function roundGeometry(value) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return 0;
    return Math.round(number * 100) / 100;
}
function compactBounds(bounds) {
    if (!bounds)
        return null;
    return {
        x: roundGeometry(bounds.x),
        y: roundGeometry(bounds.y),
        width: roundGeometry(bounds.width),
        height: roundGeometry(bounds.height)
    };
}
function positiveGeometry(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0)
        return 0;
    return roundGeometry(number);
}
function normalizeOcrBlocks(blocks) {
    if (!Array.isArray(blocks))
        return [];
    const normalized = blocks
        .map((block, index) => {
        if (!block || typeof block.text !== 'string')
            return null;
        const bounds = blockBounds(block.box);
        const text = cleanTextLine(block.text);
        if (!text)
            return null;
        const pageWidth = positiveGeometry(block.pageWidth || block.page_width || block.imageWidth || block.image_width);
        const pageHeight = positiveGeometry(block.pageHeight || block.page_height || block.imageHeight || block.image_height);
        const normalized = {
            index,
            text,
            end: '\n',
            score: Number.isFinite(Number(block.score)) ? Math.round(Number(block.score) * 10000) / 10000 : null,
            bounds: compactBounds(bounds)
        };
        if (pageWidth)
            normalized.pageWidth = pageWidth;
        if (pageHeight)
            normalized.pageHeight = pageHeight;
        if (block.sourceRegionId)
            normalized.sourceRegionId = String(block.sourceRegionId);
        return normalized;
    })
        .filter(Boolean);
    let textOffset = 0;
    for (const block of normalized) {
        block.textStart = textOffset;
        block.textEnd = textOffset + block.text.length;
        textOffset = block.textEnd + (block.end === '' ? 0 : 1);
    }
    return normalized;
}
function pageFromOcrResult(result) {
    const blocks = result?.code === 100 ? normalizeOcrBlocks(result.data) : [];
    return {
        text: textFromOcrBlocks(blocks),
        blocks
    };
}
function buildJobOptions(options = {}) {
    const jobOptions = {
        'doc.extractionMode': options.extractionMode || 'fullPage',
        'tbpu.parser': options.parser || 'multi_para',
        pageRangeStart: options.pageStart || 1,
        pageRangeEnd: options.pageEnd || -1,
        pageList: options.pageList || [],
        password: options.password || ''
    };
    if (typeof options.angle === 'boolean') {
        jobOptions['ocr.angle'] = options.angle;
    }
    if (Number.isFinite(Number(options.maxSideLen))) {
        jobOptions['ocr.maxSideLen'] = Math.max(640, Math.min(2400, Number(options.maxSideLen)));
    }
    return jobOptions;
}
function pagesFromOcrResults(resultPages) {
    const pagesByNumber = new Map();
    for (const result of resultPages) {
        const pageNumber = Number(result.page || pagesByNumber.size + 1);
        pagesByNumber.set(pageNumber, pageFromOcrResult(result));
    }
    const maxPage = Math.max(0, ...pagesByNumber.keys());
    const pages = [];
    for (let pageNumber = 1; pageNumber <= maxPage; pageNumber += 1) {
        pages.push(pagesByNumber.get(pageNumber) || { text: '', blocks: [] });
    }
    return pages.length ? pages : [{ text: '', blocks: [] }];
}
class UmiOcrService {
    constructor(packageManager = null) {
        this.packageManager = packageManager;
        this.port = null;
        this.process = null;
        this.startedByApp = false;
        this.startPromise = null;
    }
    async getEngineExePath(options = {}) {
        if (process.env.SCRUTARIO_OCR_ENGINE_PATH) {
            return process.env.SCRUTARIO_OCR_ENGINE_PATH;
        }
        if (!this.packageManager) {
            throw new Error('OCR 能力包管理器未初始化?');
        }
        return this.packageManager.getEnginePath(options.packageId || '');
    }
    getBaseUrl(port = this.port) {
        return `http://127.0.0.1:${port}`;
    }
    async findRunningPort() {
        for (let port = UMI_PORT_START; port <= UMI_PORT_END; port += 1) {
            try {
                const response = await fetch(`${this.getBaseUrl(port)}/`, {
                    signal: AbortSignal.timeout(1200)
                });
                const text = await response.text();
                if (response.ok && text.includes('Umi-OCR'))
                    return port;
            }
            catch {
                // Try the next configured port.
            }
        }
        return null;
    }
    async ensureRunning(progress, options = {}) {
        if (this.port) {
            const existingPort = await this.findRunningPort();
            if (existingPort === this.port) {
                await this.postJson('/argv', ['--hide']).catch(() => { });
                return this.port;
            }
            this.port = null;
        }
        if (this.startPromise)
            return this.startPromise;
        this.startPromise = this.startEngine(progress, options)
            .finally(() => {
            this.startPromise = null;
        });
        return this.startPromise;
    }
    async startEngine(progress, options = {}) {
        const existingPort = await this.findRunningPort();
        if (existingPort) {
            this.port = existingPort;
            await this.postJson('/argv', ['--hide']).catch(() => { });
            progress?.({ stage: 'ocr_engine_ready', message: `Umi-OCR 已就绪：${existingPort}` });
            return existingPort;
        }
        const exePath = await this.getEngineExePath(options);
        await fs.access(exePath).catch(() => {
            throw new Error(`找不到 OCR 引擎：${exePath}`);
        });
        progress?.({ stage: 'ocr_engine_starting', message: '正在启动 OCR 引擎' });
        this.process = spawn(exePath, ['--hide'], {
            cwd: path.dirname(exePath),
            detached: true,
            stdio: 'ignore',
            windowsHide: true
        });
        this.process.unref?.();
        this.startedByApp = true;
        const start = Date.now();
        while (Date.now() - start < UMI_READY_TIMEOUT_MS) {
            const port = await this.findRunningPort();
            if (port) {
                this.port = port;
                await this.postJson('/argv', ['--hide']).catch(() => { });
                progress?.({ stage: 'ocr_engine_ready', message: `Umi-OCR 已启动：${port}` });
                return port;
            }
            await sleep(900);
        }
        throw new Error('Umi-OCR 启动超时?');
    }
    async postJson(route, payload) {
        const response = await fetch(`${this.getBaseUrl()}${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const text = await response.text();
        const body = safeJson(text);
        if (!response.ok || !body) {
            throw new Error(`Umi-OCR HTTP ${response.status}: ${text}`);
        }
        return body;
    }
    async uploadDocument(pdfPath, options, controlOptions = {}) {
        const stats = await fs.stat(pdfPath);
        if (stats.size > UMI_UPLOAD_LIMIT) {
            throw new Error('该 PDF 超过 Umi-OCR HTTP 接口 95MB 安全上限，请先拆分文件或压缩后再导入?');
        }
        await waitForOcrTurn(controlOptions);
        const buffer = await fs.readFile(pdfPath);
        await waitForOcrTurn(controlOptions);
        const form = new FormData();
        form.append('file', new Blob([buffer], { type: 'application/pdf' }), path.basename(pdfPath));
        form.append('json', JSON.stringify(options));
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const cancelTimer = controller && typeof controlOptions.shouldCancel === 'function'
            ? setInterval(() => {
                if (controlOptions.shouldCancel())
                    controller.abort();
            }, 500)
            : null;
        cancelTimer?.unref?.();
        try {
            const response = await fetch(`${this.getBaseUrl()}/api/doc/upload`, {
                method: 'POST',
                body: form,
                signal: controller?.signal
            });
            const text = await response.text();
            const result = safeJson(text);
            if (!response.ok || !result) {
                throw new Error(`Umi-OCR 上传失败：HTTP ${response.status}`);
            }
            if (result.code !== 100) {
                throw new Error(`Umi-OCR 上传失败：${result.data || result.code}`);
            }
            return result.data;
        }
        catch (error) {
            if (controller?.signal?.aborted)
                throw new Error('OCR 已取消?');
            throw error;
        }
        finally {
            if (cancelTimer)
                clearInterval(cancelTimer);
        }
    }
    async pollDocumentJob(jobId, progress, options = {}) {
        const start = Date.now();
        let lastProcessed = -1;
        let lastTotal = -1;
        while (Date.now() - start < UMI_JOB_TIMEOUT_MS) {
            await waitForOcrTurn(options);
            const status = await this.postJson('/api/doc/result', {
                id: jobId,
                is_data: true,
                format: 'dict',
                is_unread: false
            });
            if (status.code !== 100) {
                throw new Error(`Umi-OCR 任务查询失败：${status.data || status.code}`);
            }
            const processed = Number(status.processed_count || 0);
            const total = Number(status.pages_count || 0);
            if (processed !== lastProcessed || total !== lastTotal) {
                progress?.({
                    stage: 'ocr_running',
                    processed,
                    total,
                    message: total ? `OCR ${processed}/${total} 页` : 'OCR 进行中'
                });
                lastProcessed = processed;
                lastTotal = total;
            }
            if (status.is_done) {
                if (status.state !== 'success') {
                    throw new Error(status.message || 'Umi-OCR 任务失败?');
                }
                return Array.isArray(status.data) ? status.data : [];
            }
            await sleep(900);
        }
        throw new Error('Umi-OCR 任务超时?');
    }
    async ocrSinglePdf(pdfPath, jobOptions, progress, options = {}) {
        await waitForOcrTurn(options);
        const jobId = await this.uploadDocument(pdfPath, jobOptions, options);
        progress?.({ stage: 'ocr_submitted', message: 'OCR 任务已提交' });
        try {
            const resultPages = await this.pollDocumentJob(jobId, progress, options);
            return pagesFromOcrResults(resultPages);
        }
        finally {
            await fetch(`${this.getBaseUrl()}/api/doc/clear/${encodeURIComponent(jobId)}`).catch(() => { });
        }
    }
    async ocrPdfInChunks(pdfPath, options, progress) {
        const { tempDir, chunks, totalPages } = await splitPdfIntoChunks(pdfPath, options, progress);
        const pages = Array.from({ length: totalPages }, () => ({ text: '', blocks: [] }));
        const chunkJobOptions = buildJobOptions({
            ...options,
            pageStart: 1,
            pageEnd: -1,
            pageList: []
        });
        progress?.({
            stage: 'ocr_split_done',
            processed: 0,
            total: totalPages,
            message: `PDF 已拆为 ${chunks.length} 段，开始 OCR`
        });
        try {
            let completedPages = 0;
            const errors = [];
            let nextChunkIndex = 0;
            const chunkConcurrency = Math.max(1, Math.min(2, positiveInteger(options.chunkConcurrency || process.env.SCRUTARIO_UMI_CHUNK_CONCURRENCY, 1)));
            const runChunk = async (index) => {
                if (typeof options.waitIfPaused === 'function') {
                    await options.waitIfPaused();
                }
                if (typeof options.shouldCancel === 'function' && options.shouldCancel()) {
                    throw new Error('OCR 已取消?');
                }
                const chunk = chunks[index];
                const pageNumbers = Array.from({ length: chunk.pageCount }, (_, offset) => chunk.startPage + offset);
                progress?.({
                    stage: 'ocr_chunk_start',
                    processed: completedPages,
                    total: totalPages,
                    chunkIndex: index + 1,
                    chunkTotal: chunks.length,
                    message: `OCR 分段 ${index + 1}/${chunks.length}`
                });
                let chunkPages;
                let chunkFailed = false;
                const chunkStart = Date.now();
                try {
                    chunkPages = await this.ocrSinglePdf(chunk.path, chunkJobOptions, (event) => {
                        if (event.stage === 'ocr_running') {
                            const processed = Math.min(totalPages, completedPages + Number(event.processed || 0));
                            progress?.({
                                ...event,
                                processed,
                                total: totalPages,
                                chunkIndex: index + 1,
                                chunkTotal: chunks.length,
                                message: `OCR 分段 ${index + 1}/${chunks.length}：${processed}/${totalPages} 页`
                            });
                            return;
                        }
                        progress?.({
                            ...event,
                            chunkIndex: index + 1,
                            chunkTotal: chunks.length
                        });
                    }, options);
                }
                catch (error) {
                    if ((typeof options.shouldCancel === 'function' && options.shouldCancel()) || /取消/.test(error.message || '')) {
                        throw error;
                    }
                    chunkFailed = true;
                    errors.push({
                        startPage: chunk.startPage,
                        pageCount: chunk.pageCount,
                        message: error.message
                    });
                    progress?.({
                        stage: 'ocr_chunk_failed',
                        processed: completedPages,
                        total: totalPages,
                        chunkIndex: index + 1,
                        chunkTotal: chunks.length,
                        message: `OCR 分段 ${index + 1}/${chunks.length} 失败，继续后续分段`
                    });
                    if (typeof options.onChunkError === 'function') {
                        await options.onChunkError({
                            startPage: chunk.startPage,
                            pageCount: chunk.pageCount,
                            pageNumbers,
                            error
                        });
                    }
                    chunkPages = Array.from({ length: chunk.pageCount }, () => ({ text: '', blocks: [] }));
                }
                for (let offset = 0; offset < chunk.pageCount; offset += 1) {
                    pages[chunk.startPage - 1 + offset] = chunkPages[offset] || { text: '', blocks: [] };
                }
                completedPages += chunk.pageCount;
                if (!chunkFailed && typeof options.onChunkDone === 'function') {
                    await options.onChunkDone({
                        startPage: chunk.startPage,
                        pageCount: chunk.pageCount,
                        pageNumbers,
                        pages: chunkPages,
                        durationMs: Date.now() - chunkStart
                    });
                }
                await idleBetweenChunks(options);
            };
            const workerCount = Math.min(chunkConcurrency, chunks.length);
            await Promise.all(Array.from({ length: workerCount }, async () => {
                while (nextChunkIndex < chunks.length) {
                    const index = nextChunkIndex;
                    nextChunkIndex += 1;
                    await runChunk(index);
                }
            }));
            pages.ocrErrors = errors;
            return pages.length ? pages : [{ text: '', blocks: [] }];
        }
        finally {
            await cleanupOcrTempDir(tempDir, options.tempRoot);
        }
    }
    async ocrPreparedPdf(pdfPath, options = {}, progress) {
        await this.ensureRunning(progress, options);
        const stats = await fs.stat(pdfPath);
        const chunkOptions = resolveChunkOptions(options);
        if (stats.size > UMI_UPLOAD_LIMIT || chunkOptions.forceChunk) {
            progress?.({
                stage: 'ocr_splitting',
                processed: 0,
                total: 0,
                message: stats.size > UMI_UPLOAD_LIMIT
                    ? 'PDF 较大，正在自动分块后识别'
                    : '正在按测试配置分块 OCR'
            });
            return this.ocrPdfInChunks(pdfPath, { ...options, ...chunkOptions }, progress);
        }
        return this.ocrSinglePdf(pdfPath, buildJobOptions(options), progress, options);
    }
    async ocrPdf(pdfPath, options = {}, progress) {
        const inferredWritingDirection = options.writingDirection || resolveWritingDirectionFromScanRules(options.scanRules || {});
        const baseOptions = inferredWritingDirection
            ? { ...options, writingDirection: inferredWritingDirection }
            : options;
        const prepared = await preparePdfForScanRules(pdfPath, baseOptions.scanRules || {}, {
            tempRoot: baseOptions.tempRoot || getDefaultTempRoot(),
            shouldCancel: baseOptions.shouldCancel,
            waitIfPaused: baseOptions.waitIfPaused,
            progress
        });
        try {
            let preparedOptions = baseOptions;
            if (prepared.pageMap) {
                const selectedTotal = prepared.pageMap.length;
                const mapPreparedCallbackPages = (startPage, pageCount, pages = []) => {
                    const pageNumbers = prepared.pageMap.slice(startPage - 1, startPage - 1 + pageCount);
                    const pageTransforms = Array.isArray(prepared.pageTransforms)
                        ? prepared.pageTransforms.slice(startPage - 1, startPage - 1 + pageCount)
                        : null;
                    const mappedPages = mapPreparedPagesToOriginal(pages, pageNumbers, prepared.totalPages || 0, pageTransforms);
                    return {
                        pageNumbers,
                        pages: pageNumbers.map((pageNumber) => mappedPages[pageNumber - 1] || { text: '', blocks: [] })
                    };
                };
                preparedOptions = {
                    ...baseOptions,
                    onChunkDone: typeof baseOptions.onChunkDone === 'function'
                        ? async (chunk) => {
                            const mapped = mapPreparedCallbackPages(chunk.startPage, chunk.pageCount, chunk.pages || []);
                            await baseOptions.onChunkDone({
                                ...chunk,
                                pageNumbers: mapped.pageNumbers,
                                pages: mapped.pages,
                                originalStartPage: mapped.pageNumbers[0] || chunk.startPage,
                                processedSelected: chunk.startPage + chunk.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onChunkDone,
                    onChunkError: typeof baseOptions.onChunkError === 'function'
                        ? async (chunk) => {
                            const pageNumbers = prepared.pageMap.slice(chunk.startPage - 1, chunk.startPage - 1 + chunk.pageCount);
                            await baseOptions.onChunkError({
                                ...chunk,
                                pageNumbers,
                                originalStartPage: pageNumbers[0] || chunk.startPage,
                                processedSelected: chunk.startPage + chunk.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onChunkError,
                    onPageDone: typeof baseOptions.onPageDone === 'function'
                        ? async (page) => {
                            const mapped = mapPreparedCallbackPages(page.startPage, page.pageCount, page.pages || []);
                            await baseOptions.onPageDone({
                                ...page,
                                pageNumbers: mapped.pageNumbers,
                                pages: mapped.pages,
                                originalStartPage: mapped.pageNumbers[0] || page.startPage,
                                processedSelected: page.startPage + page.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onPageDone
                };
            }
            const preparedProgress = prepared.pageMap
                ? (event) => progress?.(mapPreparedProgressEvent(event, prepared.pageMap, prepared.pageMap.length, prepared.totalPages || 0))
                : progress;
            const pages = await this.ocrPreparedPdf(prepared.pdfPath, preparedOptions, preparedProgress);
            return mapPreparedPagesToOriginal(pages, prepared.pageMap, prepared.totalPages, prepared.pageTransforms);
        }
        finally {
            await prepared.cleanup();
        }
    }
    async shutdown() {
        if (!this.startedByApp || !this.port)
            return;
        await this.postJson('/argv', ['--quit']).catch(() => { });
        await sleep(1200);
        if (this.process && !this.process.killed) {
            this.process.kill();
        }
    }
}
class PythonOcrService {
    constructor(packageManager) {
        this.packageManager = packageManager;
    }
    async getDescriptor(options = {}) {
        if (!this.packageManager)
            throw new Error('OCR 能力包管理器未初始化?');
        return this.packageManager.getEngineDescriptor(options.packageId || '');
    }
    async runPythonChunk(descriptor, pdfPath, pageNumbers, options = {}, progress) {
        const profile = options.profile || {};
        const effectiveEngine = profile.runnerMode && profile.runnerMode !== 'paddleocr'
            ? profile.runnerMode
            : descriptor.pythonEngine;
        const startedAt = Date.now();
        const pagesByNumber = new Map();
        const pageDurations = new Map();
        const emittedPages = new Set();
        const qualityPolicy = options.qualityPolicy || options.fallbackQuality || {};
        const fallbackQuality = options.fallbackQuality || qualityPolicy;
        const handlePageDone = async (event) => {
            const pageNumber = Number(event.page);
            if (!pageNumbers.includes(pageNumber))
                return;
            const blocks = normalizeOcrBlocks(event.blocks);
            const page = {
                text: String(event.text || textFromOcrBlocks(blocks)),
                blocks
            };
            pagesByNumber.set(pageNumber, page);
            pageDurations.set(pageNumber, Number(event.durationMs || 0));
            progress?.({
                stage: 'ocr_running',
                processed: pageNumber,
                total: Number(options.totalPages || 0),
                pageNumbers: [pageNumber],
                startPage: pageNumber,
                endPage: pageNumber,
                message: `${descriptor.packageName} 已识别第 ${pageNumber} 页`
            });
        };
        const emitFinalPage = async (pageNumber, page) => {
            if (emittedPages.has(pageNumber))
                return;
            emittedPages.add(pageNumber);
            if (typeof options.onPageDone === 'function') {
                await options.onPageDone({
                    startPage: pageNumber,
                    pageCount: 1,
                    pageNumbers: [pageNumber],
                    pages: [page],
                    durationMs: Number(pageDurations.get(pageNumber) || 0)
                });
            }
        };
        const result = await runProcessCapture(descriptor.pythonPath, [
            descriptor.runnerPath,
            '--engine',
            effectiveEngine,
            '--package-dir',
            descriptor.packageDir,
            '--pdf',
            pdfPath,
            '--pages',
            pageNumbers.join(','),
            '--dpi',
            String(Math.max(120, Math.min(360, Number(options.dpi || profile.dpi || 220)))),
            '--direction',
            options.writingDirection || profile.writingDirection || 'horizontal-ltr',
            '--profile-json',
            JSON.stringify(profile)
        ], {
            cwd: descriptor.packageDir,
            env: descriptor.env || process.env,
            timeoutMs: effectiveEngine === 'paddle-vl'
                ? 60 * 60 * 1000
                : 30 * 60 * 1000,
            shouldCancel: options.shouldCancel,
            onStdoutLine: async (line) => {
                const event = safeJson(line);
                if (event?.event === 'page_done') {
                    await handlePageDone(event);
                }
            }
        });
        const payload = JSON.parse(result.stdout.trim().split(/\r?\n/).pop() || '{}');
        if (!payload.ok) {
            throw new Error(payload.error || 'Python OCR 未返回有效结果?');
        }
        for (const page of Array.isArray(payload.pages) ? payload.pages : []) {
            const pageNumber = Number(page.page);
            const blocks = normalizeOcrBlocks(page.blocks);
            const blockText = textFromOcrBlocks(blocks);
            const explicitText = String(page.text || '').trim();
            const finalPage = {
                text: explicitText || blockText,
                blocks
            };
            const existingPage = pagesByNumber.get(pageNumber);
            const finalHasContent = Boolean(finalPage.text.trim()) || blocks.length > 0;
            const existingHasContent = Boolean(String(existingPage?.text || '').trim()) || (Array.isArray(existingPage?.blocks) && existingPage.blocks.length > 0);
            if (!finalHasContent && existingHasContent) {
                continue;
            }
            pagesByNumber.set(pageNumber, finalPage);
        }
        const fallbackPackageId = String(options.fallbackPackageId || '').trim();
        const fallbackPageNumbers = fallbackPackageId && fallbackPackageId !== descriptor.packageId
            ? pageNumbers.filter((pageNumber) => isLowQualityOcrPage(pagesByNumber.get(pageNumber), qualityPolicy))
            : [];
        if (fallbackPageNumbers.length) {
            const fallbackDescriptor = await this.packageManager.getEngineDescriptor(fallbackPackageId);
            const fallbackProfile = options.fallbackProfile || {};
            const fallbackEngine = fallbackProfile.runnerMode && fallbackProfile.runnerMode !== 'paddleocr'
                ? fallbackProfile.runnerMode
                : fallbackDescriptor.pythonEngine;
            const accepted = new Set();
            progress?.({
                stage: 'ocr_quality_retry',
                processed: pageNumbers[0],
                total: Number(options.totalPages || 0),
                pageNumbers: fallbackPageNumbers,
                startPage: fallbackPageNumbers[0],
                endPage: fallbackPageNumbers[fallbackPageNumbers.length - 1],
                message: `${descriptor.packageName} result is low quality; retrying ${fallbackPageNumbers.length} page(s) with ${fallbackDescriptor.packageName}`
            });
            const acceptFallbackPage = async (event, durationMs = 0) => {
                const pageNumber = Number(event.page);
                if (!fallbackPageNumbers.includes(pageNumber))
                    return;
                const blocks = normalizeOcrBlocks(event.blocks);
                const fallbackPage = {
                    text: String(event.text || textFromOcrBlocks(blocks)),
                    blocks
                };
                pageDurations.set(pageNumber, durationMs || Number(event.durationMs || 0));
                if (isLowQualityOcrPage(fallbackPage, fallbackQuality))
                    return;
                pagesByNumber.set(pageNumber, fallbackPage);
                accepted.add(pageNumber);
                progress?.({
                    stage: 'ocr_quality_retry_done',
                    processed: pageNumber,
                    total: Number(options.totalPages || 0),
                    pageNumbers: [pageNumber],
                    startPage: pageNumber,
                    endPage: pageNumber,
                    message: `${fallbackDescriptor.packageName} fixed page ${pageNumber}`
                });
            };
            const fallbackResult = await runProcessCapture(fallbackDescriptor.pythonPath, [
                fallbackDescriptor.runnerPath,
                '--engine',
                fallbackEngine,
                '--package-dir',
                fallbackDescriptor.packageDir,
                '--pdf',
                pdfPath,
                '--pages',
                fallbackPageNumbers.join(','),
                '--dpi',
                String(Math.max(120, Math.min(360, Number(options.fallbackDpi || fallbackProfile.dpi || options.dpi || profile.dpi || 260)))),
                '--direction',
                options.fallbackWritingDirection || fallbackProfile.writingDirection || options.writingDirection || profile.writingDirection || 'horizontal-ltr',
                '--profile-json',
                JSON.stringify(fallbackProfile)
            ], {
                cwd: fallbackDescriptor.packageDir,
                env: fallbackDescriptor.env || process.env,
                timeoutMs: fallbackEngine === 'paddle-vl'
                    ? 60 * 60 * 1000
                    : 30 * 60 * 1000,
                shouldCancel: options.shouldCancel,
                onStdoutLine: async (line) => {
                    const event = safeJson(line);
                    if (event?.event === 'page_done') {
                        await acceptFallbackPage(event, Number(event.durationMs || 0));
                    }
                }
            });
            const fallbackPayload = JSON.parse(fallbackResult.stdout.trim().split(/\r?\n/).pop() || '{}');
            if (!fallbackPayload.ok) {
                throw new Error(fallbackPayload.error || 'Python OCR quality retry failed');
            }
            for (const page of Array.isArray(fallbackPayload.pages) ? fallbackPayload.pages : []) {
                const pageNumber = Number(page.page);
                if (accepted.has(pageNumber))
                    continue;
                await acceptFallbackPage(page, 0);
            }
        }
        for (const pageNumber of pageNumbers) {
            const page = pagesByNumber.get(pageNumber) || { text: '', blocks: [] };
            const finalPage = Object.keys(qualityPolicy || {}).length
                ? markOcrPageQuality(page, qualityPolicy)
                : page;
            pagesByNumber.set(pageNumber, finalPage);
            await emitFinalPage(pageNumber, finalPage);
        }
        progress?.({
            stage: 'ocr_running',
            processed: pageNumbers[pageNumbers.length - 1],
            total: Number(options.totalPages || 0),
            message: `${descriptor.packageName} 已识别 ${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]} 页`
        });
        return {
            durationMs: Date.now() - startedAt,
            pages: pageNumbers.map((pageNumber) => pagesByNumber.get(pageNumber) || { text: '', blocks: [] })
        };
    }
    async ocrPreparedPdf(pdfPath, options = {}, progress) {
        const descriptor = await this.getDescriptor(options);
        if (descriptor.type !== 'python') {
            throw new Error('所选 OCR 能力不是 Python 本地识别引擎?');
        }
        await waitForOcrTurn(options);
        const totalPages = await getPdfPageCount(pdfPath, {
            shouldCancel: options.shouldCancel
        });
        await waitForOcrTurn(options);
        const chunkSize = Math.max(1, Math.min(24, positiveInteger(options.chunkMaxPages, 2)));
        const pages = Array.from({ length: totalPages }, () => ({ text: '', blocks: [] }));
        const errors = [];
        progress?.({
            stage: 'ocr_split_done',
            processed: 0,
            total: totalPages,
            message: `${descriptor.packageName} 按 ${chunkSize} 页一组开始识别`
        });
        const chunkTotal = Math.ceil(totalPages / chunkSize);
        const chunks = [];
        for (let startPage = 1; startPage <= totalPages; startPage += chunkSize) {
            const endPage = Math.min(totalPages, startPage + chunkSize - 1);
            const pageNumbers = [];
            for (let pageNumber = startPage; pageNumber <= endPage; pageNumber += 1)
                pageNumbers.push(pageNumber);
            chunks.push({
                startPage,
                pageNumbers,
                chunkIndex: chunks.length + 1,
                chunkTotal
            });
        }
        const chunkConcurrency = Math.max(1, Math.min(2, positiveInteger(options.chunkConcurrency || descriptor.profile?.chunkConcurrency || process.env.SCRUTARIO_OCR_CHUNK_CONCURRENCY, 1)));
        let nextChunkIndex = 0;
        let completedPages = 0;
        let consecutiveLowQualityPages = 0;
        let lowQualityPageCount = 0;
        const qualityPolicy = options.qualityPolicy || {};
        const hasQualityPolicy = Object.keys(qualityPolicy || {}).length > 0;
        const maxConsecutiveLowQualityPages = Math.max(0, positiveInteger(qualityPolicy.maxConsecutiveLowQualityPages || process.env.SCRUTARIO_OCR_MAX_CONSECUTIVE_LOW_QUALITY_PAGES, 0));
        const runChunk = async (chunkInfo) => {
            await waitForOcrTurn(options);
            const { startPage, pageNumbers, chunkIndex } = chunkInfo;
            progress?.({
                stage: 'ocr_chunk_start',
                processed: completedPages,
                total: totalPages,
                chunkIndex,
                chunkTotal,
                message: `${descriptor.packageName} 分段 ${chunkIndex}/${chunkTotal}`
            });
            let chunkPages = [];
            let chunkFailed = false;
            let durationMs = 0;
            try {
                const chunk = await this.runPythonChunk(descriptor, pdfPath, pageNumbers, {
                    ...options,
                    totalPages
                }, (event) => {
                    progress?.({
                        ...event,
                        chunkIndex,
                        chunkTotal
                    });
                });
                chunkPages = chunk.pages;
                durationMs = chunk.durationMs;
            }
            catch (error) {
                if ((typeof options.shouldCancel === 'function' && options.shouldCancel()) || /取消/.test(error.message || '')) {
                    throw error;
                }
                chunkFailed = true;
                errors.push({
                    startPage,
                    pageCount: pageNumbers.length,
                    message: error.message
                });
                progress?.({
                    stage: 'ocr_chunk_failed',
                    processed: startPage - 1,
                    total: totalPages,
                    chunkIndex,
                    chunkTotal,
                    message: `${descriptor.packageName} 分段 ${chunkIndex}/${chunkTotal} 失败，继续后续分段`
                });
                if (typeof options.onChunkError === 'function') {
                    await options.onChunkError({
                        startPage,
                        pageCount: pageNumbers.length,
                        pageNumbers,
                        error
                    });
                }
                chunkPages = Array.from({ length: pageNumbers.length }, () => ({ text: '', blocks: [] }));
            }
            for (let offset = 0; offset < pageNumbers.length; offset += 1) {
                pages[startPage - 1 + offset] = chunkPages[offset] || { text: '', blocks: [] };
            }
            if (!chunkFailed && typeof options.onChunkDone === 'function') {
                await options.onChunkDone({
                    startPage,
                    pageCount: pageNumbers.length,
                    pageNumbers,
                    pages: chunkPages,
                    durationMs
                });
            }
            completedPages += pageNumbers.length;
            if (hasQualityPolicy) {
                for (const page of chunkPages) {
                    const lowQuality = isLowQualityOcrPage(page, qualityPolicy)
                        || page?.status === 'empty'
                        || page?.status === 'low_quality';
                    if (lowQuality) {
                        consecutiveLowQualityPages += 1;
                        lowQualityPageCount += 1;
                    }
                    else {
                        consecutiveLowQualityPages = 0;
                    }
                }
            }
            progress?.({
                stage: 'ocr_running',
                processed: completedPages,
                total: totalPages,
                chunkIndex,
                chunkTotal,
                message: `${descriptor.packageName} 已完成 ${completedPages}/${totalPages} 页`
            });
            if (hasQualityPolicy
                && maxConsecutiveLowQualityPages > 0
                && consecutiveLowQualityPages >= maxConsecutiveLowQualityPages
                && completedPages < totalPages) {
                const reason = qualityPolicy.abortMessage
                    || `${descriptor.packageName} 连续 ${consecutiveLowQualityPages} 页没有得到可用中文结果，已停止当前 OCR`;
                const error = new Error(`${reason}。建议切换更适合中文古籍的 OCR 能力，或重新设置扫描规则后重试`);
                error.lowQualityPageCount = lowQualityPageCount;
                throw error;
            }
            await idleBetweenChunks(options);
        };
        const workerCount = Math.min(chunkConcurrency, chunks.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (nextChunkIndex < chunks.length) {
                const chunkInfo = chunks[nextChunkIndex];
                nextChunkIndex += 1;
                await runChunk(chunkInfo);
            }
        }));
        pages.ocrErrors = errors;
        return pages.length ? pages : [{ text: '', blocks: [] }];
    }
    async ocrPdf(pdfPath, options = {}, progress) {
        const inferredWritingDirection = options.writingDirection || resolveWritingDirectionFromScanRules(options.scanRules || {});
        const baseOptions = inferredWritingDirection
            ? { ...options, writingDirection: inferredWritingDirection }
            : options;
        const prepared = await preparePdfForScanRules(pdfPath, baseOptions.scanRules || {}, {
            tempRoot: baseOptions.tempRoot || getDefaultTempRoot(),
            shouldCancel: baseOptions.shouldCancel,
            waitIfPaused: baseOptions.waitIfPaused,
            progress
        });
        try {
            let preparedOptions = baseOptions;
            if (prepared.pageMap) {
                const selectedTotal = prepared.pageMap.length;
                const mapPreparedCallbackPages = (startPage, pageCount, pages = []) => {
                    const pageNumbers = prepared.pageMap.slice(startPage - 1, startPage - 1 + pageCount);
                    const pageTransforms = Array.isArray(prepared.pageTransforms)
                        ? prepared.pageTransforms.slice(startPage - 1, startPage - 1 + pageCount)
                        : null;
                    const mappedPages = mapPreparedPagesToOriginal(pages, pageNumbers, prepared.totalPages || 0, pageTransforms);
                    return {
                        pageNumbers,
                        pages: pageNumbers.map((pageNumber) => mappedPages[pageNumber - 1] || { text: '', blocks: [] })
                    };
                };
                preparedOptions = {
                    ...baseOptions,
                    onChunkDone: typeof baseOptions.onChunkDone === 'function'
                        ? async (chunk) => {
                            const mapped = mapPreparedCallbackPages(chunk.startPage, chunk.pageCount, chunk.pages || []);
                            await baseOptions.onChunkDone({
                                ...chunk,
                                pageNumbers: mapped.pageNumbers,
                                pages: mapped.pages,
                                originalStartPage: mapped.pageNumbers[0] || chunk.startPage,
                                processedSelected: chunk.startPage + chunk.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onChunkDone,
                    onChunkError: typeof baseOptions.onChunkError === 'function'
                        ? async (chunk) => {
                            const pageNumbers = prepared.pageMap.slice(chunk.startPage - 1, chunk.startPage - 1 + chunk.pageCount);
                            await baseOptions.onChunkError({
                                ...chunk,
                                pageNumbers,
                                originalStartPage: pageNumbers[0] || chunk.startPage,
                                processedSelected: chunk.startPage + chunk.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onChunkError,
                    onPageDone: typeof baseOptions.onPageDone === 'function'
                        ? async (page) => {
                            const mapped = mapPreparedCallbackPages(page.startPage, page.pageCount, page.pages || []);
                            await baseOptions.onPageDone({
                                ...page,
                                pageNumbers: mapped.pageNumbers,
                                pages: mapped.pages,
                                originalStartPage: mapped.pageNumbers[0] || page.startPage,
                                processedSelected: page.startPage + page.pageCount - 1,
                                selectedTotal
                            });
                        }
                        : baseOptions.onPageDone
                };
            }
            const preparedProgress = prepared.pageMap
                ? (event) => progress?.(mapPreparedProgressEvent(event, prepared.pageMap, prepared.pageMap.length, prepared.totalPages || 0))
                : progress;
            const pages = await this.ocrPreparedPdf(prepared.pdfPath, preparedOptions, preparedProgress);
            return mapPreparedPagesToOriginal(pages, prepared.pageMap, prepared.totalPages, prepared.pageTransforms);
        }
        finally {
            await prepared.cleanup();
        }
    }
    async shutdown() { }
}
class OcrRouterService {
    constructor(packageManager) {
        this.packageManager = packageManager;
        this.umi = new UmiOcrService(packageManager);
        this.python = new PythonOcrService(packageManager);
    }
    async ocrPdf(pdfPath, options = {}, progress) {
        if (process.env.SCRUTARIO_OCR_ENGINE_PATH && !options.packageId) {
            return this.umi.ocrPdf(pdfPath, options, progress);
        }
        const descriptor = await this.packageManager.getEngineDescriptor(options.packageId || '');
        if (descriptor.type === 'umi') {
            return this.umi.ocrPdf(pdfPath, options, progress);
        }
        if (descriptor.type === 'python') {
            return this.python.ocrPdf(pdfPath, options, progress);
        }
        throw new Error('未知 OCR 识别能力类型?');
    }
    async shutdown() {
        await this.umi.shutdown();
    }
}
module.exports = {
    OcrRouterService,
    PythonOcrService,
    UmiOcrService,
    cleanupOcrTempDir,
    normalizeOcrBlocks,
    resolveChunkOptions,
    splitPdfIntoChunks,
    textFromOcrBlocks
};
