const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { PDFDocument } = require('pdf-lib');
const { LibraryDatabase } = require('./database');
const { extractTextFromPdf } = require('./pdf');
const { OcrRouterService, UmiOcrService } = require('./ocr');
const { OcrPackageManager } = require('./ocr-packages');
const { DocumentConverterManager } = require('./document-converters');
const { TrainingManager, safeFileStem: safeTrainingFileStem, isTrainedOcrPackageId } = require('./training');
const { buildScanRuleTemplate, normalizeScanRules, parseScanRuleTemplate } = require('./scan-rules');
const { cleanDisplayText } = require('./text-clean');
const { fileIdentity } = require('./file-identity');
const { exportLibraryPackage, importLibraryPackage } = require('./library-package');
const { prepareImportedDocument, supportedImportExtensions } = require('./document-importer');
const {
  buildExportHtml,
  buildExportMarkdown,
  buildExportText,
  resolveExportFormat,
  safeFileStem
} = require('./exporters');

let mainWindow;
let library;
let ocrService;
let ocrPackageManager;
let documentConverterManager;
let trainingManager;
let trainingWindow;
let pendingTrainingCapture = null;
const ocrControls = new Map();
const ocrQueue = [];
const ocrPersistState = new Map();
let ocrQueuePumpScheduled = false;
let logPath = '';
let appIsQuitting = false;
const isSmokeRun = process.env.GUJI_SMOKE === '1' || process.argv.includes('--smoke');
if (isSmokeRun) {
  app.disableHardwareAcceleration();
}

function positiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.floor(number);
}

function resolveOcrMaxConcurrency() {
  const cpuCount = Array.isArray(os.cpus()) ? os.cpus().length : 4;
  const defaultConcurrency = cpuCount >= 8 ? 2 : 1;
  return Math.max(1, Math.min(3, positiveInteger(process.env.GUJI_OCR_CONCURRENCY, defaultConcurrency)));
}

const OCR_MAX_CONCURRENCY = resolveOcrMaxConcurrency();
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const LOG_KEEP_FILES = 5;
const OCR_CHECKPOINT_PERSIST_PAGES = positiveInteger(process.env.GUJI_OCR_CHECKPOINT_PERSIST_PAGES, 40);
const OCR_CHECKPOINT_PERSIST_MS = positiveInteger(process.env.GUJI_OCR_CHECKPOINT_PERSIST_MS, 30000);
const isScreenshotSmoke = Boolean(process.env.GUJI_SCREENSHOT_DIR);
const PORTABLE_DATA_DIR = 'guji-search-data';
const LEGACY_PORTABLE_DATA_DIRS = ['古籍检索数据'];
const APP_DATA_MARKER = 'owned-by-guji-search.marker';

function configureAppPaths() {
  app.setName('古籍检索');
  const userDataOverride = process.env.GUJI_USER_DATA_DIR;
  const portableRoot = app.isPackaged
    ? path.join(path.dirname(process.execPath), PORTABLE_DATA_DIR)
    : path.join(process.cwd(), 'dev-data');
  app.setPath('userData', userDataOverride || portableRoot);
}

function resolveBundledTrainingPackageDir() {
  if (process.env.GUJI_BUNDLED_TRAINING_PACKAGE_DIR) {
    return process.env.GUJI_BUNDLED_TRAINING_PACKAGE_DIR;
  }
  if (app.isPackaged && process.resourcesPath) {
    return path.join(process.resourcesPath, 'default-training-package');
  }
  return path.join(process.cwd(), 'assets', 'default-training-package');
}

async function migrateLegacyUserDataIfNeeded(userData) {
  if (process.env.GUJI_USER_DATA_DIR) return null;
  const markerPath = path.join(userData, APP_DATA_MARKER);
  const currentMarker = await fs.stat(markerPath).catch(() => null);
  if (currentMarker) return null;

  const candidates = [];
  if (app.isPackaged) {
    const appDir = path.dirname(process.execPath);
    for (const dirName of LEGACY_PORTABLE_DATA_DIRS) {
      candidates.push({ legacyDir: path.join(appDir, dirName), mode: 'move', source: 'legacy_portable_chinese' });
    }
  }
  candidates.push({ legacyDir: path.join(app.getPath('appData'), 'GujiSearch'), mode: 'copy-remove', source: 'legacy_appdata' });

  for (const candidate of candidates) {
    const legacyMarker = await fs.stat(path.join(candidate.legacyDir, APP_DATA_MARKER)).catch(() => null);
    if (!legacyMarker) continue;
    if (path.resolve(candidate.legacyDir).toLowerCase() === path.resolve(userData).toLowerCase()) continue;

    const targetExists = await fs.stat(userData).catch(() => null);
    if (candidate.mode === 'move' && !targetExists) {
      await fs.mkdir(path.dirname(userData), { recursive: true });
      await fs.rename(candidate.legacyDir, userData);
      return { legacyDir: candidate.legacyDir, targetDir: userData, source: candidate.source, moved: true, copied: [] };
    }

    await fs.mkdir(userData, { recursive: true });
    const copied = [];
    const entries = await fs.readdir(candidate.legacyDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const source = path.join(candidate.legacyDir, entry.name);
      const target = path.join(userData, entry.name);
      const itemExists = await fs.stat(target).catch(() => null);
      if (itemExists) continue;
      if (entry.isDirectory()) {
        await fs.cp(source, target, { recursive: true, force: false, errorOnExist: false });
      } else if (entry.isFile()) {
        await fs.copyFile(source, target);
      }
      copied.push(entry.name);
    }
    if (candidate.mode === 'move' || candidate.mode === 'copy-remove') {
      await fs.rm(candidate.legacyDir, { recursive: true, force: true }).catch(() => {});
    }
    return { legacyDir: candidate.legacyDir, targetDir: userData, source: candidate.source, moved: false, copied };
  }
  return null;
}

async function initLog() {
  const logsDir = path.join(app.getPath('userData'), 'logs');
  await fs.mkdir(logsDir, { recursive: true });
  logPath = path.join(logsDir, 'app.log');
  await rotateLogs(logsDir, logPath);
  await logInfo('app_start', {
    userData: app.getPath('userData'),
    exe: process.execPath,
    packaged: app.isPackaged,
    ocrMaxConcurrency: OCR_MAX_CONCURRENCY
  });
}

async function rotateLogs(logsDir, activeLogPath) {
  const stat = await fs.stat(activeLogPath).catch(() => null);
  if (stat && stat.size > LOG_MAX_BYTES) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.rename(activeLogPath, path.join(logsDir, `app-${stamp}.log`)).catch(() => {});
  }

  const files = await fs.readdir(logsDir, { withFileTypes: true }).catch(() => []);
  const rotated = [];
  for (const entry of files) {
    if (!entry.isFile() || !/^app-.+\.log$/.test(entry.name)) continue;
    const fullPath = path.join(logsDir, entry.name);
    const fileStat = await fs.stat(fullPath).catch(() => null);
    if (fileStat) rotated.push({ path: fullPath, mtimeMs: fileStat.mtimeMs });
  }
  rotated.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const file of rotated.slice(LOG_KEEP_FILES)) {
    await fs.rm(file.path, { force: true }).catch(() => {});
  }
}

async function logInfo(event, details = {}) {
  if (!logPath) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level: 'info',
    event,
    details
  });
  await fs.appendFile(logPath, `${line}\n`, 'utf8').catch(() => {});
}

async function logError(event, error, details = {}) {
  if (!logPath) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level: 'error',
    event,
    message: error?.message || String(error),
    stack: error?.stack || '',
    details
  });
  await fs.appendFile(logPath, `${line}\n`, 'utf8').catch(() => {});
}

async function listLogFiles() {
  const logsDir = path.join(app.getPath('userData'), 'logs');
  const entries = await fs.readdir(logsDir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^app(?:-.+)?\.log$/.test(entry.name)) continue;
    const fullPath = path.join(logsDir, entry.name);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (!stat) continue;
    files.push({
      name: entry.name,
      path: fullPath,
      bytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      active: path.resolve(fullPath) === path.resolve(logPath)
    });
  }
  files.sort((a, b) => Number(b.active) - Number(a.active) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
  return {
    logsDir,
    activeLogPath: logPath,
    maxBytes: LOG_MAX_BYTES,
    keepFiles: LOG_KEEP_FILES,
    files
  };
}

async function clearOldLogFiles() {
  const snapshot = await listLogFiles();
  let removed = 0;
  for (const file of snapshot.files) {
    if (file.active) continue;
    await fs.rm(file.path, { force: true }).catch(() => {});
    removed += 1;
  }
  await logInfo('logs_clear_old', { removed });
  return { removed, ...(await listLogFiles()) };
}

async function appendCorrectionTrainingSample(documentId, pageNumber, page) {
  const correctedText = String(page?.corrected_text || '').trim();
  const ocrText = String(page?.ocr_text || '').trim();
  if (!correctedText || correctedText === ocrText) return;
  const doc = await library.getDocument(documentId);
  if (!doc) return;
  const trainingDir = path.join(app.getPath('userData'), 'training-data');
  await fs.mkdir(trainingDir, { recursive: true });
  const sample = {
    type: 'correction',
    createdAt: new Date().toISOString(),
    documentId: Number(documentId),
    pageNumber: Number(pageNumber),
    title: doc.title || '',
    author: doc.author || '',
    dynasty: doc.dynasty || '',
    version: doc.version || '',
    sourcePath: doc.source_path || '',
    ocrText,
    correctedText,
    confidence: page.ocr_confidence ?? null,
    blocks: Array.isArray(page.ocr_blocks) ? page.ocr_blocks : []
  };
  await fs.appendFile(path.join(trainingDir, 'corrections.jsonl'), `${JSON.stringify(sample)}\n`, 'utf8');
}

process.on('uncaughtExceptionMonitor', (error) => {
  logError('uncaught_exception', error);
});

process.on('unhandledRejection', (error) => {
  logError('unhandled_rejection', error);
});

