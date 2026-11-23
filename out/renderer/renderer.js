"use strict";
const state = {
    documents: [],
    currentDocument: null,
    currentPage: 1,
    currentPageData: null,
    selectedFiles: [],
    importFlowChild: new URLSearchParams(window.location.search).get('importFlow') === '1',
    importFlowFinished: false,
    importMetadata: null,
    importAutoOcr: true,
    documentImportMode: 'layout-pdf',
    pendingSpecialImportFiles: [],
    documentConverterPackages: [],
    operationProgressTimer: null,
    operationProgressMode: '',
    selectedDocumentIds: new Set(),
    lastSelectedDocumentId: null,
    libraryCollapsed: localStorage.getItem('scrutario.libraryCollapsed') === '1',
    railMode: localStorage.getItem('scrutario.railMode') || 'category',
    categoryField: localStorage.getItem('scrutario.categoryField') || '',
    categoryFuzzy: localStorage.getItem('scrutario.categoryFuzzy') === '1',
    activeCategoryKey: localStorage.getItem('scrutario.activeCategoryKey') || '',
    bookmarks: [],
    bookmarkSearchQuery: '',
    bookmarkContextId: null,
    ocrProgress: {},
    ocrIssues: [],
    saveTimer: null,
    dirty: false,
    textMode: 'read',
    activeBlockIndex: null,
    activePage: 'reader',
    settingsSection: localStorage.getItem('scrutario.settingsSection') || 'ocr',
    readerFullscreen: false,
    scanRulesEditing: null,
    scanRulesAfterSave: null,
    pendingImportDocumentIds: [],
    wizardStepTransition: false,
    scanProfileIndex: 0,
    scanRegionTool: 'include',
    scanDraft: null,
    ruleBoxEdit: null,
    scanRegionClipboard: null,
    scanRuleUndoStack: [],
    scanRuleRedoStack: [],
    rulePreviewPage: 1,
    ruleZoom: 1,
    rulePanX: 0,
    rulePanY: 0,
    rulePanDrag: null,
    ruleBaseWidth: 0,
    ruleBaseHeight: 0,
    ruleZoomRenderTimer: null,
    ruleScrollAnchor: null,
    scanRegionContextId: null,
    selectedScanRegionId: null,
    expandedCategoryKeys: new Set((() => {
        try {
            const parsed = JSON.parse(localStorage.getItem('scrutario.expandedCategoryKeys') || '[]');
            return Array.isArray(parsed) ? parsed : [];
        }
        catch {
            return [];
        }
    })()),
    localOcrSelecting: false,
    localOcrDraft: null,
    contextDocumentId: null,
    appPaths: null,
    searchTimer: null,
    searchRunning: null,
    pendingSearchQuery: null,
    searchHighlightQuery: '',
    dragDepth: 0,
    pressedKeys: new Set(),
    awaitingExcludeKey: false,
    awaitingInsideKey: false,
    awaitingInfoKey: false,
    awaitingTrainingConsoleKey: false,
    awaitingTrainingCaptureKey: false,
    awaitingBookmarkKey: false,
    scanRegionHoverId: null,
    ruleHoverPoint: null,
    pdfjsPromise: null,
    pdfDocumentUrl: '',
    pdfDocument: null,
    pdfLoadingTask: null,
    pdfRenderTask: null,
    pdfRenderToken: 0,
    pdfZoom: 1,
    pdfPanDrag: null,
    paneResize: null,
    ruleRenderToken: 0,
    ocrProfilePackages: [],
    ocrProfileSelection: null,
    ocrProfileContext: null,
    ocrRunMode: localStorage.getItem('scrutario.ocrRunMode') || 'balanced',
    theme: localStorage.getItem('scrutario.theme') || 'light',
    settings: {
        excludeKey: loadExcludeKeyBinding(),
        insideKey: loadInsideKeyBinding(),
        infoKey: loadInfoKeyBinding(),
        trainingConsoleKey: loadTrainingConsoleKeyBinding(),
        trainingCaptureKey: loadTrainingCaptureKeyBinding(),
        bookmarkKey: loadBookmarkKeyBinding(),
        ruleInfoOpacity: loadRuleInfoOpacity()
    },
    availableUpdates: [],
    settingsSnapshot: null,
    settingsDirtyKeys: new Set(),
    settingsLoadedSections: new Set(),
    settingsLoadingSections: new Set(),
    settingsPrefetchScheduled: false,
    pendingSettingsLeaveTarget: 'reader',
    training: {
        datasets: [],
        dataset: null,
        packages: [],
        baseModels: [],
        tasks: [],
        models: [],
        backups: [],
        selectedSampleId: null,
        sampleDrafts: new Map(),
        pendingImageDataUrl: '',
        pendingCaptureMeta: null,
        runningTask: null,
        taskProgress: null
    },
    trainingWindow: {
        minimized: false,
        drag: null,
        initialized: false
    },
    nativeWindowDrag: null,
    trainingCapture: null,
    trainingCaptureDrag: null,
    immersive: {
        active: false,
        split: localStorage.getItem('scrutario.immersiveSplit') || 'horizontal',
        activeSlot: 0,
        slots: [],
        pdfCache: new Map(),
        renderToken: 0,
        panDrag: null
    }
};
const MIN_SCAN_REGION_SIZE = 0.0015;
const MIN_SCAN_DRAFT_SIZE = 0.0015;
const DIRECTION_OPTIONS = [
    { value: 'vertical-ttb-rtl', label: '先从上至下，再从右至左', arrow: '↓ ←', short: '上至下 / 右至左', layout: 'vertical', char: 'ttb', line: 'rtl' },
    { value: 'vertical-ttb-ltr', label: '先从上至下，再从左至右', arrow: '↓ →', short: '上至下 / 左至右', layout: 'vertical', char: 'ttb', line: 'ltr' },
    { value: 'vertical-btt-rtl', label: '先从下至上，再从右至左', arrow: '↑ ←', short: '下至上 / 右至左', layout: 'vertical', char: 'btt', line: 'rtl' },
    { value: 'vertical-btt-ltr', label: '先从下至上，再从左至右', arrow: '↑ →', short: '下至上 / 左至右', layout: 'vertical', char: 'btt', line: 'ltr' },
    { value: 'horizontal-ltr-ttb', label: '先从左至右，再从上至下', arrow: '→ ↓', short: '左至右 / 上至下', layout: 'horizontal', char: 'ltr', line: 'ttb' },
    { value: 'horizontal-rtl-ttb', label: '先从右至左，再从上至下', arrow: '← ↓', short: '右至左 / 上至下', layout: 'horizontal', char: 'rtl', line: 'ttb' },
    { value: 'horizontal-ltr-btt', label: '先从左至右，再从下至上', arrow: '→ ↑', short: '左至右 / 下至上', layout: 'horizontal', char: 'ltr', line: 'btt' },
    { value: 'horizontal-rtl-btt', label: '先从右至左，再从下至上', arrow: '← ↑', short: '右至左 / 下至上', layout: 'horizontal', char: 'rtl', line: 'btt' }
];
const LEGACY_DIRECTIONS = {
    'vertical-rtl': 'vertical-ttb-rtl',
    'vertical-rl': 'vertical-ttb-rtl',
    'vertical-ltr': 'vertical-btt-rtl',
    'vertical-lr': 'vertical-ttb-ltr',
    'horizontal-ltr': 'horizontal-ltr-ttb',
    'horizontal-rtl': 'horizontal-rtl-ttb'
};
function normalizeDirectionValue(direction) {
    const value = String(direction || '').trim();
    if (DIRECTION_OPTIONS.some((item) => item.value === value))
        return value;
    return LEGACY_DIRECTIONS[value] || 'horizontal-ltr-ttb';
}
function directionOption(direction) {
    const value = normalizeDirectionValue(direction);
    return DIRECTION_OPTIONS.find((item) => item.value === value) || DIRECTION_OPTIONS[4];
}
function fillDirectionSelect(select, value) {
    if (!select)
        return;
    select.replaceChildren();
    for (const item of DIRECTION_OPTIONS) {
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label;
        select.append(option);
    }
    select.value = normalizeDirectionValue(value || select.value);
}
const els = {
    windowDragStrip: document.querySelector('#windowDragStrip'),
    libraryRail: document.querySelector('#libraryRail'),
    libraryCollapseButton: document.querySelector('#libraryCollapseButton'),
    libraryMeta: document.querySelector('#libraryMeta'),
    globalImportButton: document.querySelector('#globalImportButton'),
    trainingHomeButton: document.querySelector('#trainingHomeButton'),
    settingsButton: document.querySelector('#settingsButton'),
    saveSettingsTopButton: document.querySelector('#saveSettingsTopButton'),
    exitSettingsTopButton: document.querySelector('#exitSettingsTopButton'),
    backToReaderButton: document.querySelector('#backToReaderButton'),
    settingsUnsavedBadge: document.querySelector('#settingsUnsavedBadge'),
    settingsOcrCard: document.querySelector('#settingsOcrCard'),
    settingsConverterCard: document.querySelector('#settingsConverterCard'),
    settingsTrainingCard: document.querySelector('#settingsTrainingCard'),
    settingsAppearanceCard: document.querySelector('#settingsAppearanceCard'),
    settingsUpdateCard: document.querySelector('#settingsUpdateCard'),
    settingsKeybindCard: document.querySelector('#settingsKeybindCard'),
    settingsLeaveDialog: document.querySelector('#settingsLeaveDialog'),
    settingsLeaveSummary: document.querySelector('#settingsLeaveSummary'),
    settingsLeaveStayButton: document.querySelector('#settingsLeaveStayButton'),
    settingsLeaveDiscardButton: document.querySelector('#settingsLeaveDiscardButton'),
    settingsLeaveSaveButton: document.querySelector('#settingsLeaveSaveButton'),
    importLibraryPackageButton: document.querySelector('#importLibraryPackageButton'),
    exportLibraryPackageButton: document.querySelector('#exportLibraryPackageButton'),
    documentList: document.querySelector('#documentList'),
    selectionBar: document.querySelector('#selectionBar'),
    selectionCount: document.querySelector('#selectionCount'),
    batchDeleteButton: document.querySelector('#batchDeleteButton'),
    documentContextMenu: document.querySelector('#documentContextMenu'),
    navButtons: [...document.querySelectorAll('.nav-item')],
    pageViews: [...document.querySelectorAll('.page-view')],
    currentStatus: document.querySelector('#currentStatus'),
    documentInfoButton: document.querySelector('#documentInfoButton'),
    deleteCurrentDocumentButton: document.querySelector('#deleteCurrentDocumentButton'),
    librarySelectedTitle: document.querySelector('#librarySelectedTitle'),
    librarySelectedMeta: document.querySelector('#librarySelectedMeta'),
    librarySelectedPages: document.querySelector('#librarySelectedPages'),
    librarySelectedStatus: document.querySelector('#librarySelectedStatus'),
    railSearchTab: document.querySelector('#railSearchTab'),
    railCategoryTab: document.querySelector('#railCategoryTab'),
    railBookmarksTab: document.querySelector('#railBookmarksTab'),
    railSearchCard: document.querySelector('#railSearchCard'),
    railCategoryCard: document.querySelector('#railCategoryCard'),
    railBookmarksCard: document.querySelector('#railBookmarksCard'),
    searchForm: document.querySelector('#searchForm'),
    searchInput: document.querySelector('#searchInput'),
    searchModeSelect: document.querySelector('#searchModeSelect'),
    bookmarkSearchForm: document.querySelector('#bookmarkSearchForm'),
    bookmarkSearchInput: document.querySelector('#bookmarkSearchInput'),
    addBookmarkButton: document.querySelector('#addBookmarkButton'),
    bookmarkList: document.querySelector('#bookmarkList'),
    bookmarkContextMenu: document.querySelector('#bookmarkContextMenu'),
    categoryFieldSelect: document.querySelector('#categoryFieldSelect'),
    categoryFuzzyToggle: document.querySelector('#categoryFuzzyToggle'),
    categoryClearButton: document.querySelector('#categoryClearButton'),
    categoryTree: document.querySelector('#categoryTree'),
    categoryHint: document.querySelector('#categoryHint'),
    searchResultsPanel: document.querySelector('#searchResultsPanel'),
    dropOverlay: document.querySelector('#dropOverlay'),
    currentTitle: document.querySelector('#currentTitle'),
    currentMeta: document.querySelector('#currentMeta'),
    prevPageButton: document.querySelector('#prevPageButton'),
    nextPageButton: document.querySelector('#nextPageButton'),
    pageInput: document.querySelector('#pageInput'),
    pageCountLabel: document.querySelector('#pageCountLabel'),
    toolbarMoreMenu: document.querySelector('.toolbar-more-menu'),
    toolbarMorePopover: document.querySelector('.toolbar-more-popover'),
    moreImportDocumentButton: document.querySelector('#moreImportDocumentButton'),
    moreImportLibraryPackageButton: document.querySelector('#moreImportLibraryPackageButton'),
    moreExportLibraryPackageButton: document.querySelector('#moreExportLibraryPackageButton'),
    importTextButton: document.querySelector('#importTextButton'),
    runOcrButton: document.querySelector('#runOcrButton'),
    pauseOcrButton: document.querySelector('#pauseOcrButton'),
    resumeOcrButton: document.querySelector('#resumeOcrButton'),
    cancelOcrButton: document.querySelector('#cancelOcrButton'),
    scanRulesButton: document.querySelector('#scanRulesButton'),
    exportTextButton: document.querySelector('#exportTextButton'),
    readerFullscreenButton: document.querySelector('#readerFullscreenButton'),
    immersiveReaderButton: document.querySelector('#immersiveReaderButton'),
    ocrTaskPanel: document.querySelector('#ocrTaskPanel'),
    ocrTaskTitle: document.querySelector('#ocrTaskTitle'),
    ocrTaskMessage: document.querySelector('#ocrTaskMessage'),
    ocrTaskProgressBar: document.querySelector('#ocrTaskProgressBar'),
    ocrIssuesButton: document.querySelector('#ocrIssuesButton'),
    retryIssuesButton: document.querySelector('#retryIssuesButton'),
    pdfFrame: document.querySelector('#pdfFrame'),
    pdfPaneTitle: document.querySelector('#pdfPaneTitle'),
    pdfCanvas: document.querySelector('#pdfCanvas'),
    textSourcePreview: document.querySelector('#textSourcePreview'),
    textSourcePreviewTitle: document.querySelector('#textSourcePreviewTitle'),
    textSourcePreviewBody: document.querySelector('#textSourcePreviewBody'),
    textSourcePreviewPage: document.querySelector('#textSourcePreviewPage'),
    pdfZoomResetButton: document.querySelector('#pdfZoomResetButton'),
    proofreadGrid: document.querySelector('.proofread-grid'),
    proofreadResizer: document.querySelector('#proofreadResizer'),
    immersiveWorkspace: document.querySelector('#immersiveWorkspace'),
    immersiveCanvasGrid: document.querySelector('#immersiveCanvasGrid'),
    exitImmersiveButton: document.querySelector('#exitImmersiveButton'),
    immersiveFullscreenButton: document.querySelector('#immersiveFullscreenButton'),
    immersiveContextMenu: document.querySelector('#immersiveContextMenu'),
    pdfPreviewStatus: document.querySelector('#pdfPreviewStatus'),
    pdfHighlightLayer: document.querySelector('#pdfHighlightLayer'),
    emptyPdf: document.querySelector('#emptyPdf'),
    correctionEditor: document.querySelector('#correctionEditor'),
    readingView: document.querySelector('#readingView'),
    correctionView: document.querySelector('#correctionView'),
    blocksView: document.querySelector('#blocksView'),
    readModeTab: document.querySelector('#readModeTab'),
    correctionTab: document.querySelector('#correctionTab'),
    blocksTab: document.querySelector('#blocksTab'),
    editorModeLabel: document.querySelector('#editorModeLabel'),
    localOcrButton: document.querySelector('#localOcrButton'),
    cancelLocalOcrButton: document.querySelector('#cancelLocalOcrButton'),
    ocrMap: document.querySelector('#ocrMap'),
    ocrBlockList: document.querySelector('#ocrBlockList'),
    savePageButton: document.querySelector('#savePageButton'),
    saveState: document.querySelector('#saveState'),
    resultCount: document.querySelector('#resultCount'),
    resultsList: document.querySelector('#resultsList'),
    importDialog: document.querySelector('#importDialog'),
    importForm: document.querySelector('#importForm'),
    importFileSummary: document.querySelector('#importFileSummary'),
    closeImportButton: document.querySelector('#closeImportButton'),
    cancelImportButton: document.querySelector('#cancelImportButton'),
    confirmImportButton: document.querySelector('#confirmImportButton'),
    importTitle: document.querySelector('#importTitle'),
    importAuthor: document.querySelector('#importAuthor'),
    importDynasty: document.querySelector('#importDynasty'),
    importVersion: document.querySelector('#importVersion'),
    importTags: document.querySelector('#importTags'),
    importRemarks: document.querySelector('#importRemarks'),
    autoOcrCheckbox: document.querySelector('#autoOcrCheckbox'),
    documentConverterDialog: document.querySelector('#documentConverterDialog'),
    documentConverterForm: document.querySelector('#documentConverterForm'),
    closeDocumentConverterButton: document.querySelector('#closeDocumentConverterButton'),
    cancelDocumentConverterButton: document.querySelector('#cancelDocumentConverterButton'),
    continueDocumentConverterButton: document.querySelector('#continueDocumentConverterButton'),
    documentConverterFileSummary: document.querySelector('#documentConverterFileSummary'),
    documentConverterDialogProgress: document.querySelector('#documentConverterDialogProgress'),
    documentConverterDialogList: document.querySelector('#documentConverterDialogList'),
    documentDialog: document.querySelector('#documentDialog'),
    documentForm: document.querySelector('#documentForm'),
    documentTitle: document.querySelector('#documentTitle'),
    documentAuthor: document.querySelector('#documentAuthor'),
    documentDynasty: document.querySelector('#documentDynasty'),
    documentVersion: document.querySelector('#documentVersion'),
    documentTags: document.querySelector('#documentTags'),
    documentRemarks: document.querySelector('#documentRemarks'),
    cancelDocumentButton: document.querySelector('#cancelDocumentButton'),
    saveDocumentButton: document.querySelector('#saveDocumentButton'),
    fileInfoDialog: document.querySelector('#fileInfoDialog'),
    fileInfoContent: document.querySelector('#fileInfoContent'),
    showSourceFileButton: document.querySelector('#showSourceFileButton'),
    showStoredFileButton: document.querySelector('#showStoredFileButton'),
    closeFileInfoButton: document.querySelector('#closeFileInfoButton'),
    bookmarkDialog: document.querySelector('#bookmarkDialog'),
    bookmarkForm: document.querySelector('#bookmarkForm'),
    bookmarkDialogTitle: document.querySelector('#bookmarkDialogTitle'),
    bookmarkId: document.querySelector('#bookmarkId'),
    bookmarkDocumentId: document.querySelector('#bookmarkDocumentId'),
    bookmarkPageNumber: document.querySelector('#bookmarkPageNumber'),
    bookmarkName: document.querySelector('#bookmarkName'),
    bookmarkColor: document.querySelector('#bookmarkColor'),
    bookmarkNotes: document.querySelector('#bookmarkNotes'),
    cancelBookmarkButton: document.querySelector('#cancelBookmarkButton'),
    scanRulesDialog: document.querySelector('#scanRulesDialog'),
    scanRulesForm: document.querySelector('#scanRulesForm'),
    scanRulesEnabled: document.querySelector('#scanRulesEnabled'),
    scanRuleScope: document.querySelector('#scanRuleScope'),
    scanRuleRangesField: document.querySelector('#scanRuleRangesField'),
    scanRuleRanges: document.querySelector('#scanRuleRanges'),
    scanRulePeriodFields: document.querySelector('#scanRulePeriodFields'),
    scanRulePeriodStart: document.querySelector('#scanRulePeriodStart'),
    scanRulePeriodStep: document.querySelector('#scanRulePeriodStep'),
    scanRuleDirection: document.querySelector('#scanRuleDirection'),
    smartRuleButton: document.querySelector('#smartRuleButton'),
    clearRegionsButton: document.querySelector('#clearRegionsButton'),
    rulePreviewPrevPage: document.querySelector('#rulePreviewPrevPage'),
    rulePreviewNextPage: document.querySelector('#rulePreviewNextPage'),
    rulePreviewPageInput: document.querySelector('#rulePreviewPageInput'),
    rulePreviewPageCount: document.querySelector('#rulePreviewPageCount'),
    rulePreviewZoomReset: document.querySelector('#rulePreviewZoomReset'),
    ruleCanvas: document.querySelector('#ruleCanvas'),
    ruleModifierHint: document.querySelector('#ruleModifierHint'),
    scanRegionList: document.querySelector('#scanRegionList'),
    scanRegionContextMenu: document.querySelector('#scanRegionContextMenu'),
    scanRuleProfileContextMenu: document.querySelector('#scanRuleProfileContextMenu'),
    cancelScanRulesButton: document.querySelector('#cancelScanRulesButton'),
    saveScanRulesButton: document.querySelector('#saveScanRulesButton'),
    ocrProfileDialog: document.querySelector('#ocrProfileDialog'),
    ocrProfileForm: document.querySelector('#ocrProfileForm'),
    ocrProfileNotice: document.querySelector('#ocrProfileNotice'),
    ocrModeButtons: [...document.querySelectorAll('[data-ocr-mode]')],
    ocrProfileList: document.querySelector('#ocrProfileList'),
    toggleLocalOcrModelsButton: document.querySelector('#toggleLocalOcrModelsButton'),
    localOcrModelList: document.querySelector('#localOcrModelList'),
    manageOcrPackagesButton: document.querySelector('#manageOcrPackagesButton'),
    cancelOcrProfileButton: document.querySelector('#cancelOcrProfileButton'),
    startOcrProfileButton: document.querySelector('#startOcrProfileButton'),
    scanRuleProfileSelect: document.querySelector('#scanRuleProfileSelect'),
    scanRuleProfileList: document.querySelector('#scanRuleProfileList'),
    scanRuleName: document.querySelector('#scanRuleName'),
    scanRuleColor: document.querySelector('#scanRuleColor'),
    addScanRuleProfileButton: document.querySelector('#addScanRuleProfileButton'),
    copyScanRuleProfileButton: document.querySelector('#copyScanRuleProfileButton'),
    deleteScanRuleProfileButton: document.querySelector('#deleteScanRuleProfileButton'),
    applyScanRuleProfileButton: document.querySelector('#applyScanRuleProfileButton'),
    unapplyScanRuleProfileButton: document.querySelector('#unapplyScanRuleProfileButton'),
    scanRuleApplyStatus: document.querySelector('#scanRuleApplyStatus'),
    exportScanRuleTemplateButton: document.querySelector('#exportScanRuleTemplateButton'),
    importScanRuleTemplateButton: document.querySelector('#importScanRuleTemplateButton'),
    scanRuleAction: document.querySelector('#scanRuleAction'),
    rulePageSearch: document.querySelector('#rulePageSearch'),
    rulePageFilter: document.querySelector('#rulePageFilter'),
    rulePageOverview: document.querySelector('#rulePageOverview'),
    ocrPagePackageList: document.querySelector('#ocrPagePackageList'),
    ocrPackageProgress: document.querySelector('#ocrPackageProgress'),
    refreshOcrPackagesButton: document.querySelector('#refreshOcrPackagesButton'),
    importOfflineOcrPackageButton: document.querySelector('#importOfflineOcrPackageButton'),
    documentConverterPackageList: document.querySelector('#documentConverterPackageList'),
    documentConverterProgress: document.querySelector('#documentConverterProgress'),
    refreshConverterPackagesButton: document.querySelector('#refreshConverterPackagesButton'),
    importOfflineConverterPackageButton: document.querySelector('#importOfflineConverterPackageButton'),
    exportOfflineConverterPackageButton: document.querySelector('#exportOfflineConverterPackageButton'),
    trainingPackageList: document.querySelector('#trainingPackageList'),
    trainingPackageProgress: document.querySelector('#trainingPackageProgress'),
    refreshTrainingPackagesButton: document.querySelector('#refreshTrainingPackagesButton'),
    installTrainingPackageButton: document.querySelector('#installTrainingPackageButton'),
    importOfflineTrainingPackageButton: document.querySelector('#importOfflineTrainingPackageButton'),
    exportOfflineTrainingPackageButton: document.querySelector('#exportOfflineTrainingPackageButton'),
    selfTestTrainingPackageButton: document.querySelector('#selfTestTrainingPackageButton'),
    openTrainingPackageDirButton: document.querySelector('#openTrainingPackageDirButton'),
    clearTrainingPackageCacheButton: document.querySelector('#clearTrainingPackageCacheButton'),
    operationProgressPopup: document.querySelector('#operationProgressPopup'),
    operationProgressTitle: document.querySelector('#operationProgressTitle'),
    operationProgressMessage: document.querySelector('#operationProgressMessage'),
    operationProgressPercent: document.querySelector('#operationProgressPercent'),
    operationProgressBar: document.querySelector('#operationProgressBar'),
    operationProgressPauseButton: document.querySelector('#operationProgressPauseButton'),
    operationProgressCancelButton: document.querySelector('#operationProgressCancelButton'),
    openDataFolderButton: document.querySelector('#openDataFolderButton'),
    openOcrPackageDirButton: document.querySelector('#openOcrPackageDirButton'),
    openOcrDownloadDirButton: document.querySelector('#openOcrDownloadDirButton'),
    storageSummary: document.querySelector('#storageSummary'),
    clearOcrCacheButton: document.querySelector('#clearOcrCacheButton'),
    excludeKeyButton: document.querySelector('#excludeKeyButton'),
    excludeKeyHint: document.querySelector('#excludeKeyHint'),
    insideKeyButton: document.querySelector('#insideKeyButton'),
    insideKeyHint: document.querySelector('#insideKeyHint'),
    infoKeyButton: document.querySelector('#infoKeyButton'),
    infoKeyHint: document.querySelector('#infoKeyHint'),
    trainingConsoleKeyButton: document.querySelector('#trainingConsoleKeyButton'),
    trainingConsoleKeyHint: document.querySelector('#trainingConsoleKeyHint'),
    trainingCaptureKeyButton: document.querySelector('#trainingCaptureKeyButton'),
    trainingCaptureKeyHint: document.querySelector('#trainingCaptureKeyHint'),
    bookmarkKeyButton: document.querySelector('#bookmarkKeyButton'),
    bookmarkKeyHint: document.querySelector('#bookmarkKeyHint'),
    ruleInfoOpacity: document.querySelector('#ruleInfoOpacity'),
    ruleInfoOpacityValue: document.querySelector('#ruleInfoOpacityValue'),
    ruleInfoTooltip: document.querySelector('#ruleInfoTooltip'),
    themeToggleButton: document.querySelector('#themeToggleButton'),
    themeStateLabel: document.querySelector('#themeStateLabel'),
    updateEnabled: document.querySelector('#updateEnabled'),
    updateOwner: document.querySelector('#updateOwner'),
    updateRepo: document.querySelector('#updateRepo'),
    updateChannel: document.querySelector('#updateChannel'),
    saveUpdateSettingsButton: document.querySelector('#saveUpdateSettingsButton'),
    checkUpdatesButton: document.querySelector('#checkUpdatesButton'),
    downloadUpdateButton: document.querySelector('#downloadUpdateButton'),
    installUpdateButton: document.querySelector('#installUpdateButton'),
    updateStatus: document.querySelector('#updateStatus'),
    updatePromptDialog: document.querySelector('#updatePromptDialog'),
    updatePromptList: document.querySelector('#updatePromptList'),
    updatePromptLaterButton: document.querySelector('#updatePromptLaterButton'),
    updatePromptSkipAllButton: document.querySelector('#updatePromptSkipAllButton'),
    updatePromptInstallAllButton: document.querySelector('#updatePromptInstallAllButton'),
    refreshLogsButton: document.querySelector('#refreshLogsButton'),
    openLogFolderButton: document.querySelector('#openLogFolderButton'),
    clearOldLogsButton: document.querySelector('#clearOldLogsButton'),
    logSummary: document.querySelector('#logSummary'),
    logFileList: document.querySelector('#logFileList'),
    ocrIssuesDialog: document.querySelector('#ocrIssuesDialog'),
    ocrIssuesForm: document.querySelector('#ocrIssuesForm'),
    retryPageRanges: document.querySelector('#retryPageRanges'),
    ocrIssuesList: document.querySelector('#ocrIssuesList'),
    retryPageRangesButton: document.querySelector('#retryPageRangesButton'),
    closeOcrIssuesButton: document.querySelector('#closeOcrIssuesButton'),
    trainingDialog: document.querySelector('#trainingDialog'),
    trainingForm: document.querySelector('#trainingForm'),
    closeTrainingButton: document.querySelector('#closeTrainingButton'),
    minimizeTrainingButton: document.querySelector('#minimizeTrainingButton'),
    trainingEnvironmentNotice: document.querySelector('#trainingEnvironmentNotice'),
    trainingNoticeInstallButton: document.querySelector('#trainingNoticeInstallButton'),
    trainingNoticeImportButton: document.querySelector('#trainingNoticeImportButton'),
    trainingNoticeSettingsButton: document.querySelector('#trainingNoticeSettingsButton'),
    trainingDatasetSelect: document.querySelector('#trainingDatasetSelect'),
    trainingDatasetName: document.querySelector('#trainingDatasetName'),
    newDatasetButton: document.querySelector('#newDatasetButton'),
    saveDatasetButton: document.querySelector('#saveDatasetButton'),
    importDatasetButton: document.querySelector('#importDatasetButton'),
    exportDatasetButton: document.querySelector('#exportDatasetButton'),
    openTrainingFolderButton: document.querySelector('#openTrainingFolderButton'),
    trainingTaskStatus: document.querySelector('#trainingTaskStatus'),
    trainingSampleCount: document.querySelector('#trainingSampleCount'),
    addTrainingSampleButton: document.querySelector('#addTrainingSampleButton'),
    trainingSampleList: document.querySelector('#trainingSampleList'),
    trainingModelName: document.querySelector('#trainingModelName'),
    trainingBaseModelSelect: document.querySelector('#trainingBaseModelSelect'),
    trainingBaseModelHint: document.querySelector('#trainingBaseModelHint'),
    backupSelectedTrainingModelButton: document.querySelector('#backupSelectedTrainingModelButton'),
    trainingModelDescription: document.querySelector('#trainingModelDescription'),
    trainingModelApplicableTo: document.querySelector('#trainingModelApplicableTo'),
    trainingModelNotes: document.querySelector('#trainingModelNotes'),
    trainingResultAction: document.querySelector('#trainingResultAction'),
    trainingProgressMessage: document.querySelector('#trainingProgressMessage'),
    trainingProgressPercent: document.querySelector('#trainingProgressPercent'),
    trainingProgressBar: document.querySelector('#trainingProgressBar'),
    submitTrainingButton: document.querySelector('#submitTrainingButton'),
    cancelTrainingTaskButton: document.querySelector('#cancelTrainingTaskButton'),
    importTrainedModelButton: document.querySelector('#importTrainedModelButton'),
    trainedModelList: document.querySelector('#trainedModelList'),
    trainingBackupList: document.querySelector('#trainingBackupList'),
    toast: document.querySelector('#toast')
};
function setupStudioNavigationLayout() {
    const topActions = document.querySelector('.top-actions');
    if (!topActions)
        return;
    let analysisButton = document.querySelector('#analysisButton');
    if (!analysisButton) {
        analysisButton = document.createElement('button');
        analysisButton.id = 'analysisButton';
        analysisButton.type = 'button';
        analysisButton.className = 'command-button active';
        analysisButton.title = '分析台';
        analysisButton.setAttribute('aria-label', '分析台');
        analysisButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5h16M5.5 5.5v12a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-12M8 10h8M8 14h5M9 19.5 7.5 22M15 19.5l1.5 2.5"/></svg><span>分析台</span>';
    }
    els.analysisButton = analysisButton;
    topActions.prepend(analysisButton);
    if (els.settingsButton) {
        els.settingsButton.title = '设置';
        els.settingsButton.setAttribute('aria-label', '设置');
        els.settingsButton.classList.add('command-button');
        els.settingsButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.67 4.14a2.34 2.34 0 0 1 4.66 0 2.34 2.34 0 0 0 3.32 1.91 2.34 2.34 0 0 1 2.33 4.04 2.34 2.34 0 0 0 0 3.82 2.34 2.34 0 0 1-2.33 4.04 2.34 2.34 0 0 0-3.32 1.91 2.34 2.34 0 0 1-4.66 0 2.34 2.34 0 0 0-3.32-1.91 2.34 2.34 0 0 1-2.33-4.04 2.34 2.34 0 0 0 0-3.82 2.34 2.34 0 0 1 2.33-4.04 2.34 2.34 0 0 0 3.32-1.91Z"/><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"/></svg><span>设置</span>';
        topActions.append(els.settingsButton);
    }
    if (els.trainingHomeButton) {
        els.trainingHomeButton.title = '训练集';
        els.trainingHomeButton.setAttribute('aria-label', '训练集');
        els.trainingHomeButton.classList.add('command-button');
        els.trainingHomeButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3h9A2.5 2.5 0 0 1 19 5.5v13A2.5 2.5 0 0 1 16.5 21h-9A2.5 2.5 0 0 1 5 18.5z"/><path d="M8.5 7.5h7M8.5 11.5h4M8.5 15.5h5.5"/></svg><span>训练集</span>';
        topActions.append(els.trainingHomeButton);
    }
    if (els.themeToggleButton) {
        els.themeToggleButton.classList.add('command-button', 'rail-theme-toggle');
        topActions.append(els.themeToggleButton);
    }
    if (els.globalImportButton) {
        const currentTools = document.querySelector('.current-tools');
        els.globalImportButton.classList.remove('command-button');
        els.globalImportButton.classList.add('import-workbench-button');
        els.globalImportButton.title = '导入资料';
        els.globalImportButton.setAttribute('aria-label', '导入资料');
        els.globalImportButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v10m0-10 4 4m-4-4-4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg><span>导入资料</span>';
        currentTools?.prepend(els.globalImportButton);
    }
    if (els.deleteCurrentDocumentButton) {
        els.deleteCurrentDocumentButton.classList.add('icon-action-button');
        els.deleteCurrentDocumentButton.title = '删除资料';
        els.deleteCurrentDocumentButton.setAttribute('aria-label', '删除资料');
        els.deleteCurrentDocumentButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M9 7l1-2h4l1 2M6 7l1 14h10l1-14"/></svg><span>删除资料</span>';
    }
    const managerHeader = document.querySelector('#settingsPage .manager-header');
    if (managerHeader && els.saveSettingsTopButton && els.exitSettingsTopButton && els.settingsUnsavedBadge) {
        let settingsActions = managerHeader.querySelector('.settings-header-actions');
        if (!settingsActions) {
            settingsActions = document.createElement('div');
            settingsActions.className = 'settings-header-actions';
            managerHeader.append(settingsActions);
        }
        els.settingsUnsavedBadge.textContent = '有未保存设置';
        els.saveSettingsTopButton.textContent = '保存设置';
        els.exitSettingsTopButton.textContent = '退出设置';
        settingsActions.append(els.settingsUnsavedBadge, els.saveSettingsTopButton, els.exitSettingsTopButton);
    }
}
setupStudioNavigationLayout();
function setupTrainingModelPanels() {
    const panel = els.trainedModelList?.closest('.training-submit-panel');
    if (!panel || panel.dataset.rebuilt === '1')
        return;
    panel.dataset.rebuilt = '1';
    panel.classList.add('training-model-dock');
    const switcher = document.createElement('div');
    switcher.className = 'training-panel-switch';
    switcher.innerHTML = `
    <button type="button" class="active" data-training-side="train" title="模型训练" aria-label="模型训练">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19h14M7 19V5h10v14M9.5 8h5M9.5 11h5M9.5 14h3"/></svg><span>模型训练</span>
    </button>
    <button type="button" data-training-side="models" title="训练模型管理" aria-label="训练模型管理">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M6 7v11h12V7M8 10h8M8 14h5M9 7l1-2h4l1 2"/></svg><span>模型管理</span>
    </button>
  `;
    const trainPage = document.createElement('div');
    trainPage.className = 'training-side-page active';
    trainPage.dataset.trainingSidePanel = 'train';
    const modelPage = document.createElement('div');
    modelPage.className = 'training-side-page';
    modelPage.dataset.trainingSidePanel = 'models';
    const backupTitle = els.trainingBackupList?.previousElementSibling?.classList?.contains('training-panel-title')
        ? els.trainingBackupList.previousElementSibling
        : null;
    const managementNodes = new Set([
        els.backupSelectedTrainingModelButton,
        els.importTrainedModelButton,
        els.trainedModelList,
        backupTitle,
        els.trainingBackupList
    ].filter(Boolean));
    const nodes = [...panel.childNodes];
    for (const node of nodes) {
        if (managementNodes.has(node))
            continue;
        trainPage.append(node);
    }
    const modelHeader = document.createElement('div');
    modelHeader.className = 'training-model-manager-head';
    modelHeader.innerHTML = '<strong>本地模型库</strong><span>训练、导入、备份的模型统一在这里管理</span>';
    modelPage.append(modelHeader);
    if (els.backupSelectedTrainingModelButton)
        modelPage.append(els.backupSelectedTrainingModelButton);
    if (els.importTrainedModelButton) {
        els.importTrainedModelButton.textContent = '导入模型包';
        modelPage.append(els.importTrainedModelButton);
    }
    if (els.trainedModelList)
        modelPage.append(els.trainedModelList);
    if (backupTitle)
        backupTitle.remove();
    if (els.trainingBackupList)
        els.trainingBackupList.remove();
    panel.replaceChildren(switcher, trainPage, modelPage);
    for (const button of switcher.querySelectorAll('[data-training-side]')) {
        button.addEventListener('click', () => {
            const target = button.dataset.trainingSide;
            for (const item of switcher.querySelectorAll('[data-training-side]')) {
                item.classList.toggle('active', item === button);
            }
            for (const page of panel.querySelectorAll('[data-training-side-panel]')) {
                page.classList.toggle('active', page.dataset.trainingSidePanel === target);
            }
        });
    }
}
function setupSettingsLocalModelCard() {
    if (document.querySelector('#settingsModelCard') || !els.settingsTrainingCard)
        return;
    const card = document.createElement('section');
    card.id = 'settingsModelCard';
    card.className = 'settings-card local-model-manager-card';
    card.dataset.settingsSection = 'models';
    card.innerHTML = `
    <div class="settings-card-title">
      <div>
        <div class="panel-title">本地模型</div>
        <p>管理训练、导入、备份得到的本地模型</p>
      </div>
      <div class="settings-actions compact">
        <button id="settingsImportTrainedModelButton" type="button" title="导入模型包" aria-label="导入模型包">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v10m0-10 4 4m-4-4-4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/></svg><span>导入</span>
        </button>
      </div>
    </div>
    <div id="settingsLocalModelList" class="trained-model-list local-model-manager-list"></div>
  `;
    els.settingsTrainingCard.after(card);
    els.settingsModelCard = card;
    els.settingsLocalModelList = card.querySelector('#settingsLocalModelList');
    card.querySelector('#settingsImportTrainedModelButton')?.addEventListener('click', importTrainedModel);
}
function setupSettingsSectionTabs() {
    const shell = document.querySelector('#settingsPage .settings-shell');
    const header = shell?.querySelector('.manager-header');
    if (!shell || !header || document.querySelector('#settingsModuleNav'))
        return;
    const libraryCard = els.importLibraryPackageButton?.closest('.settings-card');
    const logsCard = els.logSummary?.closest('.settings-card');
    const storageCard = els.storageSummary?.closest('.storage-panel');
    if (libraryCard) {
        libraryCard.id = libraryCard.id || 'settingsLibraryCard';
        libraryCard.dataset.settingsSection = 'library';
    }
    if (logsCard) {
        logsCard.id = logsCard.id || 'settingsLogsCard';
        logsCard.dataset.settingsSection = 'logs';
    }
    if (storageCard) {
        storageCard.id = storageCard.id || 'settingsStorageCard';
        storageCard.dataset.settingsSection = 'storage';
    }
    const tabs = [
        ['ocr', 'OCR', 'M5 17h14M7 7h10M8 7v10m8-10v10M4 17h16'],
        ['converter', '转换', 'M6 4h8l4 4v12H6zM14 4v5h5M8 13h8M8 16h6'],
        ['training', '训练', 'M6 5h12v14H6zM9 9h6M9 13h4M9 17h6'],
        ['updates', '更新', 'M12 5v4l3 3M12 9l-3 3M4 12a8 8 0 0 1 13-6M20 12a8 8 0 0 1-13 6'],
        ['models', '模型', 'M5 8h14M7 8v10h10V8M9 12h6M9 15h4'],
        ['library', '资料包', 'M4 7h6l2 2h8v10H4zM7 13h10'],
        ['storage', '存储', 'M5 7c0-2 14-2 14 0v10c0 2-14 2-14 0zM5 7c0 2 14 2 14 0M5 12c0 2 14 2 14 0'],
        ['logs', '日志', 'M6 4h12v16H6zM9 8h6M9 12h6M9 16h4'],
        ['keybinds', '键位', 'M4 8h16v10H4zM7 11h2M11 11h2M15 11h2M7 15h10']
    ];
    const nav = document.createElement('nav');
    nav.id = 'settingsModuleNav';
    nav.className = 'settings-module-nav';
    nav.setAttribute('aria-label', '设置模块');
    for (const [section, label, pathData] of tabs) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.settingsTab = section;
        button.title = label;
        button.setAttribute('aria-label', label);
        button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${pathData}"/></svg><span>${label}</span>`;
        button.addEventListener('click', () => setSettingsSection(section));
        nav.append(button);
    }
    header.after(nav);
    els.settingsModuleTabs = [...nav.querySelectorAll('[data-settings-tab]')];
    els.settingsSectionCards = [...shell.querySelectorAll('[data-settings-section]')];
    setSettingsSection(state.settingsSection || 'ocr');
}
function setSettingsSection(section) {
    const available = new Set((els.settingsSectionCards || []).map((card) => card.dataset.settingsSection));
    const target = available.has(section) ? section : 'ocr';
    const alreadyActive = state.settingsSection === target
        && (els.settingsSectionCards || []).length > 0
        && (els.settingsSectionCards || []).every((card) => {
            const active = card.dataset.settingsSection === target;
            return card.hidden === !active && card.classList.contains('active-settings-section') === active;
        });
    if (alreadyActive) {
        updateSettingsDirtyUI();
        if (state.activePage === 'settings')
            scheduleSettingsSectionLoad(target, { immediate: true });
        return;
    }
    state.settingsSection = target;
    localStorage.setItem('scrutario.settingsSection', target);
    for (const card of els.settingsSectionCards || []) {
        const active = card.dataset.settingsSection === target;
        card.hidden = !active;
        card.classList.toggle('active-settings-section', active);
    }
    for (const tab of els.settingsModuleTabs || []) {
        const active = tab.dataset.settingsTab === target;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    updateSettingsDirtyUI();
    if (state.activePage === 'settings')
        scheduleSettingsSectionLoad(target, { immediate: true });
}
function scheduleIdleTask(callback, timeout = 1200) {
    const idle = window.requestIdleCallback;
    if (typeof idle === 'function') {
        idle(() => callback(), { timeout });
        return;
    }
    setTimeout(callback, 80);
}
function withUiTimeout(promise, timeoutMs = 8000, fallback = null) {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(fallback), timeoutMs);
        })
    ]).finally(() => {
        if (timer)
            clearTimeout(timer);
    });
}
function settingsSectionErrorLabel(section) {
    return ({
        ocr: 'OCR 能力加载失败',
        converter: '文档转换能力加载失败',
        training: '训练能力加载失败',
        updates: '更新状态加载失败',
        models: '本地模型加载失败',
        storage: '本地存储加载失败',
        logs: '日志加载失败'
    })[section] || '设置加载失败';
}
async function loadSettingsSectionData(section) {
    if (section === 'ocr')
        return renderOcrPackages();
    if (section === 'converter')
        return refreshDocumentConverters();
    if (section === 'training')
        return refreshTrainingPackages();
    if (section === 'updates')
        return refreshAppUpdateSettings();
    if (section === 'models')
        return refreshLocalModelState();
    if (section === 'storage')
        return refreshStoragePaths();
    if (section === 'logs')
        return refreshLogs();
    return null;
}
function scheduleSettingsSectionLoad(section, options = {}) {
    const target = section || 'ocr';
    if (!options.force && state.settingsLoadedSections.has(target))
        return;
    if (state.settingsLoadingSections.has(target))
        return;
    const run = async () => {
        if (state.activePage !== 'settings' && !options.background)
            return;
        if (!options.force && state.settingsLoadedSections.has(target))
            return;
        if (state.settingsLoadingSections.has(target))
            return;
        state.settingsLoadingSections.add(target);
        try {
            await loadSettingsSectionData(target);
            state.settingsLoadedSections.add(target);
        }
        catch (error) {
            showError(error, settingsSectionErrorLabel(target));
        }
        finally {
            state.settingsLoadingSections.delete(target);
        }
    };
    if (options.immediate) {
        requestAnimationFrame(() => run());
    }
    else {
        scheduleIdleTask(run, options.timeout || 1400);
    }
}
function scheduleSettingsPrefetch() {
    if (state.settingsPrefetchScheduled || state.activePage !== 'settings')
        return;
    state.settingsPrefetchScheduled = true;
    const order = ['converter', 'training', 'updates', 'models', 'storage', 'logs', 'ocr', 'library', 'keybinds']
        .filter((section) => section !== state.settingsSection);
    let index = 0;
    const pump = () => {
        if (state.activePage !== 'settings') {
            state.settingsPrefetchScheduled = false;
            return;
        }
        const section = order[index++];
        if (!section) {
            state.settingsPrefetchScheduled = false;
            return;
        }
        scheduleSettingsSectionLoad(section);
        setTimeout(pump, 180);
    };
    scheduleIdleTask(pump, 1600);
}
function positionToolbarMoreMenu() {
    const menu = els.toolbarMoreMenu;
    const popover = els.toolbarMorePopover;
    const summary = menu?.querySelector('summary');
    if (!menu || !popover || !summary || !menu.open)
        return;
    const rect = summary.getBoundingClientRect();
    const gap = 8;
    const estimatedWidth = Math.max(popover.offsetWidth || 176, 176);
    const top = Math.min(Math.max(rect.bottom + gap, gap), Math.max(window.innerHeight - 24, gap));
    const right = Math.max(gap, Math.min(window.innerWidth - rect.right, window.innerWidth - estimatedWidth - gap));
    popover.style.setProperty('--toolbar-more-top', `${Math.round(top)}px`);
    popover.style.setProperty('--toolbar-more-right', `${Math.round(right)}px`);
}
setupTrainingModelPanels();
setupSettingsLocalModelCard();
setupSettingsSectionTabs();
function showToast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => {
        els.toast.hidden = true;
    }, 3200);
}
function friendlyError(error, fallback = '操作失败') {
    const raw = String(error?.message || error || '');
    const message = raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '').trim();
    if (/fetch failed|network|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(message)) {
        return '网络连接失败，请检查网络后重试';
    }
    if (/ENOENT|no such file/i.test(message)) {
        return '缺少必要文件，请使用最新测试版或重新安装后重试';
    }
    if (/EACCES|EPERM|Access is denied/i.test(message)) {
        return '没有访问权限，请关闭正在运行的程序或换一个可写目录';
    }
    return message || fallback;
}
function showError(error, fallback) {
    showToast(friendlyError(error, fallback));
}
async function showAppDialog(options = {}) {
    if (!window.scrutario?.dialogs?.show) {
        return { id: options.defaultId || 'ok' };
    }
    try {
        return await window.scrutario.dialogs.show(options);
    }
    catch (error) {
        showError(error, '弹窗打开失败');
        return { id: options.cancelId || 'cancel' };
    }
}
async function confirmAppDialog(message, options = {}) {
    const smokeDialogResult = window.__scrutarioSmokeDialogResult;
    if (smokeDialogResult)
        return smokeDialogResult === 'ok';
    const smokeAutoResolveId = 'ok';
    const result = await showAppDialog({
        title: options.title || '请确认',
        message,
        detail: options.detail || '',
        width: options.width || 540,
        height: options.height || 300,
        cancelId: 'cancel',
        defaultId: 'ok',
        smokeAutoResolveId,
        buttons: [
            { id: 'cancel', label: options.cancelLabel || '取消', role: 'secondary' },
            { id: 'ok', label: options.okLabel || '确定', role: options.danger ? 'danger' : 'primary' }
        ]
    });
    return result?.id === 'ok';
}
function isUpdateCancelledError(error) {
    return /取消|cancel/i.test(String(error?.message || error || ''));
}
function isPackageStoppedError(error) {
    return /暂停|已暂停|取消|已取消|paused|cancel/i.test(String(error?.message || error || ''));
}
function progressPercentFromPayload(payload = {}) {
    const explicit = Number(payload.percent);
    if (Number.isFinite(explicit))
        return Math.max(0, Math.min(100, Math.round(explicit)));
    const downloaded = Number(payload.downloaded || 0);
    const total = Number(payload.total || 0);
    if (total > 0)
        return Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
    if (/done|complete|self_test_done/i.test(String(payload.stage || '')))
        return 100;
    return null;
}
function showOperationProgressPopup() {
    const popup = els.operationProgressPopup;
    if (!popup)
        return;
    popup.hidden = false;
    if (typeof popup.showPopover !== 'function')
        return;
    try {
        if (popup.matches(':popover-open'))
            popup.hidePopover();
        popup.showPopover();
    }
    catch {
        popup.hidden = false;
    }
}
function hideOperationProgressPopup() {
    const popup = els.operationProgressPopup;
    if (!popup)
        return;
    if (typeof popup.hidePopover === 'function') {
        try {
            if (popup.matches(':popover-open'))
                popup.hidePopover();
        }
        catch {
            // Fall back to hidden below.
        }
    }
    popup.hidden = true;
    if (els.operationProgressPauseButton)
        els.operationProgressPauseButton.hidden = true;
    if (els.operationProgressCancelButton)
        els.operationProgressCancelButton.hidden = true;
    state.operationProgressMode = '';
}
function setOperationProgress({ title = '正在处理', message = '', percent = null, active = true, done = false, cancelable = false, cancelLabel = '取消', pausable = false, pauseLabel = '暂停', mode = '' } = {}) {
    if (!els.operationProgressPopup)
        return;
    clearTimeout(state.operationProgressTimer);
    if (mode)
        state.operationProgressMode = mode;
    const value = Number.isFinite(Number(percent)) ? Math.max(0, Math.min(100, Math.round(Number(percent)))) : null;
    els.operationProgressTitle.textContent = title;
    els.operationProgressMessage.textContent = message || '请稍候';
    els.operationProgressPercent.textContent = value === null ? '处理中' : `${value}%`;
    els.operationProgressBar.style.width = `${value === null ? 35 : value}%`;
    els.operationProgressPopup.classList.toggle('is-indeterminate', value === null && active && !done);
    els.operationProgressPopup.classList.toggle('is-done', done);
    if (els.operationProgressPauseButton) {
        els.operationProgressPauseButton.hidden = !pausable || done || !active;
        els.operationProgressPauseButton.textContent = pauseLabel;
    }
    if (els.operationProgressCancelButton) {
        els.operationProgressCancelButton.hidden = !cancelable || done || !active;
        els.operationProgressCancelButton.textContent = cancelLabel;
    }
    showOperationProgressPopup();
    if (done || !active) {
        state.operationProgressTimer = setTimeout(() => {
            hideOperationProgressPopup();
            els.operationProgressPopup.classList.remove('is-indeterminate', 'is-done');
        }, done ? 1200 : 600);
    }
}
function updateOperationProgressFromPayload(title, payload = {}, fallback = '') {
    const percent = progressPercentFromPayload(payload);
    const message = payload.message || fallback || title;
    const done = percent === 100 || /done|complete|self_test_done|import_done|failed/i.test(String(payload.stage || ''));
    setOperationProgress({ title, message, percent: done && percent === null ? 100 : percent, done });
}
function renderAppUpdateState(snapshot = {}) {
    const config = snapshot.config || {};
    const updateState = snapshot.state || snapshot || {};
    if (snapshot.status || snapshot.message) {
        updateState.status = snapshot.status || updateState.status;
        updateState.message = snapshot.message || updateState.message;
    }
    if (snapshot.config) {
        if (els.updateEnabled)
            els.updateEnabled.checked = Boolean(config.enabled);
        if (els.updateOwner)
            els.updateOwner.value = config.owner || '';
        if (els.updateRepo)
            els.updateRepo.value = config.repo || '';
        if (els.updateChannel)
            els.updateChannel.value = config.channel || 'latest';
    }
    const status = updateState.status || 'idle';
    const message = updateState.message || '尚未检查更新';
    const version = updateState.updateInfo?.version ? ` · ${updateState.updateInfo.version}` : '';
    if (els.updateStatus) {
        els.updateStatus.textContent = config.enabled === false ? '自动检测更新已关闭' : `${message}${version}`;
        els.updateStatus.dataset.status = status;
    }
    if (els.checkUpdatesButton) {
        els.checkUpdatesButton.disabled = config.enabled === false;
    }
    if (els.downloadUpdateButton) {
        els.downloadUpdateButton.disabled = !(status === 'available' || status === 'downloading');
        els.downloadUpdateButton.textContent = status === 'downloading' ? '下载中' : '下载更新';
    }
    if (els.installUpdateButton) {
        els.installUpdateButton.disabled = !updateState.downloaded && status !== 'downloaded';
    }
    if (Array.isArray(snapshot.updates)) {
        state.availableUpdates = snapshot.updates;
        renderUpdatePromptList();
    }
    else if (Array.isArray(updateState.availableUpdates)) {
        state.availableUpdates = updateState.availableUpdates;
        renderUpdatePromptList();
    }
}
function updateTypeLabel(item = {}) {
    if (item.type === 'app')
        return '主程序';
    if (item.kind === 'ocr')
        return 'OCR';
    if (item.kind === 'converter')
        return '文档转换';
    if (item.kind === 'training')
        return '训练';
    return '能力包';
}
function renderUpdatePromptList() {
    if (!els.updatePromptList)
        return;
    els.updatePromptList.replaceChildren();
    const updates = state.availableUpdates || [];
    if (!updates.length) {
        const empty = document.createElement('div');
        empty.className = 'operation-log';
        empty.textContent = '当前没有可更新内容';
        els.updatePromptList.append(empty);
        return;
    }
    for (const item of updates) {
        const row = document.createElement('article');
        row.className = 'update-prompt-item';
        const meta = document.createElement('div');
        meta.className = 'update-prompt-meta';
        const title = document.createElement('strong');
        title.textContent = `${updateTypeLabel(item)} · ${item.name || item.id}`;
        const detail = document.createElement('span');
        const current = item.installed === false ? '未安装' : `当前 ${item.currentVersion || '未知'}`;
        detail.textContent = `${current} → ${item.version || '新版'}`;
        meta.append(title, detail);
        row.append(meta);
        els.updatePromptList.append(row);
    }
}
function showUpdatePrompt(updates = state.availableUpdates) {
    state.availableUpdates = Array.isArray(updates) ? updates : [];
    renderUpdatePromptList();
    if (!state.availableUpdates.length)
        return false;
    const names = state.availableUpdates
        .slice(0, 4)
        .map((item) => `${item.name || item.id || 'update'} ${item.version || ''}`.trim())
        .join('\n');
    const suffix = state.availableUpdates.length > 4 ? `\n+ ${state.availableUpdates.length - 4} more` : '';
    showAppDialog({
        title: '发现可用更新',
        message: `${state.availableUpdates.length} 项内容可以更新`,
        detail: `${names}${suffix}`,
        width: 560,
        height: 340,
        cancelId: 'later',
        defaultId: 'download',
        smokeAutoResolveId: 'later',
        buttons: [
            { id: 'later', label: '取消', role: 'secondary' },
            { id: 'skip', label: '跳过该版本', role: 'danger' },
            { id: 'download', label: '确认下载', role: 'primary' }
        ]
    }).then((result) => {
        if (result?.id === 'download') {
            installAllAvailableUpdates().catch((error) => showError(error, '更新失败'));
        }
        else if (result?.id === 'skip') {
            skipAllAvailableUpdates().catch((error) => showError(error, '跳过更新失败'));
        }
    });
    return true;
}
async function refreshAppUpdateSettings() {
    if (!window.scrutario?.appUpdates)
        return;
    try {
        const snapshot = await window.scrutario.appUpdates.get();
        renderAppUpdateState(snapshot);
        return snapshot;
    }
    catch (error) {
        showError(error, '读取更新设置失败');
        return null;
    }
}
async function autoCheckUpdatesOnStart() {
    if (!window.scrutario?.appUpdates)
        return;
    const snapshot = await refreshAppUpdateSettings();
    if (!snapshot?.config?.enabled || !snapshot.config.owner || !snapshot.config.repo)
        return;
    try {
        const result = await window.scrutario.appUpdates.checkAll({ silent: true });
        renderAppUpdateState(result);
        if (result.updates?.length)
            showUpdatePrompt(result.updates);
    }
    catch {
        // 自动检查失败只记录到后台日志和设置页状态，不打断启动流程
    }
}
function collectAppUpdateConfig() {
    return {
        enabled: Boolean(els.updateEnabled?.checked),
        owner: els.updateOwner?.value || '',
        repo: els.updateRepo?.value || '',
        channel: els.updateChannel?.value || 'latest'
    };
}
async function saveAppUpdateSettings() {
    if (!window.scrutario?.appUpdates)
        return;
    els.saveUpdateSettingsButton.disabled = true;
    try {
        const snapshot = await window.scrutario.appUpdates.saveConfig(collectAppUpdateConfig());
        renderAppUpdateState(snapshot);
        showToast('更新设置已保存');
    }
    catch (error) {
        showError(error, '保存更新设置失败');
    }
    finally {
        els.saveUpdateSettingsButton.disabled = false;
    }
}
async function checkAppUpdates() {
    if (!window.scrutario?.appUpdates)
        return;
    if (els.updateEnabled && !els.updateEnabled.checked) {
        showToast('自动检测更新已关闭');
        return;
    }
    els.checkUpdatesButton.disabled = true;
    setOperationProgress({ title: '检查更新', message: '正在连接 GitHub Release', percent: 0 });
    try {
        await window.scrutario.appUpdates.saveConfig(collectAppUpdateConfig());
        const snapshot = await window.scrutario.appUpdates.checkAll({ manual: true });
        renderAppUpdateState(snapshot);
        if (snapshot.updates?.length)
            showUpdatePrompt(snapshot.updates);
        setOperationProgress({ title: '检查更新', message: snapshot.state?.message || '检查完成', percent: 100, done: true });
    }
    catch (error) {
        setOperationProgress({ title: '检查更新失败', message: friendlyError(error, '检查更新失败'), percent: 100, done: true });
        showError(error, '检查更新失败');
    }
    finally {
        els.checkUpdatesButton.disabled = false;
    }
}
async function installSingleUpdate(item = {}) {
    if (!item.updateId)
        return;
    if (item.type === 'app') {
        setOperationProgress({ title: '下载主程序更新', message: '正在检查并下载新版安装包', percent: 0, cancelable: true });
        await window.scrutario.appUpdates.check({ manual: true });
        const result = await window.scrutario.appUpdates.download();
        if (result?.status === 'cancelled' || result?.state?.status === 'cancelled')
            return;
        showToast('主程序更新已下载，准备好后可重启安装');
        return;
    }
    setOperationProgress({ title: '更新能力包', message: `正在更新 ${item.name || item.id}`, percent: 0, cancelable: true });
    const snapshot = await window.scrutario.appUpdates.installCapability(item.updateId);
    renderAppUpdateState(snapshot);
    showToast(`${item.name || '能力包'} 已更新`);
    if (!snapshot.updates?.length && els.updatePromptDialog?.open)
        els.updatePromptDialog.close();
}
async function skipSingleUpdate(item = {}) {
    if (!item.updateId || !item.version)
        return;
    const snapshot = await window.scrutario.appUpdates.skip({ updateId: item.updateId, version: item.version });
    renderAppUpdateState(snapshot);
    showToast(`已跳过 ${item.name || item.updateId} ${item.version}`);
    if (!snapshot.updates?.length && els.updatePromptDialog?.open)
        els.updatePromptDialog.close();
}
async function installAllAvailableUpdates() {
    const updates = [...(state.availableUpdates || [])];
    if (!updates.length)
        return;
    if (els.updatePromptInstallAllButton)
        els.updatePromptInstallAllButton.disabled = true;
    if (els.updatePromptSkipAllButton)
        els.updatePromptSkipAllButton.disabled = true;
    try {
        for (const item of updates) {
            try {
                await installSingleUpdate(item);
            }
            catch (error) {
                if (isUpdateCancelledError(error)) {
                    setOperationProgress({ title: '下载更新', message: '更新下载已取消', percent: 100, done: true });
                    break;
                }
                throw error;
            }
        }
    }
    finally {
        if (els.updatePromptInstallAllButton)
            els.updatePromptInstallAllButton.disabled = false;
        if (els.updatePromptSkipAllButton)
            els.updatePromptSkipAllButton.disabled = false;
    }
}
async function skipAllAvailableUpdates() {
    const updates = [...(state.availableUpdates || [])];
    if (!updates.length)
        return;
    if (els.updatePromptInstallAllButton)
        els.updatePromptInstallAllButton.disabled = true;
    if (els.updatePromptSkipAllButton)
        els.updatePromptSkipAllButton.disabled = true;
    try {
        for (const item of updates) {
            await skipSingleUpdate(item);
        }
    }
    finally {
        if (els.updatePromptInstallAllButton)
            els.updatePromptInstallAllButton.disabled = false;
        if (els.updatePromptSkipAllButton)
            els.updatePromptSkipAllButton.disabled = false;
    }
}
async function tryInstallCapabilityFromGitHub(updateId, refreshAfterInstall) {
    if (!window.scrutario?.appUpdates || !updateId)
        return false;
    const snapshot = await window.scrutario.appUpdates.get().catch(() => null);
    if (!snapshot?.config?.owner || !snapshot.config.repo)
        return false;
    try {
        setOperationProgress({ title: 'GitHub 能力包', message: '正在检查 GitHub Release 中的能力包', percent: 0 });
        const result = await window.scrutario.appUpdates.installCapability(updateId);
        renderAppUpdateState(result);
        if (typeof refreshAfterInstall === 'function')
            await refreshAfterInstall();
        setOperationProgress({ title: 'GitHub 能力包', message: '能力包已安装或更新', percent: 100, done: true });
        return true;
    }
    catch (error) {
        const message = String(error?.message || error || '');
        if (/没有找到对应|not_configured|owner|repo|HTTP 404|Not Found|release/i.test(message)) {
            return false;
        }
        throw error;
    }
}
async function downloadAppUpdate() {
    if (!window.scrutario?.appUpdates)
        return;
    els.downloadUpdateButton.disabled = true;
    setOperationProgress({ title: '下载更新', message: '正在准备下载', percent: 0, cancelable: true });
    try {
        const snapshot = await window.scrutario.appUpdates.download();
        renderAppUpdateState(snapshot);
        if (snapshot?.status === 'cancelled' || snapshot?.state?.status === 'cancelled')
            return;
    }
    catch (error) {
        setOperationProgress({ title: '下载更新失败', message: friendlyError(error, '下载更新失败'), percent: 100, done: true });
        showError(error, '下载更新失败');
    }
    finally {
        els.downloadUpdateButton.disabled = false;
    }
}
async function cancelUpdateDownload() {
    if (!window.scrutario?.appUpdates?.cancel)
        return;
    if (els.operationProgressCancelButton)
        els.operationProgressCancelButton.disabled = true;
    try {
        const snapshot = await window.scrutario.appUpdates.cancel();
        renderAppUpdateState(snapshot);
        setOperationProgress({ title: '下载更新', message: '更新下载已取消', percent: 100, done: true });
    }
    catch (error) {
        showError(error, '取消更新失败');
    }
    finally {
        if (els.operationProgressCancelButton)
            els.operationProgressCancelButton.disabled = false;
    }
}
async function pauseOcrPackageOperation() {
    if (!window.scrutario?.ocr?.packages?.pause)
        return;
    if (els.operationProgressPauseButton)
        els.operationProgressPauseButton.disabled = true;
    try {
        await window.scrutario.ocr.packages.pause();
        setOperationProgress({
            title: '识别能力处理',
            message: '已暂停，下次点击下载会从已下载部分继续',
            percent: progressPercentFromPayload({}),
            done: true
        });
    }
    catch (error) {
        showError(error, '暂停能力包任务失败');
    }
    finally {
        if (els.operationProgressPauseButton)
            els.operationProgressPauseButton.disabled = false;
    }
}
async function cancelOcrPackageOperation() {
    if (!window.scrutario?.ocr?.packages?.cancel)
        return;
    if (els.operationProgressCancelButton)
        els.operationProgressCancelButton.disabled = true;
    try {
        await window.scrutario.ocr.packages.cancel();
        setOperationProgress({
            title: '识别能力处理',
            message: '已取消，未完成下载已删除',
            percent: 100,
            done: true
        });
    }
    catch (error) {
        showError(error, '取消能力包任务失败');
    }
    finally {
        if (els.operationProgressCancelButton)
            els.operationProgressCancelButton.disabled = false;
    }
}
async function handleOperationProgressPause() {
    if (state.operationProgressMode === 'ocr-package') {
        await pauseOcrPackageOperation();
    }
}
async function handleOperationProgressCancel() {
    if (state.operationProgressMode === 'ocr-package') {
        await cancelOcrPackageOperation();
        return;
    }
    await cancelUpdateDownload();
}
async function installAppUpdate() {
    if (!window.scrutario?.appUpdates)
        return;
    setOperationProgress({ title: '安装更新', message: '正在关闭后台任务并重启安装', percent: 90 });
    try {
        await window.scrutario.appUpdates.install();
    }
    catch (error) {
        setOperationProgress({ title: '安装更新失败', message: friendlyError(error, '安装更新失败'), percent: 100, done: true });
        showError(error, '安装更新失败');
    }
}
window.scrutario?.appUpdates?.onProgress((payload = {}) => {
    renderAppUpdateState({ state: payload });
    const percent = Number.isFinite(payload.progress?.percent) ? payload.progress.percent : null;
    const done = payload.status === 'downloaded' || payload.status === 'current' || payload.status === 'error' || payload.status === 'cancelled';
    setOperationProgress({
        title: payload.status === 'downloading' ? '下载更新' : '软件更新',
        message: payload.message || '正在处理更新',
        percent: done && percent === null ? 100 : percent,
        done,
        cancelable: payload.status === 'downloading',
        mode: 'app-update'
    });
});
function settingsSnapshot() {
    return {
        theme: state.theme,
        ocrRunMode: state.ocrRunMode,
        excludeKey: state.settings.excludeKey,
        insideKey: state.settings.insideKey,
        infoKey: state.settings.infoKey,
        trainingConsoleKey: state.settings.trainingConsoleKey,
        trainingCaptureKey: state.settings.trainingCaptureKey,
        bookmarkKey: state.settings.bookmarkKey,
        ruleInfoOpacity: state.settings.ruleInfoOpacity
    };
}
function updateSettingsDirtyUI() {
    const dirty = state.settingsDirtyKeys.size > 0;
    document.body.classList.toggle('settings-dirty', dirty);
    if (els.settingsUnsavedBadge)
        els.settingsUnsavedBadge.hidden = !dirty;
    if (els.saveSettingsTopButton)
        els.saveSettingsTopButton.classList.toggle('unsaved', dirty);
    const sectionMap = {
        appearance: els.settingsAppearanceCard,
        keybinds: els.settingsKeybindCard,
        ocr: els.settingsOcrCard,
        training: els.settingsTrainingCard
    };
    for (const [section, element] of Object.entries(sectionMap)) {
        element?.classList.toggle('unsaved', state.settingsDirtyKeys.has(section));
    }
    for (const tab of els.settingsModuleTabs || []) {
        tab.classList.toggle('unsaved', state.settingsDirtyKeys.has(tab.dataset.settingsTab));
    }
}
function markSettingsDirty(section) {
    if (!state.settingsSnapshot)
        state.settingsSnapshot = settingsSnapshot();
    if (section)
        state.settingsDirtyKeys.add(section);
    updateSettingsDirtyUI();
}
function saveSettingsChanges() {
    clearPendingKeyCapture({ sync: false });
    state.settingsSnapshot = settingsSnapshot();
    state.settingsDirtyKeys.clear();
    updateSettingsDirtyUI();
    showToast('设置已保存');
}
function restoreSettingsSnapshot(snapshot = state.settingsSnapshot) {
    if (!snapshot)
        return;
    clearPendingKeyCapture({ sync: false });
    state.settings.excludeKey = snapshot.excludeKey;
    state.settings.insideKey = snapshot.insideKey;
    state.settings.infoKey = snapshot.infoKey;
    state.settings.trainingConsoleKey = snapshot.trainingConsoleKey;
    state.settings.trainingCaptureKey = snapshot.trainingCaptureKey;
    state.settings.bookmarkKey = snapshot.bookmarkKey || loadBookmarkKeyBinding();
    state.settings.ruleInfoOpacity = snapshot.ruleInfoOpacity;
    localStorage.setItem('scrutario.excludeKeyBinding', JSON.stringify(snapshot.excludeKey));
    localStorage.setItem('scrutario.insideKeyBinding', JSON.stringify(snapshot.insideKey));
    localStorage.setItem('scrutario.ruleInfoKeyBinding', JSON.stringify(snapshot.infoKey));
    localStorage.setItem('scrutario.trainingConsoleKeyBinding', JSON.stringify(snapshot.trainingConsoleKey));
    localStorage.setItem('scrutario.trainingCaptureKeyBinding', JSON.stringify(snapshot.trainingCaptureKey));
    localStorage.setItem('scrutario.bookmarkKeyBinding', JSON.stringify(state.settings.bookmarkKey));
    localStorage.setItem('scrutario.ruleInfoOpacity', String(snapshot.ruleInfoOpacity));
    localStorage.setItem('scrutario.ocrRunMode', snapshot.ocrRunMode);
    state.ocrRunMode = snapshot.ocrRunMode;
    applyTheme(snapshot.theme);
    syncSettingsControls();
    updateOcrModeButtons();
}
function discardSettingsChanges() {
    restoreSettingsSnapshot(state.settingsSnapshot);
    state.settingsSnapshot = settingsSnapshot();
    state.settingsDirtyKeys.clear();
    updateSettingsDirtyUI();
    showToast('已放弃未保存设置');
}
function settingsDirtyLabel(section) {
    const labels = {
        appearance: '外观',
        keybinds: '键位',
        ocr: 'OCR',
        training: '训练',
        converter: '转换',
        library: '资料包',
        logs: '日志',
        storage: '存储',
        models: '模型'
    };
    return labels[section] || section;
}
function openSettingsLeaveDialog(targetPage = 'reader') {
    return promptSettingsLeave(targetPage);
    state.pendingSettingsLeaveTarget = targetPage;
    clearPendingKeyCapture();
    if (els.settingsLeaveSummary) {
        const labels = [...state.settingsDirtyKeys].map(settingsDirtyLabel);
        els.settingsLeaveSummary.textContent = labels.length
            ? `未保存内容：${labels.join('、')}`
            : '当前没有未保存设置';
    }
    if (els.settingsLeaveDialog?.showModal) {
        els.settingsLeaveDialog.showModal();
    }
}
function closeSettingsLeaveDialog() {
    if (els.settingsLeaveDialog?.open) {
        els.settingsLeaveDialog.close();
    }
}
function finishSettingsLeave({ save = false, discard = false } = {}) {
    const targetPage = state.pendingSettingsLeaveTarget || 'reader';
    if (save)
        saveSettingsChanges();
    if (discard)
        discardSettingsChanges();
    closeSettingsLeaveDialog();
    setActivePage(targetPage);
    return true;
}
async function promptSettingsLeave(targetPage = 'reader') {
    state.pendingSettingsLeaveTarget = targetPage;
    clearPendingKeyCapture();
    const labels = [...state.settingsDirtyKeys].map(settingsDirtyLabel);
    const result = await showAppDialog({
        title: '设置尚未保存',
        message: labels.length ? `未保存内容：${labels.join('、')}` : '当前有未保存设置',
        detail: '请选择保存、放弃或继续留在设置页',
        width: 520,
        height: 280,
        cancelId: 'stay',
        defaultId: 'save',
        smokeAutoResolveId: 'save',
        buttons: [
            { id: 'stay', label: '留在设置', role: 'secondary' },
            { id: 'discard', label: '放弃修改', role: 'danger' },
            { id: 'save', label: '保存设置', role: 'primary' }
        ]
    });
    if (result?.id === 'save')
        return finishSettingsLeave({ save: true });
    if (result?.id === 'discard')
        return finishSettingsLeave({ discard: true });
    return false;
}
function leaveSettingsWithPrompt(targetPage = 'reader') {
    if (state.activePage !== 'settings' || state.settingsDirtyKeys.size === 0) {
        clearPendingKeyCapture();
        setActivePage(targetPage);
        return Promise.resolve(true);
    }
    return promptSettingsLeave(targetPage);
}
function exitSettingsPage() {
    return leaveSettingsWithPrompt('reader');
}
function applyTheme(theme = state.theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    state.theme = next;
    localStorage.setItem('scrutario.theme', next);
    document.documentElement.classList.toggle('theme-dark', next === 'dark');
    document.body.classList.toggle('theme-dark', next === 'dark');
    window.scrutario?.app?.setTheme?.(next).catch(() => { });
    if (els.themeToggleButton) {
        const label = next === 'dark' ? '切换白天模式' : '切换黑夜模式';
        els.themeToggleButton.title = label;
        els.themeToggleButton.setAttribute('aria-label', label);
        els.themeToggleButton.querySelector('span')?.replaceChildren(document.createTextNode(next === 'dark' ? '白天模式' : '黑夜模式'));
    }
    if (els.themeStateLabel) {
        els.themeStateLabel.textContent = next === 'dark' ? '当前：黑夜模式' : '当前：白天模式';
    }
}
function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
}
function isTypingTarget(target) {
    if (!target)
        return false;
    const tagName = target.tagName;
    return target.isContentEditable || tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT';
}
function hasPendingKeyCapture() {
    return Boolean(state.awaitingExcludeKey
        || state.awaitingInsideKey
        || state.awaitingInfoKey
        || state.awaitingTrainingConsoleKey
        || state.awaitingTrainingCaptureKey
        || state.awaitingBookmarkKey);
}
function clearPendingKeyCapture({ sync = true } = {}) {
    if (!hasPendingKeyCapture())
        return;
    state.awaitingExcludeKey = false;
    state.awaitingInsideKey = false;
    state.awaitingInfoKey = false;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingBookmarkKey = false;
    if (sync)
        syncSettingsControls();
}
function isKeyBindingCaptureControl(target) {
    return Boolean(target?.closest?.('#excludeKeyButton, #insideKeyButton, #infoKeyButton, #trainingConsoleKeyButton, #trainingCaptureKeyButton, #bookmarkKeyButton'));
}
function keyLabel(eventOrBinding) {
    const key = String(eventOrBinding?.key || '').trim();
    const code = String(eventOrBinding?.code || '').trim();
    const labels = {
        Control: 'Ctrl',
        Alt: 'Alt',
        Shift: 'Shift',
        Meta: 'Win',
        ' ': '空格',
        Escape: 'Esc',
        ArrowUp: '↑',
        ArrowDown: '↓',
        ArrowLeft: '←',
        ArrowRight: '→'
    };
    if (labels[key])
        return labels[key];
    if (/^Key[A-Z]$/.test(code))
        return code.slice(3);
    if (/^Digit\d$/.test(code))
        return code.slice(5);
    if (/^Numpad\d$/.test(code))
        return `小键盘 ${code.slice(6)}`;
    if (/^F\d{1,2}$/.test(key))
        return key;
    return key || code || 'Ctrl';
}
function loadExcludeKeyBinding() {
    const saved = localStorage.getItem('scrutario.excludeKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'ControlLeft', key: 'Control', label: 'Ctrl' };
}
function loadInsideKeyBinding() {
    const saved = localStorage.getItem('scrutario.insideKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'ShiftLeft', key: 'Shift', label: 'Shift' };
}
function loadInfoKeyBinding() {
    const saved = localStorage.getItem('scrutario.ruleInfoKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'KeyA', key: 'a', label: 'A' };
}
function loadTrainingConsoleKeyBinding() {
    const saved = localStorage.getItem('scrutario.trainingConsoleKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'KeyC', key: 'c', label: 'C' };
}
function loadTrainingCaptureKeyBinding() {
    const saved = localStorage.getItem('scrutario.trainingCaptureKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'ShiftLeft', key: 'Shift', label: 'Shift' };
}
function loadBookmarkKeyBinding() {
    const saved = localStorage.getItem('scrutario.bookmarkKeyBinding');
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (parsed?.code && parsed?.key)
                return parsed;
        }
        catch {
            // fall through to default
        }
    }
    return { code: 'KeyP', key: 'p', label: 'Ctrl+P', ctrl: true, alt: false, shift: false, meta: false };
}
function loadRuleInfoOpacity() {
    const saved = Number(localStorage.getItem('scrutario.ruleInfoOpacity'));
    if (Number.isFinite(saved))
        return Math.max(0.2, Math.min(1, saved));
    return 0.7;
}
function shortcutLabel(binding = {}) {
    const parts = [];
    if (binding.ctrl)
        parts.push('Ctrl');
    if (binding.alt)
        parts.push('Alt');
    if (binding.shift)
        parts.push('Shift');
    if (binding.meta)
        parts.push('Win');
    const keyPart = keyLabel(binding);
    if (keyPart && !['Ctrl', 'Alt', 'Shift', 'Win'].includes(keyPart))
        parts.push(keyPart);
    return parts.join('+') || keyPart || 'Ctrl+P';
}
function shortcutFromEvent(event, fallback = {}) {
    const key = event.key || fallback.key || '';
    const code = event.code || fallback.code || key;
    const isModifierOnly = ['Control', 'Alt', 'Shift', 'Meta'].includes(key);
    const next = {
        code,
        key,
        ctrl: !isModifierOnly && event.ctrlKey,
        alt: !isModifierOnly && event.altKey,
        shift: !isModifierOnly && event.shiftKey,
        meta: !isModifierOnly && event.metaKey
    };
    next.label = shortcutLabel(next);
    return next;
}
function saveExcludeKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'ControlLeft',
        key: binding.key || binding.code || 'Control',
        label: binding.label || keyLabel(binding)
    };
    state.settings.excludeKey = next;
    localStorage.setItem('scrutario.excludeKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveInsideKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'ShiftLeft',
        key: binding.key || binding.code || 'Shift',
        label: binding.label || keyLabel(binding)
    };
    state.settings.insideKey = next;
    localStorage.setItem('scrutario.insideKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveInfoKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'KeyA',
        key: binding.key || binding.code || 'a',
        label: binding.label || keyLabel(binding)
    };
    state.settings.infoKey = next;
    localStorage.setItem('scrutario.ruleInfoKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveTrainingConsoleKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'KeyC',
        key: binding.key || binding.code || 'c',
        label: binding.label || keyLabel(binding)
    };
    state.settings.trainingConsoleKey = next;
    localStorage.setItem('scrutario.trainingConsoleKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveTrainingCaptureKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'ShiftLeft',
        key: binding.key || binding.code || 'Shift',
        label: binding.label || keyLabel(binding)
    };
    state.settings.trainingCaptureKey = next;
    localStorage.setItem('scrutario.trainingCaptureKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveBookmarkKeyBinding(binding) {
    const next = {
        code: binding.code || binding.key || 'KeyP',
        key: binding.key || binding.code || 'p',
        ctrl: Boolean(binding.ctrl),
        alt: Boolean(binding.alt),
        shift: Boolean(binding.shift),
        meta: Boolean(binding.meta)
    };
    next.label = shortcutLabel(next);
    state.settings.bookmarkKey = next;
    localStorage.setItem('scrutario.bookmarkKeyBinding', JSON.stringify(next));
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function saveRuleInfoOpacity(value) {
    const next = Math.max(0.2, Math.min(1, Number(value || 0.7)));
    state.settings.ruleInfoOpacity = next;
    localStorage.setItem('scrutario.ruleInfoOpacity', String(next));
    if (els.ruleInfoTooltip) {
        els.ruleInfoTooltip.style.setProperty('--rule-info-opacity', String(next));
        els.ruleInfoTooltip.style.opacity = String(next);
    }
    markSettingsDirty('keybinds');
    syncSettingsControls();
}
function isModifierKeyPressed(event, binding) {
    if (binding.key === 'Control')
        return Boolean(event.ctrlKey);
    if (binding.key === 'Alt')
        return Boolean(event.altKey);
    if (binding.key === 'Shift')
        return Boolean(event.shiftKey);
    if (binding.key === 'Meta')
        return Boolean(event.metaKey);
    return false;
}
function eventHasExcludeModifier(event) {
    const binding = state.settings.excludeKey || loadExcludeKeyBinding();
    return isModifierKeyPressed(event, binding)
        || state.pressedKeys.has(binding.code)
        || state.pressedKeys.has(binding.key);
}
function eventHasInsideModifier(event) {
    const binding = state.settings.insideKey || loadInsideKeyBinding();
    return isModifierKeyPressed(event, binding)
        || state.pressedKeys.has(binding.code)
        || state.pressedKeys.has(binding.key);
}
function eventHasTrainingCaptureModifier(event) {
    const binding = state.settings.trainingCaptureKey || loadTrainingCaptureKeyBinding();
    return isModifierKeyPressed(event, binding)
        || state.pressedKeys.has(binding.code)
        || state.pressedKeys.has(binding.key);
}
function keyBindingIsPressed(binding) {
    if (!binding)
        return false;
    const key = String(binding.key || '');
    const code = String(binding.code || '');
    return state.pressedKeys.has(code)
        || state.pressedKeys.has(key)
        || state.pressedKeys.has(key.toLowerCase())
        || state.pressedKeys.has(key.toUpperCase());
}
function keyBindingMatchesEvent(binding, event) {
    if (!binding || !event)
        return false;
    const keyMatches = event.code === binding.code
        || String(event.key || '').toLowerCase() === String(binding.key || '').toLowerCase();
    if (!keyMatches)
        return false;
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(String(binding.key || ''))
        && !binding.ctrl && !binding.alt && !binding.shift && !binding.meta) {
        return true;
    }
    return Boolean(event.ctrlKey) === Boolean(binding.ctrl)
        && Boolean(event.altKey) === Boolean(binding.alt)
        && Boolean(event.shiftKey) === Boolean(binding.shift)
        && Boolean(event.metaKey) === Boolean(binding.meta);
}
function syncSettingsControls() {
    const label = state.awaitingExcludeKey ? '请按键' : (state.settings.excludeKey?.label || keyLabel(state.settings.excludeKey));
    const insideLabel = state.awaitingInsideKey ? '请按键' : (state.settings.insideKey?.label || keyLabel(state.settings.insideKey));
    const infoLabel = state.awaitingInfoKey ? '请按键' : (state.settings.infoKey?.label || keyLabel(state.settings.infoKey));
    const trainingConsoleLabel = state.awaitingTrainingConsoleKey ? '请按键' : (state.settings.trainingConsoleKey?.label || keyLabel(state.settings.trainingConsoleKey));
    const trainingCaptureLabel = state.awaitingTrainingCaptureKey ? '请按键' : (state.settings.trainingCaptureKey?.label || keyLabel(state.settings.trainingCaptureKey));
    const bookmarkLabel = state.awaitingBookmarkKey ? '请按键' : (state.settings.bookmarkKey?.label || shortcutLabel(state.settings.bookmarkKey));
    if (els.excludeKeyButton) {
        els.excludeKeyButton.textContent = label;
        els.excludeKeyButton.classList.toggle('active-key-capture', state.awaitingExcludeKey);
    }
    if (els.insideKeyButton) {
        els.insideKeyButton.textContent = insideLabel;
        els.insideKeyButton.classList.toggle('active-key-capture', state.awaitingInsideKey);
    }
    if (els.ruleModifierHint) {
        els.ruleModifierHint.textContent = `拖拽：识别区；${label} + 拖拽：排除区；${insideLabel} 可在已有框内继续框选`;
    }
    if (els.excludeKeyHint) {
        els.excludeKeyHint.textContent = state.awaitingExcludeKey
            ? '现在按下想绑定的键，Esc 取消'
            : `普通拖拽为识别区；按住 ${label} 拖拽为排除区`;
    }
    if (els.insideKeyHint) {
        els.insideKeyHint.textContent = state.awaitingInsideKey
            ? '现在按下想绑定的键，Esc 取消'
            : `按住 ${insideLabel} 可在已有框内继续画识别区；与 ${label} 组合后可画排除区`;
    }
    if (els.infoKeyButton) {
        els.infoKeyButton.textContent = infoLabel;
        els.infoKeyButton.classList.toggle('active-key-capture', state.awaitingInfoKey);
    }
    if (els.infoKeyHint) {
        els.infoKeyHint.textContent = state.awaitingInfoKey
            ? '现在按下想绑定的键，Esc 取消'
            : `规则界面中，鼠标停在框上并按住 ${infoLabel} 显示框信息`;
    }
    if (els.trainingConsoleKeyButton) {
        els.trainingConsoleKeyButton.textContent = trainingConsoleLabel;
        els.trainingConsoleKeyButton.classList.toggle('active-key-capture', state.awaitingTrainingConsoleKey);
    }
    if (els.trainingConsoleKeyHint) {
        els.trainingConsoleKeyHint.textContent = state.awaitingTrainingConsoleKey
            ? '现在按下想绑定的键，Esc 取消'
            : `校对时按 ${trainingConsoleLabel} 打开训练样本采集窗口`;
    }
    if (els.trainingCaptureKeyButton) {
        els.trainingCaptureKeyButton.textContent = trainingCaptureLabel;
        els.trainingCaptureKeyButton.classList.toggle('active-key-capture', state.awaitingTrainingCaptureKey);
    }
    if (els.trainingCaptureKeyHint) {
        els.trainingCaptureKeyHint.textContent = state.awaitingTrainingCaptureKey
            ? '现在按下想绑定的键，Esc 取消'
            : `校对时按住 ${trainingCaptureLabel} 拖拽 PDF 原页，框选训练截图`;
    }
    if (els.bookmarkKeyButton) {
        els.bookmarkKeyButton.textContent = bookmarkLabel;
        els.bookmarkKeyButton.classList.toggle('active-key-capture', state.awaitingBookmarkKey);
    }
    if (els.bookmarkKeyHint) {
        els.bookmarkKeyHint.textContent = state.awaitingBookmarkKey
            ? '现在按下要绑定的单键或组合键，Esc 取消'
            : `阅读、校对或沉浸阅读时按 ${bookmarkLabel} 添加当前页书签`;
    }
    if (els.ruleInfoOpacity) {
        els.ruleInfoOpacity.value = String(Math.round((state.settings.ruleInfoOpacity || 0.7) * 100));
    }
    if (els.ruleInfoOpacityValue) {
        els.ruleInfoOpacityValue.textContent = `${Math.round((state.settings.ruleInfoOpacity || 0.7) * 100)}%`;
    }
}
function metaLine(documentItem) {
    const parts = [documentItem.dynasty, documentItem.author, documentItem.version, documentItem.tags]
        .map((part) => String(part || '').trim())
        .filter(Boolean);
    return parts.join(' · ') || '未填写元数据';
}
const CATEGORY_FIELDS = [
    { value: 'fileType', label: '文件类型' },
    { value: 'title', label: '书名' },
    { value: 'author', label: '作者' },
    { value: 'dynasty', label: '年代' },
    { value: 'version', label: '版本' },
    { value: 'source', label: '来源' },
    { value: 'tags', label: '标签' },
    { value: 'remarks', label: '备注' }
];
function categoryFieldLabel(field) {
    return CATEGORY_FIELDS.find((item) => item.value === field)?.label || '';
}
function basenameFromPath(value) {
    return String(value || '').split(/[\\/]/).filter(Boolean).pop() || '';
}
function fileExtension(value) {
    const base = basenameFromPath(value);
    const index = base.lastIndexOf('.');
    return index >= 0 ? base.slice(index + 1).toLowerCase() : '';
}
function documentFileType(documentItem) {
    const extension = fileExtension(documentItem.source_path || documentItem.stored_pdf_path);
    if (extension)
        return extension.toUpperCase();
    const mode = String(documentItem.import_mode || '').trim();
    if (mode.includes('image'))
        return '图片';
    if (mode.includes('text'))
        return '文本';
    if (mode.includes('layout') || mode.includes('pdf'))
        return 'PDF';
    return '未填写';
}
function sourceCategoryValue(documentItem) {
    const sourcePath = String(documentItem.source_path || documentItem.stored_pdf_path || '').trim();
    if (!sourcePath)
        return '';
    const parts = sourcePath.split(/[\\/]/).filter(Boolean);
    return parts.length > 1 ? parts[parts.length - 2] : basenameFromPath(sourcePath);
}
function rawCategoryValues(documentItem, field) {
    if (field === 'fileType')
        return [documentFileType(documentItem)];
    if (field === 'source')
        return [sourceCategoryValue(documentItem)];
    const value = String(documentItem[field] || '').trim();
    if (!value)
        return [''];
    if (field === 'tags' || field === 'author') {
        const parts = value.split(/[、,，;；/／|｜]+/).map((item) => item.trim()).filter(Boolean);
        return parts.length ? parts : [value];
    }
    return [value];
}
function normalizeChineseCategory(value, field) {
    let normalized = String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\s　]+/g, '')
        .replace(/[《》〈〉「」『』“”"'`·•\u3002?、，,;；:：/／\\|｜()[\]（）【】{}<>]/g, '');
    if (field === 'author') {
        normalized = normalized
            .replace(/^(先秦|西汉|东汉|三国|西晋|东晋|南北朝|北宋|南宋|晚清|民国|唐代|宋代|元代|明代|清代|汉代|晋代|唐|宋|元|明|清|汉|晋|隋|辽|金|梁|陈|魏|蜀|吴|周|秦|现代|当代|近代)/, '')
            .replace(/^朝/, '');
    }
    return normalized || '__empty__';
}
function categoryEntriesForDocument(documentItem, field = state.categoryField, fuzzy = state.categoryFuzzy) {
    if (!field)
        return [];
    const rawValues = rawCategoryValues(documentItem, field);
    return rawValues.map((raw) => {
        const label = String(raw || '').trim() || '未填写';
        const key = label === '未填写'
            ? '__empty__'
            : fuzzy
                ? normalizeChineseCategory(label, field)
                : label;
        return { key, label };
    });
}
function buildCategoryGroups() {
    const field = state.categoryField;
    if (!field)
        return [];
    const groups = new Map();
    for (const documentItem of state.documents) {
        for (const entry of categoryEntriesForDocument(documentItem, field, state.categoryFuzzy)) {
            if (!groups.has(entry.key)) {
                groups.set(entry.key, {
                    key: entry.key,
                    label: entry.label,
                    aliases: new Set(),
                    documents: []
                });
            }
            const group = groups.get(entry.key);
            group.documents.push(documentItem);
            group.aliases.add(entry.label);
            if (entry.label !== '未填写' && (group.label === '未填写' || entry.label.length < group.label.length)) {
                group.label = entry.label;
            }
        }
    }
    return [...groups.values()].sort((a, b) => {
        if (a.key === '__empty__')
            return 1;
        if (b.key === '__empty__')
            return -1;
        return a.label.localeCompare(b.label, 'zh-Hans-CN');
    });
}
function documentMatchesActiveCategory(documentItem) {
    if (!state.categoryField || !state.activeCategoryKey)
        return true;
    return categoryEntriesForDocument(documentItem).some((entry) => entry.key === state.activeCategoryKey);
}
function visibleDocuments() {
    return state.documents.filter(documentMatchesActiveCategory);
}
function activeCategoryDocumentIds() {
    if (!state.categoryField || !state.activeCategoryKey)
        return null;
    return new Set(visibleDocuments().map((doc) => Number(doc.id)));
}
function persistCategoryState() {
    localStorage.setItem('scrutario.categoryField', state.categoryField || '');
    localStorage.setItem('scrutario.categoryFuzzy', state.categoryFuzzy ? '1' : '0');
    localStorage.setItem('scrutario.activeCategoryKey', state.activeCategoryKey || '');
}
function persistCategoryExpandedState() {
    localStorage.setItem('scrutario.expandedCategoryKeys', JSON.stringify([...state.expandedCategoryKeys]));
}
function renderCategoryBrowser() {
    if (!els.categoryFieldSelect || !els.categoryTree)
        return;
    els.categoryFieldSelect.value = state.categoryField;
    if (els.categoryFuzzyToggle)
        els.categoryFuzzyToggle.checked = state.categoryFuzzy;
    els.categoryTree.replaceChildren();
    if (!state.categoryField) {
        const empty = document.createElement('div');
        empty.className = 'category-empty';
        empty.textContent = '默认目录按资料列表展示；选择字段后会在这里分组';
        els.categoryTree.append(empty);
        if (els.categoryClearButton)
            els.categoryClearButton.disabled = true;
        return;
    }
    const groups = buildCategoryGroups();
    if (state.activeCategoryKey && !groups.some((group) => group.key === state.activeCategoryKey)) {
        state.activeCategoryKey = '';
        persistCategoryState();
    }
    if (els.categoryClearButton)
        els.categoryClearButton.disabled = !state.categoryField && !state.activeCategoryKey;
    if (!groups.length) {
        const empty = document.createElement('div');
        empty.className = 'category-empty';
        empty.textContent = '暂无可分类资料';
        els.categoryTree.append(empty);
        return;
    }
    for (const group of groups) {
        const details = document.createElement('details');
        details.className = `category-group${group.key === state.activeCategoryKey ? ' active' : ''}`;
        details.open = state.expandedCategoryKeys.has(group.key);
        const summary = document.createElement('summary');
        summary.innerHTML = '<span class="category-node-title"></span><span class="category-node-meta"></span>';
        const aliasText = state.categoryFuzzy && group.aliases.size > 1
            ? `合并 ${group.aliases.size} 种写法`
            : categoryFieldLabel(state.categoryField);
        summary.querySelector('.category-node-title').textContent = group.label;
        summary.querySelector('.category-node-meta').textContent = `${group.documents.length} 份 · ${aliasText}`;
        details.append(summary);
        const documents = document.createElement('div');
        documents.className = 'category-documents';
        for (const doc of group.documents) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = `category-document-item${state.currentDocument?.id === doc.id ? ' active' : ''}`;
            item.draggable = true;
            item.dataset.documentId = String(doc.id);
            item.innerHTML = '<strong></strong><span></span>';
            item.querySelector('strong').textContent = doc.title;
            item.querySelector('span').textContent = `${statusLabel(doc.status)} · ${doc.page_count || 0} 页`;
            item.addEventListener('click', (event) => {
                event.preventDefault();
                state.selectedDocumentIds.clear();
                state.lastSelectedDocumentId = doc.id;
                selectDocument(doc.id, 1, 'reader').catch((error) => showError(error, '打开资料失败'));
            });
            item.addEventListener('contextmenu', (event) => {
                event.preventDefault();
                openDocumentContextMenu(event, doc.id);
            });
            item.addEventListener('dragstart', (event) => {
                event.dataTransfer?.setData('application/x-scrutario-document-id', String(doc.id));
                event.dataTransfer?.setData('text/plain', String(doc.id));
                if (event.dataTransfer)
                    event.dataTransfer.effectAllowed = 'copy';
            });
            documents.append(item);
        }
        details.append(documents);
        details.addEventListener('toggle', () => {
            if (details.open)
                state.expandedCategoryKeys.add(group.key);
            else
                state.expandedCategoryKeys.delete(group.key);
            persistCategoryExpandedState();
        });
        els.categoryTree.append(details);
    }
    return;
    for (const group of groups) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `category-node${group.key === state.activeCategoryKey ? ' active' : ''}`;
        const aliasText = state.categoryFuzzy && group.aliases.size > 1
            ? `合并 ${group.aliases.size} 种写法`
            : categoryFieldLabel(state.categoryField);
        button.innerHTML = `
      <span class="category-node-title"></span>
      <span class="category-node-meta"></span>
    `;
        button.querySelector('.category-node-title').textContent = group.label;
        button.querySelector('.category-node-meta').textContent = `${group.documents.length} 份 · ${aliasText}`;
        button.addEventListener('click', () => {
            setRailMode('category');
            state.activeCategoryKey = group.key === state.activeCategoryKey ? '' : group.key;
            state.selectedDocumentIds.clear();
            persistCategoryState();
            renderDocuments();
            if (els.searchInput.value.trim())
                runSearch(els.searchInput.value).catch((error) => showError(error, '检索失败'));
        });
        els.categoryTree.append(button);
    }
}
function statusLabel(status) {
    if (status === 'needs_ocr')
        return '待 OCR';
    if (status === 'ocr_queued')
        return '等待 OCR';
    if (status === 'ocr_running')
        return 'OCR 中';
    if (status === 'ocr_partial')
        return '部分失败';
    if (status === 'ocr_cancelled')
        return '已取消';
    if (status === 'ocr_failed')
        return 'OCR 失败';
    if (status === 'importing')
        return '导入中';
    return '已索引';
}
function compressPageRanges(pageNumbers = []) {
    const numbers = [...new Set(pageNumbers.map(Number).filter((page) => Number.isInteger(page) && page > 0))]
        .sort((a, b) => a - b);
    const ranges = [];
    for (let index = 0; index < numbers.length; index += 1) {
        const start = numbers[index];
        let end = start;
        while (numbers[index + 1] === end + 1) {
            index += 1;
            end = numbers[index];
        }
        ranges.push(start === end ? String(start) : `${start}-${end}`);
    }
    return ranges.join(', ');
}
function renderOcrTaskPanel() {
    const hasDocument = Boolean(state.currentDocument);
    if (!hasDocument) {
        els.ocrTaskPanel.hidden = true;
        document.body.classList.remove('ocr-task-visible');
        return;
    }
    const progress = state.ocrProgress[state.currentDocument.id];
    const status = state.currentDocument.status || '';
    const runningStages = new Set([
        'ocr_start',
        'ocr_queued',
        'ocr_splitting',
        'ocr_split_done',
        'ocr_chunk_start',
        'ocr_running',
        'ocr_checkpoint',
        'ocr_paused',
        'ocr_resumed',
        'ocr_cancel_requested'
    ]);
    const isRunning = ['ocr_queued', 'ocr_running'].includes(status) || runningStages.has(progress?.stage);
    const hasIssues = state.ocrIssues.length > 0 || ['ocr_partial', 'ocr_failed', 'ocr_cancelled'].includes(status);
    els.ocrTaskPanel.hidden = !isRunning && !hasIssues;
    document.body.classList.toggle('ocr-task-visible', !els.ocrTaskPanel.hidden);
    if (els.ocrTaskPanel.hidden)
        return;
    const total = Number(progress?.total || 0);
    const processed = Number(progress?.processed || 0);
    const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((processed / total) * 100))) : hasIssues ? 100 : 0;
    const progressText = total > 0
        ? `已处理 ${Math.min(processed, total)}/${total} 页 · 剩余 ${Math.max(0, total - processed)} 页`
        : '';
    els.ocrTaskProgressBar.style.width = `${percent}%`;
    els.ocrTaskTitle.textContent = isRunning ? 'OCR 任务' : '页状态';
    els.ocrTaskMessage.textContent = [progress?.message, progressText].filter(Boolean).join(' · ') || (state.ocrIssues.length
        ? `${state.ocrIssues.length} 页需要检查或重试`
        : statusLabel(status));
    els.ocrIssuesButton.disabled = !hasDocument;
    els.retryIssuesButton.disabled = !hasDocument || isRunning || !state.ocrIssues.length;
}
function mergeOcrProgress(previous = {}, incoming = {}) {
    const merged = { ...incoming };
    const stage = String(incoming?.stage || '');
    const previousProcessed = Number(previous?.processed || 0);
    const incomingProcessed = Number(incoming?.processed || 0);
    const canRestart = stage === 'ocr_start' || stage === 'ocr_queued';
    const terminalStages = new Set(['ocr_done', 'ocr_partial', 'ocr_failed', 'ocr_cancelled']);
    if (!canRestart && !terminalStages.has(stage) && previousProcessed > incomingProcessed) {
        return {
            ...previous,
            total: Number(incoming?.total || 0) || Number(previous?.total || 0),
            originalTotal: Number(incoming?.originalTotal || 0) || Number(previous?.originalTotal || 0)
        };
    }
    if (!Number(merged.total || 0) && Number(previous?.total || 0)) {
        merged.total = Number(previous.total || 0);
    }
    return merged;
}
function setActivePage(page) {
    const nextPage = page === 'settings' ? 'settings' : 'reader';
    if (nextPage !== 'settings') {
        clearPendingKeyCapture();
    }
    state.activePage = nextPage;
    document.body.classList.toggle('settings-active', nextPage === 'settings');
    if (els.saveSettingsTopButton)
        els.saveSettingsTopButton.hidden = nextPage !== 'settings';
    if (els.exitSettingsTopButton)
        els.exitSettingsTopButton.hidden = nextPage !== 'settings';
    els.analysisButton?.classList.toggle('active', nextPage === 'reader');
    els.settingsButton?.classList.toggle('active', nextPage === 'settings');
    els.trainingHomeButton?.classList.toggle('active', false);
    for (const button of els.navButtons) {
        button.classList.toggle('active', button.dataset.page === nextPage);
    }
    for (const view of els.pageViews) {
        view.hidden = view.id !== `${nextPage}Page`;
    }
    if (nextPage === 'settings') {
        if (!state.settingsSnapshot)
            state.settingsSnapshot = settingsSnapshot();
        setSettingsSection(state.settingsSection || 'ocr');
        updateSettingsDirtyUI();
        updateOcrModeButtons();
        scheduleSettingsSectionLoad(state.settingsSection || 'ocr', { immediate: true });
        scheduleSettingsPrefetch();
    }
    else {
        updateSettingsDirtyUI();
    }
}
function updateActionStates() {
    const hasDocument = Boolean(state.currentDocument);
    const pageCount = state.currentDocument?.page_count || 0;
    const status = state.currentDocument?.status || '';
    const progress = hasDocument ? state.ocrProgress[state.currentDocument.id] : null;
    const progressStage = String(progress?.stage || '');
    const isOcrQueued = status === 'ocr_queued';
    const isOcrPaused = status === 'ocr_running' && progressStage === 'ocr_paused';
    const isOcrCancelling = progressStage === 'ocr_cancel_requested';
    const isOcrRunning = status === 'ocr_running' && !isOcrPaused && !isOcrCancelling;
    const isOcrBusy = isOcrQueued || status === 'ocr_running' || isOcrCancelling;
    const canPauseOcr = isOcrRunning;
    const canResumeOcr = isOcrPaused;
    const canCancelOcr = isOcrQueued || isOcrPaused;
    els.prevPageButton.disabled = !hasDocument || state.currentPage <= 1;
    els.nextPageButton.disabled = !hasDocument || state.currentPage >= Math.max(1, pageCount);
    els.pageInput.disabled = !hasDocument;
    if (!hasDocument) {
        els.pageInput.value = '0';
        els.pageInput.max = '0';
        els.pageCountLabel.textContent = '/ 0';
    }
    els.runOcrButton.disabled = !hasDocument || isOcrBusy;
    els.pauseOcrButton.disabled = !hasDocument || !(canPauseOcr || canResumeOcr);
    els.pauseOcrButton.textContent = canResumeOcr ? '继续' : '暂停';
    els.resumeOcrButton.disabled = true;
    els.cancelOcrButton.disabled = !canCancelOcr;
    els.pauseOcrButton.hidden = false;
    els.resumeOcrButton.hidden = true;
    els.cancelOcrButton.hidden = !isOcrBusy;
    els.scanRulesButton.disabled = !hasDocument || isOcrBusy;
    if (els.moreImportDocumentButton)
        els.moreImportDocumentButton.disabled = false;
    if (els.moreImportLibraryPackageButton)
        els.moreImportLibraryPackageButton.disabled = false;
    if (els.moreExportLibraryPackageButton)
        els.moreExportLibraryPackageButton.disabled = state.documents.length < 1;
    els.importTextButton.disabled = !hasDocument;
    els.exportTextButton.disabled = !hasDocument || pageCount < 1;
    if (els.readerFullscreenButton)
        els.readerFullscreenButton.disabled = !hasDocument;
    if (els.immersiveReaderButton)
        els.immersiveReaderButton.disabled = !hasDocument && !state.immersive.active;
    els.savePageButton.disabled = !hasDocument || state.textMode !== 'correction';
    els.localOcrButton.disabled = !hasDocument || isOcrBusy || !state.currentDocument?.pdf_url;
    els.localOcrButton.hidden = state.textMode === 'read';
    els.cancelLocalOcrButton.hidden = !state.localOcrSelecting || state.textMode === 'read';
    els.correctionEditor.disabled = !hasDocument;
    els.correctionEditor.readOnly = state.textMode !== 'correction';
    els.documentInfoButton.disabled = !hasDocument;
    els.deleteCurrentDocumentButton.disabled = !hasDocument || isOcrBusy;
    els.currentStatus.textContent = hasDocument ? statusLabel(status) : '未选择';
    els.currentStatus.className = `status-pill ${status}`;
    els.librarySelectedTitle.textContent = hasDocument ? state.currentDocument.title : '未选择资料';
    els.librarySelectedMeta.textContent = hasDocument
        ? metaLine(state.currentDocument)
        : '选择资料后可直接校对、重做 OCR 或导出全文';
    els.librarySelectedPages.textContent = String(pageCount || 0);
    els.librarySelectedStatus.textContent = hasDocument ? statusLabel(status) : '未选择';
    renderOcrTaskPanel();
}
async function loadDocuments() {
    state.documents = await window.scrutario.documents.list();
    if (state.currentDocument && !state.documents.some((doc) => doc.id === state.currentDocument.id)) {
        state.currentDocument = null;
        state.currentPageData = null;
        state.currentPage = 1;
    }
    for (const id of [...state.selectedDocumentIds]) {
        if (!state.documents.some((doc) => doc.id === id))
            state.selectedDocumentIds.delete(id);
    }
    if (!state.documents.some((doc) => doc.id === state.lastSelectedDocumentId)) {
        state.lastSelectedDocumentId = null;
    }
    els.libraryMeta.textContent = `${state.documents.length} 份资料`;
    const firstVisibleDocument = visibleDocuments()[0] || state.documents[0];
    if (!state.currentDocument && firstVisibleDocument) {
        await selectDocument(firstVisibleDocument.id, 1, 'reader');
        await refreshBookmarks().catch(() => { });
        return;
    }
    renderDocuments();
    await refreshBookmarks().catch(() => { });
    updateActionStates();
}
function documentById(documentId) {
    return state.documents.find((doc) => doc.id === Number(documentId)) || null;
}
function updateSelectionBar() {
    const count = state.selectedDocumentIds.size;
    const groupedDirectory = state.railMode === 'category' && Boolean(state.categoryField);
    els.selectionBar.hidden = count === 0 || state.railMode !== 'category' || groupedDirectory;
    els.selectionCount.textContent = `已选择 ${count} 项`;
    els.batchDeleteButton.disabled = count === 0;
}
function syncLibraryCollapse() {
    document.body.classList.toggle('library-collapsed', Boolean(state.libraryCollapsed));
    els.libraryRail?.classList.toggle('collapsed', Boolean(state.libraryCollapsed));
    if (els.libraryCollapseButton) {
        els.libraryCollapseButton.textContent = state.libraryCollapsed ? '›' : '‹';
        els.libraryCollapseButton.title = state.libraryCollapsed ? '展开资料栏' : '收起资料栏';
        els.libraryCollapseButton.setAttribute('aria-label', state.libraryCollapsed ? '展开资料栏' : '收起资料栏');
    }
    localStorage.setItem('scrutario.libraryCollapsed', state.libraryCollapsed ? '1' : '0');
}
function setRailMode(mode = state.railMode) {
    const next = mode === 'category' || mode === 'bookmarks' ? mode : 'search';
    const categoryGrouped = next === 'category' && Boolean(state.categoryField);
    const expectedDocumentHidden = next !== 'category' || categoryGrouped;
    const alreadyActive = state.railMode === next
        && Boolean(els.railSearchCard?.classList.contains('active')) === (next === 'search')
        && Boolean(els.railCategoryCard?.classList.contains('active')) === (next === 'category')
        && Boolean(els.railBookmarksCard?.classList.contains('active')) === (next === 'bookmarks')
        && Boolean(els.documentList?.hidden) === expectedDocumentHidden;
    if (alreadyActive) {
        updateSelectionBar();
        return;
    }
    state.railMode = next;
    localStorage.setItem('scrutario.railMode', next);
    els.libraryRail?.classList.toggle('rail-search-mode', next === 'search');
    els.libraryRail?.classList.toggle('rail-category-mode', next === 'category');
    els.libraryRail?.classList.toggle('rail-bookmarks-mode', next === 'bookmarks');
    els.railSearchCard?.classList.toggle('active', next === 'search');
    els.railCategoryCard?.classList.toggle('active', next === 'category');
    els.railBookmarksCard?.classList.toggle('active', next === 'bookmarks');
    els.railSearchTab?.classList.toggle('active', next === 'search');
    els.railCategoryTab?.classList.toggle('active', next === 'category');
    els.railBookmarksTab?.classList.toggle('active', next === 'bookmarks');
    els.railSearchTab?.setAttribute('aria-selected', next === 'search' ? 'true' : 'false');
    els.railCategoryTab?.setAttribute('aria-selected', next === 'category' ? 'true' : 'false');
    els.railBookmarksTab?.setAttribute('aria-selected', next === 'bookmarks' ? 'true' : 'false');
    els.documentList.hidden = next !== 'category' || categoryGrouped;
    document.querySelector('.rail-current')?.classList.toggle('rail-current-hidden', next === 'search' || next === 'bookmarks' || categoryGrouped);
    if (next === 'bookmarks')
        refreshBookmarks().catch((error) => showError(error, '书签加载失败'));
    updateSelectionBar();
}
function toggleLibraryCollapse() {
    state.libraryCollapsed = !state.libraryCollapsed;
    syncLibraryCollapse();
}
function toggleDocumentSelection(documentId) {
    const id = Number(documentId);
    if (state.selectedDocumentIds.has(id)) {
        state.selectedDocumentIds.delete(id);
    }
    else {
        state.selectedDocumentIds.add(id);
    }
    state.lastSelectedDocumentId = id;
    renderDocuments();
}
function selectDocumentRange(documentId) {
    const id = Number(documentId);
    const list = visibleDocuments();
    const currentIndex = list.findIndex((doc) => doc.id === id);
    const anchorIndex = list.findIndex((doc) => doc.id === Number(state.lastSelectedDocumentId));
    if (currentIndex < 0 || anchorIndex < 0) {
        toggleDocumentSelection(id);
        return;
    }
    const start = Math.min(currentIndex, anchorIndex);
    const end = Math.max(currentIndex, anchorIndex);
    for (const doc of list.slice(start, end + 1)) {
        state.selectedDocumentIds.add(doc.id);
    }
    renderDocuments();
}
function renderDocuments() {
    els.documentList.replaceChildren();
    renderCategoryBrowser();
    updateSelectionBar();
    const categoryGrouped = state.railMode === 'category' && Boolean(state.categoryField);
    els.documentList.hidden = state.railMode !== 'category' || categoryGrouped;
    document.querySelector('.rail-current')?.classList.toggle('rail-current-hidden', state.railMode === 'search' || state.railMode === 'bookmarks' || categoryGrouped);
    const docs = visibleDocuments();
    if (!state.documents.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '还没有资料，先导入资料';
        els.documentList.append(empty);
        return;
    }
    if (!docs.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '当前分类下没有资料';
        els.documentList.append(empty);
        return;
    }
    for (const doc of docs) {
        const button = document.createElement('button');
        const selected = state.selectedDocumentIds.has(doc.id);
        button.className = `document-item${state.currentDocument?.id === doc.id ? ' active' : ''}${selected ? ' selected' : ''}`;
        button.type = 'button';
        button.draggable = true;
        button.dataset.documentId = String(doc.id);
        const progress = state.ocrProgress[doc.id];
        const pageInfo = progress?.total ? `${progress.processed || 0}/${progress.total} 页` : `${doc.page_count || 0} 页`;
        button.innerHTML = `
      <div class="doc-title"></div>
      <div class="doc-meta"></div>
      <div class="doc-meta"><span class="status ${doc.status}"></span> ${pageInfo}</div>
    `;
        button.querySelector('.doc-title').textContent = doc.title;
        button.querySelector('.doc-meta').textContent = metaLine(doc);
        button.querySelector('.status').textContent = statusLabel(doc.status);
        button.addEventListener('click', (event) => {
            if (event.shiftKey) {
                selectDocumentRange(doc.id);
                return;
            }
            if (event.ctrlKey || event.metaKey) {
                toggleDocumentSelection(doc.id);
                return;
            }
            state.selectedDocumentIds.clear();
            state.lastSelectedDocumentId = doc.id;
            renderDocuments();
            selectDocument(doc.id, 1, 'reader').catch((error) => showError(error, '打开资料失败'));
        });
        button.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            openDocumentContextMenu(event, doc.id);
        });
        button.addEventListener('dragstart', (event) => {
            event.dataTransfer?.setData('application/x-scrutario-document-id', String(doc.id));
            event.dataTransfer?.setData('text/plain', String(doc.id));
            if (event.dataTransfer)
                event.dataTransfer.effectAllowed = 'copy';
        });
        els.documentList.append(button);
    }
    updateSelectionBar();
}
function hideContextMenu() {
    els.documentContextMenu.hidden = true;
    els.documentContextMenu.replaceChildren();
    if (els.bookmarkContextMenu) {
        els.bookmarkContextMenu.hidden = true;
        els.bookmarkContextMenu.replaceChildren();
    }
    if (els.immersiveContextMenu) {
        els.immersiveContextMenu.hidden = true;
        els.immersiveContextMenu.replaceChildren();
    }
}
function addContextAction(label, action, options = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (options.danger)
        button.className = 'danger';
    button.addEventListener('click', async () => {
        hideContextMenu();
        await action();
    });
    els.documentContextMenu.append(button);
}
function openDocumentContextMenu(event, documentId) {
    els.documentContextMenu.replaceChildren();
    state.contextDocumentId = Number(documentId);
    if (!state.selectedDocumentIds.has(state.contextDocumentId)) {
        state.selectedDocumentIds.clear();
        state.selectedDocumentIds.add(state.contextDocumentId);
        state.lastSelectedDocumentId = state.contextDocumentId;
        renderDocuments();
    }
    const selectedCount = state.selectedDocumentIds.size;
    addContextAction('打开校对', async () => selectDocument(state.contextDocumentId, 1, 'reader'));
    addContextAction('编辑资料信息', async () => {
        await selectDocument(state.contextDocumentId, state.currentPage || 1);
        openDocumentDialog();
    });
    addContextAction('查看文件信息', async () => {
        const doc = await window.scrutario.documents.get(state.contextDocumentId);
        openFileInfoDialog(doc);
    });
    addContextAction('重新 OCR', async () => {
        await selectDocument(state.contextDocumentId, 1, 'reader');
        beginOcrWithRuleReview();
    });
    addContextAction('导出全文', async () => {
        await selectDocument(state.contextDocumentId, 1);
        await exportTextForCurrentDocument();
    });
    addContextAction('在文件夹中显示原 PDF', async () => {
        const doc = await window.scrutario.documents.get(state.contextDocumentId);
        await showDocumentSource(doc);
    });
    addContextAction(selectedCount > 1 ? `删除选中的 ${selectedCount} 份资料` : '删除资料', deleteSelectedDocuments, { danger: true });
    const menuWidth = 190;
    els.documentContextMenu.style.left = `${Math.min(event.clientX, window.innerWidth - menuWidth - 8)}px`;
    els.documentContextMenu.style.top = `${Math.min(event.clientY, window.innerHeight - 260)}px`;
    els.documentContextMenu.hidden = false;
}
function setMenuPosition(menu, event, width = 190, height = 260) {
    if (!menu || !event)
        return;
    menu.style.left = `${Math.min(event.clientX, window.innerWidth - width - 8)}px`;
    menu.style.top = `${Math.min(event.clientY, window.innerHeight - height - 8)}px`;
    menu.hidden = false;
}
function addMenuAction(menu, label, action, options = {}) {
    if (!menu)
        return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (options.danger)
        button.className = 'danger';
    button.addEventListener('click', async () => {
        hideContextMenu();
        await action();
    });
    menu.append(button);
}
async function refreshBookmarks(query = state.bookmarkSearchQuery) {
    state.bookmarkSearchQuery = String(query || '').trim();
    if (!window.scrutario?.bookmarks)
        return;
    state.bookmarks = await window.scrutario.bookmarks.list(state.bookmarkSearchQuery);
    renderBookmarks();
}
function bookmarkDocumentLabel(bookmark) {
    const parts = [bookmark.document_title, bookmark.document_author].filter(Boolean);
    return `${parts.join(' · ') || '未命名资料'} · 第 ${bookmark.page_number || 1} 页`;
}
function renderBookmarks() {
    if (!els.bookmarkList)
        return;
    els.bookmarkList.replaceChildren();
    if (els.bookmarkSearchInput && els.bookmarkSearchInput.value !== state.bookmarkSearchQuery) {
        els.bookmarkSearchInput.value = state.bookmarkSearchQuery;
    }
    if (!state.bookmarks.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = state.bookmarkSearchQuery ? '没有匹配的书签' : '还没有书签';
        els.bookmarkList.append(empty);
        return;
    }
    for (const bookmark of state.bookmarks) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `bookmark-item${state.currentDocument?.id === Number(bookmark.document_id) && state.currentPage === Number(bookmark.page_number) ? ' active' : ''}`;
        item.innerHTML = `
      <span class="bookmark-color"></span>
      <span class="bookmark-body">
        <strong class="bookmark-name"></strong>
        <span class="bookmark-meta"></span>
        <span class="bookmark-notes"></span>
      </span>
    `;
        item.querySelector('.bookmark-color').style.background = bookmark.color || '#2563eb';
        item.querySelector('.bookmark-name').textContent = bookmark.name || '未命名书签';
        item.querySelector('.bookmark-meta').textContent = bookmarkDocumentLabel(bookmark);
        const notes = String(bookmark.notes || '').trim();
        item.querySelector('.bookmark-notes').textContent = notes || '无备注';
        item.addEventListener('click', () => openBookmark(bookmark).catch((error) => showError(error, '打开书签失败')));
        item.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            openBookmarkContextMenu(event, bookmark.id);
        });
        els.bookmarkList.append(item);
    }
}
function activeBookmarkTarget() {
    if (state.immersive.active) {
        const slot = state.immersive.slots[state.immersive.activeSlot] || state.immersive.slots[0];
        if (slot?.documentId) {
            return {
                documentId: slot.documentId,
                pageNumber: slot.pageNumber || 1,
                pageCount: slot.pageCount || 1,
                title: slot.title || '资料'
            };
        }
    }
    if (!state.currentDocument)
        return null;
    return {
        documentId: state.currentDocument.id,
        pageNumber: state.currentPage || 1,
        pageCount: state.currentDocument.page_count || 1,
        title: state.currentDocument.title || '资料'
    };
}
function openBookmarkDialog(bookmark = null) {
    const target = bookmark
        ? {
            documentId: bookmark.document_id,
            pageNumber: bookmark.page_number,
            pageCount: bookmark.document_page_count || bookmark.page_count || 1,
            title: bookmark.document_title || '资料'
        }
        : activeBookmarkTarget();
    if (!target?.documentId) {
        showToast('请先打开一份资料');
        return;
    }
    els.bookmarkId.value = bookmark?.id ? String(bookmark.id) : '';
    els.bookmarkDocumentId.value = String(target.documentId);
    els.bookmarkDialogTitle.textContent = bookmark ? '编辑书签' : '添加书签';
    els.bookmarkPageNumber.max = String(Math.max(1, target.pageCount || 1));
    els.bookmarkPageNumber.value = String(bookmark?.page_number || target.pageNumber || 1);
    els.bookmarkName.value = bookmark?.name || `${target.title} 第 ${bookmark?.page_number || target.pageNumber || 1} 页`;
    els.bookmarkColor.value = bookmark?.color || '#2563eb';
    els.bookmarkNotes.value = bookmark?.notes || '';
    els.bookmarkDialog.showModal();
    requestAnimationFrame(() => els.bookmarkName?.focus());
}
async function saveBookmarkFromDialog(event) {
    event.preventDefault();
    const bookmarkId = Number(els.bookmarkId.value || 0);
    const payload = {
        documentId: Number(els.bookmarkDocumentId.value || 0),
        pageNumber: Number(els.bookmarkPageNumber.value || 1),
        name: els.bookmarkName.value,
        color: els.bookmarkColor.value,
        notes: els.bookmarkNotes.value
    };
    if (bookmarkId)
        await window.scrutario.bookmarks.update(bookmarkId, payload);
    else
        await window.scrutario.bookmarks.create(payload);
    els.bookmarkDialog.close();
    await refreshBookmarks();
    setRailMode('bookmarks');
    showToast(bookmarkId ? '书签已更新' : '书签已添加');
}
async function openBookmark(bookmark) {
    if (!bookmark)
        return;
    if (state.immersive.active) {
        await openBookmarkInImmersive(bookmark);
        return;
    }
    await selectDocument(bookmark.document_id, bookmark.page_number, 'reader');
    setRailMode('bookmarks');
}
function openBookmarkContextMenu(event, bookmarkId) {
    const bookmark = state.bookmarks.find((item) => Number(item.id) === Number(bookmarkId));
    if (!bookmark || !els.bookmarkContextMenu)
        return;
    state.bookmarkContextId = Number(bookmarkId);
    els.bookmarkContextMenu.replaceChildren();
    addMenuAction(els.bookmarkContextMenu, '打开', () => openBookmark(bookmark));
    addMenuAction(els.bookmarkContextMenu, '编辑', () => openBookmarkDialog(bookmark));
    addMenuAction(els.bookmarkContextMenu, '复制书签', async () => {
        await window.scrutario.bookmarks.duplicate(bookmark.id);
        await refreshBookmarks();
        showToast('书签已复制');
    });
    addMenuAction(els.bookmarkContextMenu, '删除书签', async () => {
        await window.scrutario.bookmarks.delete(bookmark.id);
        await refreshBookmarks();
        showToast('书签已删除');
    }, { danger: true });
    setMenuPosition(els.bookmarkContextMenu, event, 180, 220);
}
async function showDocumentSource(doc) {
    if (!doc?.source_path && !doc?.stored_pdf_path) {
        showToast('这份资料没有可打开的 PDF 路径');
        return;
    }
    try {
        await window.scrutario.app.showInFolder(doc.source_path || doc.stored_pdf_path);
    }
    catch (error) {
        showError(error, '打开文件位置失败');
    }
}
function openFileInfoDialog(doc) {
    if (!doc)
        return;
    const fields = [
        ['书名', doc.title],
        ['作者', doc.author || '未填写'],
        ['页数', `${doc.page_count || 0}`],
        ['状态', statusLabel(doc.status)],
        ['文件大小', doc.file_size ? `${Math.round(Number(doc.file_size) / 1024 / 1024 * 10) / 10} MB` : '未知'],
        ['文件 hash', doc.file_hash ? `${doc.file_hash.slice(0, 16)}...` : '未记录'],
        ['原始 PDF', doc.source_path || '无'],
        ['库内副本', doc.stored_pdf_path || '无'],
        ['更新时间', doc.updated_at || '']
    ];
    els.fileInfoContent.replaceChildren();
    for (const [label, value] of fields) {
        const row = document.createElement('div');
        row.className = 'file-info-row';
        row.innerHTML = '<span></span><strong></strong>';
        row.querySelector('span').textContent = label;
        row.querySelector('strong').textContent = value;
        els.fileInfoContent.append(row);
    }
    els.showSourceFileButton.disabled = !doc.source_path;
    els.showStoredFileButton.disabled = !doc.stored_pdf_path;
    els.showSourceFileButton.onclick = () => window.scrutario.app.showInFolder(doc.source_path).catch((error) => showError(error, '打开原文件位置失败'));
    els.showStoredFileButton.onclick = () => window.scrutario.app.showInFolder(doc.stored_pdf_path).catch((error) => showError(error, '打开库内副本位置失败'));
    els.fileInfoDialog.showModal();
}
async function selectDocument(documentId, pageNumber = 1, nextPage = null) {
    await saveIfDirty();
    const doc = await window.scrutario.documents.get(documentId);
    if (!doc)
        return;
    state.currentDocument = doc;
    state.currentPage = clampPage(pageNumber, doc.page_count || 1);
    els.currentTitle.textContent = doc.title;
    els.currentMeta.textContent = metaLine(doc);
    els.pageCountLabel.textContent = `/ ${doc.page_count || 0}`;
    els.pageInput.max = String(doc.page_count || 1);
    els.pageInput.value = String(state.currentPage);
    els.emptyPdf.hidden = Boolean(doc.pdf_url);
    renderDocuments();
    renderBookmarks();
    updateActionStates();
    loadPdfPage();
    await loadPageText();
    await loadOcrIssues();
    updateActionStates();
    if (nextPage)
        setActivePage(nextPage);
}
async function loadOcrIssues() {
    if (!state.currentDocument) {
        state.ocrIssues = [];
        renderOcrTaskPanel();
        return;
    }
    try {
        state.ocrIssues = await window.scrutario.documents.getOcrIssues(state.currentDocument.id);
    }
    catch (_error) {
        state.ocrIssues = [];
    }
    renderOcrTaskPanel();
}
function clampPage(pageNumber, pageCount) {
    const number = Number(pageNumber) || 1;
    return Math.max(1, Math.min(number, Math.max(1, pageCount || 1)));
}
function pdfjsAssetUrl(relativePath) {
    return new URL(`../../node_modules/pdfjs-dist/legacy/build/${relativePath}`, window.location.href).href;
}
async function loadPdfjs() {
    if (!state.pdfjsPromise) {
        state.pdfjsPromise = import(pdfjsAssetUrl('pdf.mjs')).then((pdfjs) => {
            pdfjs.GlobalWorkerOptions.workerSrc = pdfjsAssetUrl('pdf.worker.mjs');
            return pdfjs;
        });
    }
    return state.pdfjsPromise;
}
async function resetPdfDocument(options = {}) {
    const invalidateTokens = options.invalidateTokens !== false;
    if (invalidateTokens) {
        state.pdfRenderToken += 1;
        state.ruleRenderToken += 1;
    }
    if (state.pdfRenderTask) {
        state.pdfRenderTask.cancel();
        state.pdfRenderTask = null;
    }
    if (state.pdfLoadingTask) {
        state.pdfLoadingTask.destroy?.();
        state.pdfLoadingTask = null;
    }
    if (state.pdfDocument) {
        await state.pdfDocument.destroy?.().catch(() => { });
    }
    state.pdfDocument = null;
    state.pdfDocumentUrl = '';
}
async function ensurePdfDocument(pdfUrl) {
    if (!pdfUrl)
        return null;
    if (state.pdfDocument && state.pdfDocumentUrl === pdfUrl)
        return state.pdfDocument;
    await resetPdfDocument({ invalidateTokens: false });
    state.pdfDocumentUrl = pdfUrl;
    const pdfjs = await loadPdfjs();
    state.pdfLoadingTask = pdfjs.getDocument({
        url: pdfUrl,
        disableFontFace: false,
        isEvalSupported: false
    });
    state.pdfDocument = await state.pdfLoadingTask.promise;
    return state.pdfDocument;
}
function fitPdfScale(viewport, container, maxScale = 1.8) {
    const width = Math.max(120, container?.width || 800);
    const height = Math.max(120, container?.height || 900);
    return Math.max(0.15, Math.min(maxScale, (width - 28) / viewport.width, (height - 28) / viewport.height));
}
async function renderPdfCanvas(canvas, pageNumber, token, options = {}) {
    const pdfUrl = state.currentDocument?.pdf_url;
    if (!pdfUrl || !canvas)
        return;
    const pdf = await ensurePdfDocument(pdfUrl);
    await renderPdfCanvasForDocument(pdf, canvas, pageNumber, token, options);
}
async function renderPdfCanvasForDocument(pdf, canvas, pageNumber, token, options = {}) {
    if (!pdf || token !== options.token())
        return;
    const page = await pdf.getPage(clampPage(pageNumber, pdf.numPages));
    if (token !== options.token())
        return;
    const container = options.container || canvas.parentElement;
    const baseViewport = page.getViewport({ scale: 1 });
    if (typeof options.onViewport === 'function')
        options.onViewport(baseViewport);
    const fitScale = fitPdfScale(baseViewport, container?.getBoundingClientRect?.(), options.maxScale || 1.8);
    const scale = Math.max(0.12, Math.min(8, fitScale * Math.max(0.25, Number(options.zoom || 1))));
    const viewport = page.getViewport({ scale });
    const targetRatio = Math.max(window.devicePixelRatio || 1, Number(options.qualityRatio || 2.2));
    const maxPixelArea = Math.max(1_000_000, Number(options.maxPixelArea || 32_000_000));
    const areaRatio = Math.sqrt(maxPixelArea / Math.max(1, viewport.width * viewport.height));
    const pixelRatio = Math.max(1, Math.min(Number(options.maxPixelRatio || 4), targetRatio, areaRatio));
    canvas.width = Math.max(1, Math.floor(viewport.width * pixelRatio));
    canvas.height = Math.max(1, Math.floor(viewport.height * pixelRatio));
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, viewport.width, viewport.height);
    const renderTask = page.render({ canvasContext: context, viewport });
    if (options.kind === 'main')
        state.pdfRenderTask = renderTask;
    await renderTask.promise;
    if (options.kind === 'main' && state.pdfRenderTask === renderTask) {
        state.pdfRenderTask = null;
    }
}
function setPdfPreviewStatus(message, visible = true) {
    if (!els.pdfPreviewStatus)
        return;
    els.pdfPreviewStatus.textContent = message;
    els.pdfPreviewStatus.hidden = !visible;
}
function sourceExtension(filePath = '') {
    const match = String(filePath || '').toLowerCase().match(/\.([a-z0-9]+)(?:[?#].*)?$/);
    return match ? `.${match[1]}` : '';
}
function isTextLikeDocument(doc = state.currentDocument) {
    if (doc?.import_mode === 'layout-pdf')
        return false;
    if (doc?.import_mode === 'text-direct')
        return true;
    const extension = sourceExtension(doc?.source_path || '');
    return ['.txt', '.md', '.markdown', '.csv', '.tsv', '.html', '.htm', '.xhtml', '.rtf', '.doc', '.docx', '.odt', '.epub'].includes(extension);
}
function renderTextSourcePreview() {
    if (!els.textSourcePreview)
        return;
    const active = isTextLikeDocument();
    els.textSourcePreview.hidden = !active;
    if (els.pdfCanvas)
        els.pdfCanvas.hidden = active;
    if (els.pdfPaneTitle)
        els.pdfPaneTitle.textContent = active ? '原文预览' : 'PDF 原页';
    if (!active)
        return;
    const text = state.currentPageData?.corrected_text || state.currentPageData?.ocr_text || '';
    els.textSourcePreview.style.setProperty('--text-preview-zoom', String(state.pdfZoom || 1));
    els.textSourcePreviewTitle.textContent = state.currentDocument?.title || '文本资料预览';
    els.textSourcePreviewBody.textContent = text || '本页没有可显示文本';
    els.textSourcePreviewPage.textContent = `第 ${state.currentPage || 1} / ${state.currentDocument?.page_count || 1} 页`;
    setPdfPreviewStatus('', false);
}
async function loadPdfPage() {
    if (!state.currentDocument?.pdf_url) {
        await resetPdfDocument();
        if (els.textSourcePreview)
            els.textSourcePreview.hidden = true;
        if (els.pdfCanvas)
            els.pdfCanvas.hidden = false;
        if (els.pdfPaneTitle)
            els.pdfPaneTitle.textContent = 'PDF 原页';
        if (els.pdfCanvas) {
            const context = els.pdfCanvas.getContext('2d');
            context?.clearRect(0, 0, els.pdfCanvas.width, els.pdfCanvas.height);
        }
        setPdfPreviewStatus('选择一份资料后显示 PDF 原页');
        return;
    }
    if (isTextLikeDocument()) {
        await resetPdfDocument();
        if (els.pdfCanvas) {
            const context = els.pdfCanvas.getContext('2d');
            context?.clearRect(0, 0, els.pdfCanvas.width, els.pdfCanvas.height);
        }
        renderTextSourcePreview();
        return;
    }
    if (els.textSourcePreview)
        els.textSourcePreview.hidden = true;
    if (els.pdfCanvas)
        els.pdfCanvas.hidden = false;
    if (els.pdfPaneTitle)
        els.pdfPaneTitle.textContent = 'PDF 原页';
    const token = ++state.pdfRenderToken;
    setPdfPreviewStatus('正在加载本页 PDF 预览');
    try {
        await renderPdfCanvas(els.pdfCanvas, state.currentPage, token, {
            kind: 'main',
            container: els.pdfFrame,
            token: () => state.pdfRenderToken,
            maxScale: state.readerFullscreen ? 2.8 : 2.4,
            zoom: state.pdfZoom,
            qualityRatio: state.readerFullscreen ? 3.2 : 2.8,
            maxPixelRatio: 4,
            maxPixelArea: state.readerFullscreen ? 72_000_000 : 56_000_000
        });
        if (token === state.pdfRenderToken)
            setPdfPreviewStatus('', false);
        renderOcrBlocks();
    }
    catch (error) {
        if (String(error?.name || '') === 'RenderingCancelledException')
            return;
        if (token === state.pdfRenderToken)
            setPdfPreviewStatus('PDF 单页预览加载失败，可继续 OCR 和校对');
    }
}
function updatePdfZoomButton() {
    if (els.pdfZoomResetButton) {
        els.pdfZoomResetButton.textContent = `${Math.round((state.pdfZoom || 1) * 100)}%`;
    }
}
function schedulePdfRerender() {
    clearTimeout(schedulePdfRerender.timer);
    schedulePdfRerender.timer = setTimeout(() => {
        updatePdfZoomButton();
        loadPdfPage().catch((error) => showError(error, 'PDF 预览刷新失败'));
    }, 80);
}
function zoomPdfPreview(event) {
    if (!state.currentDocument?.pdf_url)
        return;
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    state.pdfZoom = Math.max(0.5, Math.min(8, Math.round(((state.pdfZoom || 1) + direction * 0.2) * 100) / 100));
    updatePdfZoomButton();
    schedulePdfRerender();
}
function resetPdfZoom() {
    state.pdfZoom = 1;
    updatePdfZoomButton();
    loadPdfPage().catch((error) => showError(error, 'PDF 预览刷新失败'));
}
function startPdfPan(event) {
    if (!state.currentDocument?.pdf_url || !els.pdfFrame || event.button !== 0)
        return false;
    if (state.localOcrSelecting || state.trainingCapture || state.trainingCaptureDrag)
        return false;
    if (event.target?.closest?.('.training-capture-box'))
        return false;
    const canScroll = els.pdfFrame.scrollWidth > els.pdfFrame.clientWidth + 2
        || els.pdfFrame.scrollHeight > els.pdfFrame.clientHeight + 2;
    if (!canScroll || Number(state.pdfZoom || 1) <= 1)
        return false;
    state.pdfPanDrag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: els.pdfFrame.scrollLeft,
        scrollTop: els.pdfFrame.scrollTop
    };
    els.pdfFrame.classList.add('panning');
    try {
        event.currentTarget?.setPointerCapture?.(event.pointerId);
    }
    catch {
        // Pointer capture is best-effort; scrolling still works without it.
    }
    event.preventDefault();
    return true;
}
function movePdfPan(event) {
    const drag = state.pdfPanDrag;
    if (!drag || drag.pointerId !== event.pointerId || !els.pdfFrame)
        return false;
    drag.nextLeft = drag.scrollLeft - (event.clientX - drag.startX);
    drag.nextTop = drag.scrollTop - (event.clientY - drag.startY);
    if (!drag.raf) {
        drag.raf = requestAnimationFrame(() => {
            drag.raf = 0;
            els.pdfFrame.scrollLeft = drag.nextLeft;
            els.pdfFrame.scrollTop = drag.nextTop;
        });
    }
    event.preventDefault();
    return true;
}
function endPdfPan(event = null) {
    const drag = state.pdfPanDrag;
    if (!drag || (event?.pointerId && drag.pointerId !== event.pointerId))
        return false;
    state.pdfPanDrag = null;
    els.pdfFrame?.classList.remove('panning');
    return true;
}
function syncReaderFullscreenState(active = state.readerFullscreen) {
    state.readerFullscreen = Boolean(active);
    document.body.classList.toggle('reader-fullscreen', state.readerFullscreen);
    if (els.readerFullscreenButton) {
        els.readerFullscreenButton.textContent = state.readerFullscreen ? '退出全屏' : '全屏';
    }
    if (els.immersiveFullscreenButton) {
        els.immersiveFullscreenButton.textContent = state.readerFullscreen ? '退出全屏' : '全屏';
    }
    schedulePdfRerender();
    if (state.immersive.active) {
        state.immersive.slots.forEach((_, index) => scheduleImmersiveRender(index));
    }
}
async function enterReaderFullscreen() {
    if (!state.currentDocument && !state.immersive.active)
        return;
    syncReaderFullscreenState(true);
    // Use app-level fullscreen styling instead of native fullscreen so the window
    // remains movable and recoverable when the user drags it across monitors.
}
async function exitReaderFullscreen() {
    syncReaderFullscreenState(false);
    try {
        if (document.fullscreenElement && document.exitFullscreen) {
            await document.exitFullscreen();
        }
    }
    catch (_error) {
        // Ignore platform fullscreen exit failures.
    }
}
function toggleReaderFullscreen() {
    if (state.readerFullscreen) {
        exitReaderFullscreen();
    }
    else {
        enterReaderFullscreen();
    }
}
async function ensureImmersivePdf(pdfUrl) {
    if (!pdfUrl)
        return null;
    if (state.immersive.pdfCache.has(pdfUrl))
        return state.immersive.pdfCache.get(pdfUrl);
    const pdfjs = await loadPdfjs();
    const loadingTask = pdfjs.getDocument({
        url: pdfUrl,
        disableFontFace: false,
        isEvalSupported: false
    });
    const promise = loadingTask.promise;
    state.immersive.pdfCache.set(pdfUrl, promise);
    return promise;
}
function activeImmersiveSlot() {
    return state.immersive.slots[state.immersive.activeSlot] || state.immersive.slots[0] || null;
}
async function makeImmersiveSlot(documentId, pageNumber = 1) {
    const doc = await window.scrutario.documents.get(documentId);
    if (!doc)
        throw new Error('资料不存在');
    return {
        id: `slot-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        documentId: doc.id,
        title: doc.title || '未命名资料',
        pdfUrl: doc.pdf_url || '',
        pageNumber: clampPage(pageNumber, doc.page_count || 1),
        pageCount: doc.page_count || 1,
        zoom: 1,
        renderTimer: null
    };
}
async function addDocumentToImmersive(documentId, index = null) {
    const numericDocumentId = Number(documentId || 0);
    if (!numericDocumentId)
        return false;
    const existingIndex = state.immersive.slots.findIndex((slot) => Number(slot.documentId) === numericDocumentId);
    if (existingIndex >= 0) {
        state.immersive.activeSlot = existingIndex;
        renderImmersiveWorkspace();
        return true;
    }
    const slot = await makeImmersiveSlot(numericDocumentId, 1);
    const hasTargetSlot = Number.isInteger(index) && state.immersive.slots[index];
    if (state.immersive.slots.length < 2 && !hasTargetSlot) {
        state.immersive.slots.push(slot);
        state.immersive.activeSlot = state.immersive.slots.length - 1;
    }
    else if (state.immersive.slots.length < 2 && hasTargetSlot) {
        state.immersive.slots.push(slot);
        state.immersive.activeSlot = state.immersive.slots.length - 1;
    }
    else if (hasTargetSlot) {
        state.immersive.slots[index] = slot;
        state.immersive.activeSlot = index;
    }
    else if (state.immersive.slots.length) {
        state.immersive.slots[state.immersive.activeSlot] = slot;
    }
    else {
        state.immersive.slots.push(slot);
        state.immersive.activeSlot = 0;
    }
    renderImmersiveWorkspace();
    return true;
}
async function enterImmersiveReader() {
    const existing = activeImmersiveSlot();
    if (!existing && state.currentDocument) {
        state.immersive.slots = [await makeImmersiveSlot(state.currentDocument.id, state.currentPage)];
        state.immersive.activeSlot = 0;
    }
    if (!state.immersive.slots.length) {
        showToast('请先打开一份资料');
        return;
    }
    state.immersive.active = true;
    document.body.classList.add('immersive-active');
    if (els.immersiveWorkspace)
        els.immersiveWorkspace.hidden = false;
    if (els.proofreadGrid)
        els.proofreadGrid.hidden = true;
    if (els.ocrTaskPanel)
        els.ocrTaskPanel.hidden = true;
    if (els.immersiveReaderButton)
        els.immersiveReaderButton.textContent = '退出沉浸';
    renderImmersiveWorkspace();
}
function exitImmersiveReader() {
    state.immersive.active = false;
    document.body.classList.remove('immersive-active');
    if (els.immersiveWorkspace)
        els.immersiveWorkspace.hidden = true;
    if (els.proofreadGrid)
        els.proofreadGrid.hidden = false;
    if (els.immersiveReaderButton)
        els.immersiveReaderButton.textContent = '沉浸';
    renderOcrTaskPanel();
    hideContextMenu();
}
function toggleImmersiveReader() {
    if (state.immersive.active)
        exitImmersiveReader();
    else
        enterImmersiveReader().catch((error) => showError(error, '打开沉浸式阅读失败'));
}
function setImmersiveSplit(split) {
    state.immersive.split = split === 'vertical' ? 'vertical' : 'horizontal';
    localStorage.setItem('scrutario.immersiveSplit', state.immersive.split);
    renderImmersiveWorkspace();
}
function immersivePaneTemplate(slot, index) {
    const active = index === state.immersive.activeSlot;
    const pane = document.createElement('section');
    pane.className = `immersive-pane${active ? ' active' : ''}`;
    pane.dataset.slotIndex = String(index);
    pane.innerHTML = `
    <div class="immersive-pane-head">
      <strong></strong>
      <span></span>
      <button type="button" class="immersive-bookmark-button" title="添加书签" aria-label="添加书签">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.8A2.8 2.8 0 0 1 8.8 2h6.4A2.8 2.8 0 0 1 18 4.8V21l-6-3.2L6 21z"/></svg>
      </button>
    </div>
    <div class="immersive-stage" tabindex="0">
      <canvas></canvas>
      <div class="immersive-status"></div>
    </div>
  `;
    pane.querySelector('strong').textContent = slot.title || '资料';
    pane.querySelector('span').textContent = `第 ${slot.pageNumber || 1} / ${slot.pageCount || 1} 页 · ${Math.round((slot.zoom || 1) * 100)}%`;
    pane.querySelector('.immersive-bookmark-button').addEventListener('click', (event) => {
        event.stopPropagation();
        state.immersive.activeSlot = index;
        openBookmarkDialog();
    });
    pane.addEventListener('click', () => {
        state.immersive.activeSlot = index;
        renderImmersiveActiveState();
    });
    pane.addEventListener('contextmenu', (event) => openImmersiveContextMenu(event, index));
    pane.addEventListener('dragover', (event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    });
    pane.addEventListener('drop', (event) => {
        handleImmersiveDrop(event, index).catch((error) => showError(error, '沉浸式分屏打开失败'));
    });
    const stage = pane.querySelector('.immersive-stage');
    stage.addEventListener('wheel', (event) => zoomImmersiveSlot(event, index), { passive: false });
    stage.addEventListener('pointerdown', (event) => startImmersivePan(event, index));
    stage.addEventListener('pointermove', moveImmersivePan);
    stage.addEventListener('pointerup', endImmersivePan);
    stage.addEventListener('pointercancel', endImmersivePan);
    return pane;
}
function renderImmersiveActiveState() {
    els.immersiveCanvasGrid?.querySelectorAll('.immersive-pane').forEach((pane, index) => {
        pane.classList.toggle('active', index === state.immersive.activeSlot);
    });
}
function renderImmersiveWorkspace() {
    if (!els.immersiveCanvasGrid)
        return;
    els.immersiveCanvasGrid.dataset.split = state.immersive.split;
    els.immersiveCanvasGrid.replaceChildren();
    if (!state.immersive.slots.length) {
        const empty = document.createElement('div');
        empty.className = 'immersive-empty';
        empty.textContent = '从左侧拖入资料开始阅读';
        els.immersiveCanvasGrid.append(empty);
        return;
    }
    state.immersive.slots.slice(0, 2).forEach((slot, index) => {
        els.immersiveCanvasGrid.append(immersivePaneTemplate(slot, index));
        renderImmersiveSlot(index).catch((error) => showError(error, '沉浸式 PDF 加载失败'));
    });
    if (state.immersive.slots.length === 1) {
        const dropZone = document.createElement('section');
        dropZone.className = 'immersive-drop-zone';
        dropZone.innerHTML = '<strong>拖入第二份资料形成分屏</strong><span>同一份资料会直接切回已打开的阅读窗</span>';
        dropZone.addEventListener('dragover', (event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
        });
        dropZone.addEventListener('drop', (event) => {
            handleImmersiveDrop(event, null).catch((error) => showError(error, '沉浸式分屏打开失败'));
        });
        els.immersiveCanvasGrid.append(dropZone);
    }
    renderImmersiveActiveState();
}
async function renderImmersiveSlot(index) {
    const slot = state.immersive.slots[index];
    const pane = els.immersiveCanvasGrid?.querySelector(`[data-slot-index="${index}"]`);
    const canvas = pane?.querySelector('canvas');
    const status = pane?.querySelector('.immersive-status');
    const stage = pane?.querySelector('.immersive-stage');
    if (!slot || !canvas || !stage)
        return;
    if (!slot.pdfUrl) {
        if (status)
            status.textContent = '该资料没有可预览的 PDF';
        return;
    }
    const token = (slot.renderToken || 0) + 1;
    slot.renderToken = token;
    if (status) {
        status.hidden = false;
        status.textContent = '加载中';
    }
    const oldLeft = stage.scrollLeft;
    const oldTop = stage.scrollTop;
    const pdf = await ensureImmersivePdf(slot.pdfUrl);
    if (token !== slot.renderToken || !state.immersive.active)
        return;
    await renderPdfCanvasForDocument(pdf, canvas, slot.pageNumber, token, {
        container: stage,
        token: () => slot.renderToken,
        zoom: slot.zoom || 1,
        maxScale: 3.2,
        qualityRatio: 3.5,
        maxPixelRatio: 4,
        maxPixelArea: 84_000_000
    });
    stage.scrollLeft = oldLeft;
    stage.scrollTop = oldTop;
    if (status)
        status.hidden = true;
    const headerMeta = pane.querySelector('.immersive-pane-head span');
    if (headerMeta)
        headerMeta.textContent = `第 ${slot.pageNumber || 1} / ${slot.pageCount || 1} 页 · ${Math.round((slot.zoom || 1) * 100)}%`;
}
function scheduleImmersiveRender(index) {
    const slot = state.immersive.slots[index];
    if (!slot)
        return;
    clearTimeout(slot.renderTimer);
    slot.renderTimer = setTimeout(() => {
        renderImmersiveSlot(index).catch((error) => showError(error, '沉浸式 PDF 刷新失败'));
    }, 60);
}
function zoomImmersiveSlot(event, index) {
    const slot = state.immersive.slots[index];
    if (!slot)
        return;
    event.preventDefault();
    state.immersive.activeSlot = index;
    const direction = event.deltaY < 0 ? 1 : -1;
    slot.zoom = Math.max(0.4, Math.min(10, Math.round(((slot.zoom || 1) + direction * 0.18) * 100) / 100));
    scheduleImmersiveRender(index);
    renderImmersiveActiveState();
}
function startImmersivePan(event, index) {
    if (event.button !== 0)
        return;
    const stage = event.currentTarget;
    const canScroll = stage.scrollWidth > stage.clientWidth + 2 || stage.scrollHeight > stage.clientHeight + 2;
    if (!canScroll)
        return;
    state.immersive.activeSlot = index;
    state.immersive.panDrag = {
        pointerId: event.pointerId,
        stage,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: stage.scrollLeft,
        scrollTop: stage.scrollTop
    };
    stage.classList.add('panning');
    stage.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    renderImmersiveActiveState();
}
function moveImmersivePan(event) {
    const drag = state.immersive.panDrag;
    if (!drag || drag.pointerId !== event.pointerId)
        return;
    drag.nextLeft = drag.scrollLeft - (event.clientX - drag.startX);
    drag.nextTop = drag.scrollTop - (event.clientY - drag.startY);
    if (!drag.raf) {
        drag.raf = requestAnimationFrame(() => {
            drag.raf = 0;
            drag.stage.scrollLeft = drag.nextLeft;
            drag.stage.scrollTop = drag.nextTop;
        });
    }
    event.preventDefault();
}
function endImmersivePan(event) {
    const drag = state.immersive.panDrag;
    if (!drag || (event?.pointerId && drag.pointerId !== event.pointerId))
        return;
    drag.stage?.classList.remove('panning');
    state.immersive.panDrag = null;
}
async function handleImmersiveDrop(event, index) {
    event.preventDefault();
    const rawId = event.dataTransfer?.getData('application/x-scrutario-document-id') || event.dataTransfer?.getData('text/plain');
    const documentId = Number(rawId || 0);
    if (!documentId)
        return;
    await addDocumentToImmersive(documentId, index);
}
async function goImmersivePage(deltaOrPage) {
    const slot = activeImmersiveSlot();
    if (!slot)
        return;
    const next = Math.abs(Number(deltaOrPage)) <= 1
        ? slot.pageNumber + Number(deltaOrPage)
        : Number(deltaOrPage);
    slot.pageNumber = clampPage(next, slot.pageCount || 1);
    await renderImmersiveSlot(state.immersive.activeSlot);
}
function removeImmersiveSlot(index = state.immersive.activeSlot) {
    if (!state.immersive.slots.length)
        return;
    state.immersive.slots.splice(index, 1);
    state.immersive.activeSlot = Math.max(0, Math.min(state.immersive.activeSlot, state.immersive.slots.length - 1));
    if (!state.immersive.slots.length) {
        exitImmersiveReader();
        return;
    }
    renderImmersiveWorkspace();
}
function openImmersiveContextMenu(event, index) {
    event.preventDefault();
    state.immersive.activeSlot = index;
    if (!els.immersiveContextMenu)
        return;
    els.immersiveContextMenu.replaceChildren();
    addMenuAction(els.immersiveContextMenu, '添加书签', () => openBookmarkDialog());
    addMenuAction(els.immersiveContextMenu, state.readerFullscreen ? '退出全屏' : '全屏阅读', () => toggleReaderFullscreen());
    addMenuAction(els.immersiveContextMenu, '左右分屏', () => setImmersiveSplit('horizontal'));
    addMenuAction(els.immersiveContextMenu, '上下分屏', () => setImmersiveSplit('vertical'));
    addMenuAction(els.immersiveContextMenu, '移除当前 PDF', () => removeImmersiveSlot(index), { danger: true });
    setMenuPosition(els.immersiveContextMenu, event, 180, 220);
    renderImmersiveActiveState();
}
async function openBookmarkInImmersive(bookmark) {
    const existingIndex = state.immersive.slots.findIndex((slot) => Number(slot.documentId) === Number(bookmark.document_id));
    if (existingIndex >= 0) {
        state.immersive.activeSlot = existingIndex;
        state.immersive.slots[existingIndex].pageNumber = clampPage(bookmark.page_number, state.immersive.slots[existingIndex].pageCount || 1);
        renderImmersiveWorkspace();
        return;
    }
    const slot = await makeImmersiveSlot(bookmark.document_id, bookmark.page_number);
    if (state.immersive.slots.length < 2) {
        state.immersive.slots.push(slot);
        state.immersive.activeSlot = state.immersive.slots.length - 1;
    }
    else {
        state.immersive.slots[state.immersive.activeSlot] = slot;
    }
    renderImmersiveWorkspace();
}
function applyProofreadPaneWidth(widthPx) {
    if (!els.proofreadGrid)
        return;
    els.proofreadGrid.style.setProperty('--pdf-pane-width', `${Math.round(widthPx)}px`);
}
function startProofreadResize(event) {
    if (!els.proofreadGrid)
        return;
    event.preventDefault();
    const rect = els.proofreadGrid.getBoundingClientRect();
    const current = els.pdfFrame.closest('.pdf-pane')?.getBoundingClientRect?.().width || rect.width * 0.58;
    state.paneResize = {
        startX: event.clientX,
        startWidth: current,
        minWidth: 420,
        maxWidth: Math.max(420, rect.width - 360)
    };
    els.proofreadResizer.classList.add('dragging');
    els.proofreadResizer.setPointerCapture?.(event.pointerId);
}
function moveProofreadResize(event) {
    if (!state.paneResize)
        return;
    const nextWidth = Math.max(state.paneResize.minWidth, Math.min(state.paneResize.maxWidth, state.paneResize.startWidth + event.clientX - state.paneResize.startX));
    applyProofreadPaneWidth(nextWidth);
}
function endProofreadResize() {
    if (!state.paneResize)
        return;
    state.paneResize = null;
    els.proofreadResizer.classList.remove('dragging');
    loadPdfPage().catch((error) => showError(error, 'PDF 预览刷新失败'));
}
async function loadPageText() {
    if (!state.currentDocument)
        return;
    state.currentPageData = await window.scrutario.pages.get({
        documentId: state.currentDocument.id,
        pageNumber: state.currentPage
    });
    const text = state.currentPageData?.corrected_text || state.currentPageData?.ocr_text || '';
    els.correctionEditor.value = text;
    renderReadingText(text);
    renderTextSourcePreview();
    state.activeBlockIndex = null;
    renderOcrBlocks();
    setDirty(false);
}
function setDirty(value) {
    state.dirty = value;
    els.saveState.textContent = value ? '未保存' : '已保存';
}
function getOcrOptionsFromDialog() {
    return {
        extractionMode: 'fullPage',
        parser: 'multi_para',
        angle: true,
        maxSideLen: 1600
    };
}
function defaultScanRules() {
    const profile = {
        id: 'profile-1',
        name: '默认规则',
        action: 'scan',
        scope: 'all',
        currentPage: state.currentPage,
        ranges: '',
        periodStart: 1,
        periodStep: 2,
        direction: 'horizontal-ltr-ttb',
        applied: true,
        priority: 0,
        autoOrder: true,
        regions: []
    };
    return {
        enabled: false,
        ...profile,
        defaultProfile: profile,
        profiles: []
    };
}
function smartDefaultScanRules() {
    const profile = {
        id: 'profile-smart-main',
        name: '智能默认正文区',
        action: 'scan',
        scope: 'all',
        currentPage: state.currentPage,
        ranges: '',
        periodStart: 1,
        periodStep: 2,
        direction: 'vertical-ttb-rtl',
        applied: true,
        priority: Date.now(),
        autoOrder: true,
        regions: [{
                id: 'smart-main-text',
                type: 'include',
                label: '正文主体',
                order: 1,
                direction: 'vertical-ttb-rtl',
                x: 0.035,
                y: 0.035,
                width: 0.93,
                height: 0.93
            }]
    };
    return {
        enabled: true,
        ...profile,
        profiles: [profile]
    };
}
function cloneScanRules(rules) {
    return JSON.parse(JSON.stringify(rules || defaultScanRules()));
}
function resetScanRuleHistory() {
    state.scanRuleUndoStack = [];
    state.scanRuleRedoStack = [];
    state.selectedScanRegionId = null;
    state.scanRegionContextId = null;
}
function rememberScanRuleState() {
    if (!state.scanRulesEditing)
        return;
    state.scanRuleUndoStack.push(cloneScanRules(state.scanRulesEditing));
    if (state.scanRuleUndoStack.length > 60)
        state.scanRuleUndoStack.shift();
    state.scanRuleRedoStack = [];
}
function restoreScanRuleState(snapshot) {
    if (!snapshot)
        return;
    state.scanRulesEditing = ensureScanRuleProfiles(cloneScanRules(snapshot));
    state.scanProfileIndex = Math.max(-1, Math.min(state.scanProfileIndex, state.scanRulesEditing.profiles.length - 1));
    state.selectedScanRegionId = null;
    state.scanRegionContextId = null;
    syncScanProfileFields();
    renderScanRules();
}
function undoScanRuleChange() {
    if (!state.scanRulesEditing || !state.scanRuleUndoStack.length)
        return;
    state.scanRuleRedoStack.push(cloneScanRules(state.scanRulesEditing));
    restoreScanRuleState(state.scanRuleUndoStack.pop());
}
function redoScanRuleChange() {
    if (!state.scanRulesEditing || !state.scanRuleRedoStack.length)
        return;
    state.scanRuleUndoStack.push(cloneScanRules(state.scanRulesEditing));
    restoreScanRuleState(state.scanRuleRedoStack.pop());
}
function selectScanRegion(regionId) {
    state.selectedScanRegionId = regionId || null;
    state.scanRegionContextId = regionId || null;
}
function ensureScanRuleProfiles(rules) {
    if (!rules.defaultProfile) {
        rules.defaultProfile = {
            id: '__default__',
            name: '系统默认',
            action: rules.action || 'scan',
            scope: rules.scope || 'all',
            currentPage: rules.currentPage || state.currentPage,
            ranges: rules.ranges || '',
            periodStart: rules.periodStart || 1,
            periodStep: rules.periodStep || 2,
            direction: normalizeDirectionValue(rules.direction),
            autoOrder: rules.autoOrder !== false,
            regions: Array.isArray(rules.regions) ? rules.regions : []
        };
    }
    rules.profiles = Array.isArray(rules.profiles) ? rules.profiles : [];
    rules.defaultProfile.id = '__default__';
    rules.defaultProfile.name = rules.defaultProfile.name || '系统默认';
    rules.defaultProfile.action = rules.defaultProfile.action === 'skip' ? 'skip' : 'scan';
    rules.defaultProfile.scope = rules.defaultProfile.scope || 'all';
    rules.defaultProfile.currentPage = rules.defaultProfile.currentPage || state.currentPage;
    rules.defaultProfile.ranges = rules.defaultProfile.ranges || '';
    rules.defaultProfile.periodStart = Math.max(1, Number(rules.defaultProfile.periodStart || 1));
    rules.defaultProfile.periodStep = Math.max(1, Number(rules.defaultProfile.periodStep || 2));
    rules.defaultProfile.direction = normalizeDirectionValue(rules.defaultProfile.direction);
    rules.defaultProfile.color = rules.defaultProfile.color || '#64748b';
    rules.defaultProfile.applied = true;
    rules.defaultProfile.priority = 0;
    rules.defaultProfile.autoOrder = rules.defaultProfile.autoOrder !== false;
    rules.defaultProfile.regions = Array.isArray(rules.defaultProfile.regions) ? rules.defaultProfile.regions : [];
    rules.profiles.forEach((profile, index) => {
        profile.id = profile.id || `profile-${Date.now()}-${index}`;
        profile.name = profile.name || (index === 0 ? '默认规则' : `规则 ${index + 1}`);
        profile.action = profile.action === 'skip' ? 'skip' : 'scan';
        profile.scope = profile.scope || 'all';
        profile.currentPage = profile.currentPage || state.currentPage;
        profile.ranges = profile.ranges || '';
        profile.periodStart = Math.max(1, Number(profile.periodStart || 1));
        profile.periodStep = Math.max(1, Number(profile.periodStep || 2));
        profile.direction = normalizeDirectionValue(profile.direction);
        profile.color = profile.color || ['#0f6cbd', '#7c3aed', '#047857', '#b45309', '#be123c'][index % 5];
        profile.applied = profile.applied !== false;
        profile.priority = Number.isFinite(Number(profile.priority)) ? Number(profile.priority) : index + 1;
        profile.autoOrder = profile.autoOrder !== false;
        profile.regions = Array.isArray(profile.regions) ? profile.regions : [];
        profile.regions.forEach((region, regionIndex) => {
            region.layer = Number.isFinite(Number(region.layer)) ? Number(region.layer) : regionIndex + 1;
        });
    });
    return rules;
}
function getActiveScanProfile() {
    const rules = ensureScanRuleProfiles(state.scanRulesEditing || defaultScanRules());
    if (state.scanProfileIndex < 0 || !rules.profiles.length) {
        state.scanProfileIndex = -1;
        return rules.defaultProfile;
    }
    state.scanProfileIndex = Math.max(0, Math.min(state.scanProfileIndex, rules.profiles.length - 1));
    return rules.profiles[state.scanProfileIndex];
}
function syncActiveScanProfileFromFields() {
    if (!state.scanRulesEditing)
        return;
    const profile = getActiveScanProfile();
    profile.name = els.scanRuleName.value.trim() || profile.name || '规则';
    profile.color = els.scanRuleColor.value || profile.color || '#0f6cbd';
    profile.action = els.scanRuleAction.value;
    profile.scope = els.scanRuleScope.value;
    profile.currentPage = state.currentPage;
    profile.ranges = els.scanRuleRanges.value.trim();
    profile.periodStart = Math.max(1, Number(els.scanRulePeriodStart.value || 1));
    profile.periodStep = Math.max(1, Number(els.scanRulePeriodStep.value || 2));
    profile.direction = normalizeDirectionValue(els.scanRuleDirection.value);
}
function syncScanProfileFields() {
    const profile = getActiveScanProfile();
    els.scanRuleName.value = profile.name || '';
    els.scanRuleColor.value = profile.color || '#0f6cbd';
    els.scanRuleAction.value = profile.action || 'scan';
    els.scanRuleScope.value = profile.scope || 'all';
    els.scanRuleRanges.value = profile.ranges || '';
    els.scanRulePeriodStart.value = String(profile.periodStart || 1);
    els.scanRulePeriodStep.value = String(profile.periodStep || 2);
    fillDirectionSelect(els.scanRuleDirection, profile.direction);
    syncScanRuleScopeControls();
    syncScanRuleApplyControls();
    syncSettingsControls();
}
function syncScanRuleScopeControls() {
    const scope = els.scanRuleScope?.value || 'all';
    if (els.scanRuleRangesField) {
        els.scanRuleRangesField.hidden = scope !== 'range';
    }
    if (els.scanRulePeriodFields) {
        els.scanRulePeriodFields.hidden = scope !== 'periodic';
    }
}
function syncScanRuleApplyControls() {
    const profile = getActiveScanProfile();
    const isDefault = state.scanProfileIndex < 0;
    const applied = isDefault || profile?.applied !== false;
    if (els.applyScanRuleProfileButton) {
        els.applyScanRuleProfileButton.disabled = isDefault;
    }
    if (els.unapplyScanRuleProfileButton) {
        els.unapplyScanRuleProfileButton.disabled = isDefault || !applied;
    }
    if (els.scanRuleApplyStatus) {
        els.scanRuleApplyStatus.textContent = isDefault
            ? '系统默认规则会作为未命中页面的兜底规则'
            : applied
                ? '当前规则已应用，会参与页面总览和 OCR'
                : '当前规则尚未应用，不会参与页面总览和 OCR';
        els.scanRuleApplyStatus.classList.toggle('pending', !isDefault && !applied);
    }
}
function markActiveProfilePendingApply() {
    if (!state.scanRulesEditing || state.scanProfileIndex < 0)
        return;
    const profile = getActiveScanProfile();
    if (profile.applied !== false) {
        profile.applied = false;
        syncScanRuleApplyControls();
    }
}
function scanRuleScopeSummary(profile = {}) {
    const prefix = profile.applied === false ? '未应用 · ' : '';
    const action = profile.action === 'skip' ? '跳过' : '识别';
    const scope = profile.scope || 'all';
    if (scope === 'current')
        return `${prefix}${action}：第 ${profile.currentPage || state.currentPage || 1} 页`;
    if (scope === 'range')
        return `${prefix}${action}：${profile.ranges || '未填写页码'}`;
    if (scope === 'odd')
        return `${prefix}${action}：奇数页`;
    if (scope === 'even')
        return `${prefix}${action}：偶数页`;
    if (scope === 'periodic')
        return `${prefix}${action}：从 ${profile.periodStart || 1} 页起，每 ${profile.periodStep || 1} 页`;
    return `${prefix}${action}：全部页面`;
}
function setActiveScanProfile(index) {
    if (!state.scanRulesEditing)
        return;
    syncActiveScanProfileFromFields();
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    state.scanProfileIndex = Math.max(-1, Math.min(Number(index), rules.profiles.length - 1));
    state.selectedScanRegionId = null;
    syncScanProfileFields();
    renderScanRules();
}
function renderScanRuleProfileSelect() {
    const rules = ensureScanRuleProfiles(state.scanRulesEditing || defaultScanRules());
    els.scanRuleProfileSelect.replaceChildren();
    els.scanRuleProfileList?.replaceChildren();
    const defaultOption = document.createElement('option');
    defaultOption.value = '-1';
    defaultOption.textContent = '系统默认（不占用规则组）';
    els.scanRuleProfileSelect.append(defaultOption);
    const renderProfileCard = (profile, index, options = {}) => {
        if (!els.scanRuleProfileList)
            return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `rule-profile-card${state.scanProfileIndex === index ? ' active' : ''}${options.defaultProfile ? ' default' : ''}`;
        button.dataset.profileIndex = String(index);
        button.innerHTML = `
      <span class="profile-color-dot"></span>
      <span class="profile-card-main">
        <strong></strong>
        <span></span>
      </span>
      <span class="profile-card-count"></span>
      <span class="profile-card-menu" aria-hidden="true">...</span>
    `;
        button.querySelector('.profile-color-dot').style.background = profile.color || '#64748b';
        button.querySelector('strong').textContent = profile.name || (options.defaultProfile ? '系统默认' : `规则 ${index + 1}`);
        button.querySelector('.profile-card-main span').textContent = scanRuleScopeSummary(profile);
        button.querySelector('.profile-card-count').textContent = `${(profile.regions || []).length} 区`;
        button.addEventListener('click', () => setActiveScanProfile(index));
        button.addEventListener('contextmenu', (event) => openScanProfileContextMenu(event, index));
        button.querySelector('.profile-card-menu').addEventListener('click', (event) => openScanProfileContextMenu(event, index));
        els.scanRuleProfileList.append(button);
    };
    renderProfileCard(rules.defaultProfile || {}, -1, { defaultProfile: true });
    rules.profiles.forEach((profile, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = profile.name || `规则 ${index + 1}`;
        els.scanRuleProfileSelect.append(option);
        renderProfileCard(profile, index);
    });
    els.scanRuleProfileSelect.value = String(state.scanProfileIndex);
    els.deleteScanRuleProfileButton.disabled = state.scanProfileIndex < 0 || !rules.profiles.length;
}
function openScanRulesDialog(options = {}) {
    if (!state.currentDocument)
        return;
    const sourceRules = options.initialRules || state.currentDocument.scan_rules || defaultScanRules();
    const rules = ensureScanRuleProfiles(cloneScanRules(sourceRules));
    for (const profile of rules.profiles) {
        if (profile.scope === 'current')
            profile.currentPage = state.currentPage;
    }
    state.scanRulesEditing = rules;
    state.scanRulesAfterSave = options.afterSave || null;
    state.scanProfileIndex = rules.profiles.length ? 0 : -1;
    state.scanRegionTool = 'include';
    state.rulePreviewPage = clampPage(state.currentPage || 1, state.currentDocument?.page_count || 1);
    state.ruleZoom = 1;
    state.rulePanX = 0;
    state.rulePanY = 0;
    state.rulePanDrag = null;
    resetScanRuleHistory();
    els.scanRulesEnabled.checked = Boolean(rules.enabled);
    els.cancelScanRulesButton.textContent = state.scanRulesAfterSave === 'ocr' ? '返回上一步' : '关闭';
    els.saveScanRulesButton.textContent = state.scanRulesAfterSave === 'ocr' ? '下一步' : '保存';
    renderScanRuleProfileSelect();
    syncScanProfileFields();
    renderScanRules();
    els.scanRulesDialog.showModal();
}
function beginOcrWithRuleReview() {
    if (!state.currentDocument)
        return;
    openScanRulesDialog({
        initialRules: state.currentDocument.scan_rules || smartDefaultScanRules(),
        afterSave: 'ocr'
    });
}
function collectScanRulesFromDialog() {
    syncActiveScanProfileFromFields();
    const rules = ensureScanRuleProfiles(cloneScanRules(state.scanRulesEditing || defaultScanRules()));
    rules.enabled = els.scanRulesEnabled.checked;
    rules.profiles.forEach((profile) => applyAutoRegionOrder(profile));
    const primary = rules.profiles[0];
    Object.assign(rules, {
        action: primary.action,
        scope: primary.scope,
        currentPage: primary.currentPage,
        ranges: primary.ranges,
        periodStart: primary.periodStart,
        periodStep: primary.periodStep,
        direction: primary.direction,
        autoOrder: primary.autoOrder,
        regions: primary.regions
    });
    return rules;
}
function setRegionTool(type) {
    state.scanRegionTool = type === 'exclude' ? 'exclude' : 'include';
    syncSettingsControls();
}
function directionLabel(direction) {
    return directionOption(direction).label;
}
function directionArrow(direction) {
    return directionOption(direction).arrow;
}
function directionShortLabel(direction) {
    return directionOption(direction).short;
}
function compareRegionByDirection(direction, a, b) {
    const rowEpsilon = 0.03;
    const columnEpsilon = 0.03;
    const option = directionOption(direction);
    if (option.layout === 'vertical') {
        if (Math.abs(a.x - b.x) > columnEpsilon) {
            return option.line === 'rtl' ? b.x - a.x : a.x - b.x;
        }
        return option.char === 'ttb' ? a.y - b.y : b.y - a.y;
    }
    if (Math.abs(a.y - b.y) > rowEpsilon) {
        return option.line === 'ttb' ? a.y - b.y : b.y - a.y;
    }
    return option.char === 'ltr' ? a.x - b.x : b.x - a.x;
}
function normalizeRegionOrders(regions) {
    regions.forEach((region, index) => {
        region.order = index + 1;
    });
}
function applyAutoRegionOrder(rules) {
    if (!rules || rules.autoOrder === false)
        return;
    rules.regions.sort((a, b) => compareRegionByDirection(rules.direction || 'horizontal-ltr-ttb', a, b) || a.order - b.order);
    normalizeRegionOrders(rules.regions);
}
function moveScanRegion(regionId, delta) {
    if (!state.scanRulesEditing)
        return;
    const profile = getActiveScanProfile();
    profile.autoOrder = false;
    profile.regions.sort((a, b) => a.order - b.order);
    const index = profile.regions.findIndex((region) => region.id === regionId);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= profile.regions.length)
        return;
    rememberScanRuleState();
    const [item] = profile.regions.splice(index, 1);
    profile.regions.splice(nextIndex, 0, item);
    selectScanRegion(regionId);
    normalizeRegionOrders(profile.regions);
    markActiveProfilePendingApply();
    renderScanRules();
}
function deleteScanRegion(regionId) {
    if (!state.scanRulesEditing)
        return;
    const profile = getActiveScanProfile();
    if (!profile.regions.some((candidate) => candidate.id === regionId))
        return;
    rememberScanRuleState();
    profile.regions = profile.regions.filter((candidate) => candidate.id !== regionId);
    if (state.selectedScanRegionId === regionId)
        state.selectedScanRegionId = null;
    normalizeRegionOrders(profile.regions);
    markActiveProfilePendingApply();
    closeScanRegionContextMenu();
    renderScanRules();
}
function findActiveScanRegion(regionId) {
    const profile = getActiveScanProfile();
    return profile?.regions?.find((region) => region.id === regionId) || null;
}
function nextRegionLayer(profile) {
    return Math.max(0, ...(profile?.regions || []).map((region) => Number(region.layer || 0))) + 1;
}
function copyScanRegion(regionId) {
    const region = findActiveScanRegion(regionId);
    if (!region)
        return;
    state.scanRegionClipboard = { ...region };
    closeScanRegionContextMenu();
    showToast('规则框已复制');
}
function pasteScanRegion(anchorPoint = null) {
    if (!state.scanRegionClipboard || !state.scanRulesEditing)
        return;
    rememberScanRuleState();
    const profile = getActiveScanProfile();
    const width = Number(state.scanRegionClipboard.width || 0.08);
    const height = Number(state.scanRegionClipboard.height || 0.08);
    const anchorX = anchorPoint ? Number(anchorPoint.x || 0) - width / 2 : Number(state.scanRegionClipboard.x || 0) + 0.015;
    const anchorY = anchorPoint ? Number(anchorPoint.y || 0) - height / 2 : Number(state.scanRegionClipboard.y || 0) + 0.015;
    const copy = {
        ...state.scanRegionClipboard,
        id: `region-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        label: state.scanRegionClipboard.label ? `${state.scanRegionClipboard.label} 副本` : '',
        x: Math.min(1 - width, Math.max(0, anchorX)),
        y: Math.min(1 - height, Math.max(0, anchorY)),
        order: profile.regions.length + 1,
        layer: nextRegionLayer(profile)
    };
    profile.regions.push(clampRegionGeometry(copy));
    selectScanRegion(copy.id);
    normalizeRegionOrders(profile.regions);
    markActiveProfilePendingApply();
    closeScanRegionContextMenu();
    renderScanRules();
}
function openRuleCanvasContextMenu(event) {
    event.preventDefault();
    event.stopPropagation();
    if (!els.scanRegionContextMenu || !state.scanRulesEditing)
        return;
    closeScanRegionContextMenu();
    const menu = els.scanRegionContextMenu;
    moveRuleMenuIntoDialog(menu);
    menu.replaceChildren();
    const paste = document.createElement('button');
    paste.type = 'button';
    paste.textContent = '粘贴框';
    paste.disabled = !state.scanRegionClipboard;
    const point = pointInRuleCanvas(event);
    paste.addEventListener('click', () => pasteScanRegion(point));
    menu.append(paste);
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.disabled = true;
    hint.textContent = state.scanRegionClipboard ? '粘贴到右键位置' : '先复制一个规则框';
    menu.append(hint);
    const x = Math.min(event.clientX, window.innerWidth - 320);
    const y = Math.min(event.clientY, window.innerHeight - 140);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;
    menu.hidden = false;
}
function changeRegionLayer(regionId, action) {
    const profile = getActiveScanProfile();
    const region = profile?.regions?.find((item) => item.id === regionId);
    if (!region)
        return;
    rememberScanRuleState();
    const layers = profile.regions.map((item) => Number(item.layer || item.order || 1));
    const minLayer = Math.min(...layers);
    const maxLayer = Math.max(...layers);
    if (action === 'up')
        region.layer = Math.min(maxLayer + 1, Number(region.layer || 1) + 1);
    if (action === 'down')
        region.layer = Math.max(1, Number(region.layer || 1) - 1);
    if (action === 'top')
        region.layer = maxLayer + 1;
    if (action === 'bottom')
        region.layer = Math.max(1, minLayer - 1);
    selectScanRegion(regionId);
    markActiveProfilePendingApply();
    closeScanRegionContextMenu();
    renderScanRules();
}
function closeScanRegionContextMenu() {
    if (!els.scanRegionContextMenu)
        return;
    state.scanRegionContextId = null;
    els.scanRegionContextMenu.hidden = true;
    els.scanRegionContextMenu.replaceChildren();
}
function closeScanProfileContextMenu() {
    if (!els.scanRuleProfileContextMenu)
        return;
    els.scanRuleProfileContextMenu.hidden = true;
    els.scanRuleProfileContextMenu.replaceChildren();
}
function moveRuleMenuIntoDialog(menu) {
    if (menu && els.scanRulesDialog?.open && !els.scanRulesDialog.contains(menu)) {
        els.scanRulesDialog.append(menu);
    }
}
function appendProfileMenuAction(label, handler, options = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (options.danger)
        button.className = 'danger';
    button.disabled = Boolean(options.disabled);
    button.addEventListener('click', () => {
        closeScanProfileContextMenu();
        handler();
    });
    els.scanRuleProfileContextMenu.append(button);
}
function openScanProfileContextMenu(event, index) {
    event.preventDefault();
    event.stopPropagation();
    if (!els.scanRuleProfileContextMenu || !state.scanRulesEditing)
        return;
    setActiveScanProfile(index);
    const menu = els.scanRuleProfileContextMenu;
    moveRuleMenuIntoDialog(menu);
    menu.replaceChildren();
    appendProfileMenuAction(index < 0 ? '复制默认为新规则组' : '复制规则组', () => els.copyScanRuleProfileButton.click());
    appendProfileMenuAction('另存为模板', () => els.exportScanRuleTemplateButton.click());
    appendProfileMenuAction('导入模板', () => els.importScanRuleTemplateButton.click());
    appendProfileMenuAction('删除规则组', () => els.deleteScanRuleProfileButton.click(), {
        danger: true,
        disabled: index < 0
    });
    menu.style.left = `${Math.min(event.clientX, window.innerWidth - 230)}px`;
    menu.style.top = `${Math.min(event.clientY, window.innerHeight - 220)}px`;
    menu.hidden = false;
}
function openScanRegionContextMenu(event, regionId) {
    event.preventDefault();
    event.stopPropagation();
    const region = findActiveScanRegion(regionId);
    if (!region || !els.scanRegionContextMenu)
        return;
    selectScanRegion(regionId);
    const menu = els.scanRegionContextMenu;
    moveRuleMenuIntoDialog(menu);
    menu.replaceChildren();
    if (region.type !== 'exclude') {
        const direction = document.createElement('select');
        direction.setAttribute('aria-label', '区域文字方向');
        fillDirectionSelect(direction, region.direction || getActiveScanProfile()?.direction || 'horizontal-ltr-ttb');
        direction.addEventListener('change', () => {
            region.direction = normalizeDirectionValue(direction.value);
            markActiveProfilePendingApply();
            closeScanRegionContextMenu();
            renderScanRules();
        });
        menu.append(direction);
    }
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = '复制框';
    copy.addEventListener('click', () => copyScanRegion(regionId));
    menu.append(copy);
    const paste = document.createElement('button');
    paste.type = 'button';
    paste.textContent = '粘贴框';
    paste.disabled = !state.scanRegionClipboard;
    paste.addEventListener('click', pasteScanRegion);
    menu.append(paste);
    for (const [label, action] of [['上移一层', 'up'], ['下移一层', 'down'], ['移到顶层', 'top'], ['移到底层', 'bottom']]) {
        const layerButton = document.createElement('button');
        layerButton.type = 'button';
        layerButton.textContent = label;
        layerButton.addEventListener('click', () => changeRegionLayer(regionId, action));
        menu.append(layerButton);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = region.type === 'exclude' ? '删除排除区' : '删除识别区';
    remove.addEventListener('click', () => deleteScanRegion(regionId));
    menu.append(remove);
    const x = Math.min(event.clientX, window.innerWidth - 320);
    const y = Math.min(event.clientY, window.innerHeight - 280);
    menu.style.left = `${Math.max(8, x)}px`;
    menu.style.top = `${Math.max(8, y)}px`;
    menu.hidden = false;
}
function hideRuleInfoTooltip() {
    if (els.ruleInfoTooltip)
        els.ruleInfoTooltip.hidden = true;
}
function ensureRuleInfoTooltipLayer() {
    if (!els.ruleInfoTooltip || !els.scanRulesDialog?.open)
        return;
    if (!els.scanRulesDialog.contains(els.ruleInfoTooltip)) {
        els.scanRulesDialog.append(els.ruleInfoTooltip);
    }
}
function regionIdAtViewportPoint(point = {}) {
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y))
        return '';
    const element = document.elementFromPoint(x, y);
    return element?.closest?.('.rule-box')?.dataset?.regionId || '';
}
function updateRuleInfoTooltip(event = null) {
    ensureRuleInfoTooltipLayer();
    if (event && Number.isFinite(Number(event.clientX)) && Number.isFinite(Number(event.clientY))) {
        state.ruleHoverPoint = { x: event.clientX, y: event.clientY };
    }
    if (!state.scanRegionHoverId && state.ruleHoverPoint) {
        state.scanRegionHoverId = regionIdAtViewportPoint(state.ruleHoverPoint) || state.scanRegionHoverId;
    }
    const regionId = state.scanRegionHoverId || state.selectedScanRegionId;
    if (!els.ruleInfoTooltip || !els.scanRulesDialog?.open || !regionId) {
        hideRuleInfoTooltip();
        return;
    }
    if (!keyBindingIsPressed(state.settings.infoKey)) {
        hideRuleInfoTooltip();
        return;
    }
    const profile = getActiveScanProfile();
    const region = profile?.regions?.find((item) => item.id === regionId);
    if (!region) {
        hideRuleInfoTooltip();
        return;
    }
    const direction = region.type === 'exclude' ? '排除区无识别方向' : directionLabel(region.direction || profile.direction);
    els.ruleInfoTooltip.innerHTML = `
    <strong>${region.type === 'exclude' ? '排除区' : '识别区'} ${region.order || ''}</strong>
    <span>图层 ${region.layer || region.order || 1}</span>
    <span>${direction}</span>
    <span>左 ${(region.x * 100).toFixed(2)}% · 上 ${(region.y * 100).toFixed(2)}%</span>
    <span>宽 ${(region.width * 100).toFixed(2)}% · 高 ${(region.height * 100).toFixed(2)}%</span>
  `;
    const opacity = Math.max(0.2, Math.min(1, Number(state.settings.ruleInfoOpacity || 0.7)));
    els.ruleInfoTooltip.style.setProperty('--rule-info-opacity', String(opacity));
    els.ruleInfoTooltip.style.opacity = String(opacity);
    const point = state.ruleHoverPoint || { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    els.ruleInfoTooltip.style.left = `${Math.min(window.innerWidth - 260, Math.max(8, point.x + 14))}px`;
    els.ruleInfoTooltip.style.top = `${Math.min(window.innerHeight - 150, Math.max(8, point.y + 14))}px`;
    els.ruleInfoTooltip.hidden = false;
}
async function renderRulePdfPreview(canvas, token) {
    try {
        await renderPdfCanvas(canvas, state.rulePreviewPage || state.currentPage, token, {
            kind: 'rule',
            container: els.ruleCanvas,
            token: () => state.ruleRenderToken,
            onViewport: (viewport) => {
                if (token === state.ruleRenderToken && els.ruleCanvas) {
                    sizeRuleCanvasForViewport(viewport);
                }
            },
            maxScale: 2.4,
            zoom: state.ruleZoom,
            qualityRatio: 3.2,
            maxPixelRatio: 4,
            maxPixelArea: 72_000_000
        });
    }
    catch (error) {
        if (String(error?.name || '') === 'RenderingCancelledException')
            return;
        if (canvas.isConnected) {
            const context = canvas.getContext('2d');
            context?.clearRect(0, 0, canvas.width, canvas.height);
        }
    }
}
function clampRulePreviewPage(pageNumber) {
    return clampPage(pageNumber, state.currentDocument?.page_count || 1);
}
function setRulePreviewPage(pageNumber) {
    state.rulePreviewPage = clampRulePreviewPage(pageNumber);
    renderScanRules();
}
function ruleCanvasSurface() {
    return els.ruleCanvas.querySelector('.rule-canvas-content') || els.ruleCanvas;
}
function ruleSurfaceTransform() {
    return 'none';
}
function applyRuleSurfaceTransform() {
    const surface = ruleCanvasSurface();
    const zoom = Math.max(0.5, Number(state.ruleZoom || 1));
    const width = Math.max(1, Math.round(Number(state.ruleBaseWidth || surface.offsetWidth || 640) * zoom));
    const height = Math.max(1, Math.round(Number(state.ruleBaseHeight || surface.offsetHeight || 900) * zoom));
    surface.style.transform = 'none';
    surface.style.width = `${width}px`;
    surface.style.height = `${height}px`;
    surface.style.setProperty('--rule-zoom', String(zoom));
    els.ruleCanvas.style.setProperty('--rule-zoom', String(zoom));
    if (els.rulePreviewZoomReset) {
        els.rulePreviewZoomReset.textContent = `${Math.round(zoom * 100)}%`;
    }
}
function updateRulePreviewControls() {
    const pageCount = state.currentDocument?.page_count || 1;
    state.rulePreviewPage = clampRulePreviewPage(state.rulePreviewPage || state.currentPage || 1);
    els.rulePreviewPageInput.value = String(state.rulePreviewPage);
    els.rulePreviewPageInput.max = String(pageCount);
    els.rulePreviewPageCount.textContent = `/ ${pageCount}`;
    els.rulePreviewPrevPage.disabled = state.rulePreviewPage <= 1;
    els.rulePreviewNextPage.disabled = state.rulePreviewPage >= pageCount;
    els.rulePreviewZoomReset.textContent = `${Math.round((state.ruleZoom || 1) * 100)}%`;
}
function sizeRuleCanvasForViewport(viewport = {}) {
    if (!els.ruleCanvas || !viewport.width || !viewport.height)
        return;
    const sectionRect = els.ruleCanvas.parentElement?.getBoundingClientRect?.() || { width: 640, height: 760 };
    const toolbarRect = els.ruleCanvas.parentElement?.querySelector?.('.rule-canvas-toolbar')?.getBoundingClientRect?.() || { height: 0 };
    const availableWidth = Math.max(260, sectionRect.width - 32);
    const availableHeight = Math.max(260, sectionRect.height - toolbarRect.height - 32);
    const scale = Math.max(0.15, Math.min(2.4, availableWidth / viewport.width, availableHeight / viewport.height));
    state.ruleBaseWidth = Math.max(180, Math.floor(viewport.width * scale));
    state.ruleBaseHeight = Math.max(180, Math.floor(viewport.height * scale));
    els.ruleCanvas.style.width = '';
    els.ruleCanvas.style.height = '';
    els.ruleCanvas.style.aspectRatio = '';
    applyRuleSurfaceTransform();
}
function frontendPageRangeSet(value, totalPages) {
    const pages = new Set();
    for (const part of String(value || '').split(',')) {
        const token = part.trim();
        if (!token)
            continue;
        const match = token.match(/^(\d+)(?:-(\d+))?$/);
        if (!match)
            continue;
        const start = clampPage(match[1], totalPages);
        const end = clampPage(match[2] || match[1], totalPages);
        for (let page = Math.min(start, end); page <= Math.max(start, end); page += 1)
            pages.add(page);
    }
    return pages;
}
function frontendProfileMatchesPage(profile, pageNumber, totalPages) {
    if (profile?.applied === false)
        return false;
    const scope = profile.scope || 'all';
    if (scope === 'all')
        return true;
    if (scope === 'current')
        return Number(profile.currentPage || 1) === pageNumber;
    if (scope === 'odd')
        return pageNumber % 2 === 1;
    if (scope === 'even')
        return pageNumber % 2 === 0;
    if (scope === 'periodic') {
        const start = clampPage(profile.periodStart || 1, totalPages);
        const step = Math.max(1, Number(profile.periodStep || 1));
        return pageNumber >= start && (pageNumber - start) % step === 0;
    }
    if (scope === 'range')
        return frontendPageRangeSet(profile.ranges, totalPages).has(pageNumber);
    return true;
}
function ruleProfileForPage(rules, pageNumber, totalPages, options = {}) {
    const limited = rules.limitRanges ? frontendPageRangeSet(rules.limitRanges, totalPages) : null;
    if (limited && !limited.has(pageNumber))
        return null;
    const matches = (rules.profiles || [])
        .map((profile, index) => ({ profile, index }))
        .filter((item) => item.index !== options.excludeIndex)
        .filter((item) => frontendProfileMatchesPage(item.profile, pageNumber, totalPages))
        .sort((a, b) => effectiveProfileRank(a.profile, a.index) - effectiveProfileRank(b.profile, b.index));
    if (!matches.length)
        return rules.defaultProfile || null;
    return matches[matches.length - 1].profile;
}
function renderRulePageOverview() {
    if (!els.rulePageOverview || !state.scanRulesEditing)
        return;
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    const totalPages = state.currentDocument?.page_count || 1;
    const query = String(els.rulePageSearch?.value || '').trim();
    const filter = String(els.rulePageFilter?.value || 'all');
    const activeProfile = getActiveScanProfile();
    const defaultProfileId = rules.defaultProfile?.id || '__default__';
    els.rulePageOverview.replaceChildren();
    for (let page = 1; page <= totalPages; page += 1) {
        if (query && !String(page).includes(query))
            continue;
        const profile = ruleProfileForPage(rules, page, totalPages);
        if (filter === 'active' && profile?.id !== activeProfile?.id)
            continue;
        if (filter === 'default' && profile?.id !== defaultProfileId)
            continue;
        if (filter === 'skip' && profile?.action !== 'skip')
            continue;
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `rule-page-chip${page === state.rulePreviewPage ? ' active' : ''}`;
        chip.textContent = String(page);
        chip.title = profile ? `${profile.name || '系统默认'} · ${profile.action === 'skip' ? '跳过' : '识别'}` : '不识别';
        chip.style.borderColor = profile?.color || '#cbd5e1';
        chip.style.background = profile
            ? `${profile.color || '#64748b'}22`
            : '#f8fafc';
        chip.addEventListener('click', () => setRulePreviewPage(page));
        els.rulePageOverview.append(chip);
    }
}
function renderScanRules() {
    if (!state.scanRulesEditing)
        return;
    const rules = state.scanRulesEditing;
    const profile = getActiveScanProfile();
    applyAutoRegionOrder(profile);
    renderScanRuleProfileSelect();
    els.ruleCanvas.replaceChildren();
    els.scanRegionList.replaceChildren();
    setRegionTool(state.scanRegionTool);
    closeScanRegionContextMenu();
    hideRuleInfoTooltip();
    const ruleToken = ++state.ruleRenderToken;
    updateRulePreviewControls();
    renderRulePageOverview();
    const surface = document.createElement('div');
    surface.className = 'rule-canvas-content';
    surface.style.transform = ruleSurfaceTransform();
    els.ruleCanvas.append(surface);
    if (state.currentDocument?.pdf_url) {
        const preview = document.createElement('canvas');
        preview.className = 'rule-pdf-preview';
        preview.title = `第 ${state.rulePreviewPage} 页预览`;
        preview.tabIndex = -1;
        surface.append(preview);
        renderRulePdfPreview(preview, ruleToken);
    }
    for (const region of profile.regions) {
        const box = document.createElement('div');
        const isTinyRegion = Number(region.width || 0) < 0.035 || Number(region.height || 0) < 0.035;
        box.className = `rule-box ${region.type === 'exclude' ? 'exclude' : 'include'}${isTinyRegion ? ' compact' : ''}${state.selectedScanRegionId === region.id || state.scanRegionContextId === region.id ? ' active' : ''}`;
        box.style.left = `${region.x * 100}%`;
        box.style.top = `${region.y * 100}%`;
        box.style.width = `${region.width * 100}%`;
        box.style.height = `${region.height * 100}%`;
        box.style.zIndex = String(2 + Number(region.layer || region.order || 1));
        box.dataset.regionId = region.id;
        if (region.type === 'exclude') {
            box.innerHTML = '<span class="rule-direction-arrow">×</span>';
        }
        else {
            const arrow = directionArrow(region.direction || profile.direction);
            box.innerHTML = '<span class="rule-direction-arrow"></span>';
            box.querySelector('.rule-direction-arrow').textContent = arrow;
            box.title = `${directionLabel(region.direction || profile.direction)}，右键可修改`;
        }
        for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
            const dot = document.createElement('span');
            dot.className = 'rule-box-handle';
            dot.dataset.handle = handle;
            box.append(dot);
        }
        box.addEventListener('pointerdown', (event) => startRuleBoxEdit(event, region.id));
        box.addEventListener('pointerenter', (event) => {
            state.scanRegionHoverId = region.id;
            updateRuleInfoTooltip(event);
        });
        box.addEventListener('pointermove', updateRuleInfoTooltip);
        box.addEventListener('pointerleave', () => {
            if (state.scanRegionHoverId === region.id)
                state.scanRegionHoverId = null;
            hideRuleInfoTooltip();
        });
        box.addEventListener('contextmenu', (event) => openScanRegionContextMenu(event, region.id));
        surface.append(box);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `scan-region-item${state.selectedScanRegionId === region.id ? ' active' : ''}`;
        item.innerHTML = `
      <div class="region-card-title">
        <strong></strong>
        <span class="region-layer-badge"></span>
      </div>
      <span class="region-card-meta"></span>
      <span class="region-card-hint"></span>
    `;
        item.querySelector('strong').textContent = `${region.type === 'exclude' ? '排除区' : '识别区'} ${region.order || ''}`;
        item.querySelector('.region-layer-badge').textContent = `图层 ${region.layer || region.order || 1}`;
        item.querySelector('.region-card-meta').textContent = `左 ${(region.x * 100).toFixed(1)}% · 上 ${(region.y * 100).toFixed(1)}% · 宽 ${(region.width * 100).toFixed(1)}% · 高 ${(region.height * 100).toFixed(1)}%`;
        item.querySelector('.region-card-hint').textContent = region.type === 'exclude'
            ? '右键删除或调整图层'
            : `${directionLabel(region.direction || profile.direction)} · 右键设置方向/复制/图层/删除`;
        item.addEventListener('click', () => {
            selectScanRegion(region.id);
            renderScanRules();
        });
        item.addEventListener('contextmenu', (event) => openScanRegionContextMenu(event, region.id));
        els.scanRegionList.append(item);
    }
    const anchor = state.ruleScrollAnchor;
    if (anchor) {
        requestAnimationFrame(() => {
            const surfaceElement = ruleCanvasSurface();
            els.ruleCanvas.scrollLeft = Math.max(0, surfaceElement.offsetWidth * anchor.ratioX - anchor.viewportX);
            els.ruleCanvas.scrollTop = Math.max(0, surfaceElement.offsetHeight * anchor.ratioY - anchor.viewportY);
        });
    }
}
function pointInRuleCanvas(event) {
    const rect = ruleCanvasSurface().getBoundingClientRect();
    const localX = event.clientX - rect.left;
    const localY = event.clientY - rect.top;
    return {
        x: Math.max(0, Math.min(1, localX / Math.max(1, rect.width))),
        y: Math.max(0, Math.min(1, localY / Math.max(1, rect.height)))
    };
}
function draftRegionFromPoints(start, end) {
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    const width = Math.abs(start.x - end.x);
    const height = Math.abs(start.y - end.y);
    return { x, y, width, height };
}
function drawDraftRegion(region) {
    const existing = els.ruleCanvas.querySelector('.rule-box.draft');
    if (existing)
        existing.remove();
    if (!region || region.width < MIN_SCAN_DRAFT_SIZE || region.height < MIN_SCAN_DRAFT_SIZE)
        return;
    const surface = ruleCanvasSurface();
    const box = document.createElement('div');
    box.className = `rule-box draft ${state.scanRegionTool === 'exclude' ? 'exclude' : 'include'}`;
    box.style.left = `${region.x * 100}%`;
    box.style.top = `${region.y * 100}%`;
    box.style.width = `${region.width * 100}%`;
    box.style.height = `${region.height * 100}%`;
    surface.append(box);
}
function clampRegionGeometry(region) {
    const width = Math.max(MIN_SCAN_REGION_SIZE, Math.min(1, Number(region.width || 0)));
    const height = Math.max(MIN_SCAN_REGION_SIZE, Math.min(1, Number(region.height || 0)));
    return {
        ...region,
        width,
        height,
        x: Math.max(0, Math.min(1 - width, Number(region.x || 0))),
        y: Math.max(0, Math.min(1 - height, Number(region.y || 0)))
    };
}
function snapNumber(value, candidates, threshold = 0.006) {
    for (const candidate of candidates) {
        if (Math.abs(value - candidate) <= threshold)
            return candidate;
    }
    return value;
}
function snapRegionGeometry(region, profile, regionId = '') {
    const current = clampRegionGeometry(region);
    const verticalGuides = [0, 0.5, 1];
    const horizontalGuides = [0, 0.5, 1];
    for (const candidate of profile?.regions || []) {
        if (candidate.id === regionId)
            continue;
        verticalGuides.push(candidate.x, candidate.x + candidate.width, candidate.x + candidate.width / 2);
        horizontalGuides.push(candidate.y, candidate.y + candidate.height, candidate.y + candidate.height / 2);
    }
    const left = snapNumber(current.x, verticalGuides);
    const right = snapNumber(current.x + current.width, verticalGuides);
    const centerX = snapNumber(current.x + current.width / 2, verticalGuides);
    const top = snapNumber(current.y, horizontalGuides);
    const bottom = snapNumber(current.y + current.height, horizontalGuides);
    const centerY = snapNumber(current.y + current.height / 2, horizontalGuides);
    let next = { ...current };
    if (left !== current.x)
        next.x = left;
    else if (right !== current.x + current.width)
        next.x = right - current.width;
    else if (centerX !== current.x + current.width / 2)
        next.x = centerX - current.width / 2;
    if (top !== current.y)
        next.y = top;
    else if (bottom !== current.y + current.height)
        next.y = bottom - current.height;
    else if (centerY !== current.y + current.height / 2)
        next.y = centerY - current.height / 2;
    return clampRegionGeometry(next);
}
function nudgeSelectedScanRegion(deltaX, deltaY) {
    if (!state.scanRulesEditing || !state.selectedScanRegionId)
        return false;
    const profile = getActiveScanProfile();
    const region = profile.regions.find((item) => item.id === state.selectedScanRegionId);
    if (!region)
        return false;
    rememberScanRuleState();
    Object.assign(region, clampRegionGeometry({
        ...region,
        x: Number(region.x || 0) + deltaX,
        y: Number(region.y || 0) + deltaY
    }));
    renderScanRules();
    return true;
}
function applyBoxElementGeometry(element, region) {
    if (!element)
        return;
    element.style.left = `${region.x * 100}%`;
    element.style.top = `${region.y * 100}%`;
    element.style.width = `${region.width * 100}%`;
    element.style.height = `${region.height * 100}%`;
}
function resizeRegionFromHandle(original, deltaX, deltaY, handle) {
    let left = original.x;
    let top = original.y;
    let right = original.x + original.width;
    let bottom = original.y + original.height;
    if (handle.includes('w'))
        left += deltaX;
    if (handle.includes('e'))
        right += deltaX;
    if (handle.includes('n'))
        top += deltaY;
    if (handle.includes('s'))
        bottom += deltaY;
    if (right - left < MIN_SCAN_REGION_SIZE) {
        if (handle.includes('w'))
            left = right - MIN_SCAN_REGION_SIZE;
        else
            right = left + MIN_SCAN_REGION_SIZE;
    }
    if (bottom - top < MIN_SCAN_REGION_SIZE) {
        if (handle.includes('n'))
            top = bottom - MIN_SCAN_REGION_SIZE;
        else
            bottom = top + MIN_SCAN_REGION_SIZE;
    }
    return clampRegionGeometry({
        ...original,
        x: left,
        y: top,
        width: right - left,
        height: bottom - top
    });
}
function startRuleBoxEdit(event, regionId) {
    if (!state.scanRulesEditing || event.button !== 0 || eventHasInsideModifier(event))
        return;
    event.preventDefault();
    event.stopPropagation();
    const region = findActiveScanRegion(regionId);
    if (!region)
        return;
    closeScanRegionContextMenu();
    selectScanRegion(regionId);
    rememberScanRuleState();
    state.ruleBoxEdit = {
        regionId,
        handle: event.target?.dataset?.handle || '',
        start: pointInRuleCanvas(event),
        original: { ...region },
        element: event.currentTarget
    };
    els.ruleCanvas.setPointerCapture?.(event.pointerId);
}
function moveRuleBoxEdit(event) {
    if (!state.ruleBoxEdit)
        return false;
    event.preventDefault();
    const profile = getActiveScanProfile();
    const region = profile.regions.find((item) => item.id === state.ruleBoxEdit.regionId);
    if (!region)
        return true;
    const point = pointInRuleCanvas(event);
    const deltaX = point.x - state.ruleBoxEdit.start.x;
    const deltaY = point.y - state.ruleBoxEdit.start.y;
    let next = state.ruleBoxEdit.handle
        ? resizeRegionFromHandle(state.ruleBoxEdit.original, deltaX, deltaY, state.ruleBoxEdit.handle)
        : clampRegionGeometry({
            ...state.ruleBoxEdit.original,
            x: state.ruleBoxEdit.original.x + deltaX,
            y: state.ruleBoxEdit.original.y + deltaY
        });
    next = snapRegionGeometry(next, profile, region.id);
    Object.assign(region, next);
    applyBoxElementGeometry(state.ruleBoxEdit.element, region);
    return true;
}
function startRuleDraw(event) {
    if (!state.scanRulesEditing)
        return;
    if (event.button === 1 || (event.button === 0 && event.altKey && !eventHasExcludeModifier(event) && !eventHasInsideModifier(event))) {
        event.preventDefault();
        state.rulePanDrag = {
            startX: event.clientX,
            startY: event.clientY,
            scrollLeft: els.ruleCanvas.scrollLeft,
            scrollTop: els.ruleCanvas.scrollTop
        };
        els.ruleCanvas.classList.add('panning');
        els.ruleCanvas.setPointerCapture?.(event.pointerId);
        return;
    }
    if (event.button !== 0)
        return;
    if (event.target.closest?.('.rule-box:not(.draft)') && !eventHasInsideModifier(event))
        return;
    closeScanRegionContextMenu();
    syncActiveScanProfileFromFields();
    setRegionTool(eventHasExcludeModifier(event) ? 'exclude' : 'include');
    state.scanDraft = {
        start: pointInRuleCanvas(event),
        end: pointInRuleCanvas(event)
    };
    els.ruleCanvas.setPointerCapture?.(event.pointerId);
}
function moveRuleDraw(event) {
    if (moveRuleBoxEdit(event))
        return;
    if (state.rulePanDrag) {
        event.preventDefault();
        els.ruleCanvas.scrollLeft = state.rulePanDrag.scrollLeft - (event.clientX - state.rulePanDrag.startX);
        els.ruleCanvas.scrollTop = state.rulePanDrag.scrollTop - (event.clientY - state.rulePanDrag.startY);
        state.rulePanX = event.clientX - state.rulePanDrag.startX;
        state.rulePanY = event.clientY - state.rulePanDrag.startY;
        return;
    }
    if (!state.scanDraft)
        return;
    state.scanDraft.end = pointInRuleCanvas(event);
    drawDraftRegion(draftRegionFromPoints(state.scanDraft.start, state.scanDraft.end));
}
function endRuleDraw(event) {
    if (state.ruleBoxEdit) {
        state.ruleBoxEdit = null;
        normalizeRegionOrders(getActiveScanProfile().regions);
        markActiveProfilePendingApply();
        renderScanRules();
        return;
    }
    if (state.rulePanDrag) {
        state.rulePanDrag = null;
        els.ruleCanvas.classList.remove('panning');
        return;
    }
    if (!state.scanDraft || !state.scanRulesEditing)
        return;
    const profile = getActiveScanProfile();
    state.scanDraft.end = pointInRuleCanvas(event);
    const region = draftRegionFromPoints(state.scanDraft.start, state.scanDraft.end);
    state.scanDraft = null;
    if (region.width >= MIN_SCAN_DRAFT_SIZE && region.height >= MIN_SCAN_DRAFT_SIZE) {
        rememberScanRuleState();
        const nextRegion = snapRegionGeometry({
            id: `region-${Date.now()}-${Math.random().toString(16).slice(2)}`,
            type: state.scanRegionTool,
            order: profile.regions.length + 1,
            direction: state.scanRegionTool === 'include' ? normalizeDirectionValue(els.scanRuleDirection.value) : '',
            ...region
        }, profile);
        profile.regions.push(nextRegion);
        selectScanRegion(nextRegion.id);
        applyAutoRegionOrder(profile);
        markActiveProfilePendingApply();
    }
    renderScanRules();
}
function zoomRuleCanvas(event) {
    if (!state.scanRulesEditing)
        return;
    event.preventDefault();
    const canvasRect = els.ruleCanvas.getBoundingClientRect();
    const surface = ruleCanvasSurface();
    const surfaceRect = surface.getBoundingClientRect();
    const oldZoom = Math.max(0.5, Number(state.ruleZoom || 1));
    const direction = event.deltaY < 0 ? 1 : -1;
    const zoomStep = Math.min(0.5, Math.max(0.25, Math.abs(Number(event.deltaY || 0)) / 550));
    const nextZoom = Math.max(0.25, Math.min(8, Math.round((oldZoom + direction * zoomStep) * 100) / 100));
    const ratioX = Math.max(0, Math.min(1, (event.clientX - surfaceRect.left) / Math.max(1, surfaceRect.width)));
    const ratioY = Math.max(0, Math.min(1, (event.clientY - surfaceRect.top) / Math.max(1, surfaceRect.height)));
    const viewportX = event.clientX - canvasRect.left;
    const viewportY = event.clientY - canvasRect.top;
    state.ruleZoom = nextZoom;
    state.ruleScrollAnchor = { ratioX, ratioY, viewportX, viewportY };
    applyRuleSurfaceTransform();
    requestAnimationFrame(() => {
        els.ruleCanvas.scrollLeft = Math.max(0, ruleCanvasSurface().offsetWidth * ratioX - viewportX);
        els.ruleCanvas.scrollTop = Math.max(0, ruleCanvasSurface().offsetHeight * ratioY - viewportY);
    });
    clearTimeout(state.ruleZoomRenderTimer);
    state.ruleZoomRenderTimer = setTimeout(() => {
        if (state.scanRulesEditing && els.scanRulesDialog?.open)
            renderScanRules();
    }, 160);
}
function resetRuleZoom() {
    state.ruleZoom = 1;
    state.rulePanX = 0;
    state.rulePanY = 0;
    state.ruleScrollAnchor = null;
    applyRuleSurfaceTransform();
    els.ruleCanvas.scrollLeft = 0;
    els.ruleCanvas.scrollTop = 0;
    if (state.scanRulesEditing && els.scanRulesDialog?.open)
        renderScanRules();
}
async function saveScanRules(event) {
    event.preventDefault();
    if (!state.currentDocument)
        return;
    els.saveScanRulesButton.disabled = true;
    els.saveScanRulesButton.textContent = '保存中';
    try {
        const rules = collectScanRulesFromDialog();
        const updated = await window.scrutario.documents.updateScanRules({
            documentId: state.currentDocument.id,
            scanRules: rules
        });
        const shouldStartOcr = state.scanRulesAfterSave === 'ocr';
        state.scanRulesAfterSave = null;
        state.wizardStepTransition = shouldStartOcr;
        els.scanRulesDialog.close();
        await loadDocuments();
        await selectDocument(updated.id, state.currentPage);
        if (shouldStartOcr) {
            await openOcrProfileDialog({ documentIds: [updated.id] });
        }
        else {
            showToast('扫描规则已保存，重新 OCR 后生效');
        }
    }
    catch (error) {
        showError(error, '扫描规则保存失败');
    }
    finally {
        state.wizardStepTransition = false;
        els.saveScanRulesButton.disabled = false;
        els.saveScanRulesButton.textContent = state.scanRulesAfterSave === 'ocr' ? '下一步' : '保存';
    }
}
function applySmartRulePreset() {
    rememberScanRuleState();
    state.scanRulesEditing = smartDefaultScanRules();
    state.scanProfileIndex = 0;
    state.selectedScanRegionId = null;
    state.scanRegionTool = 'include';
    els.scanRulesEnabled.checked = true;
    syncScanProfileFields();
    renderScanRules();
    showToast('已套用智能默认正文区，可继续微调框选范围');
}
function profileForOcrMode(item, mode = state.ocrRunMode) {
    const profiles = Array.isArray(item?.profiles) && item.profiles.length
        ? item.profiles
        : [{ id: '', name: item?.name || '', description: item?.description || '', mode: 'balanced' }];
    return profiles.find((profile) => profile.mode === mode)
        || profiles.find((profile) => profile.mode === 'balanced')
        || profiles[0];
}
function modelStrength(item = {}) {
    const map = {
        'paddle-ppocrv5': {
            short: '\u901a\u7528\u9996\u9009 / \u6b63\u6587\u6279\u91cf',
            best: '\u6e05\u6670\u626b\u63cf\u4e66\u548c\u666e\u901a\u5730\u65b9\u5fd7'
        },
        'kraken-htr': {
            short: '\u7ad6\u6392\u53e4\u7c4d / \u5b57\u5f62\u5fae\u8c03',
            best: '\u65e7\u523b\u672c\u3001\u7ad6\u6392\u9875\u548c\u540c\u4e00\u5b57\u5f62\u957f\u671f\u8bad\u7ec3'
        },
        'cnocr-doc': {
            short: '\u6821\u5bf9\u91c7\u6837 / \u8f7b\u91cf\u4e2d\u6587',
            best: '\u5355\u5b57\u5355\u884c\u622a\u56fe\u6570\u636e\u96c6\u548c\u5c0f\u6837\u672c\u9a8c\u8bc1'
        },
        'tesseract5': {
            short: '\u79bb\u7ebf\u515c\u5e95 / \u4f4e\u8d44\u6e90',
            best: '\u65e0\u7f51\u7edc\u3001\u4f4e\u914d\u7535\u8111\u548c\u89c4\u6574\u6a2a\u6392\u8d44\u6599'
        }
    };
    return map[item.id] || {
        short: item.name || 'OCR \u6a21\u578b',
        best: item.description || '\u901a\u7528\u8bc6\u522b'
    };
}
function trainableBaseModelInfo(item = {}) {
    if (item.engine === 'trained' || String(item.id || '').startsWith('trained_')) {
        return {
            trainable: true,
            label: item.name || '\u672c\u5730\u8bad\u7ec3\u6a21\u578b',
            detail: '\u7ee7\u7eed\u5fae\u8c03\u672c\u5730\u4fdd\u5b58\u7684\u8bad\u7ec3\u6a21\u578b\uff0c\u9002\u540c\u4e00\u5b57\u5f62\u6216\u540c\u4e00\u8d44\u6599\u7c7b\u578b'
        };
    }
    const map = {
        'paddle-ppocrv5': {
            trainable: true,
            label: 'PaddleOCR PP-OCRv5',
            detail: '\u901a\u7528\u4e2d\u6587\u6b63\u6587\u548c\u5f71\u5370\u8d44\u6599\u7684\u9ed8\u8ba4\u8bad\u7ec3\u57fa\u5e95'
        },
        'kraken-htr': {
            trainable: true,
            label: 'Kraken 7',
            detail: '\u7ad6\u6392\u53e4\u7c4d\u548c\u7279\u6b8a\u5b57\u5f62\u8bad\u7ec3\u57fa\u5e95'
        },
        'cnocr-doc': {
            trainable: true,
            label: 'CnOCR',
            detail: '\u8f7b\u91cf\u4e2d\u6587\u622a\u56fe\u6837\u672c\u548c\u5feb\u901f\u5fae\u8c03\u9a8c\u8bc1\u57fa\u5e95'
        },
        'tesseract5': {
            trainable: true,
            label: 'Tesseract 5',
            detail: '\u4f20\u7edf traineddata \u548c\u4f4e\u8d44\u6e90\u79bb\u7ebf\u515c\u5e95\u57fa\u5e95'
        }
    };
    return map[item.id] || {
        trainable: Boolean(item.trainable),
        label: item.name || item.id || 'OCR \u6a21\u578b',
        detail: '\u6682\u672a\u63a5\u5165\u8bad\u7ec3'
    };
}
function renderTrainingBaseModels() {
    if (!els.trainingBaseModelSelect)
        return;
    const previous = els.trainingBaseModelSelect.value || 'paddle-ppocrv5';
    const packages = (state.training.baseModels?.length ? state.training.baseModels : state.ocrProfilePackages)
        .filter((item) => item.engine !== 'trained');
    const trainable = (packages || [])
        .map((item) => ({ item, info: trainableBaseModelInfo(item) }))
        .filter(({ info }) => info.trainable)
        .sort((a, b) => {
        const rank = { 'paddle-ppocrv5': 0, 'kraken-htr': 1, 'cnocr-doc': 2, tesseract5: 3 };
        return (rank[a.item.id] ?? 50) - (rank[b.item.id] ?? 50);
    });
    const localModels = (state.training.models || []).map((model) => ({
        item: {
            id: `trained_${model.id}`,
            name: `${model.name || model.id}（本地）`,
            installed: true,
            canActivate: true,
            engine: 'trained',
            trainedModelId: model.id
        },
        info: trainableBaseModelInfo({ id: `trained_${model.id}`, name: `${model.name || model.id}（本地）`, engine: 'trained' })
    }));
    const fallback = trainable.length || localModels.length
        ? [...trainable, ...localModels]
        : [{ item: { id: 'paddle-ppocrv5', installed: false }, info: trainableBaseModelInfo({ id: 'paddle-ppocrv5' }) }];
    els.trainingBaseModelSelect.replaceChildren();
    for (const { item, info } of fallback) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = `${info.label}${item.installed && item.canActivate ? '' : '（需下载）'}`;
        els.trainingBaseModelSelect.append(option);
    }
    els.trainingBaseModelSelect.value = [...els.trainingBaseModelSelect.options].some((option) => option.value === previous)
        ? previous
        : fallback[0].item.id;
    updateTrainingBaseModelHint();
}
function updateTrainingBaseModelHint() {
    if (!els.trainingBaseModelHint || !els.trainingBaseModelSelect)
        return;
    const localModel = (state.training.models || [])
        .map((model) => ({ ...model, id: `trained_${model.id}`, engine: 'trained' }))
        .find((item) => item.id === els.trainingBaseModelSelect.value);
    const selected = localModel || (state.training.baseModels || state.ocrProfilePackages || [])
        .find((item) => item.id === els.trainingBaseModelSelect.value)
        || { id: els.trainingBaseModelSelect.value };
    const info = trainableBaseModelInfo(selected);
    const installed = selected.installed && selected.canActivate ? '已安装并可用' : '训练前仍需确认对应基底 OCR 能力已下载并通过自检';
    els.trainingBaseModelHint.textContent = `${info.detail} ${installed}`;
}
function modeProfileMap(item = {}) {
    const profiles = Array.isArray(item.profiles) ? item.profiles : [];
    return {
        efficiency: profiles.find((profile) => profile.mode === 'efficiency') || null,
        balanced: profiles.find((profile) => profile.mode === 'balanced') || null,
        precision: profiles.find((profile) => profile.mode === 'precision') || null
    };
}
function appendModeChips(container, item, activeMode = state.ocrRunMode) {
    const profileMap = modeProfileMap(item);
    for (const mode of ['efficiency', 'balanced', 'precision']) {
        const chip = document.createElement('span');
        chip.className = `mode-chip${mode === activeMode ? ' active' : ''}${profileMap[mode] ? '' : ' disabled'}`;
        chip.textContent = ocrModeLabel(mode);
        chip.title = profileMap[mode]?.name || '该模型没有单独参数，会回退到平衡参数';
        container.append(chip);
    }
}
function installedModelOptions(packages = []) {
    return packages.map((item) => {
        const profile = profileForOcrMode(item);
        const strength = modelStrength(item);
        return {
            packageId: item.id,
            packageName: item.name,
            installed: Boolean(item.installed && item.canActivate),
            hasDownload: Boolean(item.hasDownload),
            packageDir: item.packageDir || '',
            description: strength.short || item.description || profile.description || '',
            bestFor: strength.best || '',
            profile,
            profiles: item.profiles || [],
            raw: item
        };
    });
}
function chooseDefaultOcrProfile(options = []) {
    const installed = options.filter((item) => item.installed);
    return installed.find((item) => item.packageId === 'paddle-ppocrv5')
        || installed.find((item) => item.packageId === 'kraken-htr')
        || installed.find((item) => item.packageId === 'cnocr-doc')
        || installed.find((item) => item.packageId === 'tesseract5')
        || installed[0]
        || options[0]
        || null;
}
function setOcrRunMode(mode) {
    const next = ['efficiency', 'balanced', 'precision'].includes(mode) ? mode : 'balanced';
    state.ocrRunMode = next;
    localStorage.setItem('scrutario.ocrRunMode', next);
    if (state.activePage === 'settings') {
        markSettingsDirty('ocr');
    }
    renderOcrProfileOptions();
    renderOcrPackages().catch(() => { });
}
function setOcrProfileSelection(packageId) {
    state.ocrProfileSelection = { packageId };
    renderOcrProfileOptions();
}
function updateOcrModeButtons() {
    for (const button of els.ocrModeButtons || []) {
        button.classList.toggle('active', button.dataset.ocrMode === state.ocrRunMode);
    }
}
function renderOcrProfileOptions() {
    const options = installedModelOptions(state.ocrProfilePackages);
    els.ocrProfileList.replaceChildren();
    const installedCount = options.filter((item) => item.installed).length;
    const packageCount = state.ocrProfilePackages.length;
    updateOcrModeButtons();
    els.ocrProfileNotice.textContent = installedCount
        ? `当前 ${packageCount} 个 OCR 模型可选，已安装 ${installedCount} 个，运行模式：${ocrModeLabel(state.ocrRunMode)}`
        : `当前 ${packageCount} 个 OCR 模型可选，未安装可用模型，可直接下载或导入离线包`;
    if (!options.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '暂无识别能力配置';
        els.ocrProfileList.append(empty);
        els.startOcrProfileButton.disabled = true;
        return;
    }
    const selectedPackageId = state.ocrProfileSelection?.packageId || '';
    let canStart = false;
    for (const option of options) {
        const profile = option.profile || {};
        const row = document.createElement('div');
        const selected = selectedPackageId === option.packageId;
        row.className = `ocr-profile-option model-row${selected ? ' active' : ''}${option.installed ? '' : ' disabled'}`;
        row.tabIndex = option.installed ? 0 : -1;
        row.setAttribute('role', option.installed ? 'button' : 'group');
        row.innerHTML = `
      <div class="model-row-name">
        <strong></strong>
        <span class="profile-description"></span>
      </div>
      <div class="model-row-strength"></div>
      <div class="profile-status-cell">
        <span class="profile-install-state"></span>
        <div class="profile-row-actions"></div>
      </div>
    `;
        row.querySelector('strong').textContent = option.packageName || 'OCR 模型';
        row.querySelector('.profile-description').textContent = option.description || '';
        row.querySelector('.model-row-strength').textContent = `适合：${option.bestFor || profile.recommendedFor || '通用资料'}`;
        const installState = row.querySelector('.profile-install-state');
        installState.className = `profile-install-state ${option.installed ? 'ready' : 'missing'}`;
        installState.textContent = option.installed ? '已下载' : option.raw?.engine === 'trained' ? '需基底' : '未下载';
        const actions = row.querySelector('.profile-row-actions');
        if (option.installed) {
            const select = () => setOcrProfileSelection(option.packageId);
            row.addEventListener('click', select);
            row.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select();
                }
            });
            if (selected)
                canStart = true;
        }
        else if (option.raw?.engine === 'trained') {
            const hint = document.createElement('button');
            hint.type = 'button';
            hint.className = 'compact-action';
            hint.disabled = true;
            hint.textContent = '先安装基底模型';
            actions.append(hint);
        }
        else {
            const download = document.createElement('button');
            download.type = 'button';
            download.className = 'primary-button compact-action';
            download.textContent = option.hasDownload ? '下载' : '不可下载';
            download.disabled = !option.hasDownload;
            download.addEventListener('click', (event) => {
                event.stopPropagation();
                installOcrPackage(option.packageId);
            });
            actions.append(download);
            const importOffline = document.createElement('button');
            importOffline.type = 'button';
            importOffline.className = 'compact-action';
            importOffline.textContent = '导入包';
            importOffline.addEventListener('click', (event) => {
                event.stopPropagation();
                importOfflineOcrPackage();
            });
            actions.append(importOffline);
        }
        els.ocrProfileList.append(row);
    }
    els.startOcrProfileButton.disabled = !canStart;
    renderLocalOcrModels();
}
function renderLocalOcrModels() {
    if (!els.localOcrModelList)
        return;
    const models = state.training.models || [];
    const loaded = new Map((state.ocrProfilePackages || [])
        .filter((item) => item.engine === 'trained' && item.trainedModelId)
        .map((item) => [item.trainedModelId, item]));
    els.localOcrModelList.replaceChildren();
    if (!models.length) {
        const empty = document.createElement('div');
        empty.className = 'training-empty-state';
        empty.textContent = '本地还没有已训练或导入的模型';
        els.localOcrModelList.append(empty);
        return;
    }
    for (const model of models) {
        const packageId = `trained_${model.id}`;
        const loadedPackage = loaded.get(model.id);
        const row = document.createElement('div');
        row.className = 'local-model-row';
        row.innerHTML = `
      <div>
        <strong></strong>
        <span></span>
      </div>
      <div class="trained-model-actions"></div>
    `;
        row.querySelector('strong').textContent = model.name || model.id;
        row.querySelector('span').textContent = loadedPackage
            ? (loadedPackage.installed ? '已加载到 OCR，可直接选择使用' : '已加载，但需要先安装对应基底 OCR 模型')
            : '存储在本机训练模型库，点击后加入 OCR 模型列表';
        const actions = row.querySelector('.trained-model-actions');
        if (loadedPackage?.installed) {
            const select = document.createElement('button');
            select.type = 'button';
            select.textContent = '使用';
            select.addEventListener('click', () => setOcrProfileSelection(packageId));
            actions.append(select);
        }
        else if (loadedPackage) {
            const disabled = document.createElement('button');
            disabled.type = 'button';
            disabled.disabled = true;
            disabled.textContent = '需安装基底';
            actions.append(disabled);
        }
        else {
            const load = document.createElement('button');
            load.type = 'button';
            load.className = 'primary-button';
            load.textContent = '加载';
            load.addEventListener('click', () => enableLocalModelForOcr(model.id));
            actions.append(load);
        }
        els.localOcrModelList.append(row);
    }
}
async function enableLocalModelForOcr(modelId) {
    try {
        const model = await window.scrutario.training.models.enableForOcr(modelId);
        state.training.models = await window.scrutario.training.models.list();
        state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
        state.ocrProfileSelection = { packageId: `trained_${model.id || modelId}` };
        renderOcrProfileOptions();
        renderTrainedModels();
        renderTrainingBaseModels();
        renderLocalOcrModels();
        showToast('本地模型已加载到 OCR 选择列表');
    }
    catch (error) {
        showError(error, '加载本地模型失败');
    }
}
function ocrModeLabel(mode) {
    if (mode === 'efficiency')
        return '效率';
    if (mode === 'precision')
        return '精确';
    return '平衡';
}
function effectiveProfileRank(profile, index) {
    const specificity = {
        current: 60,
        range: 50,
        periodic: 40,
        odd: 30,
        even: 30,
        all: 10
    }[profile?.scope || 'all'] || 0;
    const priority = Number(profile?.priority || 0);
    return priority * 100000 + specificity * 1000 + index;
}
function matchingPagesForProfile(profile, totalPages) {
    const pages = [];
    const candidate = { ...profile, applied: true };
    for (let page = 1; page <= totalPages; page += 1) {
        if (frontendProfileMatchesPage(candidate, page, totalPages))
            pages.push(page);
    }
    return pages;
}
function activeRuleConflictPages(profile, activeIndex) {
    const rules = ensureScanRuleProfiles(state.scanRulesEditing || defaultScanRules());
    const totalPages = state.currentDocument?.page_count || 1;
    const targetPages = matchingPagesForProfile(profile, totalPages);
    const conflict = [];
    for (const page of targetPages) {
        const owner = ruleProfileForPage(rules, page, totalPages, { excludeIndex: activeIndex });
        if (owner && owner.id !== rules.defaultProfile?.id)
            conflict.push(page);
    }
    return conflict;
}
async function applyActiveRuleProfile() {
    if (!state.scanRulesEditing || state.scanProfileIndex < 0) {
        showToast('系统默认规则无需应用');
        return;
    }
    syncActiveScanProfileFromFields();
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    const profile = getActiveScanProfile();
    const conflicts = activeRuleConflictPages(profile, state.scanProfileIndex);
    if (conflicts.length) {
        const sample = conflicts.slice(0, 20).join('、');
        const suffix = conflicts.length > 20 ? ` 等 ${conflicts.length} 页` : '';
        const ok = await confirmAppDialog(`这些页面已经有其他规则生效：${sample}${suffix}\n\n选择“确定”会让当前规则覆盖这些页面；选择“取消”则不应用当前规则`);
        if (!ok)
            return;
    }
    rememberScanRuleState();
    profile.applied = true;
    profile.priority = Date.now();
    const [item] = rules.profiles.splice(state.scanProfileIndex, 1);
    rules.profiles.push(item);
    state.scanProfileIndex = rules.profiles.length - 1;
    syncScanProfileFields();
    renderScanRules();
    showToast('规则已应用到页面总览和 OCR 流程');
}
function unapplyActiveRuleProfile() {
    if (!state.scanRulesEditing || state.scanProfileIndex < 0)
        return;
    rememberScanRuleState();
    const profile = getActiveScanProfile();
    profile.applied = false;
    syncScanProfileFields();
    renderScanRules();
    showToast('当前规则已取消应用，不会参与 OCR');
}
async function openOcrProfileDialog(context = {}) {
    if (els.scanRulesDialog?.open) {
        els.scanRulesDialog.close();
    }
    state.ocrProfileContext = {
        documentIds: Array.isArray(context.documentIds) && context.documentIds.length
            ? context.documentIds.map(Number).filter(Boolean)
            : state.currentDocument ? [state.currentDocument.id] : [],
        extraOptions: context.extraOptions || {}
    };
    const [packages, models] = await Promise.all([
        withUiTimeout(window.scrutario.ocr.packages.list(), 8000, state.ocrProfilePackages || []),
        withUiTimeout(window.scrutario.training.models.list().catch(() => state.training.models || []), 8000, state.training.models || [])
    ]);
    state.ocrProfilePackages = packages || [];
    state.training.models = models || [];
    const options = installedModelOptions(state.ocrProfilePackages);
    const defaultOption = chooseDefaultOcrProfile(options);
    state.ocrProfileSelection = defaultOption
        ? { packageId: defaultOption.packageId }
        : null;
    els.cancelOcrProfileButton.textContent = state.pendingImportDocumentIds.length ? '返回上一步' : '关闭';
    renderOcrProfileOptions();
    state.wizardStepTransition = false;
    els.ocrProfileDialog.showModal();
}
async function startSelectedOcrProfile(event) {
    event.preventDefault();
    const selection = state.ocrProfileSelection;
    const context = state.ocrProfileContext;
    if (!selection?.packageId || !context?.documentIds?.length) {
        showToast('请先选择要识别的资料和识别方案');
        return;
    }
    els.startOcrProfileButton.disabled = true;
    els.startOcrProfileButton.textContent = '加入队列中';
    const selectedPackage = state.ocrProfilePackages.find((item) => item.id === selection.packageId);
    const selectedProfile = profileForOcrMode(selectedPackage, state.ocrRunMode);
    const extraOptions = {
        ...(context.extraOptions || {}),
        packageId: selection.packageId,
        profileId: selectedProfile?.id || '',
        ocrMode: state.ocrRunMode,
        skipProfileDialog: true
    };
    try {
        state.wizardStepTransition = true;
        els.ocrProfileDialog.close();
        if (context.documentIds.length === 1 && state.currentDocument?.id === context.documentIds[0]) {
            await runOcrForCurrentDocument(extraOptions);
        }
        else {
            for (const documentId of context.documentIds) {
                const payload = {
                    documentId,
                    extractionMode: 'fullPage',
                    parser: 'multi_para',
                    angle: true,
                    ...extraOptions
                };
                delete payload.skipProfileDialog;
                await window.scrutario.documents.runOcr(payload);
            }
            await loadDocuments();
            if (context.documentIds[0]) {
                await selectDocument(context.documentIds[0], 1, 'reader');
            }
            showToast(`已加入 ${context.documentIds.length} 个后台 OCR 任务`);
        }
        state.pendingImportDocumentIds = [];
        finishImportFlow({
            id: 'started',
            documentIds: context.documentIds,
            selectedDocumentId: context.documentIds[0] || 0
        });
    }
    catch (error) {
        showError(error, 'OCR 启动失败');
    }
    finally {
        state.wizardStepTransition = false;
        els.startOcrProfileButton.disabled = false;
        els.startOcrProfileButton.textContent = '开始 OCR';
    }
}
async function renderOcrPackagesLegacy() {
    const packages = await window.scrutario.ocr.packages.list();
    els.ocrPagePackageList.replaceChildren();
    for (const item of packages) {
        const row = document.createElement('div');
        row.className = `ocr-package-card${item.active ? ' active' : ''}`;
        row.innerHTML = `
      <div class="ocr-package-card-main">
        <div class="package-status"></div>
        <h3></h3>
        <p class="package-description"></p>
        <div class="package-profiles"></div>
        <dl class="package-facts">
          <div><dt>状态</dt><dd></dd></div>
          <div><dt>存储</dt><dd></dd></div>
        </dl>
      </div>
      <div class="ocr-package-actions"></div>
    `;
        row.querySelector('.package-status').textContent = item.active
            ? '当前使用'
            : item.installed && item.canActivate
                ? '可使用'
                : item.installed
                    ? '需自检'
                    : '未下载';
        row.querySelector('h3').textContent = item.name;
        row.querySelector('.package-description').textContent = item.description;
        const profileContainer = row.querySelector('.package-profiles');
        if (item.runtimeLabel) {
            const runtime = document.createElement('div');
            runtime.className = 'package-profile-badge';
            runtime.innerHTML = '<strong></strong><span></span>';
            runtime.querySelector('strong').textContent = '运行方式';
            runtime.querySelector('span').textContent = item.runtimeLabel;
            profileContainer.append(runtime);
        }
        const profiles = Array.isArray(item.profiles) ? item.profiles : [];
        for (const profile of profiles) {
            const badge = document.createElement('div');
            badge.className = 'package-profile-badge';
            badge.innerHTML = '<strong></strong><span></span>';
            badge.querySelector('strong').textContent = profile.name;
            badge.querySelector('span').textContent = [
                profile.qualityLabel ? `精度 ${profile.qualityLabel}` : '',
                profile.speedLabel ? `速度 ${profile.speedLabel}` : '',
                profile.recommendedFor || ''
            ].filter(Boolean).join(' · ');
            profileContainer.append(badge);
        }
        const selfTestText = item.selfTest?.ok
            ? `自检通过，${item.selfTest.blocks || 0} 行`
            : item.selfTest?.error
                ? `自检失败：${item.selfTest.error}`
                : '未自检';
        row.querySelector('.package-facts dd').textContent = item.active
            ? '当前默认'
            : item.installed && item.canActivate
                ? selfTestText
                : item.installed
                    ? selfTestText
                    : item.hasDownload ? '可下载安装到本地目录' : '暂不可下载';
        row.querySelectorAll('.package-facts dd')[1].textContent = item.packageDir || '尚未占用本地空间';
        const actions = row.querySelector('.ocr-package-actions');
        if (item.installed && item.canActivate && !item.active) {
            const activate = document.createElement('button');
            activate.type = 'button';
            activate.textContent = '启用';
            activate.addEventListener('click', () => activateOcrPackage(item.id));
            actions.append(activate);
        }
        if (item.installed && !item.canActivate) {
            const selfTest = document.createElement('button');
            selfTest.type = 'button';
            selfTest.className = 'primary-button';
            selfTest.textContent = '运行自检';
            selfTest.addEventListener('click', () => selfTestOcrPackage(item.id));
            actions.append(selfTest);
        }
        if (!item.installed) {
            const install = document.createElement('button');
            install.type = 'button';
            install.className = 'primary-button';
            install.textContent = item.hasDownload ? '下载安装' : '暂不可下载';
            install.disabled = !item.hasDownload;
            install.addEventListener('click', () => installOcrPackage(item.id));
            actions.append(install);
        }
        else {
            const reinstall = document.createElement('button');
            reinstall.type = 'button';
            reinstall.textContent = '重新下载';
            reinstall.addEventListener('click', () => installOcrPackage(item.id));
            actions.append(reinstall);
            if (item.canActivate) {
                const selfTest = document.createElement('button');
                selfTest.type = 'button';
                selfTest.textContent = '重新自检';
                selfTest.addEventListener('click', () => selfTestOcrPackage(item.id));
                actions.append(selfTest);
            }
            const exportOffline = document.createElement('button');
            exportOffline.type = 'button';
            exportOffline.textContent = '导出离线包';
            exportOffline.addEventListener('click', () => exportOfflineOcrPackage(item.id));
            actions.append(exportOffline);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'danger-button';
            remove.textContent = '删除';
            remove.addEventListener('click', () => removeOcrPackage(item.id));
            actions.append(remove);
        }
        if (item.packageDir) {
            const open = document.createElement('button');
            open.type = 'button';
            open.textContent = '打开位置';
            open.addEventListener('click', () => openPath(item.packageDir));
            actions.append(open);
        }
        els.ocrPagePackageList.append(row);
    }
    await refreshStoragePaths();
}
async function renderOcrPackages() {
    const packages = await window.scrutario.ocr.packages.list();
    els.ocrPagePackageList.replaceChildren();
    for (const item of packages) {
        const strength = modelStrength(item);
        const selfTestText = item.selfTest?.ok
            ? `自检通过 · ${item.selfTest.blocks || 0} 行`
            : item.selfTest?.error
                ? `自检失败 · ${item.selfTest.error}`
                : '未自检';
        const row = document.createElement('div');
        row.className = `ocr-package-row model-row${item.active ? ' active' : ''}`;
        row.innerHTML = `
      <div class="model-row-name">
        <strong></strong>
        <span class="package-description"></span>
      </div>
      <div class="model-row-strength"></div>
      <div class="ocr-package-state">
        <div class="package-status"></div>
        <div class="ocr-package-actions"></div>
      </div>
    `;
        row.querySelector('strong').textContent = item.name;
        row.querySelector('.package-description').textContent = strength.short;
        row.querySelector('.model-row-strength').textContent = `适合：${strength.best}`;
        row.querySelector('.package-status').textContent = item.active
            ? '当前使用'
            : item.installed && item.canActivate
                ? '可使用'
                : item.installed
                    ? '需自检'
                    : '未下载';
        row.querySelector('.package-status').title = item.packageDir
            ? `${selfTestText}\n${item.packageDir}`
            : (item.hasDownload ? '可下载到本地能力目录' : '暂无下载地址');
        const actions = row.querySelector('.ocr-package-actions');
        if (item.installed && item.canActivate && !item.active) {
            const activate = document.createElement('button');
            activate.type = 'button';
            activate.textContent = '启用';
            activate.addEventListener('click', () => activateOcrPackage(item.id));
            actions.append(activate);
        }
        if (item.installed && !item.canActivate) {
            const selfTest = document.createElement('button');
            selfTest.type = 'button';
            selfTest.className = 'primary-button';
            selfTest.textContent = '自检';
            selfTest.addEventListener('click', () => selfTestOcrPackage(item.id));
            actions.append(selfTest);
        }
        if (!item.installed) {
            const install = document.createElement('button');
            install.type = 'button';
            install.className = 'primary-button';
            install.textContent = item.hasDownload ? '下载' : '不可下载';
            install.disabled = !item.hasDownload;
            install.addEventListener('click', () => installOcrPackage(item.id));
            actions.append(install);
        }
        else {
            const reinstall = document.createElement('button');
            reinstall.type = 'button';
            reinstall.textContent = '重装';
            reinstall.addEventListener('click', () => installOcrPackage(item.id));
            actions.append(reinstall);
            if (item.canActivate) {
                const selfTest = document.createElement('button');
                selfTest.type = 'button';
                selfTest.textContent = '自检';
                selfTest.addEventListener('click', () => selfTestOcrPackage(item.id));
                actions.append(selfTest);
            }
            const exportOffline = document.createElement('button');
            exportOffline.type = 'button';
            exportOffline.textContent = '导出离线包';
            exportOffline.addEventListener('click', () => exportOfflineOcrPackage(item.id));
            actions.append(exportOffline);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'danger-button';
            remove.textContent = '删除';
            remove.addEventListener('click', () => removeOcrPackage(item.id));
            actions.append(remove);
        }
        if (item.packageDir) {
            const open = document.createElement('button');
            open.type = 'button';
            open.textContent = '位置';
            open.addEventListener('click', () => openPath(item.packageDir));
            actions.append(open);
        }
        els.ocrPagePackageList.append(row);
    }
    await refreshStoragePaths();
}
async function installOcrPackage(packageId) {
    try {
        els.ocrPackageProgress.textContent = '正在下载、安装并自检识别能力';
        setOperationProgress({ title: '识别能力安装', message: '正在下载、安装并自检识别能力', percent: 0 });
        setOperationProgress({ title: '识别能力安装', message: '正在检查离线包并准备安装', percent: 0, cancelable: true, pausable: true, mode: 'ocr-package' });
        await window.scrutario.ocr.packages.install(packageId);
        await renderOcrPackages();
        if (els.ocrProfileDialog?.open) {
            state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
            const options = installedModelOptions(state.ocrProfilePackages);
            const justInstalled = options.find((item) => item.packageId === packageId && item.installed);
            const defaultOption = justInstalled || chooseDefaultOcrProfile(options);
            state.ocrProfileSelection = defaultOption
                ? { packageId: defaultOption.packageId }
                : null;
            renderOcrProfileOptions();
        }
        setOperationProgress({ title: '识别能力安装', message: '识别能力已准备', percent: 100, done: true });
        showToast('识别能力已下载并通过自检');
    }
    catch (error) {
        await renderOcrPackages().catch(() => { });
        if (isPackageStoppedError(error)) {
            setOperationProgress({ title: '识别能力处理', message: friendlyError(error, '能力包任务已停止'), percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '识别能力安装失败', message: friendlyError(error, '识别能力下载安装失败'), percent: 100, done: true });
        showError(error, '识别能力下载安装失败');
    }
}
async function cleanupPendingImport(reason = '已取消导入') {
    const ids = [...new Set(state.pendingImportDocumentIds.map(Number).filter(Boolean))];
    state.pendingImportDocumentIds = [];
    if (!ids.length)
        return;
    try {
        await window.scrutario.documents.deleteMany(ids);
        if (state.currentDocument && ids.includes(state.currentDocument.id)) {
            state.currentDocument = null;
            state.currentPageData = null;
            state.currentPage = 1;
            await resetPdfDocument();
        }
        await loadDocuments();
        updateActionStates();
        showToast(reason);
    }
    catch (error) {
        showError(error, '撤销本次导入失败');
    }
}
async function activateOcrPackage(packageId) {
    try {
        await window.scrutario.ocr.packages.activate(packageId);
        await renderOcrPackages();
        showToast('识别能力已启用');
    }
    catch (error) {
        showError(error, '识别能力启用失败');
    }
}
async function selfTestOcrPackage(packageId) {
    try {
        els.ocrPackageProgress.textContent = '正在运行识别能力自检';
        setOperationProgress({ title: '识别能力自检', message: '正在运行识别能力自检', percent: null });
        await window.scrutario.ocr.packages.selfTest(packageId);
        await renderOcrPackages();
        if (els.ocrProfileDialog?.open) {
            state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
            const defaultOption = chooseDefaultOcrProfile(installedModelOptions(state.ocrProfilePackages));
            state.ocrProfileSelection = defaultOption
                ? { packageId: defaultOption.packageId }
                : null;
            renderOcrProfileOptions();
        }
        setOperationProgress({ title: '识别能力自检', message: '识别能力自检通过', percent: 100, done: true });
        showToast('识别能力自检通过，可以用于 OCR');
    }
    catch (error) {
        await renderOcrPackages().catch(() => { });
        setOperationProgress({ title: '识别能力自检失败', message: friendlyError(error, '识别能力自检失败'), percent: 100, done: true });
        showError(error, '识别能力自检失败');
    }
}
async function importOfflineOcrPackage() {
    try {
        els.ocrPackageProgress.textContent = '正在导入离线 OCR 能力包';
        setOperationProgress({ title: '导入 OCR 离线包', message: '正在导入离线 OCR 能力包', percent: 0 });
        setOperationProgress({ title: '导入 OCR 离线包', message: '正在导入离线 OCR 能力包', percent: 0, cancelable: true, pausable: true, mode: 'ocr-package' });
        const result = await window.scrutario.ocr.packages.importOffline();
        await renderOcrPackages();
        if (!result) {
            els.ocrPackageProgress.textContent = '已取消导入离线能力包';
            setOperationProgress({ title: '导入 OCR 离线包', message: '已取消导入离线能力包', percent: 100, done: true });
            return;
        }
        if (els.ocrProfileDialog?.open) {
            state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
            const options = installedModelOptions(state.ocrProfilePackages);
            const defaultOption = chooseDefaultOcrProfile(options);
            state.ocrProfileSelection = defaultOption
                ? { packageId: defaultOption.packageId }
                : state.ocrProfileSelection;
            renderOcrProfileOptions();
        }
        setOperationProgress({ title: '导入 OCR 离线包', message: '离线 OCR 能力包已导入', percent: 100, done: true });
        showToast('离线 OCR 能力包已导入并完成自检');
    }
    catch (error) {
        await renderOcrPackages().catch(() => { });
        setOperationProgress({ title: '导入 OCR 离线包失败', message: friendlyError(error, '离线 OCR 能力包导入失败'), percent: 100, done: true });
        showError(error, '离线 OCR 能力包导入失败');
    }
}
async function exportOfflineOcrPackage(packageId) {
    try {
        els.ocrPackageProgress.textContent = '正在导出离线 OCR 能力包';
        setOperationProgress({ title: '导出 OCR 离线包', message: '正在导出离线 OCR 能力包', percent: 0 });
        const result = await window.scrutario.ocr.packages.exportOffline(packageId);
        await renderOcrPackages();
        if (!result) {
            els.ocrPackageProgress.textContent = '已取消导出离线能力包';
            setOperationProgress({ title: '导出 OCR 离线包', message: '已取消导出离线能力包', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导出 OCR 离线包', message: '离线 OCR 能力包已导出', percent: 100, done: true });
        showToast('离线 OCR 能力包已导出');
    }
    catch (error) {
        setOperationProgress({ title: '导出 OCR 离线包失败', message: friendlyError(error, '离线 OCR 能力包导出失败'), percent: 100, done: true });
        showError(error, '离线 OCR 能力包导出失败');
    }
}
async function removeOcrPackage(packageId) {
    const confirmed = await confirmAppDialog('确定删除这个识别能力吗？\n\n只会删除本软件能力包目录中的文件，不会删除资料库');
    if (!confirmed)
        return;
    try {
        await window.scrutario.ocr.packages.remove(packageId);
        await renderOcrPackages();
        if (els.ocrProfileDialog?.open) {
            state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
            renderOcrProfileOptions();
        }
        showToast('识别能力已删除');
    }
    catch (error) {
        showError(error, '识别能力删除失败');
    }
}
async function clearOcrDownloadCache() {
    try {
        await window.scrutario.ocr.packages.clearCache();
        showToast('下载缓存已清理');
    }
    catch (error) {
        showError(error, '下载缓存清理失败');
    }
}
function setDocumentConverterProgress(message, payload = {}) {
    const targets = [els.documentConverterProgress, els.documentConverterDialogProgress].filter(Boolean);
    const explicitPercent = progressPercentFromPayload(payload);
    const downloaded = Number(payload?.downloaded || 0);
    const total = Number(payload?.total || 0);
    for (const target of targets) {
        if (explicitPercent !== null) {
            const percent = Math.max(0, Math.min(100, Math.round(explicitPercent)));
            target.style.setProperty('--progress-percent', `${percent}%`);
            target.classList.toggle('is-active', percent < 100);
        }
        else if (total > 0) {
            const percent = Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
            target.style.setProperty('--progress-percent', `${percent}%`);
            target.classList.add('is-active');
        }
        else {
            const done = /done|complete/i.test(String(payload?.stage || ''));
            target.style.setProperty('--progress-percent', done ? '100%' : '0%');
            target.classList.toggle('is-active', Boolean(payload?.stage && !done));
        }
        if (message)
            target.textContent = message;
    }
}
function converterReady(packages = state.documentConverterPackages) {
    return (packages || []).some((item) => item.available || item.installed);
}
function renderDocumentConverterPackageList(container, context = 'settings') {
    if (!container)
        return;
    container.replaceChildren();
    const packages = state.documentConverterPackages || [];
    if (!packages.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '暂无文档转换能力配置';
        container.append(empty);
        return;
    }
    for (const item of packages) {
        const ready = Boolean(item.available || item.installed);
        const managedReady = Boolean(item.installed);
        const statusLabel = managedReady ? '已安装' : (ready ? '临时可用' : '未安装');
        const row = document.createElement('div');
        row.className = `ocr-package-row model-row${ready ? ' active' : ''}`;
        row.innerHTML = `
      <div class="model-row-name">
        <strong></strong>
        <span class="package-description"></span>
      </div>
      <div class="model-row-strength"></div>
      <div class="ocr-package-state">
        <span class="profile-install-state"></span>
        <div class="ocr-package-actions"></div>
      </div>
    `;
        row.querySelector('strong').textContent = item.name || '文档转换能力';
        row.querySelector('.package-description').textContent = item.builtin
            ? '内置转换 / 快速生成可预览 PDF'
            : 'Word / EPUB / RTF / HTML / Markdown / TXT 转 PDF';
        row.querySelector('.model-row-strength').textContent = item.builtin
            ? '适合常见文档快速导入；复杂版式可另行安装完整转换引擎'
            : (item.description || '把特殊格式先转换为 PDF，再进入普通 OCR 流程');
        const status = row.querySelector('.profile-install-state');
        status.className = `profile-install-state ${ready ? 'ready' : 'missing'}`;
        status.textContent = statusLabel;
        status.title = item.packageDir || item.effectiveSofficePath || '';
        const actions = row.querySelector('.ocr-package-actions');
        if (!ready) {
            const install = document.createElement('button');
            install.type = 'button';
            install.className = 'primary-button';
            install.textContent = '下载';
            install.addEventListener('click', () => installDocumentConverter());
            actions.append(install);
            const importOffline = document.createElement('button');
            importOffline.type = 'button';
            importOffline.textContent = '导入包';
            importOffline.addEventListener('click', () => importOfflineDocumentConverter());
            actions.append(importOffline);
        }
        else {
            if (context === 'settings') {
                const reinstall = document.createElement('button');
                reinstall.type = 'button';
                reinstall.textContent = item.installed ? '重装' : '安装到软件目录';
                reinstall.addEventListener('click', () => installDocumentConverter());
                actions.append(reinstall);
                if (item.installed) {
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.className = 'danger-button';
                    remove.textContent = '删除';
                    remove.addEventListener('click', () => removeDocumentConverter());
                    actions.append(remove);
                }
            }
            if (item.installed) {
                const exportOffline = document.createElement('button');
                exportOffline.type = 'button';
                exportOffline.textContent = '导出包';
                exportOffline.addEventListener('click', () => exportOfflineDocumentConverter());
                actions.append(exportOffline);
            }
            const importOffline = document.createElement('button');
            importOffline.type = 'button';
            importOffline.textContent = '导入包';
            importOffline.addEventListener('click', () => importOfflineDocumentConverter());
            actions.append(importOffline);
        }
        if (context === 'settings' && (item.packageDir || state.appPaths?.documentConverters)) {
            const open = document.createElement('button');
            open.type = 'button';
            open.textContent = '位置';
            open.addEventListener('click', () => openPath(item.packageDir || state.appPaths?.documentConverters));
            actions.append(open);
        }
        container.append(row);
    }
}
function renderDocumentConverters() {
    renderDocumentConverterPackageList(els.documentConverterPackageList, 'settings');
    renderDocumentConverterPackageList(els.documentConverterDialogList, 'dialog');
    if (els.continueDocumentConverterButton) {
        els.continueDocumentConverterButton.disabled = !converterReady();
    }
}
async function refreshDocumentConverters() {
    state.documentConverterPackages = await window.scrutario.documentConverters.list();
    renderDocumentConverters();
    setDocumentConverterProgress(converterReady() ? '文档转换能力已准备' : '尚未安装文档转换能力');
    await refreshStoragePaths();
    return state.documentConverterPackages;
}
function trainingPackageReady(packages = state.training.packages) {
    return (packages || []).some((item) => item.installed && item.verified && item.supportsTraining);
}
function setTrainingPackageProgress(message, payload = {}) {
    if (!els.trainingPackageProgress)
        return;
    const percent = progressPercentFromPayload(payload);
    els.trainingPackageProgress.style.setProperty('--progress-percent', percent === null ? '0%' : `${percent}%`);
    els.trainingPackageProgress.classList.toggle('is-active', Boolean(payload?.stage && percent !== 100));
    els.trainingPackageProgress.textContent = message || '等待操作';
}
function renderTrainingPackages() {
    if (!els.trainingPackageList)
        return;
    els.trainingPackageList.replaceChildren();
    const packages = state.training.packages || [];
    if (!packages.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '暂无训练环境配置';
        els.trainingPackageList.append(empty);
        return;
    }
    for (const item of packages) {
        const ready = Boolean(item.installed && item.verified && item.supportsTraining);
        const installed = Boolean(item.installed);
        const row = document.createElement('div');
        row.className = `ocr-package-row model-row${ready ? ' active' : ''}`;
        row.innerHTML = `
      <div class="model-row-name">
        <strong></strong>
        <span class="package-description"></span>
      </div>
      <div class="model-row-strength"></div>
      <div class="ocr-package-state">
        <span class="profile-install-state"></span>
        <div class="ocr-package-actions"></div>
      </div>
    `;
        row.querySelector('strong').textContent = item.name || '训练环境';
        row.querySelector('.package-description').textContent = installed ? '已导入本地训练环境' : '未导入训练能力包';
        row.querySelector('.model-row-strength').textContent = item.description || '用于本地微调 OCR 文字识别模型';
        const status = row.querySelector('.profile-install-state');
        status.className = `profile-install-state ${ready ? 'ready' : 'missing'}`;
        status.textContent = ready ? '已验证' : installed ? '需验证' : '未导入';
        const actions = row.querySelector('.ocr-package-actions');
        if (item.hasDownload && !ready) {
            const installButton = document.createElement('button');
            installButton.type = 'button';
            installButton.className = 'primary-button';
            installButton.textContent = '下载';
            installButton.addEventListener('click', () => installTrainingPackage());
            actions.append(installButton);
        }
        const importButton = document.createElement('button');
        importButton.type = 'button';
        importButton.textContent = installed ? '重新导入' : '导入包';
        importButton.addEventListener('click', () => importOfflineTrainingPackage());
        actions.append(importButton);
        if (installed) {
            const selfTest = document.createElement('button');
            selfTest.type = 'button';
            selfTest.textContent = '本地验证';
            selfTest.addEventListener('click', () => selfTestTrainingPackage());
            actions.append(selfTest);
            const exportButton = document.createElement('button');
            exportButton.type = 'button';
            exportButton.textContent = '导出包';
            exportButton.addEventListener('click', () => exportOfflineTrainingPackage());
            actions.append(exportButton);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'danger-button';
            remove.textContent = '删除';
            remove.addEventListener('click', () => removeTrainingPackage());
            actions.append(remove);
        }
        if (item.packageDir || state.appPaths?.trainingPackages) {
            const open = document.createElement('button');
            open.type = 'button';
            open.textContent = '位置';
            open.addEventListener('click', () => openPath(item.packageDir || state.appPaths?.trainingPackages));
            actions.append(open);
        }
        els.trainingPackageList.append(row);
    }
}
async function installTrainingPackage() {
    try {
        setTrainingPackageProgress('正在下载训练能力包');
        setOperationProgress({ title: '下载训练能力包', message: '优先尝试国内镜像，失败后会尝试备用下载源', percent: 0 });
        const installedFromGitHub = await tryInstallCapabilityFromGitHub('training:scrutario-ocr-training', refreshTrainingPackages);
        if (!installedFromGitHub) {
            const result = await window.scrutario.training.packages.install();
            state.training.packages = result || await window.scrutario.training.packages.list();
            renderTrainingPackages();
            renderTrainingEnvironmentNotice();
        }
        setOperationProgress({ title: '下载训练能力包', message: '训练能力包已安装，请执行本地验证', percent: 100, done: true });
        showToast('训练能力包已安装，请执行本地验证');
    }
    catch (error) {
        await refreshTrainingPackages().catch(() => { });
        setOperationProgress({ title: '下载训练能力包失败', message: friendlyError(error, '训练能力包下载失败'), percent: 100, done: true });
        showError(error, '训练能力包下载失败');
    }
}
async function refreshTrainingPackages() {
    state.training.packages = await window.scrutario.training.packages.list();
    renderTrainingPackages();
    setTrainingPackageProgress(trainingPackageReady() ? '训练环境已准备' : '训练环境未准备，请导入训练能力包并本地验证');
    renderTrainingEnvironmentNotice();
    await refreshStoragePaths();
    return state.training.packages;
}
async function importOfflineTrainingPackage() {
    try {
        setTrainingPackageProgress('请选择离线训练能力包文件');
        const result = await window.scrutario.training.packages.importOffline();
        state.training.packages = result || await window.scrutario.training.packages.list();
        renderTrainingPackages();
        renderTrainingEnvironmentNotice();
        if (!result) {
            setTrainingPackageProgress(trainingPackageReady() ? '训练环境已准备' : '已取消导入训练能力包');
            setOperationProgress({ title: '导入训练能力包', message: '已取消导入', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导入训练能力包', message: '离线训练能力包已导入，请执行本地验证', percent: 100, done: true });
        showToast('训练能力包已导入，请点击本地验证');
    }
    catch (error) {
        await refreshTrainingPackages().catch(() => { });
        setOperationProgress({ title: '导入训练能力包失败', message: friendlyError(error, '训练能力包导入失败'), percent: 100, done: true });
        showError(error, '训练能力包导入失败');
    }
}
async function exportOfflineTrainingPackage() {
    try {
        setTrainingPackageProgress('正在导出离线训练能力包');
        setOperationProgress({ title: '导出训练能力包', message: '正在导出离线训练能力包', percent: 0 });
        const result = await window.scrutario.training.packages.exportOffline();
        if (!result) {
            setOperationProgress({ title: '导出训练能力包', message: '已取消导出', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导出训练能力包', message: '离线训练能力包已导出', percent: 100, done: true });
        showToast('训练能力包已导出');
    }
    catch (error) {
        setOperationProgress({ title: '导出训练能力包失败', message: friendlyError(error, '训练能力包导出失败'), percent: 100, done: true });
        showError(error, '训练能力包导出失败');
    }
}
async function selfTestTrainingPackage() {
    try {
        setTrainingPackageProgress('正在本地验证训练能力');
        setOperationProgress({ title: '训练能力本地验证', message: '正在运行最小训练验证', percent: 0 });
        state.training.packages = await window.scrutario.training.packages.selfTest();
        renderTrainingPackages();
        renderTrainingEnvironmentNotice();
        setOperationProgress({ title: '训练能力本地验证', message: '训练能力验证通过', percent: 100, done: true });
        showToast('训练能力验证通过，可以提交训练');
    }
    catch (error) {
        await refreshTrainingPackages().catch(() => { });
        setOperationProgress({ title: '训练能力验证失败', message: friendlyError(error, '训练能力验证失败'), percent: 100, done: true });
        showError(error, '训练能力验证失败');
    }
}
async function removeTrainingPackage() {
    const confirmed = await confirmAppDialog('确定删除训练能力包吗？\n\n只会删除本软件训练环境目录，不会删除资料库、训练集或训练模型');
    if (!confirmed)
        return;
    try {
        state.training.packages = await window.scrutario.training.packages.remove();
        renderTrainingPackages();
        renderTrainingEnvironmentNotice();
        showToast('训练能力包已删除');
    }
    catch (error) {
        showError(error, '训练能力包删除失败');
    }
}
async function installDocumentConverter() {
    try {
        setDocumentConverterProgress('正在下载或安装文档转换能力');
        setOperationProgress({ title: '文档转换能力安装', message: '正在下载或安装文档转换能力', percent: 0 });
        const installedFromGitHub = await tryInstallCapabilityFromGitHub('converter:document-layout-suite', refreshDocumentConverters);
        if (!installedFromGitHub) {
            const packages = await window.scrutario.documentConverters.install();
            state.documentConverterPackages = packages || await window.scrutario.documentConverters.list();
            renderDocumentConverters();
        }
        setOperationProgress({ title: '文档转换能力安装', message: '文档转换能力已准备', percent: 100, done: true });
        showToast('文档转换能力已准备，可以继续导入特殊格式');
    }
    catch (error) {
        await refreshDocumentConverters().catch(() => { });
        setOperationProgress({ title: '文档转换能力安装失败', message: friendlyError(error, '文档转换能力安装失败'), percent: 100, done: true });
        showError(error, '文档转换能力安装失败');
    }
}
async function importOfflineDocumentConverter() {
    try {
        setDocumentConverterProgress('正在导入离线文档转换能力包');
        setOperationProgress({ title: '导入文档转换离线包', message: '正在导入离线文档转换能力包', percent: 0 });
        const result = await window.scrutario.documentConverters.importOffline();
        state.documentConverterPackages = result || await window.scrutario.documentConverters.list();
        renderDocumentConverters();
        if (!result) {
            setDocumentConverterProgress('已取消导入离线文档转换能力包');
            setOperationProgress({ title: '导入文档转换离线包', message: '已取消导入离线文档转换能力包', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导入文档转换离线包', message: '离线文档转换能力包已导入', percent: 100, done: true });
        showToast('离线文档转换能力包已导入');
    }
    catch (error) {
        await refreshDocumentConverters().catch(() => { });
        setOperationProgress({ title: '导入文档转换离线包失败', message: friendlyError(error, '离线文档转换能力包导入失败'), percent: 100, done: true });
        showError(error, '离线文档转换能力包导入失败');
    }
}
async function exportOfflineDocumentConverter() {
    try {
        setDocumentConverterProgress('正在导出离线文档转换能力包');
        setOperationProgress({ title: '导出文档转换离线包', message: '正在导出离线文档转换能力包', percent: 0 });
        const result = await window.scrutario.documentConverters.exportOffline();
        await refreshDocumentConverters();
        if (!result) {
            setDocumentConverterProgress('已取消导出离线文档转换能力包');
            setOperationProgress({ title: '导出文档转换离线包', message: '已取消导出离线文档转换能力包', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导出文档转换离线包', message: '离线文档转换能力包已导出', percent: 100, done: true });
        showToast('离线文档转换能力包已导出');
    }
    catch (error) {
        setOperationProgress({ title: '导出文档转换离线包失败', message: friendlyError(error, '离线文档转换能力包导出失败'), percent: 100, done: true });
        showError(error, '离线文档转换能力包导出失败');
    }
}
async function removeDocumentConverter() {
    const confirmed = await confirmAppDialog('确定删除文档转换能力吗？\n\n只会删除本软件能力包目录中的转换器文件，不会删除资料库');
    if (!confirmed)
        return;
    try {
        state.documentConverterPackages = await window.scrutario.documentConverters.remove();
        renderDocumentConverters();
        showToast('文档转换能力已删除');
    }
    catch (error) {
        showError(error, '文档转换能力删除失败');
    }
}
async function openDocumentConverterDialog(importFiles = []) {
    setActivePage('reader');
    state.pendingSpecialImportFiles = [...new Set(importFiles)];
    if (els.documentConverterFileSummary) {
        els.documentConverterFileSummary.textContent = state.pendingSpecialImportFiles.length === 1
            ? `待转换：${state.pendingSpecialImportFiles[0]}`
            : `待转换 ${state.pendingSpecialImportFiles.length} 个特殊格式文件`;
    }
    setDocumentConverterProgress('正在读取本地转换能力');
    await refreshDocumentConverters();
    els.documentConverterDialog?.showModal();
}
async function continueDocumentConverterImport() {
    if (!converterReady()) {
        showToast('请先下载或导入文档转换能力包');
        return;
    }
    const files = state.pendingSpecialImportFiles.slice();
    state.pendingSpecialImportFiles = [];
    els.documentConverterDialog?.close();
    await openImportMetadataDialogWithFiles(files);
}
function renderTrainingEnvironmentNotice() {
    const ready = trainingPackageReady();
    if (els.trainingEnvironmentNotice) {
        els.trainingEnvironmentNotice.hidden = ready;
    }
    if (els.submitTrainingButton) {
        const running = Boolean(state.training.runningTask && state.training.runningTask.status === 'running');
        els.submitTrainingButton.disabled = running || !ready;
        els.submitTrainingButton.textContent = running ? '训练进行中' : ready ? '提交并后台训练' : '需先准备训练环境';
    }
}
function selectedTrainingDatasetId() {
    return els.trainingDatasetSelect?.value || state.training.dataset?.id || 'default';
}
async function refreshTrainingConsole() {
    const [datasets, packages, tasks, models, backups, baseModels] = await Promise.all([
        window.scrutario.training.datasets.list(),
        window.scrutario.training.packages.list(),
        window.scrutario.training.tasks.list(),
        window.scrutario.training.models.list(),
        window.scrutario.training.backups.list(),
        window.scrutario.ocr.packages.list()
    ]);
    state.training.datasets = datasets || [];
    state.training.packages = packages || [];
    state.training.tasks = tasks || [];
    state.training.models = models || [];
    state.training.backups = backups || [];
    state.training.baseModels = baseModels || [];
    state.training.runningTask = (tasks || []).find((task) => task.status === 'running') || null;
    renderTrainingDatasetSelect();
    const datasetId = selectedTrainingDatasetId() || state.training.datasets[0]?.id || 'default';
    state.training.dataset = await window.scrutario.training.datasets.get(datasetId);
    renderTrainingConsole();
    renderTrainingBaseModels();
    renderTrainingPackages();
    renderTrainingEnvironmentNotice();
}
function renderTrainingDatasetSelect() {
    if (!els.trainingDatasetSelect)
        return;
    const current = els.trainingDatasetSelect.value || state.training.dataset?.id || state.training.datasets[0]?.id || 'default';
    els.trainingDatasetSelect.replaceChildren();
    for (const dataset of state.training.datasets) {
        const option = document.createElement('option');
        option.value = dataset.id;
        option.textContent = `${dataset.name || dataset.id}（${dataset.sampleCount || 0} 条）`;
        els.trainingDatasetSelect.append(option);
    }
    if (![...els.trainingDatasetSelect.options].some((option) => option.value === current) && state.training.datasets[0]) {
        els.trainingDatasetSelect.value = state.training.datasets[0].id;
    }
    else {
        els.trainingDatasetSelect.value = current;
    }
}
function sampleImageSrc(sample) {
    if (state.training.sampleDrafts.has(sample.id)) {
        return state.training.sampleDrafts.get(sample.id).imageDataUrl || sample.imageUrl || '';
    }
    return sample.imageUrl || '';
}
function renderTrainingConsole() {
    const dataset = state.training.dataset;
    if (!dataset)
        return;
    if (els.trainingDatasetName)
        els.trainingDatasetName.value = dataset.name || '';
    if (els.trainingSampleCount) {
        const count = (dataset.samples || []).length;
        const active = (dataset.samples || []).filter((sample) => sample.useForTraining !== false).length;
        els.trainingSampleCount.textContent = `${count} 条样本 · ${active} 条参与训练`;
    }
    if (els.trainingModelName && !els.trainingModelName.value) {
        els.trainingModelName.value = `${dataset.name || '训练'}识别模型`;
    }
    if (els.trainingModelDescription && !els.trainingModelDescription.value) {
        els.trainingModelDescription.value = `${dataset.name || '训练集'}生成的 OCR 文字识别模型`;
    }
    if (els.trainingModelApplicableTo && !els.trainingModelApplicableTo.value) {
        els.trainingModelApplicableTo.value = '同一刻本、同一字体或相似扫描来源';
    }
    renderTrainingSamples();
    renderTrainingTaskState();
    renderTrainedModels();
    renderTrainingBackups();
    renderTrainingEnvironmentNotice();
}
function renderTrainingSamples() {
    if (!els.trainingSampleList)
        return;
    els.trainingSampleList.replaceChildren();
    const samples = state.training.dataset?.samples || [];
    if (!samples.length) {
        const empty = document.createElement('div');
        empty.className = 'training-empty-state';
        empty.textContent = '还没有训练样本?可以新增条目，或在校对页按住截图键框选后粘贴';
        els.trainingSampleList.append(empty);
        return;
    }
    for (const sample of samples) {
        const item = document.createElement('article');
        item.className = `training-sample-item${state.training.selectedSampleId === sample.id ? ' active' : ''}`;
        item.dataset.sampleId = sample.id;
        item.innerHTML = `
      <div class="training-sample-image"></div>
      <div class="training-sample-fields">
        <div class="training-sample-head">
          <strong></strong>
          <label class="training-use-toggle"><input type="checkbox"> 参与训练</label>
        </div>
        <textarea rows="3" placeholder="输入这张截图对应的正确文字，顺序必须和原图一致"></textarea>
        <div class="training-sample-meta"></div>
        <div class="training-sample-actions">
          <button type="button" data-action="paste">粘贴截图</button>
          <button type="button" data-action="save">保存</button>
          <button type="button" data-action="delete" class="danger-button">删除</button>
        </div>
      </div>
    `;
        item.querySelector('strong').textContent = `样本 ${samples.indexOf(sample) + 1}`;
        const imageBox = item.querySelector('.training-sample-image');
        const src = sampleImageSrc(sample);
        if (src) {
            const img = document.createElement('img');
            img.src = src;
            img.alt = '训练截图';
            img.addEventListener('click', () => openTrainingImagePreview(src));
            imageBox.append(img);
        }
        else {
            imageBox.textContent = '点击条目后按 Ctrl+V 粘贴截图';
        }
        const toggle = item.querySelector('input[type="checkbox"]');
        toggle.checked = sample.useForTraining !== false;
        toggle.addEventListener('change', () => queueTrainingSampleSave(sample.id, { useForTraining: toggle.checked }));
        const textarea = item.querySelector('textarea');
        textarea.value = sample.text || '';
        textarea.addEventListener('input', () => queueTrainingSampleSave(sample.id, { text: textarea.value }));
        const meta = item.querySelector('.training-sample-meta');
        meta.hidden = true;
        meta.textContent = '';
        item.addEventListener('click', () => {
            state.training.selectedSampleId = sample.id;
            renderTrainingSamples();
        });
        item.querySelector('[data-action="paste"]').addEventListener('click', (event) => {
            event.stopPropagation();
            pastePendingTrainingImage(sample.id);
        });
        item.querySelector('[data-action="save"]').addEventListener('click', async (event) => {
            event.stopPropagation();
            await saveTrainingSample(sample.id);
        });
        item.querySelector('[data-action="delete"]').addEventListener('click', async (event) => {
            event.stopPropagation();
            await deleteTrainingSample(sample.id);
        });
        els.trainingSampleList.append(item);
    }
}
function formatDurationShort(seconds) {
    const value = Math.max(0, Math.round(Number(seconds || 0)));
    if (!value)
        return '0 秒';
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const secs = value % 60;
    if (hours)
        return `${hours} 小时 ${minutes} 分钟`;
    if (minutes)
        return `${minutes} 分钟 ${secs} 秒`;
    return `${secs} 秒`;
}
function renderTrainingTaskState() {
    const running = state.training.runningTask;
    const progress = state.training.taskProgress || running?.progress || {};
    const eta = Number.isFinite(Number(progress.etaSeconds))
        ? Number(progress.etaSeconds)
        : Number(progress.estimatedSeconds || running?.estimatedSeconds || 0);
    const etaText = running && eta ? ` · 预计剩余 ${formatDurationShort(eta)}` : '';
    if (els.trainingTaskStatus) {
        els.trainingTaskStatus.textContent = running
            ? `训练中：${progress.message || running.modelName || running.id}${etaText}`
            : '训练任务空闲';
    }
    const percent = Number.isFinite(Number(progress.percent)) ? Math.round(progress.percent) : 0;
    if (els.trainingProgressMessage)
        els.trainingProgressMessage.textContent = `${progress.message || (running ? '训练进行中' : '等待提交')}${etaText}`;
    if (els.trainingProgressPercent)
        els.trainingProgressPercent.textContent = `${percent}%`;
    if (els.trainingProgressBar)
        els.trainingProgressBar.style.width = `${percent}%`;
    if (els.cancelTrainingTaskButton)
        els.cancelTrainingTaskButton.disabled = !running;
    renderTrainingEnvironmentNotice();
}
function formatModelDate(value) {
    if (!value)
        return '未记录';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}
function modelDependencyText(model = {}) {
    const base = model.basePackageId || model.baseModelId || '未记录';
    const validation = model.validation?.conclusion || '';
    return validation ? `${base}；${validation}` : base;
}
function modelStatusText(model = {}) {
    if (model.availableInOcr === false) {
        return `未加入 OCR${model.activationBlockedReason ? `：${model.activationBlockedReason}` : ''}`;
    }
    return model.loadedInOcr ? '已加载到 OCR' : '可加入 OCR';
}
function createModelAction(label, title, className, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className || 'compact-action';
    button.textContent = label;
    button.title = title || label;
    button.setAttribute('aria-label', title || label);
    button.addEventListener('click', handler);
    return button;
}
function buildLocalModelRow(model) {
    const row = document.createElement('article');
    row.className = 'trained-model-row local-model-card';
    const summary = document.createElement('div');
    summary.className = 'local-model-summary';
    const name = document.createElement('strong');
    name.textContent = model.name || model.id;
    const sub = document.createElement('span');
    sub.textContent = `${model.sampleCount || 0} 条样本 · ${modelStatusText(model)}`;
    summary.append(name, sub);
    const fields = document.createElement('dl');
    fields.className = 'model-attribute-grid';
    const items = [
        ['名称', model.name || model.id],
        ['类型', '训练 OCR 模型'],
        ['基底模型', model.basePackageId || model.baseModelId || '未记录'],
        ['适用范围', model.applicableTo || '未填写'],
        ['能力说明', model.description || '未填写'],
        ['训练来源', model.datasetName || model.datasetId || model.copiedFromModelId || '未记录'],
        ['创建时间', formatModelDate(model.createdAt)],
        ['状态', modelStatusText(model)],
        ['依赖', modelDependencyText(model)],
        ['备注', model.notes || (model.copiedFromModelId ? `复制自 ${model.copiedFromModelId}` : '未填写')]
    ];
    for (const [key, value] of items) {
        const term = document.createElement('dt');
        term.textContent = key;
        const detail = document.createElement('dd');
        detail.textContent = value;
        fields.append(term, detail);
    }
    const actions = document.createElement('div');
    actions.className = 'trained-model-actions icon-action-strip';
    actions.append(createModelAction('编辑', '编辑模型属性', 'compact-action', () => editTrainingModel(model.id)), createModelAction('加载', '加载到 OCR', 'compact-action primary-button', () => enableLocalModelForOcr(model.id)), createModelAction('复制', '复制为备份模型', 'compact-action', () => duplicateTrainingModel(model.id)), createModelAction('导出', '导出模型包', 'compact-action', () => exportTrainedModel(model.id)), createModelAction('删除', '删除模型', 'compact-action danger-button', () => removeTrainedModel(model.id)));
    row.append(summary, fields, actions);
    return row;
}
function renderModelList(target, emptyText) {
    if (!target)
        return;
    target.replaceChildren();
    const models = state.training.models || [];
    if (!models.length) {
        const empty = document.createElement('div');
        empty.className = 'training-empty-state';
        empty.textContent = emptyText || '暂无本地模型';
        target.append(empty);
        return;
    }
    for (const model of models) {
        target.append(buildLocalModelRow(model));
    }
}
function renderTrainedModels() {
    renderModelList(els.trainedModelList, '暂无本地模型?训练、导入或复制后会显示在这里');
    renderModelList(els.settingsLocalModelList, '暂无本地模型?可导入模型包或从训练页生成');
}
function renderTrainingBackups() {
    if (!els.trainingBackupList)
        return;
    els.trainingBackupList.replaceChildren();
    const backups = state.training.backups || [];
    if (!backups.length) {
        const empty = document.createElement('div');
        empty.className = 'training-empty-state';
        empty.textContent = '暂无模型备份?选择“替换当前模型”训练后会自动生成备份';
        els.trainingBackupList.append(empty);
        return;
    }
    for (const backup of backups.slice(0, 5)) {
        const row = document.createElement('div');
        row.className = 'trained-model-row';
        row.innerHTML = `
      <div>
        <strong></strong>
        <span></span>
      </div>
      <div class="trained-model-actions">
        <button type="button">恢复</button>
      </div>
    `;
        row.querySelector('strong').textContent = backup.modelName || backup.baseModelId || backup.id;
        row.querySelector('span').textContent = `${backup.createdAt ? new Date(backup.createdAt).toLocaleString() : ''}${backup.activeReplacement ? ' · 当前替换生效中' : ''}`;
        row.querySelector('button').addEventListener('click', () => restoreTrainingBackup(backup.id));
        els.trainingBackupList.append(row);
    }
}
function openTrainingImagePreview(src) {
    const viewer = window.open('', '_blank', 'width=760,height=560');
    if (!viewer)
        return;
    viewer.document.write(`<!doctype html><title>训练截图</title><style>body{margin:0;background:#111;display:grid;place-items:center;height:100vh}img{max-width:96vw;max-height:96vh;image-rendering:auto}</style><img src="${src}">`);
}
function queueTrainingSampleSave(sampleId, patch = {}) {
    const sample = (state.training.dataset?.samples || []).find((item) => item.id === sampleId);
    if (!sample)
        return;
    const draft = {
        ...(state.training.sampleDrafts.get(sampleId) || {}),
        ...patch
    };
    state.training.sampleDrafts.set(sampleId, draft);
    clearTimeout(queueTrainingSampleSave.timer);
    queueTrainingSampleSave.timer = setTimeout(() => {
        saveTrainingSample(sampleId).catch((error) => showError(error, '训练样本自动保存失败'));
    }, 700);
}
async function saveTrainingSample(sampleId) {
    const datasetId = selectedTrainingDatasetId();
    const sample = (state.training.dataset?.samples || []).find((item) => item.id === sampleId);
    if (!sample)
        return;
    const draft = state.training.sampleDrafts.get(sampleId) || {};
    state.training.dataset = await window.scrutario.training.samples.upsert({
        datasetId,
        sample: {
            ...sample,
            ...draft,
            id: sampleId
        }
    });
    state.training.sampleDrafts.delete(sampleId);
    renderTrainingConsole();
    showToast('训练样本已保存');
}
async function deleteTrainingSample(sampleId) {
    if (!await confirmAppDialog('确定删除这条训练样本吗？'))
        return;
    state.training.dataset = await window.scrutario.training.samples.delete({
        datasetId: selectedTrainingDatasetId(),
        sampleId
    });
    if (state.training.selectedSampleId === sampleId)
        state.training.selectedSampleId = null;
    state.training.sampleDrafts.delete(sampleId);
    renderTrainingConsole();
}
async function addTrainingSample(initial = {}) {
    const sample = {
        id: `sample-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
        text: '',
        layoutHint: 'single-line',
        useForTraining: true,
        source: state.currentDocument ? {
            documentId: state.currentDocument.id,
            title: state.currentDocument.title,
            pageNumber: state.currentPage,
            zoom: state.pdfZoom
        } : {},
        ...initial
    };
    state.training.dataset = await window.scrutario.training.samples.upsert({
        datasetId: selectedTrainingDatasetId(),
        sample
    });
    state.training.selectedSampleId = sample.id;
    renderTrainingConsole();
    return sample.id;
}
async function pastePendingTrainingImage(sampleId = state.training.selectedSampleId) {
    if (!state.training.pendingImageDataUrl) {
        showToast('剪贴板里没有本软件刚确认的训练截图?也可以直接按 Ctrl+V 粘贴图片');
        return;
    }
    const targetId = sampleId || await addTrainingSample();
    const sample = (state.training.dataset?.samples || []).find((item) => item.id === targetId);
    if (sample?.imageUrl || sample?.imageFile) {
        const ok = await confirmAppDialog('这个条目已有截图，是否覆盖？');
        if (!ok)
            return;
    }
    state.training.sampleDrafts.set(targetId, {
        ...(state.training.sampleDrafts.get(targetId) || {}),
        imageDataUrl: state.training.pendingImageDataUrl,
        ...(state.training.pendingCaptureMeta || {})
    });
    await saveTrainingSample(targetId);
}
async function handleTrainingPaste(event) {
    if (!els.trainingDialog?.open)
        return;
    const items = [...(event.clipboardData?.items || [])];
    const imageItem = items.find((item) => item.type?.startsWith('image/'));
    if (!imageItem) {
        if (state.training.pendingImageDataUrl) {
            event.preventDefault();
            await pastePendingTrainingImage();
        }
        return;
    }
    event.preventDefault();
    const file = imageItem.getAsFile();
    const reader = new FileReader();
    reader.onload = async () => {
        state.training.pendingImageDataUrl = String(reader.result || '');
        await pastePendingTrainingImage();
    };
    reader.readAsDataURL(file);
}
async function openTrainingDialog() {
    try {
        await window.scrutario.training.window.open();
    }
    catch (error) {
        showError(error, '训练控制台打开失败');
    }
}
function positionTrainingDialog() {
    if (!els.trainingDialog || state.trainingWindow.initialized)
        return;
    state.trainingWindow.initialized = true;
    const width = Math.min(1120, Math.max(760, window.innerWidth * 0.72));
    const height = Math.min(760, Math.max(420, window.innerHeight * 0.76));
    const left = Math.max(16, window.innerWidth - width - 28);
    const top = Math.max(16, (window.innerHeight - height) / 2);
    Object.assign(els.trainingDialog.style, {
        width: `${Math.round(width)}px`,
        height: `${Math.round(height)}px`,
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`
    });
}
function setTrainingWindowMinimized(minimized) {
    state.trainingWindow.minimized = Boolean(minimized);
    els.trainingDialog?.classList.toggle('is-minimized', state.trainingWindow.minimized);
    if (els.minimizeTrainingButton) {
        els.minimizeTrainingButton.textContent = state.trainingWindow.minimized ? '□' : '－';
        els.minimizeTrainingButton.title = state.trainingWindow.minimized ? '还原训练窗口' : '缩小训练窗口';
        els.minimizeTrainingButton.setAttribute('aria-label', els.minimizeTrainingButton.title);
    }
}
function startTrainingWindowDrag(event) {
    if (!els.trainingDialog?.open)
        return;
    if (event.button !== 0)
        return;
    if (event.target.closest('button, input, textarea, select, a'))
        return;
    const rect = els.trainingDialog.getBoundingClientRect();
    state.trainingWindow.drag = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        left: rect.left,
        top: rect.top
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
}
function moveTrainingWindowDrag(event) {
    const drag = state.trainingWindow.drag;
    if (!drag || drag.pointerId !== event.pointerId || !els.trainingDialog)
        return;
    const width = els.trainingDialog.offsetWidth || 420;
    const height = els.trainingDialog.offsetHeight || 260;
    const left = Math.max(4, Math.min(window.innerWidth - Math.min(80, width), drag.left + event.clientX - drag.startX));
    const top = Math.max(4, Math.min(window.innerHeight - Math.min(60, height), drag.top + event.clientY - drag.startY));
    els.trainingDialog.style.left = `${Math.round(left)}px`;
    els.trainingDialog.style.top = `${Math.round(top)}px`;
}
function endTrainingWindowDrag(event) {
    const drag = state.trainingWindow.drag;
    if (!drag || drag.pointerId !== event.pointerId)
        return;
    state.trainingWindow.drag = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
}
async function selectTrainingDataset(datasetId) {
    if (!datasetId)
        return;
    state.training.sampleDrafts.clear();
    state.training.dataset = await window.scrutario.training.datasets.get(datasetId);
    state.training.selectedSampleId = state.training.dataset.samples?.[0]?.id || null;
    renderTrainingConsole();
}
async function createTrainingDataset() {
    const name = window.prompt('请输入训练集名称', '新训练集');
    if (name === null)
        return;
    state.training.dataset = await window.scrutario.training.datasets.create(name || '新训练集');
    state.training.datasets = await window.scrutario.training.datasets.list();
    renderTrainingDatasetSelect();
    els.trainingDatasetSelect.value = state.training.dataset.id;
    renderTrainingConsole();
}
async function saveTrainingDatasetMeta() {
    if (!state.training.dataset)
        return;
    state.training.dataset = await window.scrutario.training.datasets.updateMeta({
        datasetId: state.training.dataset.id,
        name: els.trainingDatasetName?.value || state.training.dataset.name
    });
    state.training.datasets = await window.scrutario.training.datasets.list();
    renderTrainingDatasetSelect();
    renderTrainingConsole();
    showToast('训练集已保存');
}
async function importTrainingDataset() {
    try {
        setOperationProgress({ title: '导入训练集', message: '正在导入训练集', percent: 0 });
        const dataset = await window.scrutario.training.datasets.import();
        if (!dataset) {
            setOperationProgress({ title: '导入训练集', message: '已取消导入', percent: 100, done: true });
            return;
        }
        state.training.datasets = await window.scrutario.training.datasets.list();
        state.training.dataset = dataset;
        renderTrainingDatasetSelect();
        els.trainingDatasetSelect.value = dataset.id;
        renderTrainingConsole();
        setOperationProgress({ title: '导入训练集', message: '训练集已导入', percent: 100, done: true });
    }
    catch (error) {
        setOperationProgress({ title: '导入训练集失败', message: friendlyError(error, '训练集导入失败'), percent: 100, done: true });
        showError(error, '训练集导入失败');
    }
}
async function exportTrainingDataset() {
    try {
        setOperationProgress({ title: '导出训练集', message: '正在导出训练集', percent: 0 });
        const result = await window.scrutario.training.datasets.export(selectedTrainingDatasetId());
        if (!result) {
            setOperationProgress({ title: '导出训练集', message: '已取消导出', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导出训练集', message: '训练集已导出', percent: 100, done: true });
        showToast('训练集已导出');
    }
    catch (error) {
        setOperationProgress({ title: '导出训练集失败', message: friendlyError(error, '训练集导出失败'), percent: 100, done: true });
        showError(error, '训练集导出失败');
    }
}
async function submitTrainingTask() {
    if (!trainingPackageReady()) {
        renderTrainingEnvironmentNotice();
        showToast('请先导入训练能力包并完成本地验证');
        return;
    }
    const dataset = state.training.dataset;
    const samples = (dataset?.samples || []).filter((sample) => sample.useForTraining !== false);
    if (!samples.length) {
        showToast('训练集中没有可训练样本');
        return;
    }
    const invalid = samples.find((sample) => !sample.imageFile || !String(sample.text || '').trim());
    if (invalid) {
        showToast('存在缺少截图或正确文字的样本，请先补全');
        return;
    }
    if (samples.length < 20) {
        const ok = await confirmAppDialog('当前样本数量较少，适合验证流程，但未必能改善识别效果?是否继续提交训练？');
        if (!ok)
            return;
    }
    if ((els.trainingResultAction?.value || 'save-as') === 'replace') {
        const ok = await confirmAppDialog('“替换当前模型”会让所选基底 OCR 默认使用训练结果?软件会先记录备份，之后可在模型备份里恢复?是否继续？');
        if (!ok)
            return;
    }
    try {
        const task = await window.scrutario.training.tasks.start({
            datasetId: selectedTrainingDatasetId(),
            modelName: els.trainingModelName?.value || `${dataset.name || '训练'}识别模型`,
            baseModelId: els.trainingBaseModelSelect?.value || 'paddle-ppocrv5',
            description: els.trainingModelDescription?.value || '',
            applicableTo: els.trainingModelApplicableTo?.value || '',
            notes: els.trainingModelNotes?.value || '',
            action: els.trainingResultAction?.value || 'save-as'
        });
        if (!task) {
            showToast('已取消训练提交');
            return;
        }
        state.training.runningTask = task;
        state.training.taskProgress = task.progress || { percent: 0, message: '训练任务已启动' };
        renderTrainingTaskState();
        showToast('训练任务已在后台启动');
    }
    catch (error) {
        showError(error, '训练任务启动失败');
    }
}
async function cancelTrainingTask() {
    try {
        const task = await window.scrutario.training.tasks.cancel();
        state.training.runningTask = task?.status === 'running' ? task : null;
        renderTrainingTaskState();
        showToast('已请求取消训练');
    }
    catch (error) {
        showError(error, '取消训练失败');
    }
}
async function refreshLocalModelState() {
    state.training.models = await window.scrutario.training.models.list();
    state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
    renderTrainedModels();
    renderTrainingBaseModels();
    renderLocalOcrModels();
    if (els.ocrProfileDialog?.open)
        renderOcrProfileOptions();
}
async function editTrainingModel(modelId) {
    const model = (state.training.models || []).find((item) => item.id === modelId);
    if (!model)
        return;
    const name = window.prompt('模型名称', model.name || model.id);
    if (name === null)
        return;
    const description = window.prompt('能力说明', model.description || '');
    if (description === null)
        return;
    const applicableTo = window.prompt('适用范围', model.applicableTo || '');
    if (applicableTo === null)
        return;
    const notes = window.prompt('备注', model.notes || '');
    if (notes === null)
        return;
    try {
        setOperationProgress({ title: '更新模型属性', message: '正在保存模型属性', percent: 0 });
        await window.scrutario.training.models.update(modelId, { name, description, applicableTo, notes });
        await refreshLocalModelState();
        setOperationProgress({ title: '更新模型属性', message: '模型属性已保存', percent: 100, done: true });
        showToast('模型属性已保存');
    }
    catch (error) {
        setOperationProgress({ title: '更新模型属性失败', message: friendlyError(error, '模型属性保存失败'), percent: 100, done: true });
        showError(error, '模型属性保存失败');
    }
}
async function duplicateTrainingModel(modelId) {
    try {
        setOperationProgress({ title: '复制模型', message: '正在复制到本地模型库', percent: 0 });
        await window.scrutario.training.models.duplicate(modelId, 'backup');
        await refreshLocalModelState();
        setOperationProgress({ title: '复制模型', message: '模型副本已保存', percent: 100, done: true });
        showToast('模型副本已保存到本地模型库');
    }
    catch (error) {
        setOperationProgress({ title: '复制模型失败', message: friendlyError(error, '模型复制失败'), percent: 100, done: true });
        showError(error, '模型复制失败');
    }
}
async function exportTrainedModel(modelId) {
    try {
        setOperationProgress({ title: '导出训练模型', message: '正在导出训练模型能力包', percent: 0 });
        const result = await window.scrutario.training.models.export(modelId);
        if (!result) {
            setOperationProgress({ title: '导出训练模型', message: '已取消导出', percent: 100, done: true });
            return;
        }
        setOperationProgress({ title: '导出训练模型', message: '训练模型能力包已导出', percent: 100, done: true });
        showToast('训练模型能力包已导出');
    }
    catch (error) {
        setOperationProgress({ title: '导出训练模型失败', message: friendlyError(error, '训练模型导出失败'), percent: 100, done: true });
        showError(error, '训练模型导出失败');
    }
}
async function backupTrainingModel(modelId = '') {
    const selected = modelId || els.trainingBaseModelSelect?.value || 'paddle-ppocrv5';
    try {
        setOperationProgress({ title: '备份模型', message: '正在写入本地模型备份', percent: 0 });
        const result = await window.scrutario.training.models.backup(selected);
        state.training.backups = result?.backups || await window.scrutario.training.backups.list();
        renderTrainingBackups();
        setOperationProgress({ title: '备份模型', message: '模型备份已保存', percent: 100, done: true });
        showToast('模型备份已保存到本地备份库');
    }
    catch (error) {
        setOperationProgress({ title: '备份模型失败', message: friendlyError(error, '模型备份失败'), percent: 100, done: true });
        showError(error, '模型备份失败');
    }
}
async function importTrainedModel() {
    try {
        setOperationProgress({ title: '导入训练模型', message: '正在导入训练模型能力包', percent: 0 });
        const model = await window.scrutario.training.models.import();
        if (!model) {
            setOperationProgress({ title: '导入训练模型', message: '已取消导入', percent: 100, done: true });
            return;
        }
        await refreshLocalModelState();
        setOperationProgress({ title: '导入训练模型', message: '训练模型能力包已导入', percent: 100, done: true });
        showToast('训练模型能力包已导入');
    }
    catch (error) {
        setOperationProgress({ title: '导入训练模型失败', message: friendlyError(error, '训练模型导入失败'), percent: 100, done: true });
        showError(error, '训练模型导入失败');
    }
}
async function removeTrainedModel(modelId) {
    if (!await confirmAppDialog('确定删除这个训练模型吗？只会删除本软件管理的训练模型目录，不会删除训练集'))
        return;
    try {
        state.training.models = await window.scrutario.training.models.remove(modelId);
        state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
        renderTrainedModels();
        renderTrainingBaseModels();
        renderLocalOcrModels();
        showToast('训练模型已删除');
    }
    catch (error) {
        showError(error, '训练模型删除失败');
    }
}
async function restoreTrainingBackup(backupId) {
    if (!await confirmAppDialog('确定恢复这个模型备份吗？恢复只会取消当前替换指针，不会删除训练成果'))
        return;
    try {
        await window.scrutario.training.backups.restore(backupId);
        state.training.backups = await window.scrutario.training.backups.list();
        state.training.models = await window.scrutario.training.models.list();
        state.ocrProfilePackages = await window.scrutario.ocr.packages.list();
        renderTrainedModels();
        renderTrainingBaseModels();
        renderLocalOcrModels();
        renderTrainingBackups();
        showToast('模型备份已恢复');
    }
    catch (error) {
        showError(error, '模型备份恢复失败');
    }
}
async function refreshStoragePaths() {
    state.appPaths = await window.scrutario.app.getPaths();
    els.storageSummary.textContent = `资料、识别能力、训练集、训练模型和日志均保存在：${state.appPaths.userData}`;
}
async function openPath(targetPath) {
    if (!targetPath) {
        showToast('路径不存在');
        return;
    }
    try {
        await window.scrutario.app.openPath(targetPath);
    }
    catch (error) {
        showError(error, '打开路径失败');
    }
}
function formatBytes(bytes) {
    const value = Number(bytes || 0);
    if (value >= 1024 * 1024)
        return `${(value / 1024 / 1024).toFixed(1)} MB`;
    if (value >= 1024)
        return `${(value / 1024).toFixed(1)} KB`;
    return `${value} B`;
}
function renderLogs(snapshot) {
    if (!els.logSummary || !els.logFileList)
        return;
    const files = Array.isArray(snapshot?.files) ? snapshot.files : [];
    const totalBytes = files.reduce((sum, file) => sum + Number(file.bytes || 0), 0);
    els.logSummary.textContent = files.length
        ? `当前保留 ${files.length} 个日志文件，共 ${formatBytes(totalBytes)}?日志按大小自动轮转，关键导入、OCR、规则、搜索、下载和异常都会记录`
        : '暂无日志文件';
    els.logFileList.replaceChildren();
    for (const file of files) {
        const item = document.createElement('div');
        item.className = `log-file-item${file.active ? ' active' : ''}`;
        item.innerHTML = `
      <div>
        <strong></strong>
        <span></span>
      </div>
      <button type="button">定位</button>
    `;
        item.querySelector('strong').textContent = file.active ? `${file.name}（当前）` : file.name;
        item.querySelector('span').textContent = `${formatBytes(file.bytes)} · ${new Date(file.modifiedAt).toLocaleString()}`;
        item.querySelector('button').addEventListener('click', () => window.scrutario.app.showInFolder(file.path));
        els.logFileList.append(item);
    }
}
async function refreshLogs() {
    const snapshot = await window.scrutario.logs.list();
    renderLogs(snapshot);
    return snapshot;
}
async function openLogFolder() {
    const snapshot = await refreshLogs();
    await openPath(snapshot.logsDir);
}
async function clearOldLogs() {
    try {
        const snapshot = await window.scrutario.logs.clearOld();
        renderLogs(snapshot);
        showToast(`已清理 ${snapshot.removed || 0} 个旧日志文件`);
    }
    catch (error) {
        showError(error, '清理旧日志失败');
    }
}
function progressTouchesPage(payload, pageNumber) {
    const page = Number(pageNumber || 0);
    if (!page || payload?.stage !== 'ocr_checkpoint')
        return false;
    const pageNumbers = Array.isArray(payload.pageNumbers)
        ? payload.pageNumbers.map(Number).filter((item) => Number.isInteger(item))
        : [];
    if (pageNumbers.length)
        return pageNumbers.includes(page);
    const start = Number(payload.startPage || payload.processed || 0);
    const end = Number(payload.endPage || payload.processed || 0);
    return page >= Math.min(start, end) && page <= Math.max(start, end);
}
async function refreshLiveOcrPage(payload) {
    if (!state.currentDocument || state.currentDocument.id !== payload.documentId)
        return;
    if (!progressTouchesPage(payload, state.currentPage))
        return;
    if (state.dirty)
        return;
    await loadPageText();
    if (els.searchInput.value.trim())
        scheduleSearch();
}
function continuousText(value) {
    return String(value || '').replace(/\s+/g, '');
}
function appendHighlightedText(container, text, query) {
    const source = String(text || '');
    const rawQuery = String(query || '').trim();
    container.replaceChildren();
    if (!source || !rawQuery) {
        container.textContent = source;
        return;
    }
    const lowerSource = source.toLowerCase();
    const lowerQuery = rawQuery.toLowerCase();
    let cursor = 0;
    let hitCount = 0;
    while (lowerQuery && cursor < source.length) {
        const index = lowerSource.indexOf(lowerQuery, cursor);
        if (index < 0)
            break;
        if (index > cursor)
            container.append(document.createTextNode(source.slice(cursor, index)));
        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = source.slice(index, index + rawQuery.length);
        container.append(mark);
        cursor = index + rawQuery.length;
        hitCount += 1;
    }
    if (hitCount) {
        if (cursor < source.length)
            container.append(document.createTextNode(source.slice(cursor)));
        return;
    }
    const compactRange = findTextRange(source, rawQuery);
    if (!compactRange) {
        container.textContent = source;
        return;
    }
    container.append(document.createTextNode(source.slice(0, compactRange.start)));
    const mark = document.createElement('mark');
    mark.className = 'search-hit';
    mark.textContent = source.slice(compactRange.start, compactRange.end);
    container.append(mark, document.createTextNode(source.slice(compactRange.end)));
}
function findTextRange(source, query) {
    const rawQuery = String(query || '').trim();
    if (!rawQuery)
        return null;
    const direct = source.indexOf(rawQuery);
    if (direct >= 0)
        return { start: direct, end: direct + rawQuery.length };
    const compactQuery = continuousText(rawQuery);
    if (!compactQuery)
        return null;
    const compactChars = [];
    for (let index = 0; index < source.length; index += 1) {
        if (/\s/.test(source[index]))
            continue;
        compactChars.push({ char: source[index], index });
    }
    const compactSource = compactChars.map((item) => item.char).join('');
    const compactStart = compactSource.indexOf(compactQuery);
    if (compactStart < 0)
        return null;
    const start = compactChars[compactStart].index;
    const end = compactChars[compactStart + compactQuery.length - 1].index + 1;
    return { start, end };
}
function highlightTextInEditor(query) {
    state.searchHighlightQuery = String(query || '').trim();
    const range = findTextRange(els.correctionEditor.value, query);
    renderReadingText();
    if (!range)
        return false;
    els.correctionEditor.setSelectionRange(range.start, range.end);
    const lineHeight = Number.parseFloat(getComputedStyle(els.correctionEditor).lineHeight) || 28;
    const before = els.correctionEditor.value.slice(0, range.start);
    const line = before.split(/\n/).length - 1;
    els.correctionEditor.scrollTop = Math.max(0, line * lineHeight - els.correctionEditor.clientHeight * 0.35);
    if (state.textMode === 'correction') {
        els.correctionEditor.focus();
        syncTextSelectionToBlock();
    }
    else {
        setTextMode('read');
    }
    return true;
}
function renderReadingText(text = els.correctionEditor.value) {
    const content = continuousText(text);
    els.readingView.replaceChildren();
    const query = continuousText(state.searchHighlightQuery);
    const hitIndex = query ? content.indexOf(query) : -1;
    if (content && hitIndex >= 0) {
        els.readingView.append(document.createTextNode(content.slice(0, hitIndex)));
        const mark = document.createElement('mark');
        mark.className = 'search-hit';
        mark.textContent = content.slice(hitIndex, hitIndex + query.length);
        els.readingView.append(mark, document.createTextNode(content.slice(hitIndex + query.length)));
        requestAnimationFrame(() => mark.scrollIntoView({ block: 'center', inline: 'nearest' }));
    }
    else {
        els.readingView.textContent = content || '本页暂无可阅读文本';
    }
    els.readingView.classList.toggle('empty', !content);
}
function setTextMode(mode) {
    state.textMode = mode;
    const isRead = mode === 'read';
    const isCorrection = mode === 'correction';
    const isBlocks = mode === 'blocks';
    els.readingView.hidden = !isRead;
    els.correctionView.hidden = !isCorrection;
    els.blocksView.hidden = !isBlocks;
    els.readModeTab.classList.toggle('active', isRead);
    els.correctionTab.classList.toggle('active', isCorrection);
    els.blocksTab.classList.toggle('active', isBlocks);
    els.editorModeLabel.textContent = isRead ? '阅读文本' : isBlocks ? '识别块' : '校对文本';
    renderReadingText();
    renderOcrBlocks();
    updateActionStates();
}
function blockComparableText(block) {
    return `${block.text || ''}${block.end || ''}`;
}
function selectOcrBlock(index) {
    state.activeBlockIndex = index;
    const blocks = state.currentPageData?.ocr_blocks || [];
    const block = blocks.find((item) => item.index === index);
    if (block) {
        const text = blockComparableText(block).trim();
        const source = els.correctionEditor.value;
        const start = source.indexOf(text);
        if (start >= 0) {
            setTextMode('correction');
            els.correctionEditor.focus();
            els.correctionEditor.setSelectionRange(start, start + text.length);
        }
    }
    renderOcrBlocks();
}
async function deleteOcrBlock(index) {
    if (!state.currentDocument || !state.currentPageData)
        return;
    const blocks = state.currentPageData.ocr_blocks || [];
    const nextBlocks = blocks
        .filter((block) => block.index !== index)
        .map((block, blockIndex) => ({ ...block, index: blockIndex }));
    try {
        state.currentPageData = await window.scrutario.pages.updateOcrBlocks({
            documentId: state.currentDocument.id,
            pageNumber: state.currentPage,
            ocrBlocks: nextBlocks
        });
        const text = state.currentPageData?.corrected_text || state.currentPageData?.ocr_text || '';
        els.correctionEditor.value = text;
        state.activeBlockIndex = null;
        setDirty(false);
        renderReadingText(text);
        renderOcrBlocks();
        showToast('识别块已删除');
    }
    catch (error) {
        showError(error, '删除识别块失败');
    }
}
function setLocalOcrSelecting(enabled) {
    state.localOcrSelecting = Boolean(enabled);
    state.localOcrDraft = null;
    renderOcrBlocks();
    updateActionStates();
}
function pdfCanvasLayerRect() {
    const layerRect = els.pdfHighlightLayer.getBoundingClientRect();
    const canvasRect = els.pdfCanvas.getBoundingClientRect();
    return {
        left: canvasRect.left - layerRect.left,
        top: canvasRect.top - layerRect.top,
        width: Math.max(1, canvasRect.width),
        height: Math.max(1, canvasRect.height)
    };
}
function localPointFromEvent(event) {
    const rect = els.pdfCanvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
}
function normalizeDraftRegion(start, end) {
    const x = Math.min(start.x, end.x);
    const y = Math.min(start.y, end.y);
    return {
        x,
        y,
        width: Math.max(0.001, Math.abs(start.x - end.x)),
        height: Math.max(0.001, Math.abs(start.y - end.y))
    };
}
function startLocalOcrSelection(event) {
    if (!state.localOcrSelecting || !state.currentDocument)
        return false;
    event.preventDefault();
    const point = localPointFromEvent(event);
    state.localOcrDraft = { start: point, end: point, ...normalizeDraftRegion(point, point) };
    els.pdfHighlightLayer.setPointerCapture(event.pointerId);
    renderOcrBlocks();
    return true;
}
function moveLocalOcrSelection(event) {
    if (!state.localOcrSelecting || !state.localOcrDraft)
        return;
    event.preventDefault();
    const end = localPointFromEvent(event);
    state.localOcrDraft = {
        ...state.localOcrDraft,
        end,
        ...normalizeDraftRegion(state.localOcrDraft.start, end)
    };
    renderOcrBlocks();
}
async function finishLocalOcrSelection(event) {
    if (!state.localOcrSelecting || !state.localOcrDraft)
        return;
    event.preventDefault();
    const region = {
        x: state.localOcrDraft.x,
        y: state.localOcrDraft.y,
        width: state.localOcrDraft.width,
        height: state.localOcrDraft.height
    };
    setLocalOcrSelecting(false);
    if (region.width < 0.01 || region.height < 0.01) {
        showToast('框选区域太小');
        return;
    }
    await runLocalOcrRegion(region);
}
function insertTextAtSelection(text) {
    const source = els.correctionEditor.value;
    const start = Number.isFinite(els.correctionEditor.selectionStart) ? els.correctionEditor.selectionStart : source.length;
    const end = Number.isFinite(els.correctionEditor.selectionEnd) ? els.correctionEditor.selectionEnd : start;
    const prefix = source.slice(0, Math.min(start, end));
    const suffix = source.slice(Math.max(start, end));
    const separator = prefix && !prefix.endsWith('\n') ? '\n' : '';
    const nextText = `${prefix}${separator}${text}${suffix}`;
    els.correctionEditor.value = nextText;
    const caret = prefix.length + separator.length + text.length;
    els.correctionEditor.setSelectionRange(caret, caret);
}
async function runLocalOcrRegion(region) {
    if (!state.currentDocument || !state.currentPageData)
        return;
    await saveIfDirty();
    els.localOcrButton.disabled = true;
    try {
        const result = await window.scrutario.documents.ocrRegion({
            documentId: state.currentDocument.id,
            pageNumber: state.currentPage,
            region
        });
        const blocks = Array.isArray(state.currentPageData.ocr_blocks) ? state.currentPageData.ocr_blocks : [];
        const nextBlock = {
            ...(result.block || {}),
            index: blocks.length,
            text: result.text,
            end: '\n'
        };
        state.currentPageData = await window.scrutario.pages.updateOcrBlocks({
            documentId: state.currentDocument.id,
            pageNumber: state.currentPage,
            ocrBlocks: [...blocks, nextBlock]
        });
        setTextMode('correction');
        insertTextAtSelection(result.text);
        setDirty(true);
        await saveCurrentPage();
        renderOcrBlocks();
        showToast('局部识别已加入校对文本');
    }
    catch (error) {
        showError(error, '局部识别失败');
    }
    finally {
        updateActionStates();
    }
}
function blockMatchesSelection(block, selection) {
    const blockText = continuousText(blockComparableText(block));
    const selectedText = continuousText(selection);
    return Boolean(selectedText) && (blockText.includes(selectedText) || selectedText.includes(blockText));
}
function blockOverlapsTextRange(block, start, end) {
    const blockStart = Number(block?.textStart);
    const blockEnd = Number(block?.textEnd);
    if (!Number.isFinite(blockStart) || !Number.isFinite(blockEnd))
        return false;
    return Math.min(start, end) < blockEnd && Math.max(start, end) > blockStart;
}
function syncTextSelectionToBlock() {
    if (state.textMode !== 'correction')
        return;
    const start = els.correctionEditor.selectionStart;
    const end = els.correctionEditor.selectionEnd;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === end)
        return;
    const selected = els.correctionEditor.value.slice(Math.min(start, end), Math.max(start, end));
    const blocks = state.currentPageData?.ocr_blocks || [];
    const block = blocks.find((item) => blockOverlapsTextRange(item, start, end))
        || blocks.find((item) => blockMatchesSelection(item, selected));
    if (!block)
        return;
    state.activeBlockIndex = block.index;
    renderOcrBlocks();
}
function coordinateSpaceForBlocks(positioned) {
    const withPageSize = positioned.find((block) => Number(block.pageWidth) > 0 && Number(block.pageHeight) > 0);
    if (withPageSize) {
        return {
            minX: 0,
            minY: 0,
            width: Number(withPageSize.pageWidth),
            height: Number(withPageSize.pageHeight)
        };
    }
    const minX = Math.min(...positioned.map((block) => block.bounds.x));
    const minY = Math.min(...positioned.map((block) => block.bounds.y));
    const maxX = Math.max(...positioned.map((block) => block.bounds.x + block.bounds.width));
    const maxY = Math.max(...positioned.map((block) => block.bounds.y + block.bounds.height));
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxY - minY);
    const paddingX = Math.max(width * 0.06, 1);
    const paddingY = Math.max(height * 0.06, 1);
    return {
        minX: Math.max(0, minX - paddingX),
        minY: Math.max(0, minY - paddingY),
        width: width + paddingX * 2,
        height: height + paddingY * 2
    };
}
function renderPdfHighlights(positioned, space) {
    els.pdfHighlightLayer.replaceChildren();
    if (!positioned.length || state.activeBlockIndex === null) {
        renderLocalOcrDraft();
        return;
    }
    const canvas = pdfCanvasLayerRect();
    const activeBlocks = positioned.filter((block) => block.index === state.activeBlockIndex);
    for (const block of activeBlocks) {
        const box = document.createElement('div');
        box.className = 'pdf-highlight-box';
        box.style.left = `${canvas.left + ((block.bounds.x - space.minX) / space.width) * canvas.width}px`;
        box.style.top = `${canvas.top + ((block.bounds.y - space.minY) / space.height) * canvas.height}px`;
        box.style.width = `${Math.max(2, (block.bounds.width / space.width) * canvas.width)}px`;
        box.style.height = `${Math.max(2, (block.bounds.height / space.height) * canvas.height)}px`;
        els.pdfHighlightLayer.append(box);
    }
    renderLocalOcrDraft();
}
function renderLocalOcrDraft() {
    els.pdfHighlightLayer.classList.toggle('selecting', state.localOcrSelecting);
    const draft = state.localOcrDraft;
    if (!draft) {
        renderTrainingCapture();
        return;
    }
    const canvas = pdfCanvasLayerRect();
    const box = document.createElement('div');
    box.className = 'pdf-region-draft';
    box.style.left = `${canvas.left + draft.x * canvas.width}px`;
    box.style.top = `${canvas.top + draft.y * canvas.height}px`;
    box.style.width = `${draft.width * canvas.width}px`;
    box.style.height = `${draft.height * canvas.height}px`;
    els.pdfHighlightLayer.append(box);
    renderTrainingCapture();
}
function renderTrainingCapture() {
    const capture = state.trainingCapture;
    if (!capture || !els.pdfCanvas || !els.pdfHighlightLayer)
        return;
    const canvas = pdfCanvasLayerRect();
    const box = document.createElement('div');
    box.className = 'training-capture-box';
    box.style.left = `${canvas.left + capture.x * canvas.width}px`;
    box.style.top = `${canvas.top + capture.y * canvas.height}px`;
    box.style.width = `${capture.width * canvas.width}px`;
    box.style.height = `${capture.height * canvas.height}px`;
    box.dataset.action = 'move';
    const label = document.createElement('span');
    label.className = 'training-capture-label';
    label.textContent = '训练截图';
    box.append(label);
    for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const grip = document.createElement('span');
        grip.className = `training-capture-handle ${handle}`;
        grip.dataset.resize = handle;
        box.append(grip);
    }
    const actions = document.createElement('div');
    actions.className = 'training-capture-actions';
    for (const eventName of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup']) {
        actions.addEventListener(eventName, (event) => {
            event.stopPropagation();
        });
    }
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.textContent = '√';
    ok.title = '确认截图并复制到剪贴板';
    let confirming = false;
    const confirmOnce = (event) => {
        event.stopPropagation();
        if (confirming)
            return;
        confirming = true;
        confirmTrainingCapture()
            .catch((error) => showError(error, '训练截图失败'))
            .finally(() => { confirming = false; });
    };
    ok.addEventListener('pointerup', confirmOnce);
    ok.addEventListener('click', confirmOnce);
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '×';
    cancel.title = '取消截图';
    let cancelling = false;
    const cancelOnce = (event) => {
        event.stopPropagation();
        if (cancelling)
            return;
        cancelling = true;
        cancelTrainingCapture();
        queueMicrotask(() => { cancelling = false; });
    };
    cancel.addEventListener('pointerup', cancelOnce);
    cancel.addEventListener('click', cancelOnce);
    actions.append(ok, cancel);
    box.append(actions);
    els.pdfHighlightLayer.append(box);
}
function pointFromPdfEvent(event) {
    return localPointFromEvent(event);
}
function normalizeTrainingCapture(start, end) {
    const region = normalizeDraftRegion(start, end);
    return {
        x: Math.max(0, Math.min(1, region.x)),
        y: Math.max(0, Math.min(1, region.y)),
        width: Math.max(0.0005, Math.min(1 - region.x, region.width)),
        height: Math.max(0.0005, Math.min(1 - region.y, region.height))
    };
}
function startTrainingCapture(event) {
    if (!state.currentDocument || !els.pdfCanvas || els.pdfCanvas.hidden)
        return false;
    if (!eventHasTrainingCaptureModifier(event) || isTypingTarget(event.target))
        return false;
    event.preventDefault();
    const point = pointFromPdfEvent(event);
    state.trainingCapture = { start: point, end: point, ...normalizeTrainingCapture(point, point) };
    state.trainingCaptureDrag = { mode: 'draw', start: point, original: { ...state.trainingCapture } };
    els.pdfHighlightLayer.setPointerCapture(event.pointerId);
    renderOcrBlocks();
    return true;
}
function startTrainingCaptureEdit(event) {
    const target = event.target;
    const box = target?.closest?.('.training-capture-box');
    if (!box || !state.trainingCapture)
        return false;
    if (target.closest('.training-capture-actions'))
        return false;
    event.preventDefault();
    const point = pointFromPdfEvent(event);
    state.trainingCaptureDrag = {
        mode: target.dataset.resize ? 'resize' : 'move',
        resize: target.dataset.resize || '',
        start: point,
        original: { ...state.trainingCapture }
    };
    els.pdfHighlightLayer.setPointerCapture(event.pointerId);
    return true;
}
function moveTrainingCapture(event) {
    if (!state.trainingCaptureDrag || !state.trainingCapture)
        return false;
    event.preventDefault();
    const point = pointFromPdfEvent(event);
    const drag = state.trainingCaptureDrag;
    if (drag.mode === 'draw') {
        state.trainingCapture = {
            ...state.trainingCapture,
            end: point,
            ...normalizeTrainingCapture(drag.start, point)
        };
    }
    else if (drag.mode === 'move') {
        const dx = point.x - drag.start.x;
        const dy = point.y - drag.start.y;
        state.trainingCapture = {
            ...drag.original,
            x: Math.max(0, Math.min(1 - drag.original.width, drag.original.x + dx)),
            y: Math.max(0, Math.min(1 - drag.original.height, drag.original.y + dy))
        };
    }
    else if (drag.mode === 'resize') {
        const original = drag.original;
        const start = { x: original.x, y: original.y };
        const end = { x: original.x + original.width, y: original.y + original.height };
        if (drag.resize.includes('n'))
            start.y = point.y;
        if (drag.resize.includes('s'))
            end.y = point.y;
        if (drag.resize.includes('w'))
            start.x = point.x;
        if (drag.resize.includes('e'))
            end.x = point.x;
        state.trainingCapture = normalizeTrainingCapture(start, end);
    }
    renderOcrBlocks();
    return true;
}
function finishTrainingCapture(event) {
    if (!state.trainingCaptureDrag)
        return false;
    event.preventDefault();
    state.trainingCaptureDrag = null;
    renderOcrBlocks();
    return true;
}
function cancelTrainingCapture() {
    state.trainingCapture = null;
    state.trainingCaptureDrag = null;
    renderOcrBlocks();
}
function overlapRatio(a, b) {
    const left = Math.max(a.x, b.x);
    const top = Math.max(a.y, b.y);
    const right = Math.min(a.x + a.width, b.x + b.width);
    const bottom = Math.min(a.y + a.height, b.y + b.height);
    const overlap = Math.max(0, right - left) * Math.max(0, bottom - top);
    const area = Math.max(0.000001, b.width * b.height);
    return overlap / area;
}
function extractOriginalOcrTextForCapture(capture) {
    const selected = state.textMode === 'correction'
        ? els.correctionEditor.value.slice(Math.min(els.correctionEditor.selectionStart || 0, els.correctionEditor.selectionEnd || 0), Math.max(els.correctionEditor.selectionStart || 0, els.correctionEditor.selectionEnd || 0)).trim()
        : '';
    if (selected)
        return selected;
    const blocks = state.currentPageData?.ocr_blocks || [];
    const positioned = blocks.filter((block) => block.bounds && block.bounds.width > 0 && block.bounds.height > 0);
    if (!positioned.length)
        return '';
    const space = coordinateSpaceForBlocks(positioned);
    const captureBox = {
        x: capture.x,
        y: capture.y,
        width: capture.width,
        height: capture.height
    };
    return positioned
        .map((block) => ({
        block,
        box: {
            x: (block.bounds.x - space.minX) / space.width,
            y: (block.bounds.y - space.minY) / space.height,
            width: block.bounds.width / space.width,
            height: block.bounds.height / space.height
        }
    }))
        .filter(({ box }) => overlapRatio(captureBox, box) >= 0.25)
        .sort((a, b) => Number(a.block.index || 0) - Number(b.block.index || 0))
        .map(({ block }) => String(block.text || '').trim())
        .filter(Boolean)
        .join('');
}
function buildTrainingCaptureMeta(capture, pixelRect = {}) {
    const direction = normalizeDirectionValue(getActiveScanProfile?.()?.direction || 'horizontal-ltr-ttb');
    return {
        source: state.currentDocument ? {
            documentId: state.currentDocument.id,
            title: state.currentDocument.title,
            pageNumber: state.currentPage,
            zoom: state.pdfZoom,
            rect: {
                x: capture.x,
                y: capture.y,
                width: capture.width,
                height: capture.height
            },
            pixelRect
        } : {
            rect: {
                x: capture.x,
                y: capture.y,
                width: capture.width,
                height: capture.height
            },
            pixelRect
        },
        direction,
        originalOcrText: extractOriginalOcrTextForCapture(capture),
        layoutHint: 'single-line'
    };
}
function renderVisibleTrainingCrop(capture) {
    const source = els.pdfCanvas;
    const x = Math.round(capture.x * source.width);
    const y = Math.round(capture.y * source.height);
    const width = Math.max(1, Math.round(capture.width * source.width));
    const height = Math.max(1, Math.round(capture.height * source.height));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.drawImage(source, x, y, width, height, 0, 0, width, height);
    return {
        dataUrl: canvas.toDataURL('image/png'),
        pixelRect: { x, y, width, height, source: 'visible-canvas' }
    };
}
async function renderHighQualityTrainingCrop(capture) {
    try {
        const pdf = await ensurePdfDocument(state.currentDocument?.pdf_url);
        if (!pdf)
            return renderVisibleTrainingCrop(capture);
        const page = await pdf.getPage(clampPage(state.currentPage, pdf.numPages));
        const baseViewport = page.getViewport({ scale: 1 });
        const currentScale = els.pdfCanvas?.width ? els.pdfCanvas.width / Math.max(1, baseViewport.width) : 2.5;
        const maxArea = 48_000_000;
        const pageArea = Math.max(1, baseViewport.width * baseViewport.height);
        const scale = Math.max(2.5, Math.min(6, currentScale, Math.sqrt(maxArea / pageArea)));
        const viewport = page.getViewport({ scale });
        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = Math.max(1, Math.floor(viewport.width));
        pageCanvas.height = Math.max(1, Math.floor(viewport.height));
        const pageContext = pageCanvas.getContext('2d');
        pageContext.imageSmoothingEnabled = true;
        pageContext.imageSmoothingQuality = 'high';
        await page.render({ canvasContext: pageContext, viewport }).promise;
        const x = Math.max(0, Math.round(capture.x * pageCanvas.width));
        const y = Math.max(0, Math.round(capture.y * pageCanvas.height));
        const width = Math.max(1, Math.min(pageCanvas.width - x, Math.round(capture.width * pageCanvas.width)));
        const height = Math.max(1, Math.min(pageCanvas.height - y, Math.round(capture.height * pageCanvas.height)));
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = width;
        cropCanvas.height = height;
        const cropContext = cropCanvas.getContext('2d');
        cropContext.imageSmoothingEnabled = true;
        cropContext.imageSmoothingQuality = 'high';
        cropContext.drawImage(pageCanvas, x, y, width, height, 0, 0, width, height);
        return {
            dataUrl: cropCanvas.toDataURL('image/png'),
            pixelRect: { x, y, width, height, source: 'pdf-high-dpi', scale }
        };
    }
    catch {
        return renderVisibleTrainingCrop(capture);
    }
}
async function confirmTrainingCapture() {
    const capture = state.trainingCapture;
    if (!capture || !els.pdfCanvas)
        return;
    if (capture.width < 0.002 || capture.height < 0.002) {
        showToast('训练截图范围太小');
        return;
    }
    const quick = renderVisibleTrainingCrop(capture);
    const quickMeta = buildTrainingCaptureMeta(capture, quick.pixelRect);
    state.training.pendingImageDataUrl = quick.dataUrl;
    state.training.pendingCaptureMeta = quickMeta;
    state.trainingCapture = null;
    state.trainingCaptureDrag = null;
    renderOcrBlocks();
    showToast('训练截图已复制?按 C 打开训练集，或在采集页按 Ctrl+V 粘贴');
    try {
        await window.scrutario.training.copyImageToClipboard(quick.dataUrl, quickMeta);
        const rendered = await renderHighQualityTrainingCrop(capture);
        const captureMeta = buildTrainingCaptureMeta(capture, rendered.pixelRect);
        state.training.pendingImageDataUrl = rendered.dataUrl;
        state.training.pendingCaptureMeta = captureMeta;
        await window.scrutario.training.copyImageToClipboard(rendered.dataUrl, captureMeta);
    }
    catch (error) {
        console.error('training capture clipboard failed', error);
        showError(error, '训练截图已生成，但写入剪贴板失败');
    }
}
function renderOcrBlocks() {
    if (!els.ocrMap || !els.ocrBlockList)
        return;
    const blocks = state.currentPageData?.ocr_blocks || [];
    els.ocrMap.replaceChildren();
    els.ocrBlockList.replaceChildren();
    const positioned = blocks.filter((block) => block.bounds && block.bounds.width > 0 && block.bounds.height > 0);
    els.pdfHighlightLayer.replaceChildren();
    if (!blocks.length) {
        const emptyMap = document.createElement('div');
        emptyMap.className = 'ocr-map-empty';
        emptyMap.textContent = '本页暂无 OCR 坐标';
        els.ocrMap.append(emptyMap);
        const emptyList = document.createElement('div');
        emptyList.className = 'ocr-block-empty';
        emptyList.textContent = '重新 OCR 后会显示识别块';
        els.ocrBlockList.append(emptyList);
        renderLocalOcrDraft();
        return;
    }
    if (positioned.length) {
        const space = coordinateSpaceForBlocks(positioned);
        for (const block of positioned) {
            const box = document.createElement('button');
            box.type = 'button';
            box.className = `ocr-box${state.activeBlockIndex === block.index ? ' active' : ''}`;
            box.title = block.text;
            box.style.left = `${((block.bounds.x - space.minX) / space.width) * 100}%`;
            box.style.top = `${((block.bounds.y - space.minY) / space.height) * 100}%`;
            box.style.width = `${Math.max(1.5, (block.bounds.width / space.width) * 100)}%`;
            box.style.height = `${Math.max(1.5, (block.bounds.height / space.height) * 100)}%`;
            box.addEventListener('click', () => selectOcrBlock(block.index));
            els.ocrMap.append(box);
        }
        renderPdfHighlights(positioned, space);
    }
    else {
        const emptyMap = document.createElement('div');
        emptyMap.className = 'ocr-map-empty';
        emptyMap.textContent = 'OCR 结果没有坐标';
        els.ocrMap.append(emptyMap);
        renderLocalOcrDraft();
    }
    for (const block of blocks) {
        const item = document.createElement('div');
        item.className = `ocr-block-item${state.activeBlockIndex === block.index ? ' active' : ''}`;
        item.innerHTML = `
      <button type="button" class="ocr-block-main">
        <span class="ocr-block-text"></span>
        <span class="ocr-block-meta"></span>
      </button>
      <button type="button" class="ocr-block-delete">删除</button>
    `;
        item.querySelector('.ocr-block-text').textContent = block.text;
        const score = Number.isFinite(block.score) ? ` · ${(block.score * 100).toFixed(1)}%` : '';
        item.querySelector('.ocr-block-meta').textContent = `块 ${block.index + 1}${score}`;
        item.querySelector('.ocr-block-main').addEventListener('click', () => selectOcrBlock(block.index));
        item.querySelector('.ocr-block-delete').addEventListener('click', () => deleteOcrBlock(block.index));
        els.ocrBlockList.append(item);
    }
}
async function saveIfDirty() {
    if (!state.dirty || !state.currentDocument)
        return;
    await saveCurrentPage();
}
async function saveCurrentPage() {
    if (!state.currentDocument)
        return;
    state.currentPageData = await window.scrutario.pages.saveCorrection({
        documentId: state.currentDocument.id,
        pageNumber: state.currentPage,
        correctedText: els.correctionEditor.value
    });
    els.correctionEditor.value = state.currentPageData?.corrected_text || state.currentPageData?.ocr_text || '';
    setDirty(false);
    renderReadingText();
}
async function goToPage(pageNumber) {
    if (!state.currentDocument)
        return;
    await saveIfDirty();
    state.currentPage = clampPage(pageNumber, state.currentDocument.page_count || 1);
    els.pageInput.value = String(state.currentPage);
    loadPdfPage();
    await loadPageText();
    updateActionStates();
}
async function openImportDialog() {
    const files = await window.scrutario.documents.openPdfDialog();
    await openImportDialogWithMixedFiles(files);
}
function isPdfFilePath(filePath) {
    return /\.pdf$/i.test(String(filePath || ''));
}
function isImageFilePath(filePath) {
    return /\.(png|jpe?g|jfif|bmp|gif|webp|tiff?|avif|heic|heif)$/i.test(String(filePath || ''));
}
function isDocumentFilePath(filePath) {
    return /\.(txt|md|markdown|csv|tsv|html?|xhtml|rtf|doc|docx|odt|epub)$/i.test(String(filePath || ''));
}
function usesSpecialDocumentImport(files = state.selectedFiles) {
    return (files || []).some((filePath) => isDocumentFilePath(filePath) && !isPdfFilePath(filePath));
}
function selectedDocumentImportMode() {
    return 'layout-pdf';
}
function syncDocumentImportModePanel() {
    state.documentImportMode = 'layout-pdf';
}
async function convertImagesToImportPdf(imagePaths = []) {
    const images = [...new Set((imagePaths || [])
            .map((filePath) => String(filePath || '').trim())
            .filter(isImageFilePath))];
    if (!images.length)
        return null;
    const result = await window.scrutario.images.convertToPdf(images, '', { auto: true });
    if (result?.pdfPath) {
        showToast(`图片已自动组排为 PDF：${result.pageCount || images.length} 页`);
    }
    return result?.pdfPath || null;
}
async function openImportDialogWithMixedFiles(files = []) {
    const paths = (files || [])
        .map((filePath) => String(filePath || '').trim())
        .filter(Boolean);
    const pdfFiles = paths.filter(isPdfFilePath);
    const imageFiles = paths.filter(isImageFilePath);
    const documentFiles = paths.filter(isDocumentFilePath);
    const importFiles = [...pdfFiles, ...documentFiles];
    if (imageFiles.length) {
        try {
            const imagePdfPath = await convertImagesToImportPdf(imageFiles);
            if (imagePdfPath)
                importFiles.push(imagePdfPath);
        }
        catch (error) {
            showError(error, '图片自动转 PDF 失败');
            if (!pdfFiles.length)
                return;
        }
    }
    await openImportDialogWithFiles(importFiles);
}
async function openImportDialogWithFiles(files) {
    setActivePage('reader');
    const importFiles = [...new Set((files || [])
            .map((filePath) => String(filePath || '').trim())
            .filter((filePath) => isPdfFilePath(filePath) || isDocumentFilePath(filePath)))];
    if (!importFiles.length) {
        showToast('请拖入或选择 PDF、图片、Word、文本、EPUB 或其他常见文档');
        return;
    }
    if (usesSpecialDocumentImport(importFiles)) {
        openDocumentConverterDialog(importFiles).catch((error) => showError(error, '准备文档转换能力失败'));
        return;
    }
    await openImportMetadataDialogWithFiles(importFiles);
}
function defaultImportMetadataForFiles(importFiles = []) {
    const firstName = importFiles[0]?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/i, '') || '';
    return {
        title: importFiles.length === 1 ? firstName : '',
        author: '',
        dynasty: '',
        version: '',
        tags: '',
        remarks: ''
    };
}
function normalizeImportMetadata(metadata = {}) {
    return {
        title: String(metadata.title || '').trim(),
        author: String(metadata.author || '').trim(),
        dynasty: String(metadata.dynasty || '').trim(),
        version: String(metadata.version || '').trim(),
        tags: String(metadata.tags || '').trim(),
        remarks: String(metadata.remarks || '').trim()
    };
}
function syncLegacyImportDialogFields(metadata = {}, autoOcr = true) {
    const normalized = normalizeImportMetadata(metadata);
    els.importTitle.value = normalized.title;
    els.importAuthor.value = normalized.author;
    els.importDynasty.value = normalized.dynasty;
    els.importVersion.value = normalized.version;
    els.importTags.value = normalized.tags;
    els.importRemarks.value = normalized.remarks;
    els.autoOcrCheckbox.checked = autoOcr !== false;
}
function collectLegacyImportMetadata() {
    return normalizeImportMetadata({
        title: els.importTitle.value,
        author: els.importAuthor.value,
        dynasty: els.importDynasty.value,
        version: els.importVersion.value,
        tags: els.importTags.value,
        remarks: els.importRemarks.value
    });
}
function finishImportFlow(payload = {}) {
    if (!state.importFlowChild || state.importFlowFinished)
        return;
    state.importFlowFinished = true;
    window.scrutario?.importFlow?.finish?.(payload);
}
async function startImportFlowChild() {
    if (!state.importFlowChild || state.importFlowStarted)
        return;
    state.importFlowStarted = true;
    document.body.classList.add('import-flow-child');
    try {
        const payload = await window.scrutario?.importFlow?.getStartPayload?.();
        const files = Array.isArray(payload?.files) ? payload.files : [];
        if (!files.length) {
            finishImportFlow({ id: 'cancel' });
            return;
        }
        state.importAutoOcr = payload.autoOcr !== false;
        await openImportMetadataDialogWithFiles(files, payload.metadata || null);
    }
    catch (error) {
        showError(error, '导入流程启动失败');
        finishImportFlow({ id: 'cancel' });
    }
}
async function openImportMetadataDialogWithFiles(importFiles, metadata = null) {
    if (!state.importFlowChild && window.scrutario?.importFlow?.show) {
        const result = await window.scrutario.importFlow.show({
            files: importFiles,
            metadata: normalizeImportMetadata(metadata || state.importMetadata || defaultImportMetadataForFiles(importFiles)),
            autoOcr: state.importAutoOcr !== false
        });
        await loadDocuments();
        const targetId = Number(result?.selectedDocumentId || result?.documentIds?.[0] || 0);
        if (targetId)
            await selectDocument(targetId, 1, 'reader');
        return;
    }
    state.selectedFiles = importFiles;
    state.documentImportMode = usesSpecialDocumentImport(importFiles) ? 'layout-pdf' : 'pdf';
    state.importMetadata = normalizeImportMetadata(metadata || state.importMetadata || defaultImportMetadataForFiles(importFiles));
    state.importAutoOcr = state.importAutoOcr !== false;
    els.importFileSummary.textContent = importFiles.length === 1
        ? `已选择：${importFiles[0]}`
        : `已选择 ${importFiles.length} 个文件?导入时会按文件 hash 判断重复，重复资料会自动跳过`;
    syncDocumentImportModePanel();
    syncLegacyImportDialogFields(state.importMetadata, state.importAutoOcr);
    if (!state.importFlowChild && window.scrutario?.importWizard?.show) {
        const result = await window.scrutario.importWizard.show({
            files: importFiles,
            metadata: state.importMetadata,
            autoOcr: state.importAutoOcr
        });
        if (!result || result.id !== 'next')
            return;
        state.importMetadata = normalizeImportMetadata(result.metadata || {});
        state.importAutoOcr = result.autoOcr !== false;
        syncLegacyImportDialogFields(state.importMetadata, state.importAutoOcr);
        await importSelectedFilesWithMetadata(state.importMetadata, {
            autoOcr: state.importAutoOcr,
            closeLegacyDialog: false
        });
        return;
    }
    els.importDialog.showModal();
}
async function importSelectedFilesWithMetadata(metadata = {}, options = {}) {
    if (!state.selectedFiles.length)
        return;
    els.confirmImportButton.disabled = true;
    els.confirmImportButton.textContent = '导入中';
    setOperationProgress({ title: '导入资料', message: '正在准备导入资料', percent: 0 });
    try {
        const imported = await window.scrutario.documents.importPdf({
            files: state.selectedFiles,
            autoOcr: false,
            documentImportMode: usesSpecialDocumentImport() ? 'layout-pdf' : 'pdf',
            ocrOptions: getOcrOptionsFromDialog(),
            metadata: normalizeImportMetadata(metadata)
        });
        if (options.closeLegacyDialog !== false && els.importDialog.open)
            els.importDialog.close();
        await loadDocuments();
        const importedCount = imported.filter((item) => item.id && !item.duplicate && !item.error).length;
        const duplicateCount = imported.filter((item) => item.duplicate).length;
        const errorCount = imported.filter((item) => item.error).length;
        const firstAvailable = imported.find((item) => item.id);
        if (firstAvailable?.id) {
            await selectDocument(firstAvailable.id, 1, 'reader');
        }
        const parts = [];
        if (importedCount)
            parts.push(`已导入 ${importedCount} 份`);
        if (duplicateCount)
            parts.push(`跳过重复 ${duplicateCount} 份`);
        if (errorCount)
            parts.push(`失败 ${errorCount} 份`);
        setOperationProgress({
            title: '导入资料',
            message: parts.join('，') || '没有导入新资料',
            percent: 100,
            done: true
        });
        showToast(parts.join('，') || '没有导入新资料');
        const freshImported = imported.filter((item) => item.id && !item.duplicate && !item.error);
        const ocrReadyImported = freshImported.filter((item) => item.needsOcr !== false);
        const shouldContinueOcr = options.autoOcr !== false;
        if (shouldContinueOcr && ocrReadyImported.length === 1 && state.currentDocument?.id === ocrReadyImported[0].id) {
            state.pendingImportDocumentIds = ocrReadyImported.map((item) => item.id);
            openScanRulesDialog({
                initialRules: smartDefaultScanRules(),
                afterSave: 'ocr'
            });
        }
        else if (shouldContinueOcr && ocrReadyImported.length > 1) {
            state.pendingImportDocumentIds = ocrReadyImported.map((item) => item.id);
            const defaultRules = smartDefaultScanRules();
            for (const item of ocrReadyImported) {
                await window.scrutario.documents.updateScanRules({
                    documentId: item.id,
                    scanRules: defaultRules
                });
            }
            await openOcrProfileDialog({
                documentIds: ocrReadyImported.map((item) => item.id)
            });
        }
        else {
            state.pendingImportDocumentIds = [];
            finishImportFlow({
                id: 'done',
                documentIds: freshImported.map((item) => item.id),
                selectedDocumentId: firstAvailable?.id || 0
            });
        }
    }
    catch (error) {
        setOperationProgress({ title: '导入资料失败', message: friendlyError(error, '导入失败'), percent: 100, done: true });
        showError(error, '导入失败');
    }
    finally {
        els.confirmImportButton.disabled = false;
        els.confirmImportButton.textContent = '下一步';
    }
}
async function confirmImport(event) {
    event.preventDefault();
    state.importMetadata = collectLegacyImportMetadata();
    state.importAutoOcr = els.autoOcrCheckbox.checked;
    const keepFlowAlive = state.importFlowChild;
    if (keepFlowAlive)
        state.wizardStepTransition = true;
    try {
        await importSelectedFilesWithMetadata(state.importMetadata, {
            autoOcr: state.importAutoOcr,
            closeLegacyDialog: true
        });
    }
    finally {
        if (keepFlowAlive)
            state.wizardStepTransition = false;
    }
}
function openDocumentDialog() {
    if (!state.currentDocument)
        return;
    els.documentTitle.value = state.currentDocument.title || '';
    els.documentAuthor.value = state.currentDocument.author || '';
    els.documentDynasty.value = state.currentDocument.dynasty || '';
    els.documentVersion.value = state.currentDocument.version || '';
    els.documentTags.value = state.currentDocument.tags || '';
    els.documentRemarks.value = state.currentDocument.remarks || '';
    els.documentDialog.showModal();
}
async function saveDocumentMetadata(event) {
    event.preventDefault();
    if (!state.currentDocument)
        return;
    els.saveDocumentButton.disabled = true;
    els.saveDocumentButton.textContent = '保存中';
    try {
        const updated = await window.scrutario.documents.updateMetadata({
            documentId: state.currentDocument.id,
            metadata: {
                title: els.documentTitle.value.trim(),
                author: els.documentAuthor.value.trim(),
                dynasty: els.documentDynasty.value.trim(),
                version: els.documentVersion.value.trim(),
                tags: els.documentTags.value.trim(),
                remarks: els.documentRemarks.value.trim()
            }
        });
        els.documentDialog.close();
        await loadDocuments();
        await selectDocument(updated.id, state.currentPage);
        showToast('资料信息已保存');
    }
    catch (error) {
        showError(error, '保存失败');
    }
    finally {
        els.saveDocumentButton.disabled = false;
        els.saveDocumentButton.textContent = '保存';
    }
}
async function deleteCurrentDocument() {
    if (!state.currentDocument)
        return;
    state.selectedDocumentIds.clear();
    state.selectedDocumentIds.add(state.currentDocument.id);
    await deleteSelectedDocuments();
}
async function deleteSelectedDocuments() {
    const ids = [...state.selectedDocumentIds];
    if (!ids.length)
        return;
    const titles = ids
        .map((id) => documentById(id)?.title)
        .filter(Boolean)
        .slice(0, 4)
        .join('、');
    const confirmed = await confirmAppDialog(`确定删除选中的 ${ids.length} 份资料吗？\n\n${titles}${ids.length > 4 ? ' 等' : ''}\n\n只会删除本软件资料库中的 PDF 副本、OCR 文本、校对文本、索引和任务记录，不会删除原始 PDF 文件`);
    if (!confirmed)
        return;
    els.batchDeleteButton.disabled = true;
    els.deleteCurrentDocumentButton.disabled = true;
    try {
        await window.scrutario.documents.deleteMany(ids);
        state.selectedDocumentIds.clear();
        if (state.currentDocument && ids.includes(state.currentDocument.id)) {
            state.currentDocument = null;
            state.currentPageData = null;
            state.currentPage = 1;
            els.currentTitle.textContent = '尚未选择资料';
            els.currentMeta.textContent = '先导入资料，或从左侧资料列表中选择';
            els.pageCountLabel.textContent = '/ 0';
            els.pageInput.value = '1';
            await resetPdfDocument();
            setPdfPreviewStatus('选择一份资料后显示 PDF 原页');
            els.emptyPdf.hidden = false;
            els.correctionEditor.value = '';
            setDirty(false);
            setActivePage('reader');
        }
        await loadDocuments();
        updateActionStates();
        showToast(`已删除 ${ids.length} 份资料`);
    }
    catch (error) {
        showError(error, '删除失败');
    }
    finally {
        els.batchDeleteButton.disabled = false;
        els.deleteCurrentDocumentButton.disabled = false;
    }
}
async function importTextForCurrentDocument() {
    if (!state.currentDocument)
        return;
    await saveIfDirty();
    const updated = await window.scrutario.documents.importTextFile(state.currentDocument.id);
    if (!updated)
        return;
    await loadDocuments();
    await selectDocument(updated.id, state.currentPage);
    showToast('文本已导入并重建索引');
}
async function exportTextForCurrentDocument() {
    if (!state.currentDocument)
        return;
    await saveIfDirty();
    try {
        const exported = await window.scrutario.documents.exportText(state.currentDocument.id);
        if (exported) {
            const formatLabel = {
                text: '纯文本',
                markdown: 'Markdown',
                html: 'HTML',
                pdf: '可搜索 PDF'
            }[exported.format] || '全文';
            showToast(`已导出 ${exported.pageCount} 页${formatLabel}`);
        }
    }
    catch (error) {
        showError(error, '导出失败');
    }
}
async function exportLibraryPackage() {
    try {
        const exported = await window.scrutario.libraryPackage.export();
        if (!exported)
            return;
        showToast(`资料包已导出：${exported.documentCount} 份资料`);
    }
    catch (error) {
        showError(error, '资料包导出失败');
    }
}
async function importLibraryPackage() {
    try {
        const imported = await window.scrutario.libraryPackage.import();
        if (!imported)
            return;
        await loadDocuments();
        showToast(`资料包导入完成：新增 ${imported.imported} 份，跳过重复 ${imported.skipped} 份`);
        if (imported.errors?.length) {
            showToast(`资料包导入完成，但有 ${imported.errors.length} 份资料未导入，请查看日志`);
        }
    }
    catch (error) {
        showError(error, '资料包导入失败');
    }
}
function renderOcrIssuesList() {
    els.ocrIssuesList.replaceChildren();
    if (!state.ocrIssues.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '没有失败页或低置信页';
        els.ocrIssuesList.append(empty);
        return;
    }
    for (const issue of state.ocrIssues) {
        const item = document.createElement('div');
        item.className = 'ocr-issue-item';
        const confidence = Number.isFinite(Number(issue.ocr_confidence))
            ? `置信度 ${Math.round(Number(issue.ocr_confidence) * 100)}%`
            : '无置信度';
        const error = issue.ocr_error ? ` · ${issue.ocr_error}` : '';
        item.innerHTML = `
      <div>
        <strong></strong>
        <span></span>
      </div>
      <button type="button">跳转</button>
    `;
        item.querySelector('strong').textContent = `第 ${issue.page_number} 页 · ${issue.ocr_status === 'failed' ? '识别失败' : '需要检查'}`;
        item.querySelector('span').textContent = `${confidence}${error}`;
        item.querySelector('button').addEventListener('click', () => {
            els.ocrIssuesDialog.close();
            goToPage(issue.page_number);
        });
        els.ocrIssuesList.append(item);
    }
}
async function openOcrIssuesDialog() {
    await loadOcrIssues();
    els.retryPageRanges.value = compressPageRanges(state.ocrIssues.map((issue) => issue.page_number));
    renderOcrIssuesList();
    els.ocrIssuesDialog.showModal();
}
async function runOcrForCurrentDocument(extraOptions = {}) {
    if (!state.currentDocument)
        return;
    if (!extraOptions.skipProfileDialog && !extraOptions.packageId) {
        await openOcrProfileDialog({
            documentIds: [state.currentDocument.id],
            extraOptions
        });
        return;
    }
    await saveIfDirty();
    els.runOcrButton.disabled = true;
    els.runOcrButton.textContent = 'OCR 中';
    if (extraOptions.pageRanges) {
        els.retryIssuesButton.disabled = true;
    }
    try {
        const payload = {
            documentId: state.currentDocument.id,
            extractionMode: 'fullPage',
            parser: 'multi_para',
            angle: true,
            ...extraOptions
        };
        delete payload.skipProfileDialog;
        const updated = await window.scrutario.documents.runOcr(payload);
        await loadDocuments();
        await selectDocument(updated.id, state.currentPage);
        showToast(extraOptions.pageRanges
            ? '指定页已加入 OCR 队列'
            : updated.status === 'ocr_queued' ? 'OCR 已加入队列，可边识别边查看' : 'OCR 已开始，可边识别边查看');
    }
    catch (error) {
        await loadDocuments();
        const cancelled = String(error?.message || '').includes('取消');
        showToast(cancelled ? 'OCR 已取消' : friendlyError(error, 'OCR 失败'));
    }
    finally {
        els.runOcrButton.disabled = false;
        els.runOcrButton.textContent = '重新 OCR';
        updateActionStates();
    }
}
async function retryOcrPageRanges(pageRanges) {
    const ranges = String(pageRanges || '').trim();
    if (!ranges) {
        showToast('请填写要重试的页码');
        return;
    }
    await runOcrForCurrentDocument({
        pageRanges: ranges,
        mergePages: true
    });
    await loadOcrIssues();
    renderOcrIssuesList();
}
async function retryIssuePages() {
    await loadOcrIssues();
    const ranges = compressPageRanges(state.ocrIssues.map((issue) => issue.page_number));
    if (!ranges) {
        showToast('没有需要重试的页');
        return;
    }
    await retryOcrPageRanges(ranges);
}
async function pauseCurrentOcr() {
    if (!state.currentDocument)
        return;
    try {
        await window.scrutario.documents.pauseOcr(state.currentDocument.id);
    }
    catch (error) {
        showError(error, '暂停失败');
    }
}
async function resumeCurrentOcr() {
    if (!state.currentDocument)
        return;
    try {
        await window.scrutario.documents.resumeOcr(state.currentDocument.id);
    }
    catch (error) {
        showError(error, '继续失败');
    }
}
async function togglePauseResumeOcr() {
    const progress = state.currentDocument ? state.ocrProgress[state.currentDocument.id] : null;
    if (String(progress?.stage || '') === 'ocr_paused') {
        await resumeCurrentOcr();
    }
    else {
        await pauseCurrentOcr();
    }
}
async function cancelCurrentOcr() {
    if (!state.currentDocument)
        return;
    const ok = await confirmAppDialog('取消后已保存的页不会删除，未完成页可稍后重试?确定取消？');
    if (!ok)
        return;
    try {
        await window.scrutario.documents.cancelOcr(state.currentDocument.id);
    }
    catch (error) {
        showError(error, '取消失败');
    }
}
function hasImportDrag(event) {
    return [...(event.dataTransfer?.items || [])].some((item) => item.kind === 'file');
}
function setDropOverlayVisible(visible) {
    if (!els.dropOverlay)
        return;
    els.dropOverlay.hidden = !visible;
}
function installPdfDropImport() {
    window.addEventListener('dragenter', (event) => {
        if (!hasImportDrag(event))
            return;
        event.preventDefault();
        state.dragDepth += 1;
        setDropOverlayVisible(true);
    });
    window.addEventListener('dragover', (event) => {
        if (!hasImportDrag(event))
            return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (event) => {
        if (!hasImportDrag(event))
            return;
        state.dragDepth = Math.max(0, state.dragDepth - 1);
        if (!state.dragDepth)
            setDropOverlayVisible(false);
    });
    window.addEventListener('drop', async (event) => {
        if (!hasImportDrag(event))
            return;
        event.preventDefault();
        state.dragDepth = 0;
        setDropOverlayVisible(false);
        const files = Array.from(event.dataTransfer.files || [])
            .map((file) => file.path)
            .filter(Boolean);
        await openImportDialogWithMixedFiles(files);
    });
}
async function executeSearch(query) {
    const trimmed = query.trim();
    if (!trimmed) {
        renderResults([], null, '');
        return;
    }
    els.resultCount.textContent = '检索中';
    if (els.searchResultsPanel)
        els.searchResultsPanel.hidden = false;
    try {
        const start = performance.now();
        const allowedIds = activeCategoryDocumentIds();
        const results = await window.scrutario.search.query({
            query: trimmed,
            limit: 100,
            mode: els.searchModeSelect.value,
            documentIds: allowedIds ? [...allowedIds] : []
        });
        const scopedResults = allowedIds
            ? results.filter((result) => allowedIds.has(Number(result.document_id)))
            : results;
        const ms = Math.round(performance.now() - start);
        renderResults(scopedResults, ms, trimmed);
    }
    catch (error) {
        renderResults([], null, trimmed);
        showError(error, '检索失败');
    }
}
async function runSearch(query) {
    state.pendingSearchQuery = String(query || '').trim();
    if (state.searchRunning)
        return state.searchRunning;
    state.searchRunning = (async () => {
        while (state.pendingSearchQuery !== null) {
            const nextQuery = state.pendingSearchQuery;
            state.pendingSearchQuery = null;
            await executeSearch(nextQuery);
        }
    })().finally(() => {
        state.searchRunning = null;
    });
    return state.searchRunning;
}
function scheduleSearch() {
    clearTimeout(state.searchTimer);
    const query = els.searchInput.value.trim();
    if (!query) {
        renderResults([], null, '');
        return;
    }
    setRailMode('search');
    els.libraryRail.classList.add('searching');
    if (els.searchResultsPanel)
        els.searchResultsPanel.hidden = false;
    els.resultCount.textContent = '检索中';
    state.searchTimer = setTimeout(() => runSearch(query), 120);
}
function renderResults(results, elapsedMs = null, query = '') {
    const activeQuery = String(query || els.searchInput.value || '').trim();
    els.libraryRail.classList.toggle('searching', Boolean(activeQuery));
    if (els.searchResultsPanel)
        els.searchResultsPanel.hidden = !activeQuery;
    if (!activeQuery) {
        els.resultCount.textContent = '0 条结果';
        els.resultsList.replaceChildren();
        updateSelectionBar();
        return;
    }
    updateSelectionBar();
    const suffix = Number.isFinite(elapsedMs) ? ` · ${elapsedMs}ms` : '';
    els.resultCount.textContent = `${results.length} 条结果${suffix}`;
    els.resultsList.replaceChildren();
    if (!results.length) {
        const empty = document.createElement('div');
        empty.className = 'ocr-block-empty';
        empty.textContent = '没有匹配结果';
        els.resultsList.append(empty);
        return;
    }
    for (const result of results) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'result-item';
        button.innerHTML = `
      <div class="result-title"></div>
      <div class="result-meta"></div>
      <div class="result-snippet"></div>
    `;
        appendHighlightedText(button.querySelector('.result-title'), result.title, activeQuery);
        const pageLabel = result.page_number
            ? result.page_end && result.page_end !== result.page_number
                ? `第 ${result.page_number}-${result.page_end} 页`
                : `第 ${result.page_number} 页`
            : '资料信息';
        const meta = [result.match_type, pageLabel, result.dynasty, result.author, result.version, result.tags].filter(Boolean).join(' · ');
        button.querySelector('.result-meta').textContent = meta;
        appendHighlightedText(button.querySelector('.result-snippet'), result.snippet, activeQuery);
        button.addEventListener('click', async () => {
            await selectDocument(result.document_id, result.page_number, 'reader');
            highlightTextInEditor(activeQuery);
        });
        els.resultsList.append(button);
    }
}
els.globalImportButton.addEventListener('click', openImportDialog);
els.analysisButton?.addEventListener('click', () => leaveSettingsWithPrompt('reader'));
els.libraryCollapseButton?.addEventListener('click', toggleLibraryCollapse);
els.railSearchTab?.addEventListener('click', () => {
    setRailMode('search');
    els.searchInput?.focus();
});
els.railCategoryTab?.addEventListener('click', () => setRailMode('category'));
els.railBookmarksTab?.addEventListener('click', () => {
    setRailMode('bookmarks');
    els.bookmarkSearchInput?.focus();
});
els.settingsButton.addEventListener('click', () => setActivePage('settings'));
els.saveSettingsTopButton?.addEventListener('click', saveSettingsChanges);
els.exitSettingsTopButton?.addEventListener('click', exitSettingsPage);
els.backToReaderButton?.addEventListener('click', exitSettingsPage);
els.settingsLeaveStayButton?.addEventListener('click', () => {
    closeSettingsLeaveDialog();
    clearPendingKeyCapture();
});
els.settingsLeaveDiscardButton?.addEventListener('click', () => finishSettingsLeave({ discard: true }));
els.settingsLeaveSaveButton?.addEventListener('click', () => finishSettingsLeave({ save: true }));
els.settingsLeaveDialog?.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeSettingsLeaveDialog();
    clearPendingKeyCapture();
});
els.themeToggleButton?.addEventListener('click', toggleTheme);
els.saveUpdateSettingsButton?.addEventListener('click', saveAppUpdateSettings);
els.updateEnabled?.addEventListener('change', saveAppUpdateSettings);
els.checkUpdatesButton?.addEventListener('click', checkAppUpdates);
els.downloadUpdateButton?.addEventListener('click', downloadAppUpdate);
els.operationProgressPauseButton?.addEventListener('click', handleOperationProgressPause);
els.operationProgressCancelButton?.addEventListener('click', handleOperationProgressCancel);
els.installUpdateButton?.addEventListener('click', installAppUpdate);
els.updatePromptLaterButton?.addEventListener('click', () => els.updatePromptDialog?.close());
els.updatePromptSkipAllButton?.addEventListener('click', () => skipAllAvailableUpdates().catch((error) => showError(error, '跳过更新失败')));
els.updatePromptInstallAllButton?.addEventListener('click', () => installAllAvailableUpdates().catch((error) => showError(error, '更新失败')));
els.importLibraryPackageButton.addEventListener('click', importLibraryPackage);
els.exportLibraryPackageButton.addEventListener('click', exportLibraryPackage);
els.moreImportDocumentButton?.addEventListener('click', openImportDialog);
els.moreImportLibraryPackageButton?.addEventListener('click', importLibraryPackage);
els.moreExportLibraryPackageButton?.addEventListener('click', exportLibraryPackage);
els.toolbarMorePopover?.addEventListener('click', (event) => {
    if (event.target?.closest('button')) {
        setTimeout(() => {
            if (els.toolbarMoreMenu)
                els.toolbarMoreMenu.open = false;
        }, 0);
    }
});
els.toolbarMoreMenu?.addEventListener('toggle', () => {
    if (els.toolbarMoreMenu.open)
        requestAnimationFrame(positionToolbarMoreMenu);
});
window.addEventListener('resize', positionToolbarMoreMenu);
for (const button of els.navButtons) {
    button.addEventListener('click', () => setActivePage(button.dataset.page));
}
els.importForm.addEventListener('submit', confirmImport);
els.closeImportButton?.addEventListener('click', () => els.importDialog.close());
els.cancelImportButton.addEventListener('click', () => els.importDialog.close());
els.importDialog?.addEventListener('close', () => {
    if (state.wizardStepTransition)
        return;
    finishImportFlow({ id: 'cancel' });
});
els.documentConverterForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    continueDocumentConverterImport();
});
els.closeDocumentConverterButton?.addEventListener('click', () => els.documentConverterDialog?.close());
els.cancelDocumentConverterButton?.addEventListener('click', () => els.documentConverterDialog?.close());
els.documentInfoButton.addEventListener('click', openDocumentDialog);
els.documentForm.addEventListener('submit', saveDocumentMetadata);
els.cancelDocumentButton.addEventListener('click', () => els.documentDialog.close());
els.deleteCurrentDocumentButton.addEventListener('click', deleteCurrentDocument);
els.batchDeleteButton.addEventListener('click', deleteSelectedDocuments);
els.closeFileInfoButton.addEventListener('click', () => els.fileInfoDialog.close());
els.bookmarkForm?.addEventListener('submit', saveBookmarkFromDialog);
els.cancelBookmarkButton?.addEventListener('click', () => els.bookmarkDialog?.close());
els.addBookmarkButton?.addEventListener('click', () => openBookmarkDialog());
els.importTextButton.addEventListener('click', importTextForCurrentDocument);
els.runOcrButton.addEventListener('click', beginOcrWithRuleReview);
els.pauseOcrButton.addEventListener('click', togglePauseResumeOcr);
els.resumeOcrButton.addEventListener('click', resumeCurrentOcr);
els.cancelOcrButton.addEventListener('click', cancelCurrentOcr);
els.scanRulesButton.addEventListener('click', openScanRulesDialog);
els.exportTextButton.addEventListener('click', exportTextForCurrentDocument);
els.readerFullscreenButton?.addEventListener('click', toggleReaderFullscreen);
els.immersiveReaderButton?.addEventListener('click', toggleImmersiveReader);
els.exitImmersiveButton?.addEventListener('click', exitImmersiveReader);
els.immersiveFullscreenButton?.addEventListener('click', toggleReaderFullscreen);
els.immersiveCanvasGrid?.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
});
els.immersiveCanvasGrid?.addEventListener('drop', (event) => {
    if (event.target?.closest?.('.immersive-pane, .immersive-drop-zone'))
        return;
    handleImmersiveDrop(event, null).catch((error) => showError(error, '沉浸式分屏打开失败'));
});
els.ocrIssuesButton.addEventListener('click', openOcrIssuesDialog);
els.retryIssuesButton.addEventListener('click', retryIssuePages);
for (const button of els.ocrModeButtons || []) {
    button.addEventListener('click', () => setOcrRunMode(button.dataset.ocrMode));
}
els.readModeTab.addEventListener('click', () => setTextMode('read'));
els.correctionTab.addEventListener('click', () => setTextMode('correction'));
els.blocksTab.addEventListener('click', () => setTextMode('blocks'));
els.localOcrButton.addEventListener('click', () => {
    setTextMode('correction');
    setLocalOcrSelecting(true);
    showToast('在左侧 PDF 原页上拖拽框选识别范围');
});
els.cancelLocalOcrButton.addEventListener('click', () => setLocalOcrSelecting(false));
els.scanRulesForm.addEventListener('submit', saveScanRules);
els.ocrProfileForm.addEventListener('submit', startSelectedOcrProfile);
els.toggleLocalOcrModelsButton?.addEventListener('click', () => {
    if (!els.localOcrModelList)
        return;
    els.localOcrModelList.hidden = !els.localOcrModelList.hidden;
    renderLocalOcrModels();
});
els.cancelOcrProfileButton.addEventListener('click', async () => {
    if (state.pendingImportDocumentIds.length) {
        state.wizardStepTransition = true;
        els.ocrProfileDialog.close();
        const firstId = state.pendingImportDocumentIds[0];
        if (firstId) {
            await selectDocument(firstId, state.currentPage || 1, 'reader');
            openScanRulesDialog({
                initialRules: state.currentDocument?.scan_rules || smartDefaultScanRules(),
                afterSave: 'ocr'
            });
        }
        state.wizardStepTransition = false;
        return;
    }
    els.ocrProfileDialog.close();
});
els.manageOcrPackagesButton.addEventListener('click', () => {
    importOfflineOcrPackage();
});
els.cancelScanRulesButton.addEventListener('click', async () => {
    if (state.scanRulesAfterSave === 'ocr') {
        state.scanRulesAfterSave = null;
        state.wizardStepTransition = true;
        els.scanRulesDialog.close();
        await cleanupPendingImport('已返回导入资料步骤');
        if (state.selectedFiles.length) {
            els.confirmImportButton.textContent = '下一步';
            await openImportMetadataDialogWithFiles(state.selectedFiles, state.importMetadata);
        }
        state.wizardStepTransition = false;
        return;
    }
    state.scanRulesAfterSave = null;
    els.saveScanRulesButton.textContent = '保存';
    els.scanRulesDialog.close();
});
els.scanRulesDialog.addEventListener('close', () => {
    if (state.wizardStepTransition)
        return;
    if (state.scanRulesAfterSave === 'ocr') {
        const documentIds = [...state.pendingImportDocumentIds];
        state.scanRulesAfterSave = null;
        state.pendingImportDocumentIds = [];
        finishImportFlow({ id: 'cancel', documentIds, selectedDocumentId: documentIds[0] || 0 });
        els.saveScanRulesButton.textContent = '保存';
        els.cancelScanRulesButton.textContent = '关闭';
        showToast('已关闭 OCR 配置，资料已保留，不会加入 OCR 队列');
    }
});
els.ocrProfileDialog.addEventListener('close', () => {
    if (state.wizardStepTransition)
        return;
    if (state.pendingImportDocumentIds.length) {
        const documentIds = [...state.pendingImportDocumentIds];
        state.pendingImportDocumentIds = [];
        finishImportFlow({ id: 'cancel', documentIds, selectedDocumentId: documentIds[0] || 0 });
        showToast('已关闭 OCR 方案选择，资料已保留，不会加入 OCR 队列');
    }
});
els.smartRuleButton.addEventListener('click', applySmartRulePreset);
els.clearRegionsButton.addEventListener('click', () => {
    if (!state.scanRulesEditing)
        return;
    rememberScanRuleState();
    getActiveScanProfile().regions = [];
    state.selectedScanRegionId = null;
    markActiveProfilePendingApply();
    renderScanRules();
});
els.excludeKeyButton.addEventListener('click', () => {
    state.awaitingExcludeKey = true;
    state.awaitingInsideKey = false;
    state.awaitingInfoKey = false;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingBookmarkKey = false;
    syncSettingsControls();
});
els.insideKeyButton.addEventListener('click', () => {
    state.awaitingInsideKey = true;
    state.awaitingExcludeKey = false;
    state.awaitingInfoKey = false;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingBookmarkKey = false;
    syncSettingsControls();
});
els.infoKeyButton?.addEventListener('click', () => {
    state.awaitingInfoKey = true;
    state.awaitingExcludeKey = false;
    state.awaitingInsideKey = false;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingBookmarkKey = false;
    syncSettingsControls();
});
els.trainingConsoleKeyButton?.addEventListener('click', () => {
    state.awaitingTrainingConsoleKey = true;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingExcludeKey = false;
    state.awaitingInsideKey = false;
    state.awaitingInfoKey = false;
    state.awaitingBookmarkKey = false;
    syncSettingsControls();
});
els.trainingCaptureKeyButton?.addEventListener('click', () => {
    state.awaitingTrainingCaptureKey = true;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingExcludeKey = false;
    state.awaitingInsideKey = false;
    state.awaitingInfoKey = false;
    state.awaitingBookmarkKey = false;
    syncSettingsControls();
});
els.bookmarkKeyButton?.addEventListener('click', () => {
    state.awaitingBookmarkKey = true;
    state.awaitingTrainingCaptureKey = false;
    state.awaitingTrainingConsoleKey = false;
    state.awaitingExcludeKey = false;
    state.awaitingInsideKey = false;
    state.awaitingInfoKey = false;
    syncSettingsControls();
});
els.ruleInfoOpacity?.addEventListener('input', () => {
    saveRuleInfoOpacity(Number(els.ruleInfoOpacity.value || 70) / 100);
    updateRuleInfoTooltip();
});
els.scanRulesEnabled.addEventListener('change', () => {
    if (state.scanRulesEditing)
        state.scanRulesEditing.enabled = els.scanRulesEnabled.checked;
});
els.scanRuleProfileSelect.addEventListener('change', () => {
    setActiveScanProfile(Number(els.scanRuleProfileSelect.value || 0));
});
els.addScanRuleProfileButton.addEventListener('click', () => {
    if (!state.scanRulesEditing)
        return;
    syncActiveScanProfileFromFields();
    rememberScanRuleState();
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    const nextIndex = rules.profiles.length + 1;
    rules.profiles.push({
        id: `profile-${Date.now()}-${nextIndex}`,
        name: `规则 ${nextIndex}`,
        action: 'scan',
        scope: 'current',
        currentPage: state.currentPage,
        ranges: '',
        periodStart: 1,
        periodStep: 2,
        direction: normalizeDirectionValue(els.scanRuleDirection.value),
        applied: false,
        priority: 0,
        autoOrder: true,
        regions: []
    });
    state.scanProfileIndex = rules.profiles.length - 1;
    state.selectedScanRegionId = null;
    syncScanProfileFields();
    renderScanRules();
});
els.copyScanRuleProfileButton.addEventListener('click', () => {
    if (!state.scanRulesEditing)
        return;
    syncActiveScanProfileFromFields();
    rememberScanRuleState();
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    const source = getActiveScanProfile();
    const nextIndex = rules.profiles.length + 1;
    const copy = cloneScanRules(source);
    copy.id = `profile-${Date.now()}-${nextIndex}`;
    copy.name = `${source.name || '规则'} 副本`;
    copy.applied = false;
    copy.priority = 0;
    copy.regions = (source.regions || []).map((region, index) => ({
        ...region,
        id: `region-${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`,
        order: index + 1,
        layer: index + 1
    }));
    rules.profiles.push(copy);
    state.scanProfileIndex = rules.profiles.length - 1;
    state.selectedScanRegionId = null;
    syncScanProfileFields();
    renderScanRules();
});
els.exportScanRuleTemplateButton.addEventListener('click', async () => {
    if (!state.scanRulesEditing)
        return;
    syncActiveScanProfileFromFields();
    try {
        const result = await window.scrutario.documents.exportScanRuleTemplate(state.scanRulesEditing);
        if (result)
            showToast('扫描规则模板已保存');
    }
    catch (error) {
        showError(error, '保存扫描规则模板失败');
    }
});
els.importScanRuleTemplateButton.addEventListener('click', async () => {
    try {
        const imported = await window.scrutario.documents.importScanRuleTemplate();
        if (!imported)
            return;
        rememberScanRuleState();
        state.scanRulesEditing = ensureScanRuleProfiles(cloneScanRules(imported));
        state.scanProfileIndex = state.scanRulesEditing.profiles.length ? 0 : -1;
        state.selectedScanRegionId = null;
        syncScanProfileFields();
        renderScanRules();
        showToast('扫描规则模板已导入');
    }
    catch (error) {
        showError(error, '导入扫描规则模板失败');
    }
});
els.deleteScanRuleProfileButton.addEventListener('click', () => {
    if (!state.scanRulesEditing)
        return;
    const rules = ensureScanRuleProfiles(state.scanRulesEditing);
    if (state.scanProfileIndex < 0 || !rules.profiles.length)
        return;
    rememberScanRuleState();
    rules.profiles.splice(state.scanProfileIndex, 1);
    rules.profiles.forEach((profile, index) => {
        profile.name = profile.name || `规则 ${index + 1}`;
    });
    state.scanProfileIndex = rules.profiles.length ? Math.max(0, state.scanProfileIndex - 1) : -1;
    state.selectedScanRegionId = null;
    syncScanProfileFields();
    renderScanRules();
});
els.applyScanRuleProfileButton.addEventListener('click', applyActiveRuleProfile);
els.unapplyScanRuleProfileButton.addEventListener('click', unapplyActiveRuleProfile);
els.scanRuleAction.addEventListener('change', () => {
    syncActiveScanProfileFromFields();
    markActiveProfilePendingApply();
    renderRulePageOverview();
});
els.scanRuleName.addEventListener('input', () => {
    syncActiveScanProfileFromFields();
    renderScanRuleProfileSelect();
    renderRulePageOverview();
});
els.scanRuleColor.addEventListener('input', () => {
    syncActiveScanProfileFromFields();
    markActiveProfilePendingApply();
    renderScanRules();
});
els.scanRuleScope.addEventListener('change', () => {
    syncActiveScanProfileFromFields();
    syncScanRuleScopeControls();
    markActiveProfilePendingApply();
    renderRulePageOverview();
});
els.scanRuleRanges.addEventListener('input', () => {
    syncActiveScanProfileFromFields();
    markActiveProfilePendingApply();
    renderRulePageOverview();
});
els.scanRulePeriodStart.addEventListener('input', () => {
    syncActiveScanProfileFromFields();
    markActiveProfilePendingApply();
    renderRulePageOverview();
});
els.scanRulePeriodStep.addEventListener('input', () => {
    syncActiveScanProfileFromFields();
    markActiveProfilePendingApply();
    renderRulePageOverview();
});
els.scanRuleDirection.addEventListener('change', () => {
    if (state.scanRulesEditing) {
        const profile = getActiveScanProfile();
        profile.direction = normalizeDirectionValue(els.scanRuleDirection.value);
        profile.autoOrder = true;
        for (const region of profile.regions || []) {
            if (!region.direction)
                region.direction = profile.direction;
        }
        markActiveProfilePendingApply();
        renderScanRules();
    }
});
const WINDOW_DRAG_HANDLE_SELECTOR = [
    '#windowDragStrip',
    '.window-drag-strip',
    '.topbar',
    '.document-strip',
    '.reader-toolbar',
    '.manager-header',
    '.immersive-topbar'
].join(',');
const WINDOW_DRAG_BLOCK_SELECTOR = [
    'button',
    'input',
    'select',
    'textarea',
    'summary',
    'details',
    'a',
    'label',
    'dialog',
    '[role="button"]',
    '[contenteditable="true"]',
    '.current-tools',
    '.reader-actions',
    '.toolbar-card',
    '.settings-header-actions',
    '.immersive-actions',
    '.toolbar-more-popover'
].join(',');
function windowDragPayload(event) {
    return {
        screenX: Number(event.screenX),
        screenY: Number(event.screenY)
    };
}
function canStartNativeWindowDrag(event) {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey)
        return false;
    const target = event.target;
    if (!target?.closest)
        return false;
    if (target.closest(WINDOW_DRAG_BLOCK_SELECTOR))
        return false;
    return Boolean(target.closest(WINDOW_DRAG_HANDLE_SELECTOR));
}
function flushNativeWindowDragMove() {
    const drag = state.nativeWindowDrag;
    if (!drag)
        return;
    drag.raf = 0;
    if (!drag.pending)
        return;
    window.scrutario?.app?.windowDrag?.move(drag.pending);
    drag.pending = null;
}
function moveNativeWindowDrag(event) {
    const drag = state.nativeWindowDrag;
    if (!drag || drag.pointerId !== event.pointerId)
        return;
    drag.pending = windowDragPayload(event);
    if (!drag.raf)
        drag.raf = requestAnimationFrame(flushNativeWindowDragMove);
    event.preventDefault();
}
function endNativeWindowDrag(event) {
    const drag = state.nativeWindowDrag;
    if (!drag || (event?.pointerId && drag.pointerId !== event.pointerId))
        return;
    if (drag.raf)
        cancelAnimationFrame(drag.raf);
    if (drag.pending)
        window.scrutario?.app?.windowDrag?.move(drag.pending);
    state.nativeWindowDrag = null;
    window.scrutario?.app?.windowDrag?.end();
    window.removeEventListener('pointermove', moveNativeWindowDrag, true);
    window.removeEventListener('pointerup', endNativeWindowDrag, true);
    window.removeEventListener('pointercancel', endNativeWindowDrag, true);
    event?.preventDefault?.();
}
function startNativeWindowDrag(event) {
    if (!canStartNativeWindowDrag(event))
        return;
    state.nativeWindowDrag = {
        pointerId: event.pointerId,
        raf: 0,
        pending: null
    };
    window.scrutario?.app?.windowDrag?.start(windowDragPayload(event));
    window.addEventListener('pointermove', moveNativeWindowDrag, true);
    window.addEventListener('pointerup', endNativeWindowDrag, true);
    window.addEventListener('pointercancel', endNativeWindowDrag, true);
    event.preventDefault();
}
document.addEventListener('pointerdown', startNativeWindowDrag, true);
els.ruleCanvas.addEventListener('pointerdown', startRuleDraw);
els.ruleCanvas.addEventListener('pointermove', moveRuleDraw);
els.ruleCanvas.addEventListener('pointermove', (event) => {
    state.ruleHoverPoint = { x: event.clientX, y: event.clientY };
    state.scanRegionHoverId = regionIdAtViewportPoint(state.ruleHoverPoint) || state.scanRegionHoverId;
    updateRuleInfoTooltip(event);
});
els.ruleCanvas.addEventListener('pointerup', endRuleDraw);
els.ruleCanvas.addEventListener('pointercancel', () => {
    state.scanDraft = null;
    state.rulePanDrag = null;
    state.ruleBoxEdit = null;
    els.ruleCanvas.classList.remove('panning');
    renderScanRules();
});
els.ruleCanvas.addEventListener('wheel', zoomRuleCanvas, { passive: false });
els.ruleCanvas.addEventListener('contextmenu', openRuleCanvasContextMenu);
els.rulePreviewPrevPage.addEventListener('click', () => setRulePreviewPage((state.rulePreviewPage || 1) - 1));
els.rulePreviewNextPage.addEventListener('click', () => setRulePreviewPage((state.rulePreviewPage || 1) + 1));
els.rulePreviewPageInput.addEventListener('change', () => setRulePreviewPage(els.rulePreviewPageInput.value));
els.rulePreviewZoomReset.addEventListener('click', resetRuleZoom);
els.rulePageSearch.addEventListener('input', renderRulePageOverview);
els.rulePageFilter.addEventListener('change', renderRulePageOverview);
function handlePdfLayerPointerDown(event) {
    if (event.target?.closest?.('.training-capture-actions'))
        return;
    if (startTrainingCaptureEdit(event))
        return;
    if (startTrainingCapture(event))
        return;
    if (startLocalOcrSelection(event))
        return;
    startPdfPan(event);
}
function handlePdfLayerPointerMove(event) {
    if (movePdfPan(event))
        return;
    if (moveTrainingCapture(event))
        return;
    moveLocalOcrSelection(event);
}
function handlePdfLayerPointerUp(event) {
    if (endPdfPan(event))
        return;
    if (finishTrainingCapture(event))
        return;
    finishLocalOcrSelection(event);
}
function handlePdfLayerPointerCancel() {
    endPdfPan();
    state.trainingCaptureDrag = null;
    setLocalOcrSelecting(false);
    renderOcrBlocks();
}
els.pdfHighlightLayer.addEventListener('pointerdown', handlePdfLayerPointerDown);
els.pdfHighlightLayer.addEventListener('pointermove', handlePdfLayerPointerMove);
els.pdfHighlightLayer.addEventListener('pointerup', handlePdfLayerPointerUp);
els.pdfHighlightLayer.addEventListener('pointercancel', handlePdfLayerPointerCancel);
els.pdfHighlightLayer.addEventListener('wheel', zoomPdfPreview, { passive: false });
els.pdfFrame.addEventListener('pointerdown', (event) => {
    if (event.target !== els.pdfFrame && event.target !== els.pdfCanvas)
        return;
    handlePdfLayerPointerDown(event);
});
els.pdfFrame.addEventListener('pointermove', handlePdfLayerPointerMove);
els.pdfFrame.addEventListener('pointerup', handlePdfLayerPointerUp);
els.pdfFrame.addEventListener('pointercancel', handlePdfLayerPointerCancel);
els.pdfFrame.addEventListener('wheel', zoomPdfPreview, { passive: false });
els.pdfZoomResetButton.addEventListener('click', resetPdfZoom);
els.proofreadResizer.addEventListener('pointerdown', startProofreadResize);
els.proofreadResizer.addEventListener('pointermove', moveProofreadResize);
els.proofreadResizer.addEventListener('pointerup', endProofreadResize);
els.proofreadResizer.addEventListener('pointercancel', endProofreadResize);
els.refreshOcrPackagesButton.addEventListener('click', () => renderOcrPackages().catch((error) => showError(error, '刷新识别能力失败')));
els.importOfflineOcrPackageButton.addEventListener('click', importOfflineOcrPackage);
els.refreshConverterPackagesButton?.addEventListener('click', () => refreshDocumentConverters().catch((error) => showError(error, '刷新文档转换能力失败')));
els.importOfflineConverterPackageButton?.addEventListener('click', importOfflineDocumentConverter);
els.exportOfflineConverterPackageButton?.addEventListener('click', exportOfflineDocumentConverter);
els.refreshTrainingPackagesButton?.addEventListener('click', () => refreshTrainingPackages().catch((error) => showError(error, '刷新训练能力失败')));
els.installTrainingPackageButton?.addEventListener('click', installTrainingPackage);
els.importOfflineTrainingPackageButton?.addEventListener('click', importOfflineTrainingPackage);
els.exportOfflineTrainingPackageButton?.addEventListener('click', exportOfflineTrainingPackage);
els.selfTestTrainingPackageButton?.addEventListener('click', selfTestTrainingPackage);
els.openDataFolderButton.addEventListener('click', async () => {
    if (!state.appPaths)
        await refreshStoragePaths();
    openPath(state.appPaths.userData);
});
els.openTrainingPackageDirButton?.addEventListener('click', async () => {
    if (!state.appPaths)
        await refreshStoragePaths();
    openPath(state.appPaths.trainingPackages);
});
els.clearTrainingPackageCacheButton?.addEventListener('click', async () => {
    try {
        await window.scrutario.training.packages.clearCache();
        showToast('训练能力下载缓存已清理');
    }
    catch (error) {
        showError(error, '训练能力缓存清理失败');
    }
});
els.openOcrPackageDirButton.addEventListener('click', async () => {
    if (!state.appPaths)
        await refreshStoragePaths();
    openPath(state.appPaths.ocrPackages);
});
els.openOcrDownloadDirButton.addEventListener('click', async () => {
    if (!state.appPaths)
        await refreshStoragePaths();
    openPath(state.appPaths.ocrDownloads);
});
els.refreshLogsButton.addEventListener('click', () => refreshLogs().catch((error) => showError(error, '刷新日志失败')));
els.openLogFolderButton.addEventListener('click', () => openLogFolder().catch((error) => showError(error, '打开日志目录失败')));
els.clearOldLogsButton.addEventListener('click', clearOldLogs);
els.clearOcrCacheButton.addEventListener('click', clearOcrDownloadCache);
els.closeOcrIssuesButton.addEventListener('click', () => els.ocrIssuesDialog.close());
els.retryPageRangesButton.addEventListener('click', () => retryOcrPageRanges(els.retryPageRanges.value));
els.trainingHomeButton?.addEventListener('click', openTrainingDialog);
els.closeTrainingButton?.addEventListener('click', () => els.trainingDialog?.close());
els.minimizeTrainingButton?.addEventListener('click', () => setTrainingWindowMinimized(!state.trainingWindow.minimized));
els.trainingDialog?.querySelector('.training-dialog-header')?.addEventListener('pointerdown', startTrainingWindowDrag);
els.trainingDialog?.querySelector('.training-dialog-header')?.addEventListener('pointermove', moveTrainingWindowDrag);
els.trainingDialog?.querySelector('.training-dialog-header')?.addEventListener('pointerup', endTrainingWindowDrag);
els.trainingDialog?.querySelector('.training-dialog-header')?.addEventListener('pointercancel', endTrainingWindowDrag);
els.trainingNoticeInstallButton?.addEventListener('click', installTrainingPackage);
els.trainingNoticeImportButton?.addEventListener('click', importOfflineTrainingPackage);
els.trainingNoticeSettingsButton?.addEventListener('click', () => {
    els.trainingDialog?.close();
    setActivePage('settings');
    setSettingsSection('training');
    els.settingsTrainingCard?.scrollIntoView({ block: 'start' });
});
els.trainingDatasetSelect?.addEventListener('change', () => selectTrainingDataset(els.trainingDatasetSelect.value).catch((error) => showError(error, '训练集切换失败')));
els.newDatasetButton?.addEventListener('click', () => createTrainingDataset().catch((error) => showError(error, '新建训练集失败')));
els.saveDatasetButton?.addEventListener('click', () => saveTrainingDatasetMeta().catch((error) => showError(error, '训练集保存失败')));
els.importDatasetButton?.addEventListener('click', importTrainingDataset);
els.exportDatasetButton?.addEventListener('click', exportTrainingDataset);
els.openTrainingFolderButton?.addEventListener('click', async () => {
    if (!state.appPaths)
        await refreshStoragePaths();
    openPath(state.appPaths.training);
});
els.trainingBaseModelSelect?.addEventListener('change', updateTrainingBaseModelHint);
els.addTrainingSampleButton?.addEventListener('click', () => addTrainingSample().catch((error) => showError(error, '新增训练样本失败')));
els.submitTrainingButton?.addEventListener('click', submitTrainingTask);
els.cancelTrainingTaskButton?.addEventListener('click', cancelTrainingTask);
els.importTrainedModelButton?.addEventListener('click', importTrainedModel);
els.backupSelectedTrainingModelButton?.addEventListener('click', () => backupTrainingModel());
els.trainingDialog?.addEventListener('paste', (event) => {
    handleTrainingPaste(event).catch((error) => showError(error, '粘贴训练截图失败'));
});
els.trainingDialog?.addEventListener('cancel', (event) => {
    event.preventDefault();
});
els.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    setRailMode('search');
    runSearch(els.searchInput.value);
});
els.searchInput.addEventListener('input', scheduleSearch);
els.searchModeSelect.addEventListener('change', () => {
    setRailMode('search');
    runSearch(els.searchInput.value);
});
els.bookmarkSearchForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    setRailMode('bookmarks');
    refreshBookmarks(els.bookmarkSearchInput?.value || '').catch((error) => showError(error, '书签搜索失败'));
});
els.bookmarkSearchInput?.addEventListener('input', () => {
    clearTimeout(els.bookmarkSearchInput.searchTimer);
    els.bookmarkSearchInput.searchTimer = setTimeout(() => {
        refreshBookmarks(els.bookmarkSearchInput.value).catch((error) => showError(error, '书签搜索失败'));
    }, 120);
});
els.categoryFieldSelect?.addEventListener('change', () => {
    setRailMode('category');
    state.categoryField = els.categoryFieldSelect.value;
    state.activeCategoryKey = '';
    state.selectedDocumentIds.clear();
    persistCategoryState();
    renderDocuments();
    if (els.searchInput.value.trim())
        runSearch(els.searchInput.value).catch((error) => showError(error, '检索失败'));
});
els.categoryFuzzyToggle?.addEventListener('change', () => {
    setRailMode('category');
    state.categoryFuzzy = Boolean(els.categoryFuzzyToggle.checked);
    state.activeCategoryKey = '';
    state.selectedDocumentIds.clear();
    persistCategoryState();
    renderDocuments();
    if (els.searchInput.value.trim())
        runSearch(els.searchInput.value).catch((error) => showError(error, '检索失败'));
});
els.categoryClearButton?.addEventListener('click', () => {
    setRailMode('category');
    state.categoryField = '';
    state.activeCategoryKey = '';
    if (els.categoryFieldSelect)
        els.categoryFieldSelect.value = '';
    persistCategoryState();
    renderDocuments();
    if (els.searchInput.value.trim())
        runSearch(els.searchInput.value).catch((error) => showError(error, '检索失败'));
});
els.prevPageButton.addEventListener('click', () => goToPage(state.currentPage - 1));
els.nextPageButton.addEventListener('click', () => goToPage(state.currentPage + 1));
els.pageInput.addEventListener('change', () => goToPage(els.pageInput.value));
els.savePageButton.addEventListener('click', saveCurrentPage);
els.correctionEditor.addEventListener('input', () => {
    if (state.textMode !== 'correction')
        return;
    setDirty(true);
    renderReadingText();
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveCurrentPage, 1800);
});
els.correctionEditor.addEventListener('select', syncTextSelectionToBlock);
els.correctionEditor.addEventListener('mouseup', syncTextSelectionToBlock);
els.correctionEditor.addEventListener('keyup', syncTextSelectionToBlock);
function rememberPressedKey(event) {
    for (const value of [event.key, event.code]) {
        if (!value)
            continue;
        state.pressedKeys.add(value);
        state.pressedKeys.add(String(value).toLowerCase());
    }
}
function forgetPressedKey(event) {
    for (const value of [event.key, event.code]) {
        if (!value)
            continue;
        state.pressedKeys.delete(value);
        state.pressedKeys.delete(String(value).toLowerCase());
    }
}
function clearPendingKeyCaptureOnInputFocus(event) {
    if (hasPendingKeyCapture() && isTypingTarget(event.target)) {
        clearPendingKeyCapture();
    }
}
window.addEventListener('focusin', clearPendingKeyCaptureOnInputFocus);
document.addEventListener('focusin', clearPendingKeyCaptureOnInputFocus);
window.addEventListener('pointerdown', (event) => {
    if (hasPendingKeyCapture() && !isKeyBindingCaptureControl(event.target)) {
        clearPendingKeyCapture();
    }
}, true);
window.addEventListener('keydown', (event) => {
    rememberPressedKey(event);
    if (hasPendingKeyCapture() && isTypingTarget(event.target)) {
        clearPendingKeyCapture();
        return;
    }
    if (state.awaitingExcludeKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingExcludeKey = false;
            syncSettingsControls();
            return;
        }
        saveExcludeKeyBinding({
            key: event.key,
            code: event.code,
            label: keyLabel(event)
        });
        state.awaitingExcludeKey = false;
        showToast(`排除区框选键已设为 ${keyLabel(event)}`);
        syncSettingsControls();
        return;
    }
    if (state.awaitingInsideKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingInsideKey = false;
            syncSettingsControls();
            return;
        }
        saveInsideKeyBinding({
            key: event.key,
            code: event.code,
            label: keyLabel(event)
        });
        state.awaitingInsideKey = false;
        showToast(`框内继续框选键已设为 ${keyLabel(event)}`);
        syncSettingsControls();
        return;
    }
    if (state.awaitingInfoKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingInfoKey = false;
            syncSettingsControls();
            return;
        }
        saveInfoKeyBinding({
            key: event.key,
            code: event.code,
            label: keyLabel(event)
        });
        state.awaitingInfoKey = false;
        showToast(`规则框信息键已设为 ${keyLabel(event)}`);
        syncSettingsControls();
        return;
    }
    if (state.awaitingTrainingConsoleKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingTrainingConsoleKey = false;
            syncSettingsControls();
            return;
        }
        saveTrainingConsoleKeyBinding({
            key: event.key,
            code: event.code,
            label: keyLabel(event)
        });
        state.awaitingTrainingConsoleKey = false;
        showToast(`训练采集窗口键已设为 ${keyLabel(event)}`);
        syncSettingsControls();
        return;
    }
    if (state.awaitingTrainingCaptureKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingTrainingCaptureKey = false;
            syncSettingsControls();
            return;
        }
        saveTrainingCaptureKeyBinding({
            key: event.key,
            code: event.code,
            label: keyLabel(event)
        });
        state.awaitingTrainingCaptureKey = false;
        showToast(`训练截图框选键已设为 ${keyLabel(event)}`);
        syncSettingsControls();
        return;
    }
    if (state.awaitingBookmarkKey) {
        event.preventDefault();
        if (event.key === 'Escape') {
            state.awaitingBookmarkKey = false;
            syncSettingsControls();
            return;
        }
        saveBookmarkKeyBinding(shortcutFromEvent(event, loadBookmarkKeyBinding()));
        state.awaitingBookmarkKey = false;
        showToast(`添加书签键已设为 ${state.settings.bookmarkKey.label}`);
        syncSettingsControls();
        return;
    }
    updateRuleInfoTooltip();
    const dialogOpen = Boolean(els.scanRulesDialog?.open
        || els.ocrProfileDialog?.open
        || els.importDialog?.open
        || els.trainingDialog?.open
        || els.documentDialog?.open
        || els.bookmarkDialog?.open
        || els.fileInfoDialog?.open
        || els.ocrIssuesDialog?.open
        || els.settingsPage?.hidden === false);
    if (!dialogOpen && !isTypingTarget(event.target) && keyBindingIsPressed(state.settings.trainingConsoleKey)) {
        event.preventDefault();
        openTrainingDialog();
        return;
    }
    if (!dialogOpen && !isTypingTarget(event.target) && keyBindingMatchesEvent(state.settings.bookmarkKey, event)) {
        event.preventDefault();
        openBookmarkDialog();
        return;
    }
    if (state.immersive.active && !dialogOpen && !isTypingTarget(event.target)) {
        if (event.key === 'Escape') {
            event.preventDefault();
            exitImmersiveReader();
            return;
        }
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            goImmersivePage(-1).catch((error) => showError(error, '沉浸式翻页失败'));
            return;
        }
        if (event.key === 'ArrowRight') {
            event.preventDefault();
            goImmersivePage(1).catch((error) => showError(error, '沉浸式翻页失败'));
            return;
        }
    }
    if (state.readerFullscreen && !dialogOpen) {
        if (event.key === 'Escape') {
            event.preventDefault();
            exitReaderFullscreen();
            return;
        }
        if (!isTypingTarget(event.target)) {
            if (event.key === 'ArrowLeft') {
                event.preventDefault();
                goToPage(state.currentPage - 1);
                return;
            }
            if (event.key === 'ArrowRight') {
                event.preventDefault();
                goToPage(state.currentPage + 1);
                return;
            }
            if (event.key === '1') {
                event.preventDefault();
                setTextMode('read');
                return;
            }
            if (event.key === '2') {
                event.preventDefault();
                setTextMode('correction');
                els.correctionEditor.focus();
                return;
            }
            if (event.key === '3') {
                event.preventDefault();
                setTextMode('blocks');
                return;
            }
        }
    }
    if (!dialogOpen && !state.readerFullscreen && !state.immersive.active && !isTypingTarget(event.target) && state.currentDocument) {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            goToPage(state.currentPage - 1);
            return;
        }
        if (event.key === 'ArrowRight') {
            event.preventDefault();
            goToPage(state.currentPage + 1);
            return;
        }
    }
    const scanRulesOpen = Boolean(els.scanRulesDialog?.open);
    const isRuleEditingShortcut = scanRulesOpen && !isTypingTarget(event.target);
    if (isRuleEditingShortcut && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey)
            redoScanRuleChange();
        else
            undoScanRuleChange();
        return;
    }
    if (isRuleEditingShortcut && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redoScanRuleChange();
        return;
    }
    if (isRuleEditingShortcut && event.key === 'Delete' && state.selectedScanRegionId) {
        event.preventDefault();
        deleteScanRegion(state.selectedScanRegionId);
        return;
    }
    if (isRuleEditingShortcut && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key) && state.selectedScanRegionId) {
        event.preventDefault();
        const step = event.shiftKey ? 0.02 : 0.005;
        const deltaX = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const deltaY = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        nudgeSelectedScanRegion(deltaX, deltaY);
        return;
    }
    if (event.key === 'Escape') {
        hideContextMenu();
        closeScanRegionContextMenu();
        closeScanProfileContextMenu();
    }
    if (isTypingTarget(event.target)) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            if (state.textMode === 'correction') {
                saveCurrentPage();
            }
        }
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        state.selectedDocumentIds = new Set(state.documents.map((doc) => doc.id));
        state.lastSelectedDocumentId = state.documents.at(-1)?.id || null;
        renderDocuments();
    }
    if (event.key === 'Delete' && state.selectedDocumentIds.size > 0) {
        event.preventDefault();
        deleteSelectedDocuments();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (state.textMode === 'correction') {
            saveCurrentPage();
        }
    }
});
window.addEventListener('keyup', (event) => {
    forgetPressedKey(event);
    updateRuleInfoTooltip();
});
window.addEventListener('blur', () => {
    state.pressedKeys.clear();
    clearPendingKeyCapture();
    hideRuleInfoTooltip();
});
document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && state.readerFullscreen) {
        syncReaderFullscreenState(false);
    }
});
window.addEventListener('click', (event) => {
    const toolbarMoreMenu = document.querySelector('.toolbar-more-menu');
    if (toolbarMoreMenu?.open && event.target instanceof Node && !toolbarMoreMenu.contains(event.target)) {
        toolbarMoreMenu.open = false;
    }
    if (!els.documentContextMenu.hidden && !els.documentContextMenu.contains(event.target)) {
        hideContextMenu();
    }
    if (els.bookmarkContextMenu && !els.bookmarkContextMenu.hidden && !els.bookmarkContextMenu.contains(event.target)) {
        hideContextMenu();
    }
    if (els.immersiveContextMenu && !els.immersiveContextMenu.hidden && !els.immersiveContextMenu.contains(event.target)) {
        hideContextMenu();
    }
    if (els.scanRegionContextMenu && !els.scanRegionContextMenu.hidden && !els.scanRegionContextMenu.contains(event.target)) {
        closeScanRegionContextMenu();
    }
    if (els.scanRuleProfileContextMenu && !els.scanRuleProfileContextMenu.hidden && !els.scanRuleProfileContextMenu.contains(event.target)) {
        closeScanProfileContextMenu();
    }
});
installPdfDropImport();
applyTheme(state.theme);
syncLibraryCollapse();
setRailMode(state.railMode);
setActivePage('reader');
setTextMode('read');
syncSettingsControls();
loadDocuments()
    .then(() => startImportFlowChild())
    .catch((error) => {
    showError(error, '启动失败');
});
if (!state.importFlowChild) {
    scheduleIdleTask(() => refreshStoragePaths().catch(() => { }), 900);
    scheduleIdleTask(() => refreshDocumentConverters().catch(() => { }), 1500);
    scheduleIdleTask(() => refreshTrainingPackages().catch(() => { }), 1900);
    scheduleIdleTask(() => autoCheckUpdatesOnStart().catch(() => { }), 2600);
    setInterval(() => {
        autoCheckUpdatesOnStart().catch(() => { });
    }, 6 * 60 * 60 * 1000);
}
window.scrutario.ocr.onProgress((payload) => {
    if (!payload?.documentId)
        return;
    state.ocrProgress[payload.documentId] = mergeOcrProgress(state.ocrProgress[payload.documentId], payload);
    payload = state.ocrProgress[payload.documentId];
    if (state.currentDocument?.id === payload.documentId) {
        if (payload.stage === 'ocr_queued')
            state.currentDocument.status = 'ocr_queued';
        if (payload.stage === 'ocr_start')
            state.currentDocument.status = 'ocr_running';
        if (payload.stage === 'ocr_done')
            state.currentDocument.status = 'ready';
        if (payload.stage === 'ocr_partial')
            state.currentDocument.status = 'ocr_partial';
        if (payload.stage === 'ocr_cancelled')
            state.currentDocument.status = 'ocr_cancelled';
        if (payload.stage === 'ocr_failed')
            state.currentDocument.status = 'ocr_failed';
    }
    renderDocuments();
    if (state.currentDocument?.id === payload.documentId) {
        els.currentMeta.textContent = payload.message || metaLine(state.currentDocument);
        updateActionStates();
    }
    if (payload.stage === 'ocr_checkpoint') {
        refreshLiveOcrPage(payload).catch((error) => showError(error, '刷新当前页失败'));
    }
    if (payload.stage === 'ocr_done') {
        loadDocuments().then(() => {
            if (state.currentDocument?.id === payload.documentId) {
                selectDocument(payload.documentId, state.currentPage).then(loadOcrIssues);
            }
        });
    }
    if (payload.stage === 'ocr_partial' || payload.stage === 'ocr_cancelled') {
        loadDocuments().then(() => {
            if (state.currentDocument?.id === payload.documentId) {
                selectDocument(payload.documentId, state.currentPage).then(loadOcrIssues);
            }
        });
        showToast(payload.message || (payload.stage === 'ocr_partial' ? 'OCR 部分失败' : 'OCR 已取消'));
    }
    if (payload.stage === 'ocr_failed') {
        loadOcrIssues();
        showToast(payload.message || 'OCR 失败');
    }
    if (payload.stage === 'ocr_paused' || payload.stage === 'ocr_resumed' || payload.stage === 'ocr_cancel_requested') {
        showToast(payload.message);
    }
});
window.scrutario.ocr.packages.onProgress((payload) => {
    const downloaded = Number(payload?.downloaded || 0);
    const total = Number(payload?.total || 0);
    if (total > 0) {
        const percent = Math.max(0, Math.min(100, Math.round((downloaded / total) * 100)));
        els.ocrPackageProgress.style.setProperty('--progress-percent', `${percent}%`);
        els.ocrPackageProgress.classList.add('is-active');
    }
    else if (payload?.stage === 'ocr_package_done' || payload?.stage === 'ocr_package_self_test_done') {
        els.ocrPackageProgress.style.setProperty('--progress-percent', '100%');
        els.ocrPackageProgress.classList.remove('is-active');
    }
    else {
        els.ocrPackageProgress.style.setProperty('--progress-percent', '0%');
        els.ocrPackageProgress.classList.toggle('is-active', Boolean(payload?.stage));
    }
    if (payload?.message) {
        els.ocrPackageProgress.textContent = payload.message;
        const percent = progressPercentFromPayload(payload);
        const stage = String(payload.stage || '');
        const done = percent === 100 || /done|complete|self_test_done|import_done|failed|cancelled|paused/i.test(stage);
        setOperationProgress({
            title: '识别能力处理',
            message: payload.message,
            percent: done && percent === null ? 100 : percent,
            done,
            cancelable: !done,
            pausable: !done,
            mode: 'ocr-package'
        });
    }
});
window.scrutario.documentConverters?.onProgress?.((payload) => {
    if (payload?.message) {
        setDocumentConverterProgress(payload.message, payload);
        updateOperationProgressFromPayload('文档转换能力处理', payload, payload.message);
    }
    else {
        setDocumentConverterProgress('', payload);
        updateOperationProgressFromPayload('文档转换能力处理', payload);
    }
});
window.scrutario.training?.onProgress?.((payload) => {
    if (!payload)
        return;
    if (String(payload.stage || '').includes('package') || String(payload.stage || '').includes('self_test')) {
        setTrainingPackageProgress(payload.message || '训练能力处理中', payload);
        updateOperationProgressFromPayload('训练能力处理', payload, payload.message || '训练能力处理中');
    }
    if (String(payload.stage || '').startsWith('trained_model_')) {
        updateOperationProgressFromPayload('训练模型处理', payload, payload.message || '训练模型处理中');
    }
    if (payload.taskId || String(payload.stage || '').startsWith('training_')) {
        const trainingDialogVisible = Boolean(els.trainingDialog?.open);
        state.training.taskProgress = {
            stage: payload.stage,
            message: payload.message || '训练任务处理中',
            percent: progressPercentFromPayload(payload) ?? Number(payload.percent || 0)
        };
        if (payload.stage === 'training_done' || payload.stage === 'training_failed' || payload.stage === 'training_cancelled') {
            window.scrutario.training.tasks.list().then((tasks) => {
                state.training.tasks = tasks || [];
                state.training.runningTask = state.training.tasks.find((task) => task.status === 'running') || null;
                return Promise.all([
                    window.scrutario.training.models.list(),
                    window.scrutario.training.backups.list(),
                    window.scrutario.ocr.packages.list()
                ]);
            }).then(([models, backups, ocrPackages]) => {
                state.training.models = models || [];
                state.training.backups = backups || [];
                state.ocrProfilePackages = ocrPackages || state.ocrProfilePackages;
                if (trainingDialogVisible) {
                    renderTrainingTaskState();
                    renderTrainedModels();
                    renderTrainingBackups();
                    renderTrainingBaseModels();
                    renderLocalOcrModels();
                }
                if (els.ocrProfileDialog?.open)
                    renderOcrProfileOptions();
            }).catch(() => { });
            showToast(payload.message || (payload.stage === 'training_done' ? '训练完成' : payload.stage === 'training_cancelled' ? '训练已取消' : '训练失败'));
        }
        if (trainingDialogVisible)
            renderTrainingTaskState();
    }
});
window.scrutario.documents.onImportProgress?.((payload) => {
    const done = payload?.stage === 'document_import_done' || payload?.stage === 'document_import_failed';
    setOperationProgress({
        title: '导入资料',
        message: payload?.message || '正在导入资料',
        percent: progressPercentFromPayload(payload),
        done
    });
});
