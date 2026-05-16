const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('scrutario', {
  documents: {
    list: () => ipcRenderer.invoke('documents:list'),
    get: (id) => ipcRenderer.invoke('documents:get', id),
    updateMetadata: (payload) => ipcRenderer.invoke('documents:updateMetadata', payload),
    updateScanRules: (payload) => ipcRenderer.invoke('documents:updateScanRules', payload),
    exportScanRuleTemplate: (scanRules) => ipcRenderer.invoke('scanRules:exportTemplate', scanRules),
    importScanRuleTemplate: () => ipcRenderer.invoke('scanRules:importTemplate'),
    delete: (documentId) => ipcRenderer.invoke('documents:delete', documentId),
    deleteMany: (documentIds) => ipcRenderer.invoke('documents:deleteMany', documentIds),
    openPdfDialog: () => ipcRenderer.invoke('documents:openPdfDialog'),
    importPdf: (payload) => ipcRenderer.invoke('documents:importPdf', payload),
    onImportProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('documentImport:progress', listener);
      return () => ipcRenderer.removeListener('documentImport:progress', listener);
    },
    importTextFile: (documentId) => ipcRenderer.invoke('documents:importTextFile', documentId),
    exportText: (documentId) => ipcRenderer.invoke('documents:exportText', documentId),
    runOcr: (payload) => ipcRenderer.invoke('documents:runOcr', payload),
    ocrRegion: (payload) => ipcRenderer.invoke('documents:ocrRegion', payload),
    getOcrIssues: (documentId) => ipcRenderer.invoke('documents:getOcrIssues', documentId),
    pauseOcr: (documentId) => ipcRenderer.invoke('documents:pauseOcr', documentId),
    resumeOcr: (documentId) => ipcRenderer.invoke('documents:resumeOcr', documentId),
    cancelOcr: (documentId) => ipcRenderer.invoke('documents:cancelOcr', documentId)
  },
  pages: {
    get: (payload) => ipcRenderer.invoke('pages:get', payload),
    saveCorrection: (payload) => ipcRenderer.invoke('pages:saveCorrection', payload),
    updateOcrBlocks: (payload) => ipcRenderer.invoke('pages:updateOcrBlocks', payload)
  },
  search: {
    query: (payload) => ipcRenderer.invoke('search:query', payload)
  },
  bookmarks: {
    list: (query = '') => ipcRenderer.invoke('bookmarks:list', query),
    create: (payload) => ipcRenderer.invoke('bookmarks:create', payload),
    update: (bookmarkId, payload) => ipcRenderer.invoke('bookmarks:update', bookmarkId, payload),
    duplicate: (bookmarkId) => ipcRenderer.invoke('bookmarks:duplicate', bookmarkId),
    delete: (bookmarkId) => ipcRenderer.invoke('bookmarks:delete', bookmarkId)
  },
  app: {
    getPaths: () => ipcRenderer.invoke('app:getPaths'),
    openPath: (targetPath) => ipcRenderer.invoke('app:openPath', targetPath),
    showInFolder: (targetPath) => ipcRenderer.invoke('app:showInFolder', targetPath),
    setTheme: (theme) => ipcRenderer.invoke('appearance:setTheme', theme)
  },
  appUpdates: {
    get: () => ipcRenderer.invoke('appUpdates:get'),
    saveConfig: (config) => ipcRenderer.invoke('appUpdates:saveConfig', config),
    check: (options = {}) => ipcRenderer.invoke('appUpdates:check', options),
    checkAll: (options = {}) => ipcRenderer.invoke('appUpdates:checkAll', options),
    download: () => ipcRenderer.invoke('appUpdates:download'),
    cancel: () => ipcRenderer.invoke('appUpdates:cancel'),
    install: () => ipcRenderer.invoke('appUpdates:install'),
    skip: (payload) => ipcRenderer.invoke('appUpdates:skip', payload),
    installCapability: (updateId) => ipcRenderer.invoke('appUpdates:installCapability', updateId),
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('appUpdate:progress', listener);
      return () => ipcRenderer.removeListener('appUpdate:progress', listener);
    }
  },
  libraryPackage: {
    export: () => ipcRenderer.invoke('libraryPackage:export'),
    import: () => ipcRenderer.invoke('libraryPackage:import')
  },
  images: {
    convertToPdf: (imagePaths = [], outputPath = '', options = {}) => ipcRenderer.invoke('images:convertToPdf', imagePaths, outputPath, options)
  },
  logs: {
    list: () => ipcRenderer.invoke('logs:list'),
    clearOld: () => ipcRenderer.invoke('logs:clearOld')
  },
  ocr: {
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('ocr:progress', listener);
      return () => ipcRenderer.removeListener('ocr:progress', listener);
    },
    packages: {
      list: () => ipcRenderer.invoke('ocrPackages:list'),
      install: (packageId) => ipcRenderer.invoke('ocrPackages:install', packageId),
      activate: (packageId) => ipcRenderer.invoke('ocrPackages:activate', packageId),
      selfTest: (packageId) => ipcRenderer.invoke('ocrPackages:selfTest', packageId),
      importOffline: () => ipcRenderer.invoke('ocrPackages:importOffline'),
      exportOffline: (packageId) => ipcRenderer.invoke('ocrPackages:exportOffline', packageId),
      remove: (packageId) => ipcRenderer.invoke('ocrPackages:remove', packageId),
      clearCache: () => ipcRenderer.invoke('ocrPackages:clearCache'),
      onProgress: (callback) => {
        const listener = (_event, payload) => callback(payload);
        ipcRenderer.on('ocrPackage:progress', listener);
        return () => ipcRenderer.removeListener('ocrPackage:progress', listener);
      }
    }
  },
  documentConverters: {
    list: () => ipcRenderer.invoke('documentConverters:list'),
    install: () => ipcRenderer.invoke('documentConverters:install'),
    importOffline: () => ipcRenderer.invoke('documentConverters:importOffline'),
    exportOffline: () => ipcRenderer.invoke('documentConverters:exportOffline'),
    remove: () => ipcRenderer.invoke('documentConverters:remove'),
    clearCache: () => ipcRenderer.invoke('documentConverters:clearCache'),
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('documentConverter:progress', listener);
      return () => ipcRenderer.removeListener('documentConverter:progress', listener);
    }
  },
  training: {
    window: {
      open: () => ipcRenderer.invoke('training:window:open')
    },
    paths: () => ipcRenderer.invoke('training:paths'),
    copyImageToClipboard: (dataUrl, meta = {}) => ipcRenderer.invoke('training:copyImageToClipboard', dataUrl, meta),
    capture: {
      set: (payload) => ipcRenderer.invoke('training:capture:set', payload),
      consume: () => ipcRenderer.invoke('training:capture:consume')
    },
    datasets: {
      list: () => ipcRenderer.invoke('training:datasets:list'),
      get: (datasetId) => ipcRenderer.invoke('training:datasets:get', datasetId),
      create: (name) => ipcRenderer.invoke('training:datasets:create', name),
      updateMeta: (payload) => ipcRenderer.invoke('training:datasets:updateMeta', payload),
      export: (datasetId) => ipcRenderer.invoke('training:datasets:export', datasetId),
      import: () => ipcRenderer.invoke('training:datasets:import')
    },
    samples: {
      upsert: (payload) => ipcRenderer.invoke('training:samples:upsert', payload),
      delete: (payload) => ipcRenderer.invoke('training:samples:delete', payload),
      clearImage: (payload) => ipcRenderer.invoke('training:samples:clearImage', payload)
    },
    packages: {
      list: () => ipcRenderer.invoke('training:packages:list'),
      install: () => ipcRenderer.invoke('training:packages:install'),
      importOffline: () => ipcRenderer.invoke('training:packages:importOffline'),
      exportOffline: () => ipcRenderer.invoke('training:packages:exportOffline'),
      selfTest: () => ipcRenderer.invoke('training:packages:selfTest'),
      remove: () => ipcRenderer.invoke('training:packages:remove'),
      clearCache: () => ipcRenderer.invoke('training:packages:clearCache')
    },
    tasks: {
      list: () => ipcRenderer.invoke('training:tasks:list'),
      start: (payload) => ipcRenderer.invoke('training:tasks:start', payload),
      cancel: () => ipcRenderer.invoke('training:tasks:cancel')
    },
    models: {
      list: () => ipcRenderer.invoke('training:models:list'),
      import: () => ipcRenderer.invoke('training:models:import'),
      export: (modelId) => ipcRenderer.invoke('training:models:export', modelId),
      backup: (modelId) => ipcRenderer.invoke('training:models:backup', modelId),
      update: (modelId, patch) => ipcRenderer.invoke('training:models:update', modelId, patch),
      duplicate: (modelId, reason) => ipcRenderer.invoke('training:models:duplicate', modelId, reason),
      enableForOcr: (modelId) => ipcRenderer.invoke('training:models:enableForOcr', modelId),
      remove: (modelId) => ipcRenderer.invoke('training:models:remove', modelId)
    },
    backups: {
      list: () => ipcRenderer.invoke('training:backups:list'),
      restore: (backupId) => ipcRenderer.invoke('training:backups:restore', backupId)
    },
    onProgress: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('training:progress', listener);
      return () => ipcRenderer.removeListener('training:progress', listener);
    }
  }
});