async function writeSmokeResult(payload) {
  if (!process.env.GUJI_SMOKE_OUT) return;
  await fs.writeFile(process.env.GUJI_SMOKE_OUT, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForSmokePdfPreview(timeoutMs = 8000) {
  await mainWindow.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const startedAt = Date.now();
      const check = () => {
        const status = document.querySelector('#pdfPreviewStatus');
        if (!status || status.hidden) {
          resolve(true);
          return;
        }
        if (Date.now() - startedAt >= ${Number(timeoutMs)}) {
          resolve(false);
          return;
        }
        setTimeout(check, 80);
      };
      check();
    });
  `).catch(() => false);
}

async function captureUiScreenshots() {
  if (!process.env.GUJI_SCREENSHOT_DIR) return [];
  const screenshotDir = process.env.GUJI_SCREENSHOT_DIR;
  await fs.mkdir(screenshotDir, { recursive: true });

  const captures = [];
  const captureToFile = async (filePath) => {
    let lastPng = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const image = await mainWindow.capturePage();
      const png = image.toPNG();
      lastPng = png;
      if (png.length >= 1000) {
        await fs.writeFile(filePath, png);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    await fs.writeFile(filePath, lastPng || Buffer.alloc(0));
  };
  const runScript = async (label, script) => {
    try {
      return await mainWindow.webContents.executeJavaScript(script);
    } catch (error) {
      throw new Error(`UI screenshot step "${label}" failed: ${error.message}`);
    }
  };
  const pages = [
    ['reader', '校对工作台'],
    ['settings', '设置']
  ];

  for (const [page, label] of pages) {
    await runScript(`open ${page}`, `
      setActivePage(${JSON.stringify(page)});
      document.body.dataset.capturePage = ${JSON.stringify(label)};
    `);
    await runScript(`wait ${page} visible`, `
      new Promise((resolve) => {
        const expected = ${JSON.stringify(page)} + 'Page';
        const startedAt = Date.now();
        const check = () => {
          const active = document.querySelector('#' + expected);
          if (active && active.hidden === false) {
            resolve(true);
            return;
          }
          if (Date.now() - startedAt > 1800) {
            resolve(false);
            return;
          }
          setTimeout(check, 60);
        };
        check();
      });
    `);
    await waitForSmokePdfPreview();
    await wait(page === 'settings' ? 320 : 120);
    const filePath = path.join(screenshotDir, `${page}.png`);
    await captureToFile(filePath);
    captures.push(filePath);
    if (page === 'reader') {
      const menuOpened = await runScript('open library context menu', `
        const item = document.querySelector('.document-item');
        if (item) {
          const rect = item.getBoundingClientRect();
          item.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: rect.left + 24,
            clientY: rect.top + 24
          }));
          true;
        } else {
          false;
        }
      `);
      if (menuOpened) {
        await wait(120);
        const menuFilePath = path.join(screenshotDir, 'library-context-menu.png');
        await captureToFile(menuFilePath);
        captures.push(menuFilePath);
        await runScript('close library context menu', 'document.body.click();');
      }
      const fullscreenCaptured = await runScript('open reader fullscreen capture', `
        (async () => {
          if (typeof syncReaderFullscreenState !== 'function') return false;
          syncReaderFullscreenState(true);
          await new Promise((resolve) => setTimeout(resolve, 320));
          const button = document.querySelector('#readerFullscreenButton');
          const rect = button?.getBoundingClientRect?.();
          return Boolean(document.body.classList.contains('reader-fullscreen') && rect && rect.width >= 88 && rect.height >= 30);
        })();
      `);
      if (fullscreenCaptured) {
        const fullscreenPath = path.join(screenshotDir, 'reader-fullscreen.png');
        await captureToFile(fullscreenPath);
        captures.push(fullscreenPath);
        await runScript('exit reader fullscreen capture', `syncReaderFullscreenState(false);`);
      }
    }
    if (page === 'settings') {
      await runScript('scroll settings lower', `
        const settings = document.querySelector('.settings-shell');
        if (settings) settings.scrollTop = settings.scrollHeight;
      `);
      await wait(160);
      const lowerFilePath = path.join(screenshotDir, 'settings-storage-logs.png');
      await captureToFile(lowerFilePath);
      captures.push(lowerFilePath);
    }
  }

  if (process.env.GUJI_SMOKE_IMPORT_FILE) {
    const converterDialogCaptured = await runScript('open converter dialog', `
      (async () => {
        setActivePage('reader');
        const filePath = ${JSON.stringify(process.env.GUJI_SMOKE_IMPORT_FILE)};
        if (typeof openImportDialogWithFiles === 'function') {
          openImportDialogWithFiles([filePath]);
        } else {
          const summary = document.querySelector('#importFileSummary');
          const title = document.querySelector('#importTitle');
          if (summary) summary.textContent = '已选择：' + filePath;
          if (title) title.value = filePath.split(/[\\\\/]/).pop().replace(/\\.[^.]+$/i, '');
          document.querySelector('#importDialog')?.showModal();
        }
        await new Promise((resolve) => setTimeout(resolve, 900));
        return Boolean(document.querySelector('#documentConverterDialog')?.open);
      })();
    `);
    if (converterDialogCaptured) {
      await wait(300);
      const filePath = path.join(screenshotDir, 'document-converter-dialog.png');
      await captureToFile(filePath);
      captures.push(filePath);
    }
    const importDialogCaptured = await runScript('continue to import metadata dialog', `
      (async () => {
        if (document.querySelector('#documentConverterDialog')?.open && typeof continueDocumentConverterImport === 'function') {
          continueDocumentConverterImport();
        }
        await new Promise((resolve) => setTimeout(resolve, 260));
        return Boolean(document.querySelector('#importDialog')?.open);
      })();
    `);
    if (importDialogCaptured) {
      const filePath = path.join(screenshotDir, 'import-dialog.png');
      await captureToFile(filePath);
      captures.push(filePath);
      await runScript('close import dialog', `document.querySelector('#importDialog')?.close();`);

      const layoutPreviewCaptured = await runScript('import layout PDF document preview', `
        (async () => {
          const originalId = state.currentDocument?.id || null;
          window.__smokeOriginalDocumentId = originalId;
          const imported = await window.guji.documents.importPdf({
            files: [${JSON.stringify(process.env.GUJI_SMOKE_IMPORT_FILE)}],
            autoOcr: false,
            documentImportMode: 'layout-pdf',
            metadata: { title: 'Word 排版转换测试', author: '测试' }
          });
          const importedId = imported.find((item) => item.id && !item.error)?.id;
          if (!importedId) return false;
          await loadDocuments();
          await selectDocument(importedId, 1, 'reader');
          await new Promise((resolve) => setTimeout(resolve, 900));
          const preview = document.querySelector('#textSourcePreview');
          const canvas = document.querySelector('#pdfCanvas');
          return Boolean(state.currentDocument?.import_mode === 'layout-pdf' && preview?.hidden && canvas && !canvas.hidden);
        })();
      `);
      if (!layoutPreviewCaptured) {
        throw new Error('Layout PDF document preview smoke failed.');
      }
      await waitForSmokePdfPreview();
      await wait(120);
      const previewFilePath = path.join(screenshotDir, 'layout-pdf-preview.png');
      await captureToFile(previewFilePath);
      captures.push(previewFilePath);
      await runScript('restore original document after layout preview', `
        (async () => {
          if (window.__smokeOriginalDocumentId) {
            await selectDocument(window.__smokeOriginalDocumentId, 1, 'reader');
          }
        })();
      `);
    }
  }

  await runScript('open reader dark', `
    setActivePage('reader');
    applyTheme('dark');
  `);
  await waitForSmokePdfPreview();
  await wait(120);
  const darkFilePath = path.join(screenshotDir, 'reader-dark.png');
  await captureToFile(darkFilePath);
  captures.push(darkFilePath);

  await runScript('open settings dark', `setActivePage('settings');`);
  await wait(160);
  const settingsDarkFilePath = path.join(screenshotDir, 'settings-dark.png');
  await captureToFile(settingsDarkFilePath);
  captures.push(settingsDarkFilePath);

  const scanRulesDialogDarkCaptured = await runScript('open scan rules dark', `
    (async () => {
      setActivePage('reader');
      await new Promise((resolve) => setTimeout(resolve, 260));
      if (typeof beginOcrWithRuleReview === 'function') {
        beginOcrWithRuleReview();
      } else if (typeof openScanRulesDialog === 'function') {
        openScanRulesDialog();
      } else {
        document.querySelector('#scanRulesButton')?.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 320));
      return Boolean(document.querySelector('#scanRulesDialog')?.open);
    })();
  `);
  if (scanRulesDialogDarkCaptured) {
    const filePath = path.join(screenshotDir, 'scan-rules-dialog-dark.png');
    await captureToFile(filePath);
    captures.push(filePath);
    await runScript('close scan rules dark', `document.querySelector('#scanRulesDialog')?.close();`);
  }

  await runScript('restore light theme', `applyTheme('light');`);

  const scanRulesDialogCaptured = await runScript('open scan rules light', `
    (async () => {
      setActivePage('reader');
      await new Promise((resolve) => setTimeout(resolve, 260));
      if (typeof beginOcrWithRuleReview === 'function') {
        beginOcrWithRuleReview();
      } else if (typeof openScanRulesDialog === 'function') {
        openScanRulesDialog();
      } else {
        document.querySelector('#scanRulesButton')?.click();
      }
      await new Promise((resolve) => setTimeout(resolve, 320));
      return Boolean(document.querySelector('#scanRulesDialog')?.open);
    })();
  `);
  if (scanRulesDialogCaptured) {
    const filePath = path.join(screenshotDir, 'scan-rules-dialog.png');
    await captureToFile(filePath);
    captures.push(filePath);
    const regionMenuCaptured = await runScript('open scan region context menu', `
      const box = document.querySelector('.rule-box.include');
      if (box) {
        const rect = box.getBoundingClientRect();
        box.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect.left + Math.min(18, Math.max(6, rect.width / 2)),
          clientY: rect.top + Math.min(18, Math.max(6, rect.height / 2))
        }));
        !document.querySelector('#scanRegionContextMenu')?.hidden;
      } else {
        false;
      }
    `);
    if (regionMenuCaptured) {
      await wait(120);
      const menuFilePath = path.join(screenshotDir, 'scan-rules-region-menu.png');
      await captureToFile(menuFilePath);
      captures.push(menuFilePath);
      await runScript('close scan region context menu', 'closeScanRegionContextMenu();');
    }
    await runScript('open ocr profile dialog', `
      document.querySelector('#scanRulesDialog')?.close();
      openOcrProfileDialog({ documentIds: [state.currentDocument?.id].filter(Boolean) });
    `);
    await wait(420);
  }

  const profileDialogCaptured = await runScript('check ocr profile dialog', `
    Boolean(document.querySelector('#ocrProfileDialog')?.open);
  `);
  if (profileDialogCaptured) {
    const filePath = path.join(screenshotDir, 'ocr-profile-dialog.png');
    await captureToFile(filePath);
    captures.push(filePath);
    await runScript('close ocr profile dialog', `document.querySelector('#ocrProfileDialog')?.close();`);
  }

  const trainingDialogCaptured = await runScript('open training window', `
    (async () => {
      document.querySelector('#ocrProfileDialog')?.close();
      document.querySelector('#scanRulesDialog')?.close();
      document.querySelector('#importDialog')?.close();
      setActivePage('reader');
      if (typeof openTrainingDialog !== 'function') return false;
      await openTrainingDialog();
      await new Promise((resolve) => setTimeout(resolve, 360));
      return Boolean(window.guji?.training?.window);
    })();
  `);
  if (trainingDialogCaptured && trainingWindow && !trainingWindow.isDestroyed()) {
    const filePath = path.join(screenshotDir, 'training-dialog.png');
    const image = await trainingWindow.webContents.capturePage();
    await fs.writeFile(filePath, image.toPNG());
    captures.push(filePath);
    trainingWindow.close();
  }

  const searchCaptured = await runScript('perform sidebar search', `
    (async () => {
      setActivePage('reader');
      const input = document.querySelector('#searchInput');
      if (!input || typeof runSearch !== 'function') return { ok: false, reason: 'missing search input' };
      input.value = '大学';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const startedAt = Date.now();
      while (Date.now() - startedAt < 4000) {
        const countText = document.querySelector('#resultCount')?.textContent || '';
        const resultCount = document.querySelectorAll('#resultsList .result-item').length;
        const empty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
        if ((resultCount > 0 || empty) && !countText.includes('检索中')) {
          return { ok: true, resultCount, empty, countText };
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      const countText = document.querySelector('#resultCount')?.textContent || '';
      const resultCount = document.querySelectorAll('#resultsList .result-item').length;
      const empty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
      return { ok: false, resultCount, empty, countText };
    })();
  `);
  if (searchCaptured?.ok) {
    await runScript('wait sidebar search results', `
      new Promise((resolve) => {
        const startedAt = Date.now();
        const check = () => {
          const countText = document.querySelector('#resultCount')?.textContent || '';
          const hasResult = Boolean(document.querySelector('#resultsList .result-item'));
          const hasEmpty = Boolean(document.querySelector('#resultsList .ocr-block-empty'));
          if (hasResult || hasEmpty || !countText.includes('检索中') || Date.now() - startedAt > 2500) {
            resolve(true);
            return;
          }
          setTimeout(check, 80);
        };
        check();
      });
    `);
    const filePath = path.join(screenshotDir, 'sidebar-search.png');
    await captureToFile(filePath);
    captures.push(filePath);
    const jumpHighlighted = await runScript('click sidebar search result and verify highlight', `
      (async () => {
        const first = document.querySelector('#resultsList .result-item');
        if (!first) return false;
        first.click();
        await new Promise((resolve) => setTimeout(resolve, 700));
        const mark = document.querySelector('#readingView mark.search-hit');
        return Boolean(mark && mark.textContent.includes('大学') && !document.querySelector('#readingView')?.hidden);
      })();
    `);
    if (!jumpHighlighted) {
      throw new Error('Search result jump highlight smoke failed.');
    }
    const highlightFilePath = path.join(screenshotDir, 'search-jump-highlight.png');
    await captureToFile(highlightFilePath);
    captures.push(highlightFilePath);
    const categoryCaptured = await runScript('switch sidebar category card', `
      (async () => {
        document.querySelector('#railCategoryTab')?.click();
        await new Promise((resolve) => setTimeout(resolve, 500));
        const categoryCard = document.querySelector('#railCategoryCard');
        const searchCard = document.querySelector('#railSearchCard');
        return Boolean(
          categoryCard?.classList.contains('active')
          && !searchCard?.classList.contains('active')
          && getComputedStyle(categoryCard).display !== 'none'
          && getComputedStyle(searchCard).display === 'none'
        );
      })();
    `);
    if (!categoryCaptured) {
      throw new Error('Sidebar category card smoke failed.');
    }
    const categoryFilePath = path.join(screenshotDir, 'sidebar-category.png');
    await captureToFile(categoryFilePath);
    captures.push(categoryFilePath);
  } else {
    throw new Error(`Sidebar search smoke failed: ${JSON.stringify(searchCaptured)}`);
  }

  return captures;
}

async function runLargePdfUiResponsivenessSmoke(pdfPath) {
  return mainWindow.webContents.executeJavaScript(`
    (async () => {
      const pdfPath = ${JSON.stringify(pdfPath)};
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      let lastTick = performance.now();
      let maxTickGapMs = 0;
      let tickCount = 0;
      let stop = false;
      let maxIpcMs = 0;
      let ipcSamples = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        maxTickGapMs = Math.max(maxTickGapMs, now - lastTick);
        lastTick = now;
        tickCount += 1;
      }, 50);
      const ipcProbe = (async () => {
        while (!stop) {
          const started = performance.now();
          await window.guji.documents.list();
          maxIpcMs = Math.max(maxIpcMs, performance.now() - started);
          ipcSamples += 1;
          await sleep(120);
        }
      })();
      const started = performance.now();
      const imported = await window.guji.documents.importPdf({
        files: [pdfPath],
        autoOcr: false,
        metadata: {
          title: '千页竖排卡顿测试',
          author: '测试'
        }
      });
      const importedId = imported.find((item) => item.id && !item.error)?.id;
      if (importedId && typeof selectDocument === 'function') {
        await selectDocument(importedId, 1, 'reader');
        await sleep(900);
        if (typeof goToPage === 'function') {
          await goToPage(120);
          await sleep(900);
          await goToPage(260);
          await sleep(900);
        }
      }
      stop = true;
      clearInterval(timer);
      await ipcProbe.catch(() => {});
      return {
        importAndPreviewMs: Math.round(performance.now() - started),
        maxTickGapMs: Math.round(maxTickGapMs),
        tickCount,
        maxIpcMs: Math.round(maxIpcMs),
        ipcSamples,
        imported
      };
    })();
  `, true);

}

async function runUiInteractionSmoke() {
  const result = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const assert = (condition, message) => {
        if (!condition) throw new Error(message);
      };
      const dispatchPointer = (target, type, x, y, options = {}) => {
        const event = new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 11,
          pointerType: 'mouse',
          button: options.button ?? 0,
          buttons: type === 'pointerup' ? 0 : 1,
          clientX: x,
          clientY: y,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        });
        target.dispatchEvent(event);
      };
      const dispatchDrag = (target, x1, y1, x2, y2, options = {}) => {
        dispatchPointer(target, 'pointerdown', x1, y1, options);
        dispatchPointer(document.querySelector('#ruleCanvas'), 'pointermove', x2, y2, options);
        dispatchPointer(document.querySelector('#ruleCanvas'), 'pointerup', x2, y2, options);
      };
      const keydown = (key, options = {}) => {
        window.dispatchEvent(new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          key,
          code: options.code || key,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        }));
      };
      const keyup = (key, options = {}) => {
        window.dispatchEvent(new KeyboardEvent('keyup', {
          bubbles: true,
          cancelable: true,
          key,
          code: options.code || key,
          ctrlKey: Boolean(options.ctrlKey),
          shiftKey: Boolean(options.shiftKey),
          altKey: Boolean(options.altKey),
          metaKey: Boolean(options.metaKey)
        }));
      };
      const clickAt = (target, x, y) => {
        target.dispatchEvent(new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX: x,
          clientY: y
        }));
      };
      const contextMenu = (target, x, y) => {
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: x,
          clientY: y
        }));
      };
      const profile = () => getActiveScanProfile();
      const regions = () => profile().regions || [];

      setActivePage('reader');
      await sleep(250);
      assert(state.currentDocument, 'no current document for UI interaction smoke');
      setRailMode('category');
      await sleep(80);
      assert(document.querySelector('#railCategoryTab')?.classList.contains('active'), 'category side card tab did not activate');
      assert(document.querySelector('#railCategoryCard')?.classList.contains('active'), 'category side card did not show');
      assert(!document.querySelector('#railSearchCard')?.classList.contains('active'), 'search side card still occupies the rail in category mode');
      setRailMode('search');
      await sleep(80);
      assert(document.querySelector('#railSearchTab')?.classList.contains('active'), 'search side card tab did not activate');
      assert(document.querySelector('#railSearchCard')?.classList.contains('active'), 'search side card did not show');
      assert(!document.querySelector('#railCategoryCard')?.classList.contains('active'), 'category side card still occupies the rail in search mode');
      setRailMode('category');
      await sleep(80);
      openScanRulesDialog({
        initialRules: {
          enabled: true,
          defaultProfile: {
            id: '__default__',
            name: 'Default',
            action: 'scan',
            scope: 'all',
            direction: 'horizontal-ltr',
            regions: []
          },
          profiles: [{
            id: 'profile-main',
            name: 'Main rule',
            action: 'scan',
            scope: 'all',
            direction: 'horizontal-ltr',
            autoOrder: false,
            regions: []
          }]
        }
      });
      await sleep(250);
      assert(document.querySelector('#scanRulesDialog')?.open, 'scan rules dialog did not open');
      assert(state.scanRulesEditing.profiles.length === 1, 'default rule occupies user profile list');
      assert(document.querySelector('#scanRuleProfileSelect option')?.value === '-1', 'default rule option is not separate');
      assert(document.querySelector('#scanRuleProfileSelect')?.hidden, 'legacy profile dropdown is still visible');
      const workbench = document.querySelector('.rules-workbench');
      const groupPanel = document.querySelector('.rule-groups-panel');
      const canvasPanel = document.querySelector('.rule-canvas-section');
      const inspectorPanel = document.querySelector('.rule-inspector-panel');
      const pageDock = document.querySelector('.rule-page-overview-dock');
      assert(workbench && groupPanel && canvasPanel && inspectorPanel && pageDock, 'rule workbench four-area layout missing');
      const workbenchRect = workbench.getBoundingClientRect();
      const groupRect = groupPanel.getBoundingClientRect();
      const canvasPanelRect = canvasPanel.getBoundingClientRect();
      const inspectorRect = inspectorPanel.getBoundingClientRect();
      const pageDockRect = pageDock.getBoundingClientRect();
      assert(groupRect.right <= canvasPanelRect.left + 2 && canvasPanelRect.right <= inspectorRect.left + 2, 'rule panels are not left-center-right aligned');
      assert(pageDockRect.top >= workbenchRect.bottom - 2, 'page overview is not docked below the workbench');
      assert(canvasPanelRect.width > inspectorRect.width && canvasPanelRect.width > groupRect.width, 'PDF canvas is not the main rule-editing surface');
      assert([...document.querySelector('#scanRuleDirection').options].some((option) => option.textContent.includes('先从上至下，再从右至左')), 'direction selector is not using ordered direction labels');
      const scopeSelect = document.querySelector('#scanRuleScope');
      scopeSelect.value = 'current';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(document.querySelector('#scanRuleRangesField').hidden && document.querySelector('#scanRulePeriodFields').hidden, 'current-page scope still shows extra page fields');
      scopeSelect.value = 'range';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(!document.querySelector('#scanRuleRangesField').hidden && document.querySelector('#scanRulePeriodFields').hidden, 'range scope did not show only page range');
      scopeSelect.value = 'periodic';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);
      assert(document.querySelector('#scanRuleRangesField').hidden && !document.querySelector('#scanRulePeriodFields').hidden, 'periodic scope did not show only interval fields');
      scopeSelect.value = 'all';
      scopeSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);

      const canvas = document.querySelector('#ruleCanvas');
      const rect = canvas.getBoundingClientRect();
      let preview = document.querySelector('.rule-pdf-preview');
      for (let waitIndex = 0; waitIndex < 12 && (!preview || !preview.width || !preview.height); waitIndex += 1) {
        await sleep(80);
        preview = document.querySelector('.rule-pdf-preview');
      }
      assert(preview && preview.width > 0 && preview.height > 0, 'rule PDF preview canvas did not render');
      const surface = document.querySelector('.rule-canvas-content');
      const surfaceRect = surface.getBoundingClientRect();
      const previewRatio = preview.width / preview.height;
      const surfaceRatio = surfaceRect.width / surfaceRect.height;
      assert(Math.abs(surfaceRatio - previewRatio) < 0.04, 'rule PDF preview is vertically compressed or not preserving page ratio');
      dispatchDrag(canvas, surfaceRect.left + surfaceRect.width * 0.18, surfaceRect.top + surfaceRect.height * 0.18, surfaceRect.left + surfaceRect.width * 0.48, surfaceRect.top + surfaceRect.height * 0.48);
      await sleep(120);
      assert(regions().length === 1 && regions()[0].type === 'include', 'include region draw failed');
      assert(!document.querySelector('.scan-region-actions'), 'region list still exposes inline action controls');
      assert(getComputedStyle(document.querySelector('.region-summary-section')).display === 'none', 'region info is still shown in a fixed inspector area');
      const firstId = regions()[0].id;
      state.settings.infoKey = { code: 'KeyA', key: 'a', label: 'A' };
      state.settings.ruleInfoOpacity = 0.7;
      const firstInfoBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const firstInfoRect = firstInfoBox.getBoundingClientRect();
      dispatchPointer(firstInfoBox, 'pointerenter', firstInfoRect.left + firstInfoRect.width / 2, firstInfoRect.top + firstInfoRect.height / 2);
      dispatchPointer(firstInfoBox, 'pointermove', firstInfoRect.left + firstInfoRect.width / 2, firstInfoRect.top + firstInfoRect.height / 2);
      keydown('a', { code: 'KeyA' });
      await sleep(80);
      const tooltip = document.querySelector('#ruleInfoTooltip');
      assert(document.querySelector('#scanRulesDialog').contains(tooltip), 'rule info tooltip is not inside the modal top layer');
      assert(!tooltip.hidden && tooltip.textContent.includes('识别区'), 'rule info tooltip did not show with real hover plus info key');
      keyup('a', { code: 'KeyA' });
      await sleep(40);
      assert(document.querySelector('#ruleInfoTooltip').hidden, 'rule info tooltip did not hide after info key release');

      state.settings.excludeKey = { code: 'AltLeft', key: 'Alt', label: 'Alt' };
      state.settings.insideKey = { code: 'ShiftLeft', key: 'Shift', label: 'Shift' };
      syncSettingsControls();
      const firstBox = document.querySelector('.rule-box.include');
      const boxRect = firstBox.getBoundingClientRect();
      dispatchDrag(firstBox, boxRect.left + boxRect.width * 0.25, boxRect.top + boxRect.height * 0.25, boxRect.left + boxRect.width * 0.55, boxRect.top + boxRect.height * 0.55, { shiftKey: true, altKey: true });
      await sleep(120);
      assert(regions().some((region) => region.type === 'exclude'), 'nested exclude draw with custom key combination failed');

      const include = regions().find((region) => region.id === firstId);
      const beforeMove = { x: include.x, y: include.y, width: include.width, height: include.height };
      const moveBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const moveRect = moveBox.getBoundingClientRect();
      dispatchDrag(moveBox, moveRect.left + moveRect.width / 2, moveRect.top + moveRect.height / 2, moveRect.left + moveRect.width / 2 + 42, moveRect.top + moveRect.height / 2 + 28);
      await sleep(120);
      assert(Math.abs(include.x - beforeMove.x) > 0.01 || Math.abs(include.y - beforeMove.y) > 0.01, 'region move failed');

      const resizedBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const handle = resizedBox.querySelector('[data-handle="se"]');
      const resizeRect = handle.getBoundingClientRect();
      dispatchDrag(handle, resizeRect.left + 2, resizeRect.top + 2, resizeRect.left + 44, resizeRect.top + 36);
      await sleep(120);
      assert(include.width > beforeMove.width || include.height > beforeMove.height, 'region resize failed');

      const nudgeBefore = include.x;
      selectScanRegion(firstId);
      keydown('ArrowRight', { code: 'ArrowRight' });
      await sleep(80);
      assert(include.x > nudgeBefore, 'keyboard nudge failed');
      keydown('z', { code: 'KeyZ', ctrlKey: true });
      await sleep(80);
      const undoX = regions().find((region) => region.id === firstId).x;
      assert(Math.abs(undoX - nudgeBefore) < 0.002, 'rule undo failed');
      keydown('y', { code: 'KeyY', ctrlKey: true });
      await sleep(80);
      const redoX = regions().find((region) => region.id === firstId).x;
      assert(redoX > nudgeBefore, 'rule redo failed');
      const snapped = snapRegionGeometry({ x: 0.004, y: 0.004, width: 0.1, height: 0.1 }, profile(), '');
      assert(snapped.x === 0 && snapped.y === 0, 'snap guide failed');

      const menuBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const menuRect = menuBox.getBoundingClientRect();
      contextMenu(menuBox, menuRect.left + 12, menuRect.top + 12);
      await sleep(80);
      const directionSelect = document.querySelector('#scanRegionContextMenu select');
      directionSelect.value = 'vertical-ttb-rtl';
      directionSelect.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(regions().find((region) => region.id === firstId).direction === 'vertical-ttb-rtl', 'region context direction change failed');

      const afterDirectionBox = document.querySelector('[data-region-id="' + firstId + '"]');
      const afterDirectionRect = afterDirectionBox.getBoundingClientRect();
      contextMenu(afterDirectionBox, afterDirectionRect.left + 12, afterDirectionRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[0].click();
      await sleep(80);
      contextMenu(document.querySelector('[data-region-id="' + firstId + '"]'), afterDirectionRect.left + 12, afterDirectionRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[1].click();
      await sleep(120);
      assert(regions().length >= 3, 'region context copy/paste failed');
      const countBeforeBlankPaste = regions().length;
      const blankCanvasRect = canvas.getBoundingClientRect();
      const blankX = blankCanvasRect.left + blankCanvasRect.width * 0.72;
      const blankY = blankCanvasRect.top + blankCanvasRect.height * 0.68;
      contextMenu(canvas, blankX, blankY);
      await sleep(80);
      const blankMenu = document.querySelector('#scanRegionContextMenu');
      assert(!blankMenu?.hidden && blankMenu.querySelector('button')?.textContent.trim() === '粘贴框', 'blank canvas paste menu did not open');
      blankMenu.querySelector('button').click();
      await sleep(120);
      assert(regions().length === countBeforeBlankPaste + 1, 'blank canvas paste failed');

      const pasted = regions()[regions().length - 1];
      const layerBefore = Number(pasted.layer || 0);
      const pastedBox = document.querySelector('[data-region-id="' + pasted.id + '"]');
      const pastedRect = pastedBox.getBoundingClientRect();
      contextMenu(pastedBox, pastedRect.left + 12, pastedRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[4].click();
      await sleep(80);
      assert(Number(regions().find((region) => region.id === pasted.id).layer || 0) > layerBefore, 'layer move to top failed');

      const exclude = regions().find((region) => region.type === 'exclude');
      const excludeBox = document.querySelector('[data-region-id="' + exclude.id + '"]');
      const excludeRect = excludeBox.getBoundingClientRect();
      const countBeforeDelete = regions().length;
      contextMenu(excludeBox, excludeRect.left + 12, excludeRect.top + 12);
      await sleep(80);
      document.querySelectorAll('#scanRegionContextMenu button')[6].click();
      await sleep(120);
      assert(regions().length === countBeforeDelete - 1, 'region context delete failed');

      const zoomBefore = state.ruleZoom;
      canvas.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      }));
      await sleep(80);
      assert(state.ruleZoom > zoomBefore, 'rule canvas wheel zoom failed');
      assert(canvas.scrollWidth > canvas.clientWidth || canvas.scrollHeight > canvas.clientHeight, 'rule canvas zoom did not create a scrollable full-page workspace');
      document.querySelector('#rulePreviewZoomReset').click();
      await sleep(80);
      assert(state.ruleZoom === 1 && state.rulePanX === 0 && state.rulePanY === 0, 'rule zoom reset failed');

      document.querySelector('#rulePreviewPageInput').value = '2';
      document.querySelector('#rulePreviewPageInput').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(120);
      assert(state.rulePreviewPage === 2 && regions().length >= 2, 'rule preview page switch changed rules or failed');
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(120);
      assert(getActiveScanProfile().applied !== false, 'rule apply button did not apply active profile');
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length >= 2, 'page overview missing chips');
      document.querySelector('#rulePageSearch').value = '2';
      document.querySelector('#rulePageSearch').dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(80);
      assert([...document.querySelectorAll('#rulePageOverview .rule-page-chip')].every((chip) => chip.textContent.includes('2')), 'page overview search failed');
      document.querySelector('#rulePageSearch').value = '';
      document.querySelector('#rulePageSearch').dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#rulePageFilter').value = 'active';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length >= 2, 'page overview active-rule filter failed');
      document.querySelector('#rulePageFilter').value = 'default';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);
      assert(document.querySelectorAll('#rulePageOverview .rule-page-chip').length === 0, 'page overview default-rule filter failed');
      document.querySelector('#rulePageFilter').value = 'all';
      document.querySelector('#rulePageFilter').dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(80);

      const profileCard = document.querySelector('.rule-profile-card:not(.default)');
      const profileRect = profileCard.getBoundingClientRect();
      contextMenu(profileCard, profileRect.left + 18, profileRect.top + 18);
      await sleep(80);
      assert(!document.querySelector('#scanRuleProfileContextMenu')?.hidden, 'profile context menu did not open');
      assert(document.querySelectorAll('#scanRuleProfileContextMenu button').length >= 4, 'profile context menu is incomplete');
      document.body.click();
      await sleep(40);

      const profileCountBeforeCopy = state.scanRulesEditing.profiles.length;
      document.querySelector('#copyScanRuleProfileButton').click();
      await sleep(120);
      assert(state.scanRulesEditing.profiles.length === profileCountBeforeCopy + 1, 'profile copy failed');
      assert(state.scanRulesEditing.defaultProfile && state.scanRulesEditing.defaultProfile.id === '__default__', 'default profile missing after profile copy');
      document.querySelector('#scanRuleScope').value = 'range';
      document.querySelector('#scanRuleScope').dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelector('#scanRuleRanges').value = '2';
      document.querySelector('#scanRuleRanges').dispatchEvent(new Event('input', { bubbles: true }));
      const originalConfirm = window.confirm;
      window.confirm = () => false;
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(80);
      assert(getActiveScanProfile().applied === false, 'conflict cancel still applied profile');
      window.confirm = () => true;
      document.querySelector('#applyScanRuleProfileButton').click();
      await sleep(120);
      window.confirm = originalConfirm;
      assert(getActiveScanProfile().applied !== false, 'conflict overwrite did not apply profile');

      document.querySelector('#scanRulesDialog')?.close();
      await sleep(120);
      assert(highlightTextInEditor('明明德'), 'search hit highlight did not locate page text');
      assert(document.querySelector('#readingView mark.search-hit'), 'search hit mark missing in reading text');
      assert(document.querySelector('#correctionEditor').selectionEnd > document.querySelector('#correctionEditor').selectionStart, 'search jump did not select the hit in correction text');
      document.querySelector('#readerFullscreenButton').click();
      await sleep(120);
      assert(document.body.classList.contains('reader-fullscreen'), 'reader fullscreen class was not enabled');
      assert(getComputedStyle(document.querySelector('.library-rail')).display === 'none', 'library rail still visible in fullscreen');
      keydown('ArrowRight', { code: 'ArrowRight' });
      await sleep(120);
      assert(state.currentPage === 2, 'fullscreen right arrow did not turn page');
      keydown('1', { code: 'Digit1' });
      await sleep(50);
      assert(state.textMode === 'read', 'fullscreen number 1 did not switch to read mode');
      keydown('2', { code: 'Digit2' });
      await sleep(50);
      assert(state.textMode === 'correction', 'fullscreen number 2 did not switch to correction mode');
      keydown('3', { code: 'Digit3' });
      await sleep(50);
      assert(state.textMode === 'blocks', 'fullscreen number 3 did not switch to blocks mode');
      keydown('Escape', { code: 'Escape' });
      await sleep(120);
      assert(!document.body.classList.contains('reader-fullscreen'), 'fullscreen Escape did not exit');
      const workspaceBefore = document.querySelector('.workspace').getBoundingClientRect();
      document.querySelector('#libraryCollapseButton').click();
      await sleep(80);
      const workspaceCollapsed = document.querySelector('.workspace').getBoundingClientRect();
      assert(document.body.classList.contains('library-collapsed'), 'library rail did not enter collapsed mode');
      assert(workspaceCollapsed.width >= workspaceBefore.width - 1, 'workspace width changed unexpectedly when collapsing library rail');
      document.querySelector('#libraryCollapseButton').click();
      await sleep(80);
      const pdfZoomBefore = state.pdfZoom || 1;
      const pdfFrame = document.querySelector('#pdfFrame');
      const pdfRect = pdfFrame.getBoundingClientRect();
      pdfFrame.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
        clientX: pdfRect.left + pdfRect.width / 2,
        clientY: pdfRect.top + pdfRect.height / 2
      }));
      await sleep(80);
      assert((state.pdfZoom || 1) > pdfZoomBefore, 'PDF preview wheel zoom failed');
      await sleep(260);
      const renderedCanvas = document.querySelector('#pdfCanvas');
      const renderedRect = renderedCanvas.getBoundingClientRect();
      assert(renderedCanvas.width >= renderedRect.width * 1.5, 'PDF preview is not rendered with high-density pixels');
      setTextMode('correction');
      const layer = document.querySelector('#pdfHighlightLayer');
      const captureRect = renderedCanvas.getBoundingClientRect();
      dispatchPointer(layer, 'pointerdown', captureRect.left + captureRect.width * 0.18, captureRect.top + captureRect.height * 0.18, { shiftKey: true });
      dispatchPointer(layer, 'pointermove', captureRect.left + captureRect.width * 0.42, captureRect.top + captureRect.height * 0.3, { shiftKey: true });
      dispatchPointer(layer, 'pointerup', captureRect.left + captureRect.width * 0.42, captureRect.top + captureRect.height * 0.3, { shiftKey: true });
      await sleep(120);
      assert(document.querySelector('.training-capture-box'), 'training capture box did not appear');
      assert(document.querySelectorAll('.training-capture-handle').length >= 8, 'training capture box is missing edge/corner resize handles');
      const captureOkButton = document.querySelector('.training-capture-actions button');
      const captureOkRect = captureOkButton.getBoundingClientRect();
      dispatchPointer(captureOkButton, 'pointerdown', captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      await sleep(20);
      assert(!state.pdfPanDrag, 'training capture confirm button started PDF pan instead of staying clickable');
      dispatchPointer(captureOkButton, 'pointerup', captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      clickAt(captureOkButton, captureOkRect.left + captureOkRect.width / 2, captureOkRect.top + captureOkRect.height / 2);
      for (let waitIndex = 0; waitIndex < 12 && !state.training.pendingImageDataUrl; waitIndex += 1) {
        await sleep(160);
      }
      assert(state.training.pendingImageDataUrl.startsWith('data:image/png'), 'training capture did not create image data');
      assert(state.training.pendingCaptureMeta?.source?.rect?.width > 0, 'training capture did not record normalized source coordinates');
      assert(state.training.pendingCaptureMeta?.source?.pixelRect?.width > 0, 'training capture did not record high DPI pixel crop metadata');
      const trainingOpenResult = await window.guji.training.window.open();
      await sleep(360);
      assert(trainingOpenResult?.ok, 'training window did not open');
      assert(!document.querySelector('#trainingDialog')?.open, 'training should no longer open as an in-page dialog');
      assert(getComputedStyle(document.querySelector('#pdfFrame')).visibility !== 'hidden', 'PDF preview is hidden while training window is open');
      dispatchPointer(layer, 'pointerdown', captureRect.left + captureRect.width * 0.5, captureRect.top + captureRect.height * 0.38, { shiftKey: true, pointerId: 31 });
      dispatchPointer(layer, 'pointermove', captureRect.left + captureRect.width * 0.64, captureRect.top + captureRect.height * 0.48, { shiftKey: true, pointerId: 31 });
      dispatchPointer(layer, 'pointerup', captureRect.left + captureRect.width * 0.64, captureRect.top + captureRect.height * 0.48, { shiftKey: true, pointerId: 31 });
      await sleep(120);
      assert(document.querySelector('.training-capture-box'), 'training capture does not work while training window is open');
      const captureCancelButton = document.querySelectorAll('.training-capture-actions button')[1];
      const captureCancelRect = captureCancelButton.getBoundingClientRect();
      dispatchPointer(captureCancelButton, 'pointerdown', captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2, { pointerId: 32 });
      await sleep(20);
      assert(!state.pdfPanDrag, 'training capture cancel button started PDF pan instead of staying clickable');
      dispatchPointer(captureCancelButton, 'pointerup', captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2, { pointerId: 32 });
      clickAt(captureCancelButton, captureCancelRect.left + captureCancelRect.width / 2, captureCancelRect.top + captureCancelRect.height / 2);
      await sleep(80);
      assert(!document.querySelector('.training-capture-box'), 'training capture cancel button did not remove the capture box');
      const pendingTrainingCapture = await window.guji.training.capture.consume();
      assert(pendingTrainingCapture?.imageDataUrl?.startsWith('data:image/png'), 'training capture was not shared with training window');
      const resizer = document.querySelector('#proofreadResizer');
      const pdfPane = document.querySelector('.pdf-pane');
      const beforePaneWidth = pdfPane.getBoundingClientRect().width;
      const resizerRect = resizer.getBoundingClientRect();
      resizer.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: resizerRect.left + 2,
        clientY: resizerRect.top + 24
      }));
      resizer.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 1,
        clientX: resizerRect.left - 90,
        clientY: resizerRect.top + 24
      }));
      resizer.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        pointerType: 'mouse',
        button: 0,
        buttons: 0,
        clientX: resizerRect.left - 90,
        clientY: resizerRect.top + 24
      }));
      await sleep(120);
      const afterPaneWidth = pdfPane.getBoundingClientRect().width;
      assert(Math.abs(afterPaneWidth - beforePaneWidth) >= 1, 'proofread pane resize failed');

      return {
        ok: true,
        regions: regions().length,
        profiles: state.scanRulesEditing.profiles.length,
        ruleZoom: state.ruleZoom,
        pdfZoom: state.pdfZoom,
        previewPage: state.rulePreviewPage
      };
    })();
  `, true);

  if (trainingWindow && !trainingWindow.isDestroyed()) {
    result.trainingWindow = await trainingWindow.webContents.executeJavaScript(`
      (async () => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const assert = (condition, message) => {
          if (!condition) throw new Error(message);
        };
        const imageDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lZl2qQAAAABJRU5ErkJggg==';
        const dataset = await window.guji.training.datasets.create('training-image-menu-test');
        await window.guji.training.samples.upsert({
          datasetId: dataset.id,
          sample: {
            id: 'context-menu-sample',
            imageDataUrl,
            text: 'test',
            useForTraining: true
          }
        });
        await selectDataset(dataset.id);
        await sleep(180);
        const imageBox = document.querySelector('.sample-image.has-image');
        assert(imageBox, 'training sample image was not rendered');
        const rect = imageBox.getBoundingClientRect();
        imageBox.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: rect.left + 16,
          clientY: rect.top + 16
        }));
        await sleep(80);
        assert(!document.querySelector('#imageMenu')?.hidden, 'training image context menu did not open');
        document.querySelector('#imageMenu [data-action="clear"]').click();
        let sample = null;
        for (let waitIndex = 0; waitIndex < 16; waitIndex += 1) {
          await sleep(120);
          const refreshed = await window.guji.training.datasets.get(dataset.id);
          sample = refreshed.samples.find((item) => item.id === 'context-menu-sample');
          if (sample && !sample.imageFile && !sample.imageUrl) break;
        }
        assert(sample && !sample.imageFile && !sample.imageUrl, 'training sample image was not cleared');
        return { ok: true };
      })();
    `, true);
    trainingWindow.close();
  }

  return result;
}

