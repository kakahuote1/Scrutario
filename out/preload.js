"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const { contextBridge, ipcRenderer } = require('electron');
function invoke(channel) {
    return (...args) => ipcRenderer.invoke(channel, ...args);
}
function subscribe(channel, callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
}
const api = {
    documents: {
        list: invoke('documents:list'),
        get: invoke('documents:get'),
        updateMetadata: invoke('documents:updateMetadata'),
        updateScanRules: invoke('documents:updateScanRules'),
        exportScanRuleTemplate: invoke('scanRules:exportTemplate'),
        importScanRuleTemplate: invoke('scanRules:importTemplate'),
        delete: invoke('documents:delete'),
        deleteMany: invoke('documents:deleteMany'),
        openPdfDialog: invoke('documents:openPdfDialog'),
        importPdf: invoke('documents:importPdf'),
        onImportProgress: (callback) => subscribe('documentImport:progress', callback),
        importTextFile: invoke('documents:importTextFile'),
        exportText: invoke('documents:exportText'),
        runOcr: invoke('documents:runOcr'),
        ocrRegion: invoke('documents:ocrRegion'),
        getOcrIssues: invoke('documents:getOcrIssues'),
        pauseOcr: invoke('documents:pauseOcr'),
        resumeOcr: invoke('documents:resumeOcr'),
        cancelOcr: invoke('documents:cancelOcr')
    },
    pages: {
        get: invoke('pages:get'),
        saveCorrection: invoke('pages:saveCorrection'),
        updateOcrBlocks: invoke('pages:updateOcrBlocks')
    },
    search: {
        query: invoke('search:query')
    },
    bookmarks: {
        list: (query = '') => ipcRenderer.invoke('bookmarks:list', query),
        create: invoke('bookmarks:create'),
        update: invoke('bookmarks:update'),
        duplicate: invoke('bookmarks:duplicate'),
        delete: invoke('bookmarks:delete')
    },
    app: {
        getPaths: invoke('app:getPaths'),
        openPath: invoke('app:openPath'),
        showInFolder: invoke('app:showInFolder'),
        setTheme: invoke('appearance:setTheme'),
        windowDrag: {
            start: (payload = {}) => ipcRenderer.send('windowDrag:start', payload),
            move: (payload = {}) => ipcRenderer.send('windowDrag:move', payload),
            end: () => ipcRenderer.send('windowDrag:end')
        }
    },
    dialogs: {
        show: invoke('appDialog:show'),
        respond: (payload = {}) => ipcRenderer.send('appDialog:response', payload)
    },
    importWizard: {
        show: invoke('importWizard:show'),
        respond: (payload = {}) => ipcRenderer.send('importWizard:response', payload)
    },
    importFlow: {
        show: invoke('importFlow:show'),
        getStartPayload: invoke('importFlow:getStartPayload'),
        finish: (payload = {}) => ipcRenderer.send('importFlow:finish', payload)
    },
    appUpdates: {
        get: invoke('appUpdates:get'),
        saveConfig: invoke('appUpdates:saveConfig'),
        check: (options = {}) => ipcRenderer.invoke('appUpdates:check', options),
        checkAll: (options = {}) => ipcRenderer.invoke('appUpdates:checkAll', options),
        download: invoke('appUpdates:download'),
        cancel: invoke('appUpdates:cancel'),
        install: invoke('appUpdates:install'),
        skip: invoke('appUpdates:skip'),
        installCapability: invoke('appUpdates:installCapability'),
        onProgress: (callback) => subscribe('appUpdate:progress', callback)
    },
    libraryPackage: {
        export: invoke('libraryPackage:export'),
        import: invoke('libraryPackage:import')
    },
    images: {
        convertToPdf: (imagePaths = [], outputPath = '', options = {}) => (ipcRenderer.invoke('images:convertToPdf', imagePaths, outputPath, options))
    },
    logs: {
        list: invoke('logs:list'),
        clearOld: invoke('logs:clearOld')
    },
    ocr: {
        onProgress: (callback) => subscribe('ocr:progress', callback),
        packages: {
            list: invoke('ocrPackages:list'),
            install: invoke('ocrPackages:install'),
            pause: invoke('ocrPackages:pause'),
            cancel: invoke('ocrPackages:cancel'),
            activate: invoke('ocrPackages:activate'),
            selfTest: invoke('ocrPackages:selfTest'),
            importOffline: invoke('ocrPackages:importOffline'),
            exportOffline: invoke('ocrPackages:exportOffline'),
            remove: invoke('ocrPackages:remove'),
            clearCache: invoke('ocrPackages:clearCache'),
            onProgress: (callback) => subscribe('ocrPackage:progress', callback)
        }
    },
    documentConverters: {
        list: invoke('documentConverters:list'),
        install: invoke('documentConverters:install'),
        importOffline: invoke('documentConverters:importOffline'),
        exportOffline: invoke('documentConverters:exportOffline'),
        remove: invoke('documentConverters:remove'),
        clearCache: invoke('documentConverters:clearCache'),
        onProgress: (callback) => subscribe('documentConverter:progress', callback)
    },
    training: {
        window: {
            open: invoke('training:window:open')
        },
        paths: invoke('training:paths'),
        copyImageToClipboard: (dataUrl, meta = {}) => ipcRenderer.invoke('training:copyImageToClipboard', dataUrl, meta),
        capture: {
            set: invoke('training:capture:set'),
            consume: invoke('training:capture:consume')
        },
        datasets: {
            list: invoke('training:datasets:list'),
            get: invoke('training:datasets:get'),
            create: invoke('training:datasets:create'),
            updateMeta: invoke('training:datasets:updateMeta'),
            export: invoke('training:datasets:export'),
            import: invoke('training:datasets:import')
        },
        samples: {
            upsert: invoke('training:samples:upsert'),
            delete: invoke('training:samples:delete'),
            clearImage: invoke('training:samples:clearImage')
        },
        packages: {
            list: invoke('training:packages:list'),
            install: invoke('training:packages:install'),
            importOffline: invoke('training:packages:importOffline'),
            exportOffline: invoke('training:packages:exportOffline'),
            selfTest: invoke('training:packages:selfTest'),
            remove: invoke('training:packages:remove'),
            clearCache: invoke('training:packages:clearCache')
        },
        tasks: {
            list: invoke('training:tasks:list'),
            start: invoke('training:tasks:start'),
            cancel: invoke('training:tasks:cancel')
        },
        models: {
            list: invoke('training:models:list'),
            import: invoke('training:models:import'),
            export: invoke('training:models:export'),
            backup: invoke('training:models:backup'),
            update: invoke('training:models:update'),
            duplicate: invoke('training:models:duplicate'),
            enableForOcr: invoke('training:models:enableForOcr'),
            remove: invoke('training:models:remove')
        },
        backups: {
            list: invoke('training:backups:list'),
            restore: invoke('training:backups:restore')
        },
        onProgress: (callback) => subscribe('training:progress', callback)
    }
};
contextBridge.exposeInMainWorld('scrutario', api);
