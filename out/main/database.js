"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const initSqlJs = require('sql.js');
const { cleanDisplayText } = require('./text-clean');
const { fileIdentity } = require('./file-identity');
const { buildSearchPlan, candidateTermGroupsForPlan, candidateTermsForPlan, makeSnippet, normalizeExactText, normalizeText, scoreSearchResult, textMatchesQuery, uniqueTermsForText } = require('./text-index');
let sqlJsPromise;
const SEARCH_INDEX_VERSION = '2';
const SEARCH_CANDIDATE_LIMIT = 30000;
const SQL_PARAM_BATCH_SIZE = 800;
const STARTUP_REINDEX_PAGE_LIMIT = positiveInteger(process.env.SCRUTARIO_STARTUP_REINDEX_PAGE_LIMIT, 2000);
const BACKGROUND_REINDEX_BATCH_SIZE = positiveInteger(process.env.SCRUTARIO_REINDEX_BATCH_SIZE, 500);
const CROSS_PAGE_SCAN_LIMIT = positiveInteger(process.env.SCRUTARIO_CROSS_PAGE_SCAN_LIMIT, 8000);
const CROSS_PAGE_CANDIDATE_LIMIT = positiveInteger(process.env.SCRUTARIO_CROSS_PAGE_CANDIDATE_LIMIT, 5000);
function positiveInteger(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0)
        return fallback;
    return Math.floor(number);
}
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function loadSqlJs() {
    if (!sqlJsPromise) {
        sqlJsPromise = initSqlJs({
            locateFile: (file) => require.resolve(`sql.js/dist/${file}`)
        });
    }
    return sqlJsPromise;
}
function normalizePageInput(page) {
    if (page && typeof page === 'object' && !Array.isArray(page)) {
        const blocks = Array.isArray(page.blocks) ? page.blocks : [];
        return {
            text: String(page.text || page.ocr_text || ''),
            blocks,
            status: String(page.status || page.ocr_status || ''),
            error: String(page.error || page.ocr_error || '')
        };
    }
    return {
        text: String(page || ''),
        blocks: [],
        status: '',
        error: ''
    };
}
function findCrossBoundaryHit(tailText, headText, query, options = {}) {
    const normalize = options.exact ? normalizeExactText : normalizeText;
    const tail = normalize(tailText);
    const head = normalize(headText);
    const needle = normalize(query);
    if (!tail || !head || !needle)
        return null;
    const combined = `${tail}${head}`;
    let index = combined.indexOf(needle);
    while (index >= 0) {
        const end = index + needle.length;
        if (index < tail.length && end > tail.length) {
            return { start: index, end, boundary: tail.length };
        }
        index = combined.indexOf(needle, index + 1);
    }
    return null;
}
function parseOcrBlocks(value) {
    if (Array.isArray(value))
        return value;
    if (!value)
        return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
function roundNumber(value, digits = 2) {
    const number = Number(value);
    if (!Number.isFinite(number))
        return 0;
    const factor = 10 ** digits;
    return Math.round(number * factor) / factor;
}
function compactBounds(bounds) {
    if (!bounds || typeof bounds !== 'object')
        return null;
    const width = roundNumber(bounds.width);
    const height = roundNumber(bounds.height);
    if (width <= 0 || height <= 0)
        return null;
    return {
        x: roundNumber(bounds.x),
        y: roundNumber(bounds.y),
        width,
        height
    };
}
function compactDimension(value) {
    const number = roundNumber(value);
    return number > 0 ? number : 0;
}
function compactOcrBlocks(blocks = []) {
    if (!Array.isArray(blocks))
        return [];
    const compacted = blocks
        .map((block, index) => {
        if (!block || typeof block.text !== 'string')
            return null;
        const text = cleanDisplayText(block.text || '').trim();
        if (!text)
            return null;
        return {
            index: Number.isInteger(Number(block.index)) ? Number(block.index) : index,
            text,
            end: block.end === '' ? '' : '\n',
            score: Number.isFinite(Number(block.score)) ? roundNumber(block.score, 4) : null,
            bounds: compactBounds(block.bounds),
            pageWidth: compactDimension(block.pageWidth || block.page_width),
            pageHeight: compactDimension(block.pageHeight || block.page_height),
            textStart: Number.isFinite(Number(block.textStart)) ? Math.max(0, Math.floor(Number(block.textStart))) : null,
            textEnd: Number.isFinite(Number(block.textEnd)) ? Math.max(0, Math.floor(Number(block.textEnd))) : null,
            sourceRegionId: String(block.sourceRegionId || '')
        };
    })
        .map((block) => {
        if (!block.pageWidth)
            delete block.pageWidth;
        if (!block.pageHeight)
            delete block.pageHeight;
        if (block.textStart === null)
            delete block.textStart;
        if (block.textEnd === null)
            delete block.textEnd;
        if (!block.sourceRegionId)
            delete block.sourceRegionId;
        return block;
    })
        .filter(Boolean);
    let textOffset = 0;
    for (const block of compacted) {
        if (!Number.isFinite(Number(block.textStart)) || !Number.isFinite(Number(block.textEnd)) || block.textEnd < block.textStart) {
            block.textStart = textOffset;
            block.textEnd = textOffset + block.text.length;
        }
        textOffset = block.textEnd + (block.end === '' ? 0 : 1);
    }
    return compacted;
}
async function pathExists(filePath) {
    return fs.access(filePath).then(() => true, () => false);
}
function sourceAll(sourceDb, sql, params = []) {
    const statement = sourceDb.prepare(sql);
    try {
        statement.bind(params);
        const rows = [];
        while (statement.step()) {
            rows.push(statement.getAsObject());
        }
        return rows;
    }
    finally {
        statement.free();
    }
}
function normalizeImportedStatus(status) {
    if (status === 'ocr_running' || status === 'ocr_queued')
        return 'ocr_partial';
    if (status === 'importing')
        return 'needs_ocr';
    return String(status || 'ready');
}
async function resolveSnapshotPdfPath(snapshotRoot, documentItem) {
    const directPath = path.join(snapshotRoot, 'doc', `${documentItem.id}.pdf`);
    if (await pathExists(directPath))
        return directPath;
    const storedName = path.basename(String(documentItem.stored_pdf_path || ''));
    if (storedName) {
        const byStoredName = path.join(snapshotRoot, 'doc', storedName);
        if (await pathExists(byStoredName))
            return byStoredName;
    }
    return '';
}
function normalizeMetadata(metadata = {}) {
    return {
        title: String(metadata.title || '').trim(),
        author: String(metadata.author || '').trim(),
        dynasty: String(metadata.dynasty || '').trim(),
        version: String(metadata.version || '').trim(),
        tags: String(metadata.tags || '').trim(),
        remarks: String(metadata.remarks || '').trim()
    };
}
function isInsideDirectory(parent, child) {
    const relative = path.relative(path.resolve(parent), path.resolve(child));
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}
function normalizeSourceIdentity(filePath) {
    if (!filePath)
        return '';
    const resolved = path.resolve(String(filePath));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function normalizeDocumentIdFilter(documentIds = []) {
    return [...new Set((Array.isArray(documentIds) ? documentIds : [])
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0))]
        .slice(0, 1000);
}
class LibraryDatabase {
    constructor(rootDir) {
        this.rootDir = rootDir;
        this.dbPath = path.join(rootDir, 'library.sqlite');
        this.pdfDir = path.join(rootDir, 'pdf');
        this.db = null;
        this.persistPromise = null;
        this.persistAgain = false;
        this.searchIndexRebuildPending = false;
        this.initNeedsPersist = false;
    }
    async init() {
        await fs.mkdir(this.rootDir, { recursive: true });
        await fs.mkdir(this.pdfDir, { recursive: true });
        const SQL = await loadSqlJs();
        const existing = await fs.readFile(this.dbPath).catch(() => null);
        this.db = existing ? new SQL.Database(existing) : new SQL.Database();
        this.initNeedsPersist = !existing;
        this.db.run(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        author TEXT DEFAULT '',
        dynasty TEXT DEFAULT '',
        version TEXT DEFAULT '',
        tags TEXT DEFAULT '',
        remarks TEXT DEFAULT '',
        source_path TEXT DEFAULT '',
        stored_pdf_path TEXT DEFAULT '',
        import_mode TEXT DEFAULT '',
        file_size INTEGER DEFAULT 0,
        quick_hash TEXT DEFAULT '',
        file_hash TEXT DEFAULT '',
        hash_algorithm TEXT DEFAULT '',
        status TEXT DEFAULT 'ready',
        page_count INTEGER DEFAULT 0,
        scan_rules_json TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        ocr_text TEXT DEFAULT '',
        corrected_text TEXT DEFAULT '',
        ocr_blocks_json TEXT DEFAULT '[]',
        normalized_text TEXT DEFAULT '',
        ocr_status TEXT DEFAULT '',
        ocr_error TEXT DEFAULT '',
        ocr_duration_ms INTEGER DEFAULT 0,
        ocr_confidence REAL DEFAULT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(document_id, page_number),
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS page_terms (
        term TEXT NOT NULL,
        page_id INTEGER NOT NULL,
        document_id INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        PRIMARY KEY(term, page_id)
      );
      CREATE TABLE IF NOT EXISTS bookmarks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        name TEXT DEFAULT '',
        color TEXT DEFAULT '#2563eb',
        notes TEXT DEFAULT '',
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(document_id) REFERENCES documents(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS app_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_page_terms_term ON page_terms(term);
      CREATE INDEX IF NOT EXISTS idx_page_terms_term_page ON page_terms(term, page_id);
      CREATE INDEX IF NOT EXISTS idx_page_terms_doc ON page_terms(document_id);
      CREATE INDEX IF NOT EXISTS idx_pages_doc_page ON pages(document_id, page_number);
      CREATE INDEX IF NOT EXISTS idx_bookmarks_doc_page ON bookmarks(document_id, page_number);
      CREATE INDEX IF NOT EXISTS idx_bookmarks_updated ON bookmarks(updated_at);
    `);
        this.ensureColumn('pages', 'ocr_blocks_json', "TEXT DEFAULT '[]'");
        this.ensureColumn('pages', 'normalized_text', "TEXT DEFAULT ''");
        this.ensureColumn('pages', 'ocr_status', "TEXT DEFAULT ''");
        this.ensureColumn('pages', 'ocr_error', "TEXT DEFAULT ''");
        this.ensureColumn('pages', 'ocr_duration_ms', "INTEGER DEFAULT 0");
        this.ensureColumn('pages', 'ocr_confidence', "REAL DEFAULT NULL");
        this.ensureColumn('documents', 'scan_rules_json', "TEXT DEFAULT ''");
        this.ensureColumn('documents', 'import_mode', "TEXT DEFAULT ''");
        this.ensureColumn('documents', 'remarks', "TEXT DEFAULT ''");
        this.ensureColumn('documents', 'file_size', "INTEGER DEFAULT 0");
        this.ensureColumn('documents', 'quick_hash', "TEXT DEFAULT ''");
        this.ensureColumn('documents', 'file_hash', "TEXT DEFAULT ''");
        this.ensureColumn('documents', 'hash_algorithm', "TEXT DEFAULT ''");
        this.ensureColumn('bookmarks', 'notes', "TEXT DEFAULT ''");
        this.ensureColumn('bookmarks', 'color', "TEXT DEFAULT '#2563eb'");
        this.ensureIndex('idx_documents_file_hash', 'CREATE INDEX idx_documents_file_hash ON documents(file_hash);');
        this.ensureIndex('idx_documents_quick_hash', 'CREATE INDEX idx_documents_quick_hash ON documents(file_size, quick_hash);');
        this.ensureIndex('idx_bookmarks_doc_page', 'CREATE INDEX idx_bookmarks_doc_page ON bookmarks(document_id, page_number);');
        this.ensureIndex('idx_bookmarks_updated', 'CREATE INDEX idx_bookmarks_updated ON bookmarks(updated_at);');
        this.searchIndexRebuildPending = this.ensureSearchIndexVersion();
        if (this.initNeedsPersist)
            await this.persist();
        this.initNeedsPersist = false;
    }
    ensureColumn(tableName, columnName, definition) {
        const columns = this.all(`PRAGMA table_info(${tableName});`);
        if (columns.some((column) => column.name === columnName))
            return;
        this.run(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition};`);
        this.initNeedsPersist = true;
    }
    ensureIndex(indexName, sql) {
        const existing = this.get(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'index' AND name = ?
      LIMIT 1;
    `, [indexName]);
        if (existing)
            return;
        this.run(sql);
        this.initNeedsPersist = true;
    }
    ensureSearchIndexVersion() {
        const current = this.get('SELECT value FROM app_meta WHERE key = ? LIMIT 1;', ['search_index_version']);
        if (current?.value === SEARCH_INDEX_VERSION)
            return false;
        const pageCount = Number(this.get('SELECT COUNT(*) AS count FROM pages;')?.count || 0);
        const termCount = Number(this.get('SELECT COUNT(*) AS count FROM page_terms;')?.count || 0);
        if (pageCount > STARTUP_REINDEX_PAGE_LIMIT) {
            if (termCount > 0) {
                this.setMetaSync('search_index_version', SEARCH_INDEX_VERSION);
                this.setMetaSync('search_index_large_db_skipped_rebuild', new Date().toISOString());
                return false;
            }
            this.setMetaSync('search_index_rebuild_pending', '1');
            return true;
        }
        this.rebuildSearchIndexSync();
        this.setMetaSync('search_index_version', SEARCH_INDEX_VERSION);
        this.setMetaSync('search_index_rebuild_pending', '0');
        return false;
    }
    setMetaSync(key, value) {
        this.run(`
      INSERT INTO app_meta (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value;
    `, [key, String(value)]);
        this.initNeedsPersist = true;
    }
    rebuildSearchIndexSync() {
        const pages = this.all(`
      SELECT id, document_id, page_number, ocr_text, corrected_text
      FROM pages
      ORDER BY document_id, page_number;
    `);
        this.transaction(() => {
            this.run('DELETE FROM page_terms;');
            const insert = this.db.prepare(`
        INSERT OR IGNORE INTO page_terms (term, page_id, document_id, page_number)
        VALUES (?, ?, ?, ?);
      `);
            try {
                for (const page of pages) {
                    const searchableText = page.corrected_text || page.ocr_text || '';
                    this.run('UPDATE pages SET normalized_text = ? WHERE id = ?;', [normalizeText(searchableText), page.id]);
                    for (const term of uniqueTermsForText(searchableText)) {
                        insert.run([term, page.id, page.document_id, page.page_number]);
                    }
                }
            }
            finally {
                insert.free();
            }
        });
        this.initNeedsPersist = true;
    }
    async rebuildSearchIndexBatched(options = {}) {
        const batchSize = Math.max(50, Math.min(2000, Number(options.batchSize || BACKGROUND_REINDEX_BATCH_SIZE)));
        const shouldCancel = typeof options.shouldCancel === 'function' ? options.shouldCancel : () => false;
        const progress = typeof options.progress === 'function' ? options.progress : () => { };
        const total = Number(this.get('SELECT COUNT(*) AS count FROM pages;')?.count || 0);
        let processed = 0;
        let lastId = 0;
        this.run('DELETE FROM page_terms;');
        await sleep(0);
        while (processed < total) {
            if (shouldCancel())
                throw new Error('搜索索引重建已取消?');
            const rows = this.all(`
        SELECT id, document_id, page_number, ocr_text, corrected_text
        FROM pages
        WHERE id > ?
        ORDER BY id ASC
        LIMIT ?;
      `, [lastId, batchSize]);
            if (!rows.length)
                break;
            this.transaction(() => {
                const insert = this.prepareTermInsertStatement();
                try {
                    for (const page of rows) {
                        const searchableText = page.corrected_text || page.ocr_text || '';
                        this.run('UPDATE pages SET normalized_text = ? WHERE id = ?;', [normalizeText(searchableText), page.id]);
                        for (const term of uniqueTermsForText(searchableText)) {
                            insert.run([term, page.id, page.document_id, page.page_number]);
                        }
                        lastId = Math.max(lastId, Number(page.id || 0));
                        processed += 1;
                    }
                }
                finally {
                    insert.free();
                }
            });
            progress({ processed, total });
            await sleep(0);
        }
        this.setMetaSync('search_index_version', SEARCH_INDEX_VERSION);
        this.setMetaSync('search_index_rebuild_pending', '0');
        this.searchIndexRebuildPending = false;
        await this.persist();
        return { processed, total };
    }
    async setDocumentStatus(documentId, status) {
        this.run(`
      UPDATE documents
      SET status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [status, documentId]);
        await this.persist();
    }
    async recoverInterruptedOcrTasks() {
        const interrupted = this.all(`
      SELECT id
      FROM documents
      WHERE status IN ('ocr_running', 'ocr_queued');
    `);
        if (!interrupted.length)
            return { recovered: 0 };
        this.transaction(() => {
            for (const documentItem of interrupted) {
                this.run(`
          UPDATE documents
          SET status = 'ocr_cancelled',
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?;
        `, [documentItem.id]);
            }
        });
        await this.persist();
        return { recovered: interrupted.length };
    }
    async persist() {
        this.persistAgain = true;
        if (this.persistPromise)
            return this.persistPromise;
        this.persistPromise = (async () => {
            while (this.persistAgain) {
                this.persistAgain = false;
                const data = this.db.export();
                const tempPath = `${this.dbPath}.tmp-${process.pid}-${Date.now()}`;
                await fs.writeFile(tempPath, Buffer.from(data));
                await fs.rename(tempPath, this.dbPath);
                await sleep(0);
            }
        })().finally(() => {
            this.persistPromise = null;
        });
        return this.persistPromise;
    }
    all(sql, params = []) {
        const statement = this.db.prepare(sql);
        try {
            statement.bind(params);
            const rows = [];
            while (statement.step()) {
                rows.push(statement.getAsObject());
            }
            return rows;
        }
        finally {
            statement.free();
        }
    }
    get(sql, params = []) {
        return this.all(sql, params)[0] || null;
    }
    run(sql, params = []) {
        this.db.run(sql, params);
    }
    transaction(callback) {
        this.db.run('BEGIN;');
        try {
            callback();
            this.db.run('COMMIT;');
        }
        catch (error) {
            this.db.run('ROLLBACK;');
            throw error;
        }
    }
    async listDocuments() {
        return this.all(`
      SELECT id, title, author, dynasty, version, tags, remarks, source_path, stored_pdf_path, import_mode,
             file_size, quick_hash, file_hash, hash_algorithm, scan_rules_json,
             status, page_count, created_at, updated_at
      FROM documents
      ORDER BY updated_at DESC, id DESC;
    `);
    }
    async getDocument(id) {
        const row = this.get(`
      SELECT id, title, author, dynasty, version, tags, remarks, source_path, stored_pdf_path, import_mode,
             file_size, quick_hash, file_hash, hash_algorithm, scan_rules_json,
             status, page_count, created_at, updated_at
      FROM documents
      WHERE id = ?
      LIMIT 1;
    `, [id]);
        if (!row)
            return null;
        return {
            ...row,
            scan_rules: this.parseScanRules(row.scan_rules_json),
            pdf_url: row.stored_pdf_path ? pathToFileURL(row.stored_pdf_path).toString() : ''
        };
    }
    async findDocumentBySourcePath(sourcePath) {
        const target = normalizeSourceIdentity(sourcePath);
        if (!target)
            return null;
        const documents = await this.listDocuments();
        const matched = documents.find((documentItem) => {
            if (documentItem.file_hash)
                return false;
            return normalizeSourceIdentity(documentItem.source_path) === target
                || normalizeSourceIdentity(documentItem.stored_pdf_path) === target;
        });
        return matched ? this.getDocument(matched.id) : null;
    }
    async findDocumentByFileIdentity(identity, sourcePath = '') {
        const fileHash = String(identity?.fileHash || identity?.file_hash || '').trim();
        if (fileHash) {
            const matched = this.get(`
        SELECT id
        FROM documents
        WHERE file_hash = ?
        LIMIT 1;
      `, [fileHash]);
            if (matched)
                return this.getDocument(matched.id);
        }
        const fileSizeValue = Number(identity?.fileSize ?? identity?.file_size ?? 0);
        const quickHash = String(identity?.quickHash || identity?.quick_hash || '').trim();
        if (fileHash && quickHash && fileSizeValue >= 0) {
            const candidates = this.all(`
        SELECT id, file_hash
        FROM documents
        WHERE file_size = ? AND quick_hash = ?;
      `, [fileSizeValue, quickHash]);
            const matched = candidates.find((candidate) => candidate.file_hash === fileHash);
            if (matched)
                return this.getDocument(matched.id);
        }
        return this.findDocumentBySourcePath(sourcePath);
    }
    parseScanRules(value) {
        if (!value)
            return null;
        try {
            const parsed = JSON.parse(value);
            return parsed && typeof parsed === 'object' ? parsed : null;
        }
        catch {
            return null;
        }
    }
    async createDocument(metadata, sourcePath, identity = {}) {
        const cleanMetadata = normalizeMetadata(metadata);
        const title = cleanMetadata.title || path.basename(sourcePath, path.extname(sourcePath));
        this.run(`
      INSERT INTO documents (
        title, author, dynasty, version, tags, remarks, source_path,
        file_size, quick_hash, file_hash, hash_algorithm, status
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'importing');
    `, [
            title,
            cleanMetadata.author,
            cleanMetadata.dynasty,
            cleanMetadata.version,
            cleanMetadata.tags,
            cleanMetadata.remarks,
            sourcePath || '',
            Number(identity?.fileSize ?? identity?.file_size ?? 0),
            String(identity?.quickHash || identity?.quick_hash || ''),
            String(identity?.fileHash || identity?.file_hash || ''),
            String(identity?.hashAlgorithm || identity?.hash_algorithm || '')
        ]);
        const id = this.get('SELECT last_insert_rowid() AS id;').id;
        await this.persist();
        return id;
    }
    async updateDocumentMetadata(documentId, metadata = {}) {
        const current = await this.getDocument(documentId);
        if (!current) {
            throw new Error('资料不存在?');
        }
        const cleanMetadata = normalizeMetadata(metadata);
        const title = cleanMetadata.title || current.title || '未命名资料';
        this.run(`
      UPDATE documents
      SET title = ?,
          author = ?,
          dynasty = ?,
          version = ?,
          tags = ?,
          remarks = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [
            title,
            cleanMetadata.author,
            cleanMetadata.dynasty,
            cleanMetadata.version,
            cleanMetadata.tags,
            cleanMetadata.remarks,
            documentId
        ]);
        await this.persist();
        return this.getDocument(documentId);
    }
    async deleteDocument(documentId) {
        const documentItem = await this.getDocument(documentId);
        if (!documentItem)
            return { deleted: false };
        this.transaction(() => {
            this.run('DELETE FROM bookmarks WHERE document_id = ?;', [documentId]);
            this.run('DELETE FROM page_terms WHERE document_id = ?;', [documentId]);
            this.run('DELETE FROM pages WHERE document_id = ?;', [documentId]);
            this.run('DELETE FROM documents WHERE id = ?;', [documentId]);
        });
        await this.persist();
        const storedPdfPath = documentItem.stored_pdf_path ? path.resolve(documentItem.stored_pdf_path) : '';
        const pdfRoot = path.resolve(this.pdfDir);
        if (storedPdfPath && isInsideDirectory(pdfRoot, storedPdfPath)) {
            await fs.rm(storedPdfPath, { force: true }).catch(() => { });
        }
        return { deleted: true, id: documentId };
    }
    cleanBookmarkInput(input = {}, current = {}) {
        const pageCount = Math.max(1, Number(input.pageCount || current.page_count || 1));
        const pageNumber = Math.max(1, Math.min(pageCount, Number(input.pageNumber ?? input.page_number ?? current.page_number ?? 1) || 1));
        const color = /^#[0-9a-f]{6}$/i.test(String(input.color || current.color || '').trim())
            ? String(input.color || current.color).trim()
            : '#2563eb';
        return {
            documentId: Number(input.documentId ?? input.document_id ?? current.document_id ?? 0),
            pageNumber,
            name: String(input.name ?? current.name ?? '').trim().slice(0, 120),
            color,
            notes: String(input.notes ?? current.notes ?? '').trim().slice(0, 2000)
        };
    }
    async listBookmarks(query = '') {
        const needle = String(query || '').trim();
        const params = [];
        let where = '';
        if (needle) {
            const like = `%${needle}%`;
            where = 'WHERE b.name LIKE ? OR b.notes LIKE ? OR d.title LIKE ?';
            params.push(like, like, like);
        }
        return this.all(`
      SELECT b.id, b.document_id, b.page_number, b.name, b.color, b.notes,
             b.created_at, b.updated_at,
             d.title AS document_title, d.author AS document_author,
             d.dynasty AS document_dynasty, d.version AS document_version,
             d.tags AS document_tags, d.page_count AS document_page_count,
             d.status AS document_status
      FROM bookmarks b
      JOIN documents d ON d.id = b.document_id
      ${where}
      ORDER BY b.updated_at DESC, b.id DESC;
    `, params);
    }
    async getBookmark(bookmarkId) {
        const row = this.get(`
      SELECT b.id, b.document_id, b.page_number, b.name, b.color, b.notes,
             b.created_at, b.updated_at,
             d.title AS document_title, d.page_count AS document_page_count
      FROM bookmarks b
      JOIN documents d ON d.id = b.document_id
      WHERE b.id = ?
      LIMIT 1;
    `, [bookmarkId]);
        return row || null;
    }
    async createBookmark(input = {}) {
        const doc = await this.getDocument(input.documentId ?? input.document_id);
        if (!doc)
            throw new Error('资料不存在');
        const clean = this.cleanBookmarkInput({ ...input, pageCount: doc.page_count }, { document_id: doc.id });
        const name = clean.name || `${doc.title} 第 ${clean.pageNumber} 页`;
        this.run(`
      INSERT INTO bookmarks (document_id, page_number, name, color, notes, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP);
    `, [doc.id, clean.pageNumber, name, clean.color, clean.notes]);
        const id = this.get('SELECT last_insert_rowid() AS id;').id;
        await this.persist();
        return this.getBookmark(id);
    }
    async updateBookmark(bookmarkId, input = {}) {
        const current = await this.getBookmark(bookmarkId);
        if (!current)
            throw new Error('书签不存在');
        const doc = await this.getDocument(input.documentId ?? input.document_id ?? current.document_id);
        if (!doc)
            throw new Error('资料不存在');
        const clean = this.cleanBookmarkInput({ ...input, pageCount: doc.page_count }, { ...current, document_id: doc.id, page_count: doc.page_count });
        this.run(`
      UPDATE bookmarks
      SET document_id = ?,
          page_number = ?,
          name = ?,
          color = ?,
          notes = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [doc.id, clean.pageNumber, clean.name || `${doc.title} 第 ${clean.pageNumber} 页`, clean.color, clean.notes, bookmarkId]);
        await this.persist();
        return this.getBookmark(bookmarkId);
    }
    async duplicateBookmark(bookmarkId) {
        const current = await this.getBookmark(bookmarkId);
        if (!current)
            throw new Error('书签不存在');
        this.run(`
      INSERT INTO bookmarks (document_id, page_number, name, color, notes, updated_at)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP);
    `, [
            current.document_id,
            current.page_number,
            `${current.name || '书签'} 副本`,
            current.color || '#2563eb',
            current.notes || ''
        ]);
        const id = this.get('SELECT last_insert_rowid() AS id;').id;
        await this.persist();
        return this.getBookmark(id);
    }
    async deleteBookmark(bookmarkId) {
        const current = await this.getBookmark(bookmarkId);
        if (!current)
            return { deleted: false };
        this.run('DELETE FROM bookmarks WHERE id = ?;', [bookmarkId]);
        await this.persist();
        return { deleted: true, id: Number(bookmarkId) };
    }
    async importFromSnapshot(snapshotRoot) {
        const sourceDbPath = path.join(snapshotRoot, 'db.sqlite');
        if (!(await pathExists(sourceDbPath))) {
            throw new Error('资料包缺少数据库快照?');
        }
        const SQL = await loadSqlJs();
        const sourceDb = new SQL.Database(await fs.readFile(sourceDbPath));
        const rollbackDbBytes = Buffer.from(this.db.export());
        const rollbackPdfDir = path.join(this.rootDir, '..', 'temp', `library_import_rollback_${Date.now()}`);
        await fs.rm(rollbackPdfDir, { recursive: true, force: true }).catch(() => { });
        if (await pathExists(this.pdfDir)) {
            await fs.mkdir(path.dirname(rollbackPdfDir), { recursive: true });
            await fs.cp(this.pdfDir, rollbackPdfDir, { recursive: true });
        }
        const result = {
            total: 0,
            imported: 0,
            skipped: 0,
            errors: []
        };
        try {
            const documents = sourceAll(sourceDb, `
        SELECT id, title, author, dynasty, version, tags, remarks, source_path, stored_pdf_path, import_mode,
               file_size, quick_hash, file_hash, hash_algorithm, scan_rules_json,
               status, page_count, created_at, updated_at
        FROM documents
        ORDER BY id ASC;
      `);
            result.total = documents.length;
            for (const sourceDocument of documents) {
                try {
                    const sourcePdfPath = await resolveSnapshotPdfPath(snapshotRoot, sourceDocument);
                    if (!sourcePdfPath) {
                        throw new Error('资料包缺少对应 PDF 副本?');
                    }
                    let identity = {
                        fileSize: Number(sourceDocument.file_size || 0),
                        quickHash: String(sourceDocument.quick_hash || ''),
                        fileHash: String(sourceDocument.file_hash || ''),
                        hashAlgorithm: String(sourceDocument.hash_algorithm || 'sha256')
                    };
                    if (!identity.fileHash) {
                        identity = await fileIdentity(sourcePdfPath);
                    }
                    const existing = await this.findDocumentByFileIdentity(identity, '');
                    if (existing) {
                        result.skipped += 1;
                        continue;
                    }
                    this.run(`
            INSERT INTO documents (
              title, author, dynasty, version, tags, remarks, source_path, stored_pdf_path, import_mode,
              file_size, quick_hash, file_hash, hash_algorithm, status, page_count,
              scan_rules_json, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
          `, [
                        sourceDocument.title || path.basename(sourcePdfPath, '.pdf'),
                        sourceDocument.author || '',
                        sourceDocument.dynasty || '',
                        sourceDocument.version || '',
                        sourceDocument.tags || '',
                        sourceDocument.remarks || '',
                        sourceDocument.source_path || '',
                        sourceDocument.import_mode || '',
                        Number(identity.fileSize || sourceDocument.file_size || 0),
                        String(identity.quickHash || sourceDocument.quick_hash || ''),
                        String(identity.fileHash || sourceDocument.file_hash || ''),
                        String(identity.hashAlgorithm || sourceDocument.hash_algorithm || 'sha256'),
                        normalizeImportedStatus(sourceDocument.status),
                        Number(sourceDocument.page_count || 0),
                        sourceDocument.scan_rules_json || '',
                        sourceDocument.created_at || new Date().toISOString(),
                        sourceDocument.updated_at || new Date().toISOString()
                    ]);
                    const newDocumentId = this.get('SELECT last_insert_rowid() AS id;').id;
                    const destinationPdfPath = path.join(this.pdfDir, `${newDocumentId}.pdf`);
                    await fs.copyFile(sourcePdfPath, destinationPdfPath);
                    this.run(`
            UPDATE documents
            SET stored_pdf_path = ?
            WHERE id = ?;
          `, [destinationPdfPath, newDocumentId]);
                    const pages = sourceAll(sourceDb, `
            SELECT page_number, ocr_text, corrected_text, ocr_blocks_json,
                   ocr_status, ocr_error, ocr_duration_ms, ocr_confidence
            FROM pages
            WHERE document_id = ?
            ORDER BY page_number ASC;
          `, [sourceDocument.id]);
                    this.transaction(() => {
                        const termInsert = this.prepareTermInsertStatement();
                        try {
                            for (const page of pages) {
                                const blocks = parseOcrBlocks(page.ocr_blocks_json);
                                this.upsertPageSync(newDocumentId, Number(page.page_number || 1), page.ocr_text || '', page.corrected_text || '', false, blocks, {
                                    status: page.ocr_status || '',
                                    durationMs: Number(page.ocr_duration_ms || 0),
                                    termInsertStatement: termInsert
                                });
                                this.run(`
                  UPDATE pages
                  SET ocr_error = ?,
                      ocr_confidence = ?
                  WHERE document_id = ? AND page_number = ?;
                `, [
                                    page.ocr_error || '',
                                    Number.isFinite(Number(page.ocr_confidence)) ? Number(page.ocr_confidence) : null,
                                    newDocumentId,
                                    Number(page.page_number || 1)
                                ]);
                            }
                        }
                        finally {
                            termInsert.free();
                        }
                        this.run(`
              UPDATE documents
              SET page_count = ?,
                  status = ?,
                  scan_rules_json = ?,
                  updated_at = CURRENT_TIMESTAMP
              WHERE id = ?;
            `, [
                            Number(sourceDocument.page_count || pages.length),
                            normalizeImportedStatus(sourceDocument.status),
                            sourceDocument.scan_rules_json || '',
                            newDocumentId
                        ]);
                    });
                    await this.persist();
                    result.imported += 1;
                }
                catch (error) {
                    result.errors.push({
                        title: sourceDocument.title || '',
                        error: error.message
                    });
                    throw new Error(`资料包导入失败，已回滚：${sourceDocument.title || sourceDocument.id || 'unknown'}：${error.message}`);
                }
            }
        }
        catch (error) {
            this.db.close?.();
            this.db = new SQL.Database(rollbackDbBytes);
            await fs.rm(this.pdfDir, { recursive: true, force: true }).catch(() => { });
            if (await pathExists(rollbackPdfDir)) {
                await fs.cp(rollbackPdfDir, this.pdfDir, { recursive: true });
            }
            else {
                await fs.mkdir(this.pdfDir, { recursive: true });
            }
            await this.persist();
            throw error;
        }
        finally {
            sourceDb.close();
            await fs.rm(rollbackPdfDir, { recursive: true, force: true }).catch(() => { });
        }
        return result;
    }
    async updateScanRules(documentId, scanRules) {
        const current = await this.getDocument(documentId);
        if (!current) {
            throw new Error('资料不存在?');
        }
        this.run(`
      UPDATE documents
      SET scan_rules_json = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [JSON.stringify(scanRules || {}), documentId]);
        await this.persist();
        return this.getDocument(documentId);
    }
    async setStoredPdf(documentId, sourcePath) {
        const destination = path.join(this.pdfDir, `${documentId}.pdf`);
        await fs.copyFile(sourcePath, destination);
        this.run(`
      UPDATE documents
      SET stored_pdf_path = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [destination, documentId]);
        await this.persist();
        return destination;
    }
    async setDocumentImportMode(documentId, importMode = '') {
        this.run(`
      UPDATE documents
      SET import_mode = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?;
    `, [String(importMode || ''), documentId]);
        await this.persist();
        return this.getDocument(documentId);
    }
    async replacePages(documentId, pages) {
        this.transaction(() => {
            this.run('DELETE FROM page_terms WHERE document_id = ?;', [documentId]);
            this.run('DELETE FROM pages WHERE document_id = ?;', [documentId]);
            const termInsert = this.prepareTermInsertStatement();
            try {
                for (let index = 0; index < pages.length; index += 1) {
                    const page = normalizePageInput(pages[index]);
                    this.upsertPageSync(documentId, index + 1, page.text, '', false, page.blocks, {
                        termInsertStatement: termInsert
                    });
                }
            }
            finally {
                termInsert.free();
            }
            const nonEmptyCount = pages.filter((page) => normalizePageInput(page).text.trim()).length;
            const status = nonEmptyCount ? 'ready' : 'needs_ocr';
            this.run(`
        UPDATE documents
        SET page_count = ?,
            status = ?,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;
      `, [pages.length, status, documentId]);
        });
        await this.persist();
    }
    async replacePagesWithStatus(documentId, pages, status) {
        await this.replacePages(documentId, pages);
        await this.setDocumentStatus(documentId, status);
    }
    upsertPageSync(documentId, pageNumber, ocrText, correctedText = '', updateDocument = true, ocrBlocks = [], metadata = {}) {
        const cleanOcrText = cleanDisplayText(ocrText || '');
        const cleanCorrectedText = cleanDisplayText(correctedText || '');
        const compactBlocks = compactOcrBlocks(ocrBlocks);
        const hasIncomingText = Boolean((cleanCorrectedText || cleanOcrText).trim()) || compactBlocks.length > 0;
        if (!hasIncomingText && metadata.preserveExistingOnEmpty) {
            const existing = this.get(`
        SELECT id, ocr_text, corrected_text, ocr_blocks_json
        FROM pages
        WHERE document_id = ? AND page_number = ?
        LIMIT 1;
      `, [documentId, pageNumber]);
            const existingText = cleanDisplayText(existing?.corrected_text || existing?.ocr_text || '');
            const existingBlocks = parseOcrBlocks(existing?.ocr_blocks_json);
            if (existing && (existingText.trim() || existingBlocks.length)) {
                const durationMs = Math.max(0, Number(metadata.durationMs || 0));
                this.run(`
          UPDATE pages
          SET ocr_error = '',
              ocr_duration_ms = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = ?;
        `, [durationMs, existing.id]);
                if (updateDocument) {
                    this.run(`
            UPDATE documents
            SET updated_at = CURRENT_TIMESTAMP
            WHERE id = ?;
          `, [documentId]);
                }
                return;
            }
        }
        const searchableText = cleanCorrectedText || cleanOcrText || '';
        const normalized = normalizeText(searchableText);
        const blocksJson = JSON.stringify(compactBlocks);
        const confidence = this.averageBlockConfidence(compactBlocks);
        const ocrStatus = String(metadata.status || (cleanOcrText ? 'done' : 'empty'));
        const ocrError = String(metadata.error || '');
        const durationMs = Math.max(0, Number(metadata.durationMs || 0));
        this.run(`
      INSERT INTO pages (document_id, page_number, ocr_text, corrected_text, ocr_blocks_json, normalized_text, ocr_status, ocr_error, ocr_duration_ms, ocr_confidence)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id, page_number) DO UPDATE SET
        ocr_text = excluded.ocr_text,
        corrected_text = excluded.corrected_text,
        ocr_blocks_json = excluded.ocr_blocks_json,
        normalized_text = excluded.normalized_text,
        ocr_status = excluded.ocr_status,
        ocr_error = excluded.ocr_error,
        ocr_duration_ms = excluded.ocr_duration_ms,
        ocr_confidence = excluded.ocr_confidence,
        updated_at = CURRENT_TIMESTAMP;
    `, [documentId, pageNumber, cleanOcrText, cleanCorrectedText, blocksJson, normalized, ocrStatus, ocrError, durationMs, confidence]);
        const page = this.get(`
      SELECT id FROM pages
      WHERE document_id = ? AND page_number = ?
      LIMIT 1;
    `, [documentId, pageNumber]);
        if (page) {
            this.reindexPageSync(page.id, documentId, pageNumber, searchableText, metadata.termInsertStatement || null);
        }
        if (updateDocument) {
            this.run(`
        UPDATE documents
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;
      `, [documentId]);
        }
    }
    async upsertPage(documentId, pageNumber, ocrText, correctedText = '', updateDocument = true, ocrBlocks = [], metadata = {}) {
        this.upsertPageSync(documentId, pageNumber, ocrText, correctedText, updateDocument, ocrBlocks, metadata);
        await this.persist();
    }
    async upsertPageBatch(documentId, startPage, pages, correctedText = '', metadata = {}) {
        const perPageDuration = pages.length ? Math.round(Number(metadata.durationMs || 0) / pages.length) : 0;
        this.transaction(() => {
            const termInsert = this.prepareTermInsertStatement();
            try {
                for (let offset = 0; offset < pages.length; offset += 1) {
                    const page = normalizePageInput(pages[offset]);
                    this.upsertPageSync(documentId, startPage + offset, page.text, correctedText, false, page.blocks, {
                        durationMs: perPageDuration,
                        termInsertStatement: termInsert,
                        preserveExistingOnEmpty: metadata.preserveExistingOnEmpty,
                        status: page.status || metadata.status,
                        error: page.error || metadata.error
                    });
                }
            }
            finally {
                termInsert.free();
            }
            this.run(`
        UPDATE documents
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;
      `, [documentId]);
        });
        if (metadata.persist !== false)
            await this.persist();
    }
    async upsertMappedPages(documentId, pages, pageNumbers = [], metadata = {}) {
        const selectedPages = Array.isArray(pageNumbers) && pageNumbers.length
            ? pageNumbers.map((pageNumber) => Number(pageNumber)).filter((pageNumber) => Number.isInteger(pageNumber) && pageNumber > 0)
            : pages.map((_page, index) => index + 1);
        const perPageDuration = selectedPages.length ? Math.round(Number(metadata.durationMs || 0) / selectedPages.length) : 0;
        this.transaction(() => {
            const termInsert = this.prepareTermInsertStatement();
            try {
                for (const pageNumber of selectedPages) {
                    const page = normalizePageInput(pages[pageNumber - 1]);
                    this.upsertPageSync(documentId, pageNumber, page.text, '', false, page.blocks, {
                        durationMs: perPageDuration,
                        termInsertStatement: termInsert,
                        preserveExistingOnEmpty: metadata.preserveExistingOnEmpty,
                        status: page.status || metadata.status,
                        error: page.error || metadata.error
                    });
                }
            }
            finally {
                termInsert.free();
            }
            this.run(`
        UPDATE documents
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;
      `, [documentId]);
        });
        if (metadata.persist !== false)
            await this.persist();
    }
    async upsertSpecificPages(documentId, pageNumbers = [], pages = [], correctedText = '', metadata = {}) {
        const selectedPages = pageNumbers
            .map((pageNumber) => Number(pageNumber))
            .filter((pageNumber) => Number.isInteger(pageNumber) && pageNumber > 0);
        const perPageDuration = selectedPages.length ? Math.round(Number(metadata.durationMs || 0) / selectedPages.length) : 0;
        this.transaction(() => {
            const termInsert = this.prepareTermInsertStatement();
            try {
                for (let index = 0; index < selectedPages.length; index += 1) {
                    const page = normalizePageInput(pages[index]);
                    this.upsertPageSync(documentId, selectedPages[index], page.text, correctedText, false, page.blocks, {
                        durationMs: perPageDuration,
                        termInsertStatement: termInsert,
                        preserveExistingOnEmpty: metadata.preserveExistingOnEmpty,
                        status: page.status || metadata.status,
                        error: page.error || metadata.error
                    });
                }
            }
            finally {
                termInsert.free();
            }
            this.run(`
        UPDATE documents
        SET updated_at = CURRENT_TIMESTAMP
        WHERE id = ?;
      `, [documentId]);
        });
        if (metadata.persist !== false)
            await this.persist();
    }
    averageBlockConfidence(ocrBlocks = []) {
        const scores = (Array.isArray(ocrBlocks) ? ocrBlocks : [])
            .map((block) => Number(block?.score))
            .filter((score) => Number.isFinite(score));
        if (!scores.length)
            return null;
        return scores.reduce((sum, score) => sum + score, 0) / scores.length;
    }
    async markOcrPageRange(documentId, startPage, pageCount, status, errorMessage = '') {
        const pageNumbers = [];
        for (let offset = 0; offset < pageCount; offset += 1) {
            pageNumbers.push(startPage + offset);
        }
        await this.markOcrPages(documentId, pageNumbers, status, errorMessage);
    }
    async markOcrPages(documentId, pageNumbers = [], status, errorMessage = '') {
        const selectedPages = [...new Set(pageNumbers
                .map((pageNumber) => Number(pageNumber))
                .filter((pageNumber) => Number.isInteger(pageNumber) && pageNumber > 0))];
        this.transaction(() => {
            for (const pageNumber of selectedPages) {
                this.run(`
          INSERT INTO pages (document_id, page_number, ocr_status, ocr_error)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(document_id, page_number) DO UPDATE SET
            ocr_status = excluded.ocr_status,
            ocr_error = excluded.ocr_error,
            updated_at = CURRENT_TIMESTAMP;
        `, [documentId, pageNumber, status, errorMessage]);
            }
        });
        await this.persist();
    }
    async getOcrIssues(documentId, options = {}) {
        const threshold = Number.isFinite(Number(options.confidenceThreshold))
            ? Number(options.confidenceThreshold)
            : 0.72;
        const documentItem = this.get('SELECT page_count FROM documents WHERE id = ? LIMIT 1;', [documentId]);
        const rows = this.all(`
      SELECT page_number, ocr_text, corrected_text, ocr_status, ocr_error, ocr_duration_ms, ocr_confidence, updated_at
      FROM pages
      WHERE document_id = ?
      ORDER BY page_number ASC;
    `, [documentId]);
        const byPage = new Map(rows.map((row) => [row.page_number, row]));
        const issues = [];
        const pageCount = Math.max(Number(documentItem?.page_count || 0), rows.length ? Math.max(...rows.map((row) => row.page_number)) : 0);
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
            const row = byPage.get(pageNumber);
            if (!row) {
                issues.push({
                    page_number: pageNumber,
                    ocr_status: 'missing',
                    ocr_error: '尚未识别或未写入',
                    ocr_duration_ms: 0,
                    ocr_confidence: null,
                    updated_at: ''
                });
                continue;
            }
            const hasText = String(row.corrected_text || row.ocr_text || '').trim().length > 0;
            const isFailed = row.ocr_status === 'failed';
            const isLowQualityStatus = row.ocr_status === 'low_quality';
            const isEmpty = row.ocr_status === 'empty' && !hasText;
            const isLowConfidence = row.ocr_confidence !== null && row.ocr_confidence > 0 && row.ocr_confidence < threshold;
            if (isFailed || isLowQualityStatus || isEmpty || isLowConfidence) {
                issues.push({
                    page_number: row.page_number,
                    ocr_status: isLowConfidence && !isFailed && !isEmpty && !isLowQualityStatus ? 'low_confidence' : row.ocr_status,
                    ocr_error: row.ocr_error,
                    ocr_duration_ms: row.ocr_duration_ms,
                    ocr_confidence: row.ocr_confidence,
                    updated_at: row.updated_at
                });
            }
        }
        return issues;
    }
    prepareTermInsertStatement() {
        return this.db.prepare(`
      INSERT OR IGNORE INTO page_terms (term, page_id, document_id, page_number)
      VALUES (?, ?, ?, ?);
    `);
    }
    reindexPageSync(pageId, documentId, pageNumber, text, termInsertStatement = null) {
        const terms = uniqueTermsForText(text);
        this.run('DELETE FROM page_terms WHERE page_id = ?;', [pageId]);
        const statement = termInsertStatement || this.prepareTermInsertStatement();
        try {
            for (const term of terms) {
                statement.run([term, pageId, documentId, pageNumber]);
            }
        }
        finally {
            if (!termInsertStatement)
                statement.free();
        }
    }
    async getPage(documentId, pageNumber) {
        const page = this.get(`
      SELECT id, document_id, page_number, ocr_text, corrected_text, ocr_blocks_json,
             ocr_status, ocr_error, ocr_duration_ms, ocr_confidence, updated_at
      FROM pages
      WHERE document_id = ? AND page_number = ?
      LIMIT 1;
    `, [documentId, pageNumber]);
        if (!page)
            return null;
        return {
            ...page,
            ocr_blocks: parseOcrBlocks(page.ocr_blocks_json)
        };
    }
    async getDocumentPages(documentId) {
        return this.all(`
      SELECT page_number, ocr_text, corrected_text, ocr_status, ocr_error, ocr_confidence, updated_at
      FROM pages
      WHERE document_id = ?
      ORDER BY page_number ASC;
    `, [documentId]);
    }
    async updatePageCorrection(documentId, pageNumber, correctedText) {
        const page = await this.getPage(documentId, pageNumber);
        if (!page) {
            await this.upsertPage(documentId, pageNumber, '', correctedText || '');
            return this.getPage(documentId, pageNumber);
        }
        await this.upsertPage(documentId, pageNumber, page.ocr_text || '', correctedText || '', true, page.ocr_blocks || []);
        return this.getPage(documentId, pageNumber);
    }
    async updatePageOcrBlocks(documentId, pageNumber, ocrBlocks = []) {
        const page = await this.getPage(documentId, pageNumber);
        if (!page) {
            throw new Error('页面不存在?');
        }
        const cleanBlocks = Array.isArray(ocrBlocks) ? ocrBlocks : [];
        const ocrText = cleanBlocks
            .map((block) => String(block?.text || '').trim())
            .filter(Boolean)
            .join('\n');
        await this.upsertPage(documentId, pageNumber, ocrText, page.corrected_text || '', true, cleanBlocks);
        return this.getPage(documentId, pageNumber);
    }
    async importPlainText(documentId, text) {
        const pages = String(text || '').split(/\f|\n-{3,}\s*第\s*\d+\s*页\s*-{3,}\n/);
        await this.replacePages(documentId, pages.length ? pages : [text]);
    }
    async search(query, limitOrOptions = 80) {
        const options = typeof limitOrOptions === 'object' && limitOrOptions !== null ? limitOrOptions : { limit: limitOrOptions };
        const limit = Math.max(1, Math.min(300, Number(options.limit || 80)));
        const matchOptions = { exact: options.mode === 'exact' };
        const documentIds = normalizeDocumentIdFilter(options.documentIds);
        const plan = buildSearchPlan(query);
        if (!plan.groups.length)
            return [];
        const candidates = new Set();
        const candidateTermGroups = candidateTermGroupsForPlan(plan);
        if (candidateTermGroups.length) {
            for (const termGroup of candidateTermGroups) {
                const candidateRows = this.candidateRowsForTermGroup(termGroup, SEARCH_CANDIDATE_LIMIT, documentIds);
                for (const row of candidateRows) {
                    candidates.add(row.page_id);
                }
                if (candidates.size >= SEARCH_CANDIDATE_LIMIT)
                    break;
            }
            if (!candidates.size && this.searchIndexRebuildPending) {
                const docFilter = documentIds.length ? `WHERE document_id IN (${documentIds.map(() => '?').join(',')})` : '';
                const fallbackRows = this.all(`
          SELECT id AS page_id
          FROM pages
          ${docFilter}
          ORDER BY document_id, page_number
          LIMIT ?;
        `, [...documentIds, CROSS_PAGE_SCAN_LIMIT]);
                for (const row of fallbackRows)
                    candidates.add(row.page_id);
            }
        }
        else {
            const docFilter = documentIds.length ? `WHERE document_id IN (${documentIds.map(() => '?').join(',')})` : '';
            const fallbackRows = this.all(`
        SELECT id AS page_id
        FROM pages
        ${docFilter}
        ORDER BY document_id, page_number
        LIMIT ?;
      `, [...documentIds, SEARCH_CANDIDATE_LIMIT]);
            for (const row of fallbackRows) {
                candidates.add(row.page_id);
            }
        }
        const pages = candidates.size ? this.getPagesByIds([...candidates]) : [];
        const pageResults = pages
            .map((page) => {
            const searchable = page.corrected_text || page.ocr_text || '';
            return {
                id: page.id,
                document_id: page.document_id,
                page_number: page.page_number,
                page_end: page.page_number,
                match_type: '正文',
                title: page.title,
                author: page.author,
                dynasty: page.dynasty,
                version: page.version,
                tags: page.tags,
                remarks: page.remarks,
                snippet: makeSnippet(searchable, query),
                score: this.scoreResult(`${page.title}\n${searchable}`, plan, matchOptions),
                _searchable: searchable
            };
        })
            .filter((row) => row.score > 0 && textMatchesQuery(`${row.title}\n${row._searchable}`, plan, matchOptions))
            .map(({ _searchable, ...row }) => row);
        const metadataResults = this.searchDocumentMetadata(plan, query, matchOptions, limit, documentIds);
        const crossPageCandidateIds = this.crossPageCandidatePageIds(plan, matchOptions, documentIds);
        const crossPageResults = this.searchCrossPage(plan, query, matchOptions, limit, pageResults, crossPageCandidateIds, documentIds);
        return [...metadataResults, ...pageResults, ...crossPageResults]
            .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'zh-Hans-CN') || a.page_number - b.page_number)
            .slice(0, limit);
    }
    searchDocumentMetadata(plan, query, matchOptions, limit, documentIds = []) {
        const docFilter = documentIds.length ? `WHERE id IN (${documentIds.map(() => '?').join(',')})` : '';
        const documents = this.all(`
      SELECT id, title, author, dynasty, version, tags, remarks, page_count
      FROM documents
      ${docFilter}
      ORDER BY updated_at DESC, id DESC
    `, documentIds);
        const results = [];
        for (const documentItem of documents) {
            const metadataText = [
                documentItem.title,
                documentItem.author,
                documentItem.dynasty,
                documentItem.version,
                documentItem.tags,
                documentItem.remarks
            ].filter(Boolean).join('\n');
            if (!textMatchesQuery(metadataText, plan, matchOptions))
                continue;
            results.push({
                id: `meta-${documentItem.id}`,
                document_id: documentItem.id,
                page_number: documentItem.page_count ? 1 : 0,
                page_end: documentItem.page_count ? 1 : 0,
                match_type: '资料属性',
                title: documentItem.title,
                author: documentItem.author,
                dynasty: documentItem.dynasty,
                version: documentItem.version,
                tags: documentItem.tags,
                remarks: documentItem.remarks,
                snippet: makeSnippet(metadataText, query),
                score: this.scoreResult(metadataText, plan, matchOptions) + 20
            });
        }
        return results;
    }
    searchCrossPage(plan, query, matchOptions, limit, existingResults = [], candidatePageIds = [], documentIds = []) {
        const queryText = matchOptions.exact ? normalizeExactText(query) : normalizeText(query);
        if (queryText.length < 2)
            return [];
        const existingKeys = new Set(existingResults.map((result) => `${result.document_id}:${result.page_number}:${result.page_end}`));
        const boundaryChars = Math.max(80, Math.min(800, queryText.length * 4 + 120));
        const docFilter = documentIds.length ? `WHERE p.document_id IN (${documentIds.map(() => '?').join(',')})` : '';
        const rows = candidatePageIds.length
            ? this.getCrossPageBoundaryRows(candidatePageIds, boundaryChars)
            : this.all(`
        SELECT p.id, p.document_id, p.page_number,
               substr(COALESCE(NULLIF(p.corrected_text, ''), p.ocr_text, ''), -?) AS tail_text,
               substr(COALESCE(NULLIF(p.corrected_text, ''), p.ocr_text, ''), 1, ?) AS head_text,
               substr(COALESCE(p.normalized_text, ''), -?) AS tail_normalized,
               substr(COALESCE(p.normalized_text, ''), 1, ?) AS head_normalized,
               d.title, d.author, d.dynasty, d.version, d.tags, d.remarks
        FROM pages p
        JOIN documents d ON d.id = p.document_id
        ${docFilter}
        ORDER BY p.document_id, p.page_number ASC
        LIMIT ?;
      `, [boundaryChars, boundaryChars, boundaryChars, boundaryChars, ...documentIds, CROSS_PAGE_SCAN_LIMIT]);
        const results = [];
        for (let index = 0; index < rows.length - 1; index += 1) {
            const current = rows[index];
            const next = rows[index + 1];
            if (current.document_id !== next.document_id || next.page_number !== current.page_number + 1)
                continue;
            const key = `${current.document_id}:${current.page_number}:${next.page_number}`;
            if (existingKeys.has(key))
                continue;
            const tailText = current.tail_text || current.tail_normalized || '';
            const headText = next.head_text || next.head_normalized || '';
            const boundaryHit = findCrossBoundaryHit(tailText, headText, query, matchOptions);
            if (!boundaryHit)
                continue;
            const combined = `${tailText}${headText}`;
            if (!textMatchesQuery(combined, plan, matchOptions))
                continue;
            results.push({
                id: `cross-${current.id}-${next.id}`,
                document_id: current.document_id,
                page_number: current.page_number,
                page_end: next.page_number,
                match_type: '跨页正文',
                title: current.title,
                author: current.author,
                dynasty: current.dynasty,
                version: current.version,
                tags: current.tags,
                remarks: current.remarks,
                snippet: makeSnippet(combined, query),
                score: this.scoreResult(combined, plan, matchOptions) + 5
            });
            if (results.length >= limit)
                break;
        }
        return results;
    }
    crossPageCandidatePageIds(plan, matchOptions = {}, documentIds = []) {
        const terms = new Set(candidateTermsForPlan(plan));
        const normalizedQuery = matchOptions.exact ? normalizeExactText(plan.original) : normalizeText(plan.original);
        if (normalizedQuery.length <= 4) {
            for (const char of normalizedQuery)
                terms.add(char);
        }
        if (!terms.size)
            return [];
        return this.candidateRowsForAnyTerms([...terms], CROSS_PAGE_CANDIDATE_LIMIT, documentIds)
            .map((row) => row.page_id);
    }
    getPageLocationsByIds(pageIds = []) {
        const locations = [];
        const uniqueIds = [...new Set(pageIds
                .map((id) => Number(id))
                .filter((id) => Number.isInteger(id) && id > 0))]
            .slice(0, CROSS_PAGE_CANDIDATE_LIMIT);
        for (let index = 0; index < uniqueIds.length; index += SQL_PARAM_BATCH_SIZE) {
            const batch = uniqueIds.slice(index, index + SQL_PARAM_BATCH_SIZE);
            if (!batch.length)
                continue;
            const placeholders = batch.map(() => '?').join(',');
            locations.push(...this.all(`
        SELECT id, document_id, page_number
        FROM pages
        WHERE id IN (${placeholders});
      `, batch));
        }
        return locations;
    }
    getCrossPageBoundaryRows(candidatePageIds = [], boundaryChars = 160) {
        const locations = this.getPageLocationsByIds(candidatePageIds);
        if (!locations.length)
            return [];
        const requested = new Map();
        for (const row of locations) {
            const documentId = Number(row.document_id);
            const pageNumber = Number(row.page_number);
            if (!Number.isInteger(documentId) || !Number.isInteger(pageNumber))
                continue;
            for (const candidatePage of [pageNumber - 1, pageNumber, pageNumber + 1]) {
                if (candidatePage < 1)
                    continue;
                requested.set(`${documentId}:${candidatePage}`, [documentId, candidatePage]);
            }
        }
        const pairs = [...requested.values()];
        if (!pairs.length)
            return [];
        this.run(`
      CREATE TEMP TABLE IF NOT EXISTS tmp_cross_page_request (
        document_id INTEGER NOT NULL,
        page_number INTEGER NOT NULL,
        PRIMARY KEY(document_id, page_number)
      );
    `);
        this.run('DELETE FROM tmp_cross_page_request;');
        const insert = this.db.prepare(`
      INSERT OR IGNORE INTO tmp_cross_page_request (document_id, page_number)
      VALUES (?, ?);
    `);
        try {
            this.transaction(() => {
                for (const pair of pairs)
                    insert.run(pair);
            });
            return this.all(`
        SELECT p.id, p.document_id, p.page_number,
               substr(COALESCE(NULLIF(p.corrected_text, ''), p.ocr_text, ''), -?) AS tail_text,
               substr(COALESCE(NULLIF(p.corrected_text, ''), p.ocr_text, ''), 1, ?) AS head_text,
               substr(COALESCE(p.normalized_text, ''), -?) AS tail_normalized,
               substr(COALESCE(p.normalized_text, ''), 1, ?) AS head_normalized,
               d.title, d.author, d.dynasty, d.version, d.tags, d.remarks
        FROM tmp_cross_page_request r
        JOIN pages p ON p.document_id = r.document_id AND p.page_number = r.page_number
        JOIN documents d ON d.id = p.document_id
        ORDER BY p.document_id, p.page_number ASC;
      `, [boundaryChars, boundaryChars, boundaryChars, boundaryChars]);
        }
        finally {
            insert.free();
            this.run('DELETE FROM tmp_cross_page_request;');
        }
    }
    candidateRowsForTermGroup(termGroup, limit, documentIds = []) {
        const uniqueTerms = [...new Set(termGroup)].filter(Boolean);
        if (!uniqueTerms.length)
            return [];
        const placeholders = uniqueTerms.map(() => '?').join(',');
        const docJoin = documentIds.length ? 'JOIN pages p ON p.id = page_terms.page_id' : '';
        const docFilter = documentIds.length ? `AND p.document_id IN (${documentIds.map(() => '?').join(',')})` : '';
        return this.all(`
      SELECT page_terms.page_id
      FROM page_terms
      ${docJoin}
      WHERE term IN (${placeholders})
      ${docFilter}
      GROUP BY page_terms.page_id
      HAVING COUNT(DISTINCT term) = ?
      LIMIT ?;
    `, [...uniqueTerms, ...documentIds, uniqueTerms.length, limit]);
    }
    candidateRowsForAnyTerms(terms, limit, documentIds = []) {
        const uniqueTerms = [...new Set(terms)].filter(Boolean);
        if (!uniqueTerms.length)
            return [];
        const rows = [];
        for (let index = 0; index < uniqueTerms.length; index += SQL_PARAM_BATCH_SIZE) {
            const batch = uniqueTerms.slice(index, index + SQL_PARAM_BATCH_SIZE);
            const placeholders = batch.map(() => '?').join(',');
            const docJoin = documentIds.length ? 'JOIN pages p ON p.id = page_terms.page_id' : '';
            const docFilter = documentIds.length ? `AND p.document_id IN (${documentIds.map(() => '?').join(',')})` : '';
            rows.push(...this.all(`
        SELECT page_terms.page_id
        FROM page_terms
        ${docJoin}
        WHERE term IN (${placeholders})
        ${docFilter}
        GROUP BY page_terms.page_id
        LIMIT ?;
      `, [...batch, ...documentIds, Math.max(1, limit - rows.length)]));
            if (rows.length >= limit)
                break;
        }
        return rows.slice(0, limit);
    }
    getPagesByIds(pageIds) {
        const pages = [];
        for (let index = 0; index < pageIds.length; index += SQL_PARAM_BATCH_SIZE) {
            const batch = pageIds.slice(index, index + SQL_PARAM_BATCH_SIZE);
            if (!batch.length)
                continue;
            const placeholders = batch.map(() => '?').join(',');
            pages.push(...this.all(`
        SELECT p.id, p.document_id, p.page_number, p.ocr_text, p.corrected_text,
               d.title, d.author, d.dynasty, d.version, d.tags, d.remarks
        FROM pages p
        JOIN documents d ON d.id = p.document_id
        WHERE p.id IN (${placeholders})
        ORDER BY d.title COLLATE NOCASE, p.page_number;
      `, batch));
            if (pages.length >= SEARCH_CANDIDATE_LIMIT)
                break;
        }
        return pages;
    }
    scoreResult(text, query, options = {}) {
        return scoreSearchResult(text, query, options);
    }
}
module.exports = {
    LibraryDatabase
};