async function runNativeRuleMouseSmoke() {
  const initialPayload = await mainWindow.webContents.executeJavaScript(`
    (async () => {
      try {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        setActivePage('reader');
        await sleep(150);
        openScanRulesDialog({
          initialRules: {
            enabled: true,
            defaultProfile: {
              id: '__default__',
              name: 'Default',
              action: 'scan',
              scope: 'all',
              direction: 'horizontal-ltr',
              regions: []
            },
            profiles: [{
              id: 'native-profile',
              name: 'Native mouse rule',
              action: 'scan',
              scope: 'all',
              direction: 'vertical-rtl',
              autoOrder: false,
              regions: [{
                id: 'native-region',
                type: 'include',
                x: 0.22,
                y: 0.22,
                width: 0.18,
                height: 0.16,
                order: 1,
                layer: 1,
                direction: 'vertical-rtl'
              }]
            }]
          }
        });
        await sleep(240);
        const box = document.querySelector('[data-region-id="native-region"]');
        const canvas = document.querySelector('#ruleCanvas');
        if (!box || !canvas) throw new Error('native smoke setup failed');
        const boxRect = box.getBoundingClientRect();
        const canvasRect = canvas.getBoundingClientRect();
        return {
          ok: true,
          rightClickX: Math.round(boxRect.left + Math.max(6, Math.min(18, boxRect.width / 2))),
          rightClickY: Math.round(boxRect.top + Math.max(6, Math.min(18, boxRect.height / 2))),
          canvasX: Math.round(canvasRect.left + canvasRect.width / 2),
          canvasY: Math.round(canvasRect.top + canvasRect.height / 2)
        };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
  if (!initialPayload?.ok) {
    throw new Error(`native setup failed: ${initialPayload?.error || 'unknown'}`);
  }
  const initial = initialPayload;

  mainWindow.webContents.sendInputEvent({
    type: 'mouseDown',
    x: initial.rightClickX,
    y: initial.rightClickY,
    button: 'right',
    clickCount: 1
  });
  mainWindow.webContents.sendInputEvent({
    type: 'mouseUp',
    x: initial.rightClickX,
    y: initial.rightClickY,
    button: 'right',
    clickCount: 1
  });
  await wait(180);

  const menuPayload = await mainWindow.webContents.executeJavaScript(`
    (() => {
      try {
        const menu = document.querySelector('#scanRegionContextMenu');
        if (!menu || menu.hidden) throw new Error('native right-click did not open region menu');
        const rect = menu.getBoundingClientRect();
        if (rect.width < 120 || rect.height < 120) throw new Error('native right-click menu has no visible size');
        const topElement = document.elementFromPoint(rect.left + 10, rect.top + 10);
        if (!menu.contains(topElement)) throw new Error('native right-click menu is covered by another layer');
        const zIndex = Number.parseInt(getComputedStyle(menu).zIndex, 10);
        if (!Number.isFinite(zIndex) || zIndex < 10000) throw new Error('native right-click menu z-index is below modal surface');
        const hasDirection = Boolean(menu.querySelector('select'));
        const labels = [...menu.querySelectorAll('button')].map((button) => button.textContent.trim());
        if (!hasDirection || !labels.includes('删除识别区') || !labels.includes('复制框')) {
          throw new Error('native right-click menu missing rule actions');
        }
        closeScanRegionContextMenu();
        return { ok: true, visible: true, width: Math.round(rect.width), height: Math.round(rect.height), zIndex, labels };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
  if (!menuPayload?.ok) {
    throw new Error(`native right-click failed: ${menuPayload?.error || 'unknown'}`);
  }
  const menuResult = menuPayload;

  mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: initial.canvasX, y: initial.canvasY });
  for (let index = 0; index < 30; index += 1) {
    mainWindow.webContents.sendInputEvent({
      type: 'mouseWheel',
      x: initial.canvasX,
      y: initial.canvasY,
      deltaY: 220,
      deltaX: 0
    });
    await wait(35);
  }
  await wait(100);

  const drawPoint = await mainWindow.webContents.executeJavaScript(`
    (() => {
      const canvas = document.querySelector('#ruleCanvas');
      const rect = canvas.getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2 + 28),
        y: Math.round(rect.top + rect.height / 2 + 28),
        zoom: state.ruleZoom
      };
    })();
  `, true);
  mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: drawPoint.x, y: drawPoint.y });
  mainWindow.webContents.sendInputEvent({ type: 'mouseDown', x: drawPoint.x, y: drawPoint.y, button: 'left', clickCount: 1 });
  mainWindow.webContents.sendInputEvent({ type: 'mouseMove', x: drawPoint.x + 5, y: drawPoint.y + 5 });
  mainWindow.webContents.sendInputEvent({ type: 'mouseUp', x: drawPoint.x + 5, y: drawPoint.y + 5, button: 'left', clickCount: 1 });
  await wait(180);

  const precisionPayload = await mainWindow.webContents.executeJavaScript(`
    (() => {
      try {
        const profile = getActiveScanProfile();
        const region = profile.regions.at(-1);
        if (!region || region.id === 'native-region') throw new Error('native fine draw did not create a region');
        if (region.width >= 0.01 || region.height >= 0.01) {
          throw new Error('native fine draw region is still too coarse: zoom=' + state.ruleZoom + ', width=' + region.width + ', height=' + region.height);
        }
        const box = document.querySelector('[data-region-id="' + region.id + '"]');
        const rect = box.getBoundingClientRect();
        if (rect.width > 34 || rect.height > 34) {
          throw new Error('native fine draw box renders too large after zoom');
        }
        document.querySelector('#scanRulesDialog')?.close();
        return {
          ok: true,
          zoom: state.ruleZoom,
          regionWidth: region.width,
          regionHeight: region.height,
          boxWidth: Math.round(rect.width),
          boxHeight: Math.round(rect.height)
        };
      } catch (error) {
        return { ok: false, error: error.message, stack: error.stack };
      }
    })();
  `, true);
  if (!precisionPayload?.ok) {
    throw new Error(`native precision failed: ${precisionPayload?.error || 'unknown'}`);
  }
  const precisionResult = precisionPayload;

  return {
    ok: true,
    menu: menuResult,
    precision: precisionResult
  };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1160,
    minHeight: 700,
    backgroundColor: '#f4f5f7',
    title: '古籍检索',
    show: !isSmokeRun || isScreenshotSmoke,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  if (isSmokeRun) {
    mainWindow.webContents.once('did-finish-load', async () => {
      let smokeStep = 'start';
      try {
        smokeStep = 'title';
        const title = await mainWindow.webContents.executeJavaScript('document.title');
        const payload = { ok: true, title };
        if (process.env.GUJI_SMOKE_LARGE_PDF) {
          smokeStep = 'largePdfUi';
          payload.largePdfUi = await runLargePdfUiResponsivenessSmoke(process.env.GUJI_SMOKE_LARGE_PDF);
        }
        if (process.env.GUJI_SMOKE_UI_INTERACTIONS === '1') {
          smokeStep = 'uiInteractions';
          payload.uiInteractions = await runUiInteractionSmoke();
          smokeStep = 'nativeRuleMouse';
          payload.nativeRuleMouse = await runNativeRuleMouseSmoke();
        }
        smokeStep = 'screenshots';
        const screenshots = await captureUiScreenshots();
        if (screenshots.length) {
          payload.screenshots = screenshots;
        }
        if (process.env.GUJI_SMOKE_PDF) {
          smokeStep = 'pdf';
          const pages = await extractTextFromPdf(process.env.GUJI_SMOKE_PDF);
          if (process.env.GUJI_SMOKE_PDF_EXPECT && !pages.join('\n').includes(process.env.GUJI_SMOKE_PDF_EXPECT)) {
            throw new Error('Packaged PDF extraction smoke check did not find expected text.');
          }
          payload.pdfPages = pages.length;
          payload.pdfSample = (pages[0] || '').slice(0, 40);
        }
        if (process.env.GUJI_SMOKE_IMAGE_INPUT && process.env.GUJI_SMOKE_IMAGE_OUTPUT) {
          smokeStep = 'imagePdf';
          const imageInputs = process.env.GUJI_SMOKE_IMAGE_INPUT.split(path.delimiter).filter(Boolean);
          payload.imagePdf = await convertImagesToPdf(imageInputs, process.env.GUJI_SMOKE_IMAGE_OUTPUT);
        }
        if (process.env.GUJI_SMOKE_IMAGE_INPUT && process.env.GUJI_SMOKE_IMAGE_AUTO === '1') {
          smokeStep = 'imagePdfAuto';
          const imageInputs = process.env.GUJI_SMOKE_IMAGE_INPUT.split(path.delimiter).filter(Boolean);
          payload.imagePdfAuto = await mainWindow.webContents.executeJavaScript(`
            window.guji.images.convertToPdf(${JSON.stringify(imageInputs)}, '', { auto: true })
          `);
        }
        if (process.env.GUJI_SMOKE_OCR_PDF) {
          smokeStep = 'ocrPdf';
          const pages = await ocrService.ocrPdf(process.env.GUJI_SMOKE_OCR_PDF, { extractionMode: 'fullPage' });
          const text = pages.map(pageText).join('\n');
          if (process.env.GUJI_SMOKE_OCR_EXPECT && !text.includes(process.env.GUJI_SMOKE_OCR_EXPECT)) {
            throw new Error('Packaged OCR smoke check did not find expected text.');
          }
          payload.ocrPages = pages.length;
          payload.ocrSample = pageText(pages[0]).slice(0, 40);
          payload.ocrBlocks = Array.isArray(pages[0]?.blocks) ? pages[0].blocks.length : 0;
          await ocrService.shutdown();
        }
        await writeSmokeResult(payload);
        console.log(JSON.stringify(payload));
        app.quit();
      } catch (error) {
        await writeSmokeResult({ ok: false, step: smokeStep, error: error.message, stack: error.stack });
        console.error(error);
        app.exit(1);
      }
    });
  }
}

function openTrainingWindow() {
  if (trainingWindow && !trainingWindow.isDestroyed()) {
    if (trainingWindow.isMinimized()) trainingWindow.restore();
    trainingWindow.show();
    trainingWindow.focus();
    return { ok: true, reused: true };
  }

  trainingWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 760,
    minHeight: 500,
    backgroundColor: '#f4f5f7',
    title: '训练与数据集',
    show: false,
    frame: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  trainingWindow.loadFile(path.join(__dirname, '..', 'renderer', 'training-window.html'));
  trainingWindow.once('ready-to-show', () => {
    if (!trainingWindow || trainingWindow.isDestroyed()) return;
    trainingWindow.show();
    trainingWindow.focus();
  });
  trainingWindow.on('closed', () => {
    trainingWindow = null;
  });
  return { ok: true, reused: false };
}

function dialogParentWindow(event) {
  return BrowserWindow.fromWebContents(event?.sender) || mainWindow;
}

async function initialize() {
  configureAppPaths();
  const userData = app.getPath('userData');
  const migration = await migrateLegacyUserDataIfNeeded(userData);
  await fs.mkdir(userData, { recursive: true });
  await initLog();
  if (migration) await logInfo('legacy_user_data_migrated', migration);
  await fs.writeFile(path.join(userData, APP_DATA_MARKER), 'GujiSearch app-owned data root\n', 'utf8');
  const rootDir = path.join(app.getPath('userData'), 'library');
  library = new LibraryDatabase(rootDir);
  ocrPackageManager = new OcrPackageManager(userData);
  await ocrPackageManager.init();
  documentConverterManager = new DocumentConverterManager(userData);
  await documentConverterManager.init();
  trainingManager = new TrainingManager(userData, {
    bundledPackageDir: resolveBundledTrainingPackageDir(),
    installBundledPackage: app.isPackaged && process.env.GUJI_DISABLE_BUNDLED_TRAINING !== '1'
  });
  await trainingManager.init();
  ocrService = new OcrRouterService(ocrPackageManager);
  await library.init();
  const recovered = await library.recoverInterruptedOcrTasks();
  if (recovered?.recovered) {
    await logInfo('ocr_recovered_interrupted_tasks', recovered);
  }
}

function scheduleSearchIndexMaintenance() {
  if (!library?.searchIndexRebuildPending) return;
  setTimeout(async () => {
    if (!library || appIsQuitting) return;
    let lastLogged = 0;
    try {
      await logInfo('search_index_rebuild_start');
      const result = await library.rebuildSearchIndexBatched({
        progress: ({ processed, total }) => {
          const now = Date.now();
          if (now - lastLogged < 10000 && processed < total) return;
          lastLogged = now;
          logInfo('search_index_rebuild_progress', { processed, total });
        },
        shouldCancel: () => appIsQuitting
      });
      await logInfo('search_index_rebuild_done', result);
    } catch (error) {
      await logError('search_index_rebuild_failed', error);
    }
  }, 1500).unref?.();
}

function hasUsefulText(pages) {
  const textLength = pages.reduce((sum, page) => sum + pageText(page).replace(/\s/g, '').length, 0);
  return textLength >= Math.max(8, pages.length * 2);
}

function pageText(page) {
  if (page && typeof page === 'object') return String(page.text || page.ocr_text || '');
  return String(page || '');
}

function isSupportedImagePath(filePath) {
  return /\.(png|jpe?g|jfif|bmp|gif|webp|tiff?|avif|heic|heif)$/i.test(String(filePath || ''));
}

function naturalFileSort(a, b) {
  return String(a).localeCompare(String(b), 'zh-Hans-CN', {
    numeric: true,
    sensitivity: 'base'
  });
}

async function convertImagesToPdf(imagePaths = [], outputPath) {
  const files = [...new Set(imagePaths.map((item) => String(item || '').trim()).filter(isSupportedImagePath))]
    .sort(naturalFileSort);
  if (!files.length) {
    throw new Error('请选择 PNG、JPG、BMP、GIF 或 WebP 图片。');
  }
  if (!outputPath || path.extname(outputPath).toLowerCase() !== '.pdf') {
    throw new Error('输出文件必须是 PDF。');
  }

  const pdf = await PDFDocument.create();
  for (const filePath of files) {
    const ext = path.extname(filePath).toLowerCase();
    const sourceBytes = await fs.readFile(filePath);
    let image;
    if (ext === '.jpg' || ext === '.jpeg') {
      image = await pdf.embedJpg(sourceBytes);
    } else if (ext === '.png') {
      image = await pdf.embedPng(sourceBytes);
    } else {
      const decoded = nativeImage.createFromPath(filePath);
      if (decoded.isEmpty()) {
        throw new Error(`图片无法读取：${path.basename(filePath)}`);
      }
      image = await pdf.embedPng(decoded.toPNG());
    }

    const maxPageSide = 1800;
    const scale = Math.min(1, maxPageSide / Math.max(image.width, image.height));
    const width = Math.max(1, image.width * scale);
    const height = Math.max(1, image.height * scale);
    const page = pdf.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const bytes = await pdf.save({ useObjectStreams: true });
  await fs.writeFile(outputPath, Buffer.from(bytes));
  return {
    pdfPath: outputPath,
    pageCount: files.length
  };
}

async function cleanupAutoGeneratedImagePdf(filePath) {
  const targetPath = path.resolve(String(filePath || ''));
  const importDir = path.resolve(path.join(app.getPath('userData'), 'image-pdf-imports'));
  if (!targetPath.startsWith(`${importDir}${path.sep}`)) return;
  await fs.rm(targetPath, { force: true }).catch(() => {});
}

function sendOcrProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ocr:progress', payload);
  }
}

function sendOcrPackageProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ocrPackage:progress', payload);
  }
}

function sendDocumentConverterProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('documentConverter:progress', payload);
  }
}

function sendTrainingProgress(payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('training:progress', payload);
    }
  }
}

function sendDocumentImportProgress(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('documentImport:progress', payload);
  }
}

function createOcrControl(documentId) {
  if (ocrControls.has(documentId)) {
    throw new Error('这份资料已有 OCR 任务正在运行。');
  }
  const control = {
    state: 'running',
    waiters: [],
    shouldCancel() {
      return this.state === 'cancelled';
    },
    async waitIfPaused() {
      while (this.state === 'paused') {
        await new Promise((resolve) => this.waiters.push(resolve));
      }
    },
    setState(nextState) {
      this.state = nextState;
      const waiters = this.waiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  };
  ocrControls.set(documentId, control);
  return control;
}

function getOcrControl(documentId) {
  return ocrControls.get(Number(documentId));
}

function queuedOcrJob(documentId) {
  const id = Number(documentId);
  return ocrQueue.find((job) => job.documentId === id) || null;
}

function runOcrQueue() {
  if (appIsQuitting) return;
  if (ocrQueuePumpScheduled) return;
  ocrQueuePumpScheduled = true;

  queueMicrotask(() => {
    ocrQueuePumpScheduled = false;
    if (appIsQuitting) return;
    while (ocrQueue.length && ocrControls.size < OCR_MAX_CONCURRENCY) {
      const job = ocrQueue.shift();
      runOcrForDocument(job.documentId, job.options)
        .catch((error) => logError('ocr_queue_job_failed', error, { documentId: job.documentId }))
        .finally(() => runOcrQueue());
    }
  });
}

async function enqueueOcrForDocument(documentId, options = {}) {
  if (appIsQuitting) {
    throw new Error('应用正在退出，不能启动新的 OCR 任务。');
  }
  const id = Number(documentId);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error('资料编号无效。');
  }
  if (ocrControls.has(id) || queuedOcrJob(id)) {
    throw new Error('这份资料已经有 OCR 任务正在运行或等待运行。');
  }
  await library.setDocumentStatus(id, 'ocr_queued');
  await logInfo('ocr_enqueue', {
    documentId: id,
    packageId: options.packageId || '',
    profileId: options.profileId || '',
    profileName: options.profileName || '',
    pageRanges: options.pageRanges || ''
  });
  sendOcrProgress({
    documentId: id,
    stage: 'ocr_queued',
    message: ocrControls.size >= OCR_MAX_CONCURRENCY
      ? `已加入 OCR 后台队列，当前 ${ocrControls.size}/${OCR_MAX_CONCURRENCY} 个任务运行中`
      : '已加入 OCR 后台队列，准备开始'
  });
  ocrQueue.push({ documentId: id, options });
  runOcrQueue();
  return library.getDocument(id);
}

async function markOcrErrors(documentId, errors = []) {
  for (const error of errors) {
    if (Array.isArray(error.pageNumbers) && error.pageNumbers.length) {
      await library.markOcrPages(documentId, error.pageNumbers, 'failed', error.message);
    } else {
      await library.markOcrPageRange(documentId, error.startPage, error.pageCount, 'failed', error.message);
    }
  }
}

function successfulOcrPageCount(documentId) {
  const row = library.get(`
    SELECT COUNT(*) AS count
    FROM pages
    WHERE document_id = ?
      AND (
        LENGTH(TRIM(COALESCE(ocr_text, ''))) > 0
        OR LENGTH(TRIM(COALESCE(corrected_text, ''))) > 0
        OR ocr_status IN ('ready', 'empty', 'skipped')
      );
  `, [documentId]);
  return Number(row?.count || 0);
}

async function markMissingPagesAfterOcrFailure(documentId, pageCount, errorMessage) {
  const total = Number(pageCount || 0);
  if (!Number.isInteger(total) || total < 1) return [];
  const rows = library.all('SELECT page_number FROM pages WHERE document_id = ?;', [documentId]);
  const existing = new Set(rows.map((row) => Number(row.page_number)));
  const missing = [];
  for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
    if (!existing.has(pageNumber)) missing.push(pageNumber);
  }
  if (missing.length) {
    await library.markOcrPages(documentId, missing, 'failed', errorMessage || 'OCR 任务中断，页面未完成');
  }
  return missing;
}

async function markSkippedByPageMap(documentId, pageMap = [], totalPages = 0) {
  const total = Number(totalPages || 0);
  if (!total || !Array.isArray(pageMap) || !pageMap.length) return;
  const scanned = new Set(pageMap.map((pageNumber) => Number(pageNumber)));
  const skipped = [];
  for (let pageNumber = 1; pageNumber <= total; pageNumber += 1) {
    if (!scanned.has(pageNumber)) skipped.push(pageNumber);
  }
  if (skipped.length) {
    await library.markOcrPages(documentId, skipped, 'skipped', '扫描规则已跳过');
  }
}

function shouldPersistOcrCheckpoint(documentId, lastPage = 0, force = false) {
  const id = Number(documentId);
  const now = Date.now();
  const state = ocrPersistState.get(id) || { lastPage: 0, lastPersistAt: 0 };
  const pageDelta = Math.abs(Number(lastPage || 0) - Number(state.lastPage || 0));
  const timeDelta = now - Number(state.lastPersistAt || 0);
  const shouldPersist = force
    || !state.lastPersistAt
    || pageDelta >= OCR_CHECKPOINT_PERSIST_PAGES
    || timeDelta >= OCR_CHECKPOINT_PERSIST_MS;
  if (shouldPersist) {
    ocrPersistState.set(id, { lastPage: Number(lastPage || 0), lastPersistAt: now });
  }
  return shouldPersist;
}

function buildEffectiveScanRules(doc, options = {}) {
  const baseRules = normalizeScanRules(doc.scan_rules || {});
  if (!options.pageRanges && !options.scanRegions) return doc.scan_rules || null;
  const overrideProfile = {
    id: `adhoc-${Date.now()}`,
    name: '本次 OCR 范围',
    action: 'scan',
    scope: options.pageRanges ? 'range' : 'all',
    ranges: String(options.pageRanges || ''),
    direction: baseRules.direction || 'horizontal-ltr-ttb',
    autoOrder: baseRules.autoOrder !== false,
    regions: Array.isArray(options.scanRegions) ? options.scanRegions : []
  };
  return {
    ...baseRules,
    enabled: true,
    limitRanges: options.pageRanges ? String(options.pageRanges || '') : baseRules.limitRanges || '',
    profiles: Array.isArray(options.scanRegions) && options.scanRegions.length
      ? [...(baseRules.profiles || []), overrideProfile]
      : (baseRules.profiles || [])
  };
}

function resolveWritingDirection(options = {}, scanRules = null) {
  if (scanRules?.enabled) {
    const normalized = normalizeScanRules(scanRules);
    const profile = Array.isArray(normalized.profiles) ? normalized.profiles[0] : null;
    return profile?.direction || normalized.direction || options.writingDirection || 'horizontal-ltr-ttb';
  }
  return options.writingDirection || 'horizontal-ltr-ttb';
}

function normalizeManualRegion(region = {}) {
  const x = Math.max(0, Math.min(0.99, Number(region.x || 0)));
  const y = Math.max(0, Math.min(0.99, Number(region.y || 0)));
  const width = Math.max(0.01, Math.min(1 - x, Number(region.width || 0.01)));
  const height = Math.max(0.01, Math.min(1 - y, Number(region.height || 0.01)));
  return {
    id: `manual-${Date.now()}`,
    type: 'include',
    label: '局部识别',
    order: 1,
    x,
    y,
    width,
    height
  };
}

function averageScore(blocks = []) {
  const scores = (Array.isArray(blocks) ? blocks : [])
    .map((block) => Number(block?.score))
    .filter((score) => Number.isFinite(score));
  if (!scores.length) return null;
  return scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

async function writeSearchablePdf(filePath, doc, pages) {
  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  try {
    const html = buildExportHtml(doc, pages);
    await pdfWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const data = await pdfWindow.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: {
        marginType: 'custom',
        top: 32,
        bottom: 32,
        left: 28,
        right: 28
      }
    });
    await fs.writeFile(filePath, data);
  } finally {
    if (!pdfWindow.isDestroyed()) pdfWindow.destroy();
  }
}

async function resolveOcrProfileOptions(payload = {}) {
  const packageId = String(payload.packageId || payload.ocrPackageId || '').trim();
  if (!packageId) return {};
  if (trainingManager && isTrainedOcrPackageId(packageId)) {
    return trainingManager.resolveTrainedOcrProfileOptions(
      packageId,
      payload.profileId || payload.ocrProfileId || '',
      payload.ocrMode || payload.mode || 'balanced',
      ocrPackageManager
    );
  }
  const replacementOptions = trainingManager
    ? await trainingManager.resolveReplacementForBasePackage(
      packageId,
      payload.ocrMode || payload.mode || 'balanced',
      ocrPackageManager
    )
    : null;
  if (replacementOptions) return replacementOptions;
  const info = await ocrPackageManager.getInstalledInfo(packageId);
  if (!info.installed || !info.canActivate) {
    throw new Error('请先下载安装所选 OCR 识别能力。');
  }
  return ocrPackageManager.resolveProfileOptions(
    packageId,
    payload.profileId || payload.ocrProfileId || '',
    payload.ocrMode || payload.mode || 'balanced'
  );
}

async function runOcrForRegion(payload = {}) {
  const documentId = Number(payload.documentId);
  const pageNumber = Number(payload.pageNumber);
  const doc = await library.getDocument(documentId);
  if (!doc || !doc.stored_pdf_path) {
    throw new Error('没有可识别的 PDF。');
  }
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error('页码无效。');
  }
  if (ocrControls.has(documentId)) {
    throw new Error('这份资料已有 OCR 任务正在运行。');
  }

  const region = normalizeManualRegion(payload.region || {});
  const scanRules = {
    ...(doc.scan_rules || {}),
    enabled: true,
    scope: 'range',
    ranges: String(pageNumber),
    regions: [region]
  };
  const pages = await ocrService.ocrPdf(doc.stored_pdf_path, {
    extractionMode: 'fullPage',
    parser: 'multi_para',
    angle: true,
    maxSideLen: 1600,
    scanRules
  }, (progress) => {
    sendOcrProgress({ documentId, ...progress, message: progress.message || '局部识别中' });
  });
  const page = pages[pageNumber - 1] || {};
  const text = cleanDisplayText(pageText(page));
  if (!text) {
    throw new Error('框选区域没有识别到文本。');
  }
  return {
    text,
    block: {
      index: 0,
      text,
      end: '\n',
      score: averageScore(page.blocks),
      bounds: {
        x: Math.round(region.x * 1000),
        y: Math.round(region.y * 1000),
        width: Math.round(region.width * 1000),
        height: Math.round(region.height * 1000)
      },
      pageWidth: 1000,
      pageHeight: 1000
    }
  };
}

async function runOcrForDocument(documentId, options = {}) {
  documentId = Number(documentId);
  const control = createOcrControl(documentId);

  try {
    const doc = await library.getDocument(documentId);
    if (!doc || !doc.stored_pdf_path) {
      throw new Error('没有可识别的 PDF。');
    }
    await library.setDocumentStatus(documentId, 'ocr_running');
    ocrPersistState.set(documentId, { lastPage: 0, lastPersistAt: 0 });
    await logInfo('ocr_start', {
      documentId,
      packageId: options.packageId || '',
      profileId: options.profileId || '',
      profileName: options.profileName || '',
      maxSideLen: options.maxSideLen || '',
      chunkMaxPages: options.chunkMaxPages || ''
    });
    sendOcrProgress({ documentId, stage: 'ocr_start', message: '开始 OCR' });

    const effectiveScanRules = buildEffectiveScanRules(doc, options);
    const scanRulesEnabled = Boolean(effectiveScanRules?.enabled);
    const mergePages = Boolean(options.mergePages || options.pageRanges);
    const pages = await ocrService.ocrPdf(doc.stored_pdf_path, {
      ...options,
      forceChunk: true,
      chunkMaxPages: options.chunkMaxPages || 10,
      chunkDelayMs: Number.isFinite(Number(options.chunkDelayMs)) ? Number(options.chunkDelayMs) : 80,
      shouldCancel: () => control.shouldCancel(),
      waitIfPaused: () => control.waitIfPaused(),
      scanRules: effectiveScanRules,
      writingDirection: resolveWritingDirection(options, effectiveScanRules),
      onChunkDone: scanRulesEnabled
        ? async (chunk) => {
          const lastPage = (chunk.pageNumbers || [])[chunk.pageNumbers.length - 1] || chunk.startPage + chunk.pageCount - 1;
          const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
          await library.upsertSpecificPages(documentId, chunk.pageNumbers || [], chunk.pages || [], '', {
            durationMs: chunk.durationMs,
            persist
          });
          sendOcrProgress({
            documentId,
            stage: 'ocr_checkpoint',
            processed: lastPage,
            total: doc.page_count || 0,
            pageNumbers: chunk.pageNumbers || [],
            startPage: (chunk.pageNumbers || [])[0] || chunk.startPage,
            endPage: lastPage,
            message: `已保存到第 ${lastPage} 页`
          });
          await logInfo('ocr_checkpoint', {
            documentId,
            startPage: (chunk.pageNumbers || [])[0] || chunk.startPage,
            endPage: lastPage,
            pageNumbers: chunk.pageNumbers || [],
            durationMs: chunk.durationMs || 0,
            persisted: persist
          });
        }
        : async (chunk) => {
          const lastPage = chunk.startPage + chunk.pageCount - 1;
          const persist = shouldPersistOcrCheckpoint(documentId, lastPage);
          await library.upsertPageBatch(documentId, chunk.startPage, chunk.pages || [], '', {
            durationMs: chunk.durationMs,
            persist
          });
          sendOcrProgress({
            documentId,
            stage: 'ocr_checkpoint',
            processed: lastPage,
            total: doc.page_count || 0,
            pageNumbers: [],
            startPage: chunk.startPage,
            endPage: lastPage,
            message: `已保存到第 ${lastPage} 页`
          });
          await logInfo('ocr_checkpoint', {
            documentId,
            startPage: chunk.startPage,
            endPage: lastPage,
            durationMs: chunk.durationMs || 0,
            persisted: persist
          });
        },
      onChunkError: scanRulesEnabled
        ? async (chunk) => {
          await library.markOcrPages(documentId, chunk.pageNumbers || [], 'failed', chunk.error?.message || 'OCR 分段失败');
          await logError('ocr_chunk_failed', chunk.error, {
            documentId,
            pageNumbers: chunk.pageNumbers || []
          });
        }
        : async (chunk) => {
          await library.markOcrPageRange(documentId, chunk.startPage, chunk.pageCount, 'failed', chunk.error?.message || 'OCR 分段失败');
          await logError('ocr_chunk_failed', chunk.error, {
            documentId,
            startPage: chunk.startPage,
            pageCount: chunk.pageCount
          });
        }
    }, (progress) => {
      sendOcrProgress({ documentId, ...progress });
    });
    const errors = Array.isArray(pages.ocrErrors) ? pages.ocrErrors : [];
    if (scanRulesEnabled && Array.isArray(pages.pageMap) && !options.pageRanges && !options.scanRegions) {
      await markSkippedByPageMap(documentId, pages.pageMap, pages.totalPages || doc.page_count);
    }
    await markOcrErrors(documentId, errors);
    const remainingIssues = await library.getOcrIssues(documentId);
    await library.setDocumentStatus(documentId, remainingIssues.length ? 'ocr_partial' : 'ready');
    await logInfo('ocr_done', {
      documentId,
      status: remainingIssues.length ? 'ocr_partial' : 'ready',
      errors: errors.length,
      remainingIssues: remainingIssues.length
    });
    sendOcrProgress({
      documentId,
      stage: errors.length ? 'ocr_partial' : 'ocr_done',
      processed: doc.page_count || pages.length,
      total: doc.page_count || pages.length,
      message: errors.length ? `OCR 完成，${errors.length} 个分段失败` : 'OCR 完成'
    });
    return library.getDocument(documentId);
  } catch (error) {
    const cancelled = control.shouldCancel();
    const doc = await library.getDocument(documentId).catch(() => null);
    let failedPages = [];
    if (!cancelled) {
      failedPages = await markMissingPagesAfterOcrFailure(documentId, doc?.page_count || 0, error.message);
    }
    const successCount = successfulOcrPageCount(documentId);
    const nextStatus = cancelled
      ? 'ocr_cancelled'
      : successCount > 0 ? 'ocr_partial' : 'ocr_failed';
    await library.setDocumentStatus(documentId, nextStatus);
    await logError(nextStatus, error, {
      documentId,
      successCount,
      failedPages: failedPages.slice(0, 100),
      failedPageCount: failedPages.length
    });
    sendOcrProgress({
      documentId,
      stage: nextStatus,
      processed: successCount,
      total: doc?.page_count || 0,
      message: nextStatus === 'ocr_partial'
        ? `OCR 部分完成，${failedPages.length || '部分'}页失败，可重试问题页`
        : error.message
    });
    throw error;
  } finally {
    ocrControls.delete(documentId);
    ocrPersistState.delete(documentId);
  }
}

app.whenReady().then(async () => {
  await initialize();
  Menu.setApplicationMenu(null);
  createWindow();
  scheduleSearchIndexMaintenance();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitAfterOcrShutdown = false;
async function shutdownBackgroundWorkForQuit() {
  appIsQuitting = true;
  const runningIds = [...ocrControls.keys()];
  const queuedJobs = ocrQueue.splice(0);

  for (const [documentId, control] of ocrControls.entries()) {
    control.setState('cancelled');
    sendOcrProgress({ documentId, stage: 'ocr_cancel_requested', message: '应用退出，正在停止 OCR' });
  }

  for (const job of queuedJobs) {
    await library?.setDocumentStatus(job.documentId, 'ocr_cancelled').catch(() => {});
    sendOcrProgress({ documentId: job.documentId, stage: 'ocr_cancelled', message: '应用退出，已取消等待中的 OCR' });
  }

  await logInfo('app_quit_background_shutdown', {
    runningOcrTasks: runningIds,
    queuedOcrTasks: queuedJobs.map((job) => job.documentId)
  });
  await ocrService?.shutdown().catch((error) => logError('ocr_service_shutdown_failed', error));
}

app.on('before-quit', (event) => {
  if (quitAfterOcrShutdown) return;
  event.preventDefault();
  quitAfterOcrShutdown = true;
  shutdownBackgroundWorkForQuit().finally(() => app.quit());
});

ipcMain.handle('documents:list', async () => library.listDocuments());

ipcMain.handle('documents:get', async (_event, id) => library.getDocument(id));

ipcMain.handle('documents:getOcrIssues', async (_event, documentId) => library.getOcrIssues(documentId));

ipcMain.handle('app:getPaths', async () => ({
  userData: app.getPath('userData'),
  library: library?.rootDir || '',
  pdf: library?.pdfDir || '',
  ocrPackages: ocrPackageManager?.rootDir || '',
  ocrDownloads: ocrPackageManager?.downloadDir || '',
  ocrRuntimes: ocrPackageManager?.runtimeDir || '',
  documentConverters: documentConverterManager?.rootDir || '',
  documentConverterDownloads: documentConverterManager?.downloadDir || '',
  training: trainingManager?.rootDir || '',
  trainingDatasets: trainingManager?.datasetDir || '',
  trainingPackages: trainingManager?.packageDir || '',
  trainingDownloads: trainingManager?.downloadDir || '',
  trainingModels: trainingManager?.modelDir || '',
  trainingBackups: trainingManager?.backupDir || '',
  temp: path.join(app.getPath('userData'), 'temp'),
  log: logPath,
  logs: logPath ? path.dirname(logPath) : path.join(app.getPath('userData'), 'logs')
}));

ipcMain.handle('logs:list', async () => listLogFiles());

ipcMain.handle('logs:clearOld', async () => clearOldLogFiles());

ipcMain.handle('app:openPath', async (_event, targetPath) => {
  const resolved = path.resolve(String(targetPath || ''));
  if (!resolved) return { ok: false };
  await logInfo('open_path', { path: resolved });
  const result = await shell.openPath(resolved);
  if (result) throw new Error(`无法打开路径：${result}`);
  return { ok: true };
});

ipcMain.handle('app:showInFolder', async (_event, targetPath) => {
  const resolved = path.resolve(String(targetPath || ''));
  await logInfo('show_in_folder', { path: resolved });
  shell.showItemInFolder(resolved);
  return { ok: true };
});

ipcMain.handle('documents:updateMetadata', async (_event, payload) => {
  const result = await library.updateDocumentMetadata(payload.documentId, payload.metadata || {});
  await logInfo('document_metadata_update', { documentId: payload.documentId });
  return result;
});

ipcMain.handle('documents:delete', async (_event, documentId) => {
  const result = await library.deleteDocument(documentId);
  await logInfo('document_delete', { documentId, result });
  return result;
});

ipcMain.handle('documents:deleteMany', async (_event, documentIds = []) => {
  const ids = [...new Set((Array.isArray(documentIds) ? documentIds : []).map(Number).filter(Boolean))];
  const results = [];
  for (const id of ids) {
    results.push(await library.deleteDocument(id));
  }
  await logInfo('document_delete_many', { ids, deleted: results.filter((item) => item.deleted).length });
  return { deleted: results.filter((item) => item.deleted).length, results };
});

ipcMain.handle('ocrPackages:list', async () => {
  const packages = await ocrPackageManager.list();
  const trainedPackages = trainingManager
    ? await trainingManager.listOcrCapabilities((basePackageId) => ocrPackageManager.getInstalledInfo(basePackageId))
    : [];
  return [...packages, ...trainedPackages];
});

ipcMain.handle('ocrPackages:install', async (_event, packageId) => {
  await logInfo('ocr_package_install_start', { packageId });
  try {
    const result = await ocrPackageManager.install(packageId, (progress) => sendOcrPackageProgress({ packageId, ...progress }));
    await logInfo('ocr_package_install_done', { packageId });
    return result;
  } catch (error) {
    await logError('ocr_package_install_failed', error, { packageId });
    throw error;
  }
});

ipcMain.handle('ocrPackages:activate', async (_event, packageId) => {
  const result = await ocrPackageManager.activate(packageId);
  await logInfo('ocr_package_activate', { packageId });
  return result;
});

ipcMain.handle('ocrPackages:selfTest', async (_event, packageId) => {
  await logInfo('ocr_package_self_test_start', { packageId });
  try {
    const test = await ocrPackageManager.selfTest(packageId, (progress) => sendOcrPackageProgress({ packageId, ...progress }));
    await logInfo('ocr_package_self_test_done', { packageId, ok: test.ok });
    return ocrPackageManager.list();
  } catch (error) {
    await logError('ocr_package_self_test_failed', error, { packageId });
    throw error;
  }
});

ipcMain.handle('ocrPackages:importOffline', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入离线 OCR 能力包',
    filters: [
      { name: '离线 OCR 能力包', extensions: ['guji-ocrpkg', 'ocrpkg', 'package', '7z', 'zip', 'exe'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const sourcePath = result.filePaths[0];
  await logInfo('ocr_package_import_offline_start', { sourcePath });
  try {
    const packages = await ocrPackageManager.importOfflinePackage(sourcePath, (progress) => {
      sendOcrPackageProgress({ packageId: 'offline', ...progress });
    });
    await logInfo('ocr_package_import_offline_done', { sourcePath });
    return packages;
  } catch (error) {
    await logError('ocr_package_import_offline_failed', error, { sourcePath });
    throw error;
  }
});

ipcMain.handle('ocrPackages:exportOffline', async (_event, packageId) => {
  const capability = ocrPackageManager.getCapability(packageId);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出离线 OCR 能力包',
    defaultPath: `${safeFileStem(capability.name)}.guji-ocrpkg`,
    filters: [
      { name: '离线 OCR 能力包', extensions: ['guji-ocrpkg'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;
  await logInfo('ocr_package_export_offline_start', { packageId, targetPath: result.filePath });
  try {
    const exported = await ocrPackageManager.exportOfflinePackage(packageId, result.filePath, (progress) => {
      sendOcrPackageProgress({ packageId, ...progress });
    });
    await logInfo('ocr_package_export_offline_done', { packageId, targetPath: exported.path });
    return exported;
  } catch (error) {
    await logError('ocr_package_export_offline_failed', error, { packageId, targetPath: result.filePath });
    throw error;
  }
});

ipcMain.handle('ocrPackages:remove', async (_event, packageId) => {
  const result = await ocrPackageManager.remove(packageId);
  await logInfo('ocr_package_remove', { packageId });
  return result;
});

ipcMain.handle('ocrPackages:clearCache', async () => {
  const result = await ocrPackageManager.clearDownloadCache();
  await logInfo('ocr_package_cache_clear');
  return result;
});

ipcMain.handle('documentConverters:list', async () => {
  return documentConverterManager.list();
});

ipcMain.handle('documentConverters:install', async () => {
  await logInfo('document_converter_install_start');
  try {
    const result = await documentConverterManager.install((progress) => sendDocumentConverterProgress(progress));
    await logInfo('document_converter_install_done');
    return result;
  } catch (error) {
    await logError('document_converter_install_failed', error);
    throw error;
  }
});

ipcMain.handle('documentConverters:importOffline', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入离线文档转换能力包',
    filters: [
      { name: '离线文档转换能力包', extensions: ['guji-convpkg', 'zip', '7z'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const sourcePath = result.filePaths[0];
  await logInfo('document_converter_import_offline_start', { sourcePath });
  try {
    const packages = await documentConverterManager.importOfflinePackage(sourcePath, (progress) => {
      sendDocumentConverterProgress(progress);
    });
    await logInfo('document_converter_import_offline_done', { sourcePath });
    return packages;
  } catch (error) {
    await logError('document_converter_import_offline_failed', error, { sourcePath });
    throw error;
  }
});

ipcMain.handle('documentConverters:exportOffline', async () => {
  const [info] = await documentConverterManager.list();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出离线文档转换能力包',
    defaultPath: `${safeFileStem(info?.name || '文档转换能力包')}.guji-convpkg`,
    filters: [
      { name: '离线文档转换能力包', extensions: ['guji-convpkg'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;
  await logInfo('document_converter_export_offline_start', { targetPath: result.filePath });
  try {
    const exported = await documentConverterManager.exportOfflinePackage(result.filePath, (progress) => {
      sendDocumentConverterProgress(progress);
    });
    await logInfo('document_converter_export_offline_done', { targetPath: exported.path });
    return exported;
  } catch (error) {
    await logError('document_converter_export_offline_failed', error, { targetPath: result.filePath });
    throw error;
  }
});

ipcMain.handle('documentConverters:remove', async () => {
  const result = await documentConverterManager.remove();
  await logInfo('document_converter_remove');
  return result;
});

ipcMain.handle('documentConverters:clearCache', async () => {
  const result = await documentConverterManager.clearDownloadCache();
  await logInfo('document_converter_cache_clear');
  return result;
});

ipcMain.handle('training:paths', async () => ({
  root: trainingManager?.rootDir || '',
  datasets: trainingManager?.datasetDir || '',
  packages: trainingManager?.packageDir || '',
  downloads: trainingManager?.downloadDir || '',
  models: trainingManager?.modelDir || '',
  backups: trainingManager?.backupDir || ''
}));

ipcMain.handle('training:window:open', async () => openTrainingWindow());

ipcMain.handle('training:capture:set', async (_event, payload = {}) => {
  if (!payload?.imageDataUrl) return { ok: false };
  pendingTrainingCapture = {
    ...payload,
    createdAt: new Date().toISOString()
  };
  return { ok: true };
});

ipcMain.handle('training:capture:consume', async () => {
  const payload = pendingTrainingCapture;
  pendingTrainingCapture = null;
  return payload || null;
});

ipcMain.handle('training:copyImageToClipboard', async (_event, dataUrl, meta = {}) => {
  const image = nativeImage.createFromDataURL(String(dataUrl || ''));
  if (image.isEmpty()) throw new Error('截图为空，无法复制到剪贴板。');
  clipboard.writeImage(image);
  pendingTrainingCapture = {
    imageDataUrl: String(dataUrl || ''),
    ...(meta && typeof meta === 'object' ? meta : {}),
    createdAt: new Date().toISOString()
  };
  await logInfo('training_capture_clipboard', { size: image.getSize() });
  return { ok: true, size: image.getSize() };
});

ipcMain.handle('training:datasets:list', async () => trainingManager.listDatasets());

ipcMain.handle('training:datasets:get', async (_event, datasetId) => trainingManager.getDataset(datasetId));

ipcMain.handle('training:datasets:create', async (_event, name) => {
  const dataset = await trainingManager.createDataset(name);
  await logInfo('training_dataset_create', { datasetId: dataset.id, name: dataset.name });
  return dataset;
});

ipcMain.handle('training:datasets:updateMeta', async (_event, payload = {}) => {
  const dataset = await trainingManager.saveDatasetMeta(payload.datasetId, payload);
  await logInfo('training_dataset_update_meta', { datasetId: dataset.id, name: dataset.name });
  return dataset;
});

ipcMain.handle('training:samples:upsert', async (_event, payload = {}) => {
  const dataset = await trainingManager.upsertSample(payload.datasetId, payload.sample || {});
  await logInfo('training_sample_upsert', { datasetId: dataset.id, sampleCount: dataset.samples.length });
  return dataset;
});

ipcMain.handle('training:samples:delete', async (_event, payload = {}) => {
  const dataset = await trainingManager.deleteSample(payload.datasetId, payload.sampleId);
  await logInfo('training_sample_delete', { datasetId: dataset.id, sampleId: payload.sampleId });
  return dataset;
});

ipcMain.handle('training:samples:clearImage', async (_event, payload = {}) => {
  const dataset = await trainingManager.clearSampleImage(payload.datasetId, payload.sampleId);
  await logInfo('training_sample_clear_image', { datasetId: dataset.id, sampleId: payload.sampleId });
  return dataset;
});

ipcMain.handle('training:datasets:export', async (_event, datasetId) => {
  const dataset = await trainingManager.getDataset(datasetId);
  const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
    title: '导出训练集',
    defaultPath: `${safeTrainingFileStem(dataset.name || '训练集')}.guji-traindataset`,
    filters: [{ name: '训练集离线包', extensions: ['guji-traindataset'] }]
  });
  if (result.canceled || !result.filePath) return null;
  await logInfo('training_dataset_export_start', { datasetId, targetPath: result.filePath });
  try {
    const exported = await trainingManager.exportDataset(datasetId, result.filePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_dataset_export_done', { datasetId, targetPath: exported.path });
    return exported;
  } catch (error) {
    await logError('training_dataset_export_failed', error, { datasetId, targetPath: result.filePath });
    throw error;
  }
});

ipcMain.handle('training:datasets:import', async (_event) => {
  const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
    title: '导入训练集',
    filters: [
      { name: '训练集离线包', extensions: ['guji-traindataset', 'zip'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const sourcePath = result.filePaths[0];
  await logInfo('training_dataset_import_start', { sourcePath });
  try {
    const dataset = await trainingManager.importDataset(sourcePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_dataset_import_done', { datasetId: dataset.id });
    return dataset;
  } catch (error) {
    await logError('training_dataset_import_failed', error, { sourcePath });
    throw error;
  }
});

ipcMain.handle('training:packages:list', async () => trainingManager.listTrainingPackages());

ipcMain.handle('training:packages:importOffline', async (_event) => {
  const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
    title: '导入离线训练能力包',
    filters: [
      { name: '离线训练能力包', extensions: ['guji-trainpkg', 'zip', '7z'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const sourcePath = result.filePaths[0];
  await logInfo('training_package_import_start', { sourcePath });
  try {
    const packages = await trainingManager.importTrainingPackage(sourcePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_package_import_done', { sourcePath });
    return packages;
  } catch (error) {
    await logError('training_package_import_failed', error, { sourcePath });
    throw error;
  }
});

ipcMain.handle('training:packages:install', async () => {
  await logInfo('training_package_install_start');
  try {
    const packages = await trainingManager.installTrainingPackage((progress) => sendTrainingProgress(progress));
    await logInfo('training_package_install_done');
    return packages;
  } catch (error) {
    await logError('training_package_install_failed', error);
    throw error;
  }
});

ipcMain.handle('training:packages:exportOffline', async (_event) => {
  const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
    title: '导出离线训练能力包',
    defaultPath: 'PaddleOCR 文字识别训练环境.guji-trainpkg',
    filters: [{ name: '离线训练能力包', extensions: ['guji-trainpkg'] }]
  });
  if (result.canceled || !result.filePath) return null;
  await logInfo('training_package_export_start', { targetPath: result.filePath });
  try {
    const exported = await trainingManager.exportTrainingPackage(result.filePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_package_export_done', { targetPath: exported.path });
    return exported;
  } catch (error) {
    await logError('training_package_export_failed', error, { targetPath: result.filePath });
    throw error;
  }
});

ipcMain.handle('training:packages:selfTest', async () => {
  await logInfo('training_package_self_test_start');
  try {
    const result = await trainingManager.selfTest((progress) => sendTrainingProgress(progress));
    await logInfo('training_package_self_test_done');
    return result;
  } catch (error) {
    await logError('training_package_self_test_failed', error);
    throw error;
  }
});

ipcMain.handle('training:packages:remove', async () => {
  const result = await trainingManager.removeTrainingPackage();
  await logInfo('training_package_remove');
  return result;
});

ipcMain.handle('training:packages:clearCache', async () => {
  const result = await trainingManager.clearDownloadCache();
  await logInfo('training_package_cache_clear');
  return result;
});

ipcMain.handle('training:tasks:list', async () => trainingManager.listTasks());

ipcMain.handle('training:models:list', async () => trainingManager.listModels());

ipcMain.handle('training:tasks:start', async (_event, payload = {}) => {
  if (payload.action === 'save-as') {
    const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
      title: '另存为训练模型能力包',
      defaultPath: `${safeTrainingFileStem(payload.modelName || '训练模型')}.guji-trainedpkg`,
      filters: [{ name: '训练模型能力包', extensions: ['guji-trainedpkg'] }]
    });
    if (result.canceled || !result.filePath) return null;
    payload.saveAsPath = result.filePath;
  }
  await logInfo('training_task_start', { datasetId: payload.datasetId, action: payload.action, mode: payload.mode, saveAsPath: payload.saveAsPath || '' });
  try {
    const task = await trainingManager.startTraining(payload, (progress) => sendTrainingProgress(progress));
    await logInfo('training_task_queued', { taskId: task.id });
    return task;
  } catch (error) {
    await logError('training_task_start_failed', error, { datasetId: payload.datasetId });
    throw error;
  }
});

ipcMain.handle('training:tasks:cancel', async () => {
  const task = await trainingManager.cancelTraining();
  await logInfo('training_task_cancel_requested', { taskId: task?.id });
  return task;
});

ipcMain.handle('training:models:export', async (_event, modelId) => {
  const models = await trainingManager.listModels();
  const model = models.find((item) => item.id === modelId) || {};
  const result = await dialog.showSaveDialog(dialogParentWindow(_event), {
    title: '导出训练模型能力包',
    defaultPath: `${safeTrainingFileStem(model.name || '训练模型')}.guji-trainedpkg`,
    filters: [{ name: '训练模型能力包', extensions: ['guji-trainedpkg'] }]
  });
  if (result.canceled || !result.filePath) return null;
  await logInfo('training_model_export_start', { modelId, targetPath: result.filePath });
  try {
    const exported = await trainingManager.exportTrainedModel(modelId, result.filePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_model_export_done', { modelId, targetPath: exported.path });
    return exported;
  } catch (error) {
    await logError('training_model_export_failed', error, { modelId, targetPath: result.filePath });
    throw error;
  }
});

ipcMain.handle('training:models:import', async (_event) => {
  const result = await dialog.showOpenDialog(dialogParentWindow(_event), {
    title: '导入训练模型能力包',
    filters: [
      { name: '训练模型能力包', extensions: ['guji-trainedpkg', 'zip', '7z'] },
      { name: '所有文件', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const sourcePath = result.filePaths[0];
  await logInfo('training_model_import_start', { sourcePath });
  try {
    const model = await trainingManager.importTrainedModel(sourcePath, (progress) => sendTrainingProgress(progress));
    await logInfo('training_model_import_done', { modelId: model.id });
    return model;
  } catch (error) {
    await logError('training_model_import_failed', error, { sourcePath });
    throw error;
  }
});

ipcMain.handle('training:models:remove', async (_event, modelId) => {
  const models = await trainingManager.removeTrainedModel(modelId);
  await logInfo('training_model_remove', { modelId });
  return models;
});

ipcMain.handle('training:backups:list', async () => trainingManager.listBackups());

ipcMain.handle('training:backups:restore', async (_event, backupId) => {
  const result = await trainingManager.restoreBackup(backupId);
  await logInfo('training_backup_restore', result);
  return result;
});

ipcMain.handle('documents:updateScanRules', async (_event, payload) => {
  const result = await library.updateScanRules(payload.documentId, payload.scanRules || {});
  await logInfo('document_scan_rules_update', {
    documentId: payload.documentId,
    enabled: Boolean(payload.scanRules?.enabled),
    profileCount: Array.isArray(payload.scanRules?.profiles) ? payload.scanRules.profiles.length : 0
  });
  return result;
});

ipcMain.handle('scanRules:exportTemplate', async (_event, scanRules = {}) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '另存为扫描规则模板',
    defaultPath: '扫描规则模板.gujirules',
    filters: [{ name: '扫描规则模板', extensions: ['gujirules'] }]
  });
  if (result.canceled || !result.filePath) return null;
  const filePath = result.filePath.toLowerCase().endsWith('.gujirules') ? result.filePath : `${result.filePath}.gujirules`;
  await fs.writeFile(filePath, `${JSON.stringify(buildScanRuleTemplate(scanRules), null, 2)}\n`, 'utf8');
  await logInfo('scan_rule_template_export', { filePath });
  return { filePath };
});

ipcMain.handle('scanRules:importTemplate', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入扫描规则模板',
    filters: [{ name: '扫描规则模板', extensions: ['gujirules', 'json'] }],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const filePath = result.filePaths[0];
  const payload = JSON.parse(await fs.readFile(filePath, 'utf8'));
  const scanRules = parseScanRuleTemplate(payload);
  await logInfo('scan_rule_template_import', { filePath });
  return scanRules;
});

ipcMain.handle('documents:openPdfDialog', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入资料',
    filters: [
      { name: 'PDF、图片或常见文档', extensions: [...new Set([...supportedImportExtensions(), 'png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'])] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'] },
      { name: '文档', extensions: supportedImportExtensions().filter((extension) => extension !== 'pdf') }
    ],
    properties: ['openFile', 'multiSelections']
  });

  if (result.canceled) return [];
  return result.filePaths;
});

ipcMain.handle('images:convertToPdf', async (_event, imagePaths = [], requestedOutputPath = '', options = {}) => {
  let files = Array.isArray(imagePaths) ? imagePaths.filter(Boolean) : [];
  if (!files.length) {
    const openResult = await dialog.showOpenDialog(mainWindow, {
      title: '选择要合成为 PDF 的图片',
      filters: [
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'jfif', 'bmp', 'gif', 'webp', 'tif', 'tiff', 'avif', 'heic', 'heif'] }
      ],
      properties: ['openFile', 'multiSelections']
    });
    if (openResult.canceled) return null;
    files = openResult.filePaths;
  }

  let outputPath = String(requestedOutputPath || '').trim();
  if (!outputPath) {
    const firstName = files[0] ? path.basename(files[0], path.extname(files[0])) : '图片资料';
    if (options?.auto) {
      const importDir = path.join(app.getPath('userData'), 'image-pdf-imports');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      outputPath = path.join(importDir, `${firstName}-${stamp}.pdf`);
    } else {
      const saveResult = await dialog.showSaveDialog(mainWindow, {
        title: '保存图片 PDF',
        defaultPath: path.join(app.getPath('documents'), `${firstName}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }]
      });
      if (saveResult.canceled || !saveResult.filePath) return null;
      outputPath = saveResult.filePath;
    }
  }
  outputPath = path.extname(outputPath).toLowerCase() === '.pdf' ? outputPath : `${outputPath}.pdf`;
  await logInfo('images_to_pdf_start', { count: files.length, outputPath, auto: Boolean(options?.auto) });
  const result = await convertImagesToPdf(files, outputPath);
  await logInfo('images_to_pdf_done', result);
  return result;
});

ipcMain.handle('documents:importPdf', async (_event, payload) => {
  const files = payload?.files || [];
  const metadata = payload?.metadata || {};
  const autoOcr = payload?.autoOcr !== false;
  const ocrOptions = payload?.ocrOptions || {};
  const imported = [];
  const totalFiles = Math.max(1, files.length);
  const emitImportProgress = (fileIndex, stagePercent, message, extra = {}) => {
    const currentFile = files[fileIndex] || '';
    const percent = Math.max(0, Math.min(100, Math.round(((fileIndex + Math.max(0, Math.min(100, stagePercent)) / 100) / totalFiles) * 100)));
    sendDocumentImportProgress({
      stage: extra.stage || 'document_import_running',
      fileIndex,
      fileNumber: Math.min(fileIndex + 1, totalFiles),
      totalFiles,
      currentFile,
      percent,
      message,
      ...extra
    });
  };

  if (!files.length) {
    sendDocumentImportProgress({ stage: 'document_import_done', percent: 100, message: '没有选择需要导入的文件' });
    return imported;
  }

  sendDocumentImportProgress({ stage: 'document_import_start', percent: 0, totalFiles, message: '开始导入资料' });

  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const filePath = files[fileIndex];
    await logInfo('document_import_start', { filePath });

    let identity;
    try {
      emitImportProgress(fileIndex, 6, '正在计算文件指纹，避免重复导入', { stage: 'document_import_hash' });
      identity = await fileIdentity(filePath);
    } catch (error) {
      await logError('document_import_hash_failed', error, { filePath });
      imported.push({ error: `无法读取文件指纹：${error.message}`, filePath });
      emitImportProgress(fileIndex, 100, '文件指纹读取失败，已跳过', { stage: 'document_import_file_failed' });
      await cleanupAutoGeneratedImagePdf(filePath);
      continue;
    }

    emitImportProgress(fileIndex, 14, '正在检查是否已经导入过该资料', { stage: 'document_import_duplicate_check' });
    const existing = await library.findDocumentByFileIdentity(identity, filePath);
    if (existing) {
      await logInfo('document_import_duplicate', {
        filePath,
        existingId: existing.id,
        fileHash: identity.fileHash
      });
      imported.push({
        id: existing.id,
        title: existing.title,
        duplicate: true
      });
      emitImportProgress(fileIndex, 100, '检测到重复资料，已跳过导入', { stage: 'document_import_duplicate' });
      await cleanupAutoGeneratedImagePdf(filePath);
      continue;
    }

    let prepared;
    try {
      const importMode = payload?.documentImportMode || payload?.importMode || '';
      emitImportProgress(fileIndex, 20, importMode === 'layout-pdf' ? '正在把特殊格式转换为 PDF' : '正在准备 PDF 导入', {
        stage: 'document_import_prepare'
      });
      prepared = await prepareImportedDocument(filePath, {
        tempRoot: path.join(app.getPath('userData'), 'temp', 'document-imports'),
        importMode,
        converterTools: importMode === 'layout-pdf'
          ? await documentConverterManager.getToolPaths()
          : {},
        progress: (progress) => {
          const localPercent = Number(progress?.percent);
          const mapped = Number.isFinite(localPercent)
            ? Math.max(20, Math.min(72, 20 + Math.round(localPercent * 0.52)))
            : 38;
          emitImportProgress(fileIndex, mapped, progress?.message || '正在准备导入文件', {
            ...progress,
            stage: progress?.stage || 'document_import_prepare_progress'
          });
        }
      });
    } catch (error) {
      await logError('document_import_prepare_failed', error, { filePath });
      imported.push({ error: error.message, filePath });
      emitImportProgress(fileIndex, 100, '导入文件解析失败，已跳过', { stage: 'document_import_file_failed' });
      await cleanupAutoGeneratedImagePdf(filePath);
      continue;
    }

    emitImportProgress(fileIndex, 74, '正在写入资料库', { stage: 'document_import_store' });
    const documentId = await library.createDocument(metadata, filePath, identity);
    await library.setStoredPdf(documentId, prepared.pdfPath);
    await library.setDocumentImportMode(documentId, prepared.importMode || '');

    try {
      if (Array.isArray(prepared.pages)) {
        emitImportProgress(fileIndex, 84, '正在写入页面文字和检索底稿', { stage: 'document_import_pages' });
        await library.replacePages(documentId, prepared.pages);
      } else {
        emitImportProgress(fileIndex, 80, '正在后台解析 PDF 文字层', { stage: 'document_import_pdf_text' });
        const pages = await extractTextFromPdf(filePath, {
          autoSkipScanned: true,
          scanProbeThresholdPages: 300,
          probePageCount: 5,
          progress: (progress) => {
            const total = Math.max(1, Number(progress?.total || 0));
            const processed = Math.max(0, Number(progress?.processed || 0));
            const mapped = total ? Math.min(92, 80 + Math.round((processed / total) * 12)) : 82;
            emitImportProgress(fileIndex, mapped, progress?.message || '正在后台解析 PDF 文字层', {
              ...progress,
              stage: progress?.stage || 'document_import_pdf_text'
            });
          }
        });
        emitImportProgress(fileIndex, 92, '正在写入页面文字和检索底稿', { stage: 'document_import_pages' });
        await library.replacePages(documentId, pages);
        if (autoOcr && prepared.needsOcr && !hasUsefulText(pages)) {
          await enqueueOcrForDocument(documentId, {
            extractionMode: ocrOptions.extractionMode || 'fullPage',
            parser: ocrOptions.parser || 'multi_para',
            angle: ocrOptions.angle !== false,
            maxSideLen: ocrOptions.maxSideLen || 1600
          });
        }
      }
    } catch (error) {
      await logError('document_import_failed', error, { filePath, documentId });
      await library.replacePages(documentId, ['']);
      await library.setDocumentStatus(documentId, 'ocr_failed');
      imported.push({ id: documentId, error: error.message });
      emitImportProgress(fileIndex, 100, '资料写入失败，已记录问题状态', { stage: 'document_import_file_failed' });
      await cleanupAutoGeneratedImagePdf(filePath);
      await prepared.cleanup?.();
      continue;
    }

    imported.push({ id: documentId, needsOcr: Boolean(prepared.needsOcr) });
    await logInfo('document_import_done', { filePath, documentId });
    emitImportProgress(fileIndex, 100, '当前资料导入完成', { stage: 'document_import_file_done', documentId });
    await cleanupAutoGeneratedImagePdf(filePath);
    await prepared.cleanup?.();
  }

  const hasError = imported.some((item) => item.error);
  sendDocumentImportProgress({
    stage: hasError ? 'document_import_failed' : 'document_import_done',
    percent: 100,
    totalFiles,
    message: hasError ? '导入完成，部分文件失败' : '导入完成'
  });
  return imported;
});

ipcMain.handle('documents:runOcr', async (_event, payload) => {
  const profileOptions = await resolveOcrProfileOptions(payload || {});
  return enqueueOcrForDocument(payload.documentId, {
    extractionMode: payload.extractionMode || 'fullPage',
    parser: payload.parser || 'multi_para',
    angle: payload.angle !== false,
    maxSideLen: profileOptions.maxSideLen || payload.maxSideLen || 1600,
    chunkMaxPages: profileOptions.chunkMaxPages || payload.chunkMaxPages,
    chunkDelayMs: profileOptions.chunkDelayMs || payload.chunkDelayMs,
    chunkConcurrency: profileOptions.chunkConcurrency || payload.chunkConcurrency,
    dpi: profileOptions.dpi || payload.dpi,
    writingDirection: profileOptions.writingDirection || payload.writingDirection,
    profile: profileOptions.profile || {},
    packageId: profileOptions.packageId || '',
    profileId: profileOptions.profileId || '',
    profileName: profileOptions.profileName || '',
    pageRanges: payload.pageRanges || '',
    mergePages: Boolean(payload.mergePages),
    scanRegions: payload.scanRegions
  });
});

ipcMain.handle('documents:ocrRegion', async (_event, payload) => runOcrForRegion(payload));

ipcMain.handle('documents:pauseOcr', async (_event, documentId) => {
  const control = getOcrControl(documentId);
  if (!control) throw new Error('没有正在运行的 OCR 任务。');
  control.setState('paused');
  await logInfo('ocr_pause', { documentId: Number(documentId) });
  sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_paused', message: 'OCR 已暂停，当前分段结束后生效' });
  return { ok: true };
});

ipcMain.handle('documents:resumeOcr', async (_event, documentId) => {
  const control = getOcrControl(documentId);
  if (!control) throw new Error('没有正在运行的 OCR 任务。');
  control.setState('running');
  await logInfo('ocr_resume', { documentId: Number(documentId) });
  sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_resumed', message: 'OCR 已继续' });
  return { ok: true };
});

ipcMain.handle('documents:cancelOcr', async (_event, documentId) => {
  const control = getOcrControl(documentId);
  if (!control) {
    const queuedIndex = ocrQueue.findIndex((job) => job.documentId === Number(documentId));
    if (queuedIndex >= 0) {
      ocrQueue.splice(queuedIndex, 1);
      await library.setDocumentStatus(Number(documentId), 'ocr_cancelled');
      await logInfo('ocr_cancel_queued', { documentId: Number(documentId) });
      sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_cancelled', message: '已取消等待中的 OCR 任务' });
      return { ok: true };
    }
    throw new Error('没有正在运行的 OCR 任务。');
  }
  control.setState('cancelled');
  await logInfo('ocr_cancel_requested', { documentId: Number(documentId) });
  sendOcrProgress({ documentId: Number(documentId), stage: 'ocr_cancel_requested', message: '已请求取消 OCR，当前分段结束后生效' });
  return { ok: true };
});

ipcMain.handle('documents:importTextFile', async (_event, documentId) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入 OCR 文本',
    filters: [
      { name: 'Text', extensions: ['txt', 'md'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });

  if (result.canceled || !result.filePaths[0]) return null;
  const text = await fs.readFile(result.filePaths[0], 'utf8');
  await library.importPlainText(documentId, text);
  await logInfo('document_text_import', { documentId, filePath: result.filePaths[0] });
  return library.getDocument(documentId);
});

ipcMain.handle('documents:exportText', async (_event, documentId) => {
  const doc = await library.getDocument(documentId);
  if (!doc) {
    throw new Error('请先选择一份资料。');
  }

  const pages = await library.getDocumentPages(documentId);
  if (!pages.length) {
    throw new Error('这份资料还没有可导出的文本。');
  }

  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出全文',
    defaultPath: `${safeFileStem(doc.title)}.txt`,
    filters: [
      { name: '纯文本', extensions: ['txt'] },
      { name: 'Markdown', extensions: ['md'] },
      { name: 'HTML', extensions: ['html'] },
      { name: '可搜索 PDF', extensions: ['pdf'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });

  if (result.canceled || !result.filePath) return null;
  const format = resolveExportFormat(result.filePath);
  if (format === 'html') {
    await fs.writeFile(result.filePath, buildExportHtml(doc, pages), 'utf8');
  } else if (format === 'markdown') {
    await fs.writeFile(result.filePath, buildExportMarkdown(doc, pages), 'utf8');
  } else if (format === 'pdf') {
    await writeSearchablePdf(result.filePath, doc, pages);
  } else {
    await fs.writeFile(result.filePath, buildExportText(doc, pages), 'utf8');
  }
  await logInfo('document_text_export', {
    documentId,
    filePath: result.filePath,
    pageCount: pages.length,
    format
  });
  return { filePath: result.filePath, pageCount: pages.length, format };
});

ipcMain.handle('libraryPackage:export', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出资料包',
    defaultPath: '古籍检索资料包.gujilib',
    filters: [
      { name: '古籍检索资料包', extensions: ['gujilib'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;

  await logInfo('library_package_export_start', { filePath: result.filePath });
  try {
    const exported = await exportLibraryPackage(library, result.filePath);
    await logInfo('library_package_export_done', exported);
    return exported;
  } catch (error) {
    await logError('library_package_export_failed', error, { filePath: result.filePath });
    throw error;
  }
});

ipcMain.handle('libraryPackage:import', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '导入资料包',
    filters: [
      { name: '古籍检索资料包', extensions: ['gujilib'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  if (result.canceled || !result.filePaths[0]) return null;

  const filePath = result.filePaths[0];
  await logInfo('library_package_import_start', { filePath });
  try {
    const imported = await importLibraryPackage(library, filePath);
    await logInfo('library_package_import_done', imported);
    return imported;
  } catch (error) {
    await logError('library_package_import_failed', error, { filePath });
    throw error;
  }
});

ipcMain.handle('pages:get', async (_event, payload) => {
  return library.getPage(payload.documentId, payload.pageNumber);
});

ipcMain.handle('pages:saveCorrection', async (_event, payload) => {
  const page = await library.updatePageCorrection(payload.documentId, payload.pageNumber, payload.correctedText);
  await appendCorrectionTrainingSample(payload.documentId, payload.pageNumber, page)
    .catch((error) => logError('training_sample_append_failed', error, {
      documentId: payload.documentId,
      pageNumber: payload.pageNumber
    }));
  return page;
});

ipcMain.handle('pages:updateOcrBlocks', async (_event, payload) => {
  return library.updatePageOcrBlocks(payload.documentId, payload.pageNumber, payload.ocrBlocks || []);
});

ipcMain.handle('search:query', async (_event, payload) => {
  return library.search(payload.query, {
    limit: payload.limit || 80,
    mode: payload.mode || 'fuzzy',
    documentIds: payload.documentIds || []
  });
});
