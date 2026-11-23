import type {
  Bookmark,
  CapabilityPackageManifest,
  LibraryDocument,
  OcrCapability,
  OcrTaskProgress,
  RunMode,
  ScanRuleGroup,
  SearchHit,
  SearchMode,
  TrainingDataset,
  TrainingModelInfo,
  UpdateManifest
} from './models';

export interface OperationResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ImportDocumentInput {
  paths: string[];
  metadata?: Partial<Pick<LibraryDocument, 'title' | 'author' | 'version' | 'category' | 'description'>>;
  scanRules?: ScanRuleGroup[];
  ocrCapabilityId?: string;
  runMode?: RunMode;
  startOcr?: boolean;
}

export interface SearchInput {
  query: string;
  mode: SearchMode;
  documentId?: number;
  limit?: number;
}

export interface PackageInstallProgress {
  kind: 'ocr' | 'converter' | 'training' | 'update' | 'import' | 'export';
  id?: string;
  percent: number;
  message?: string;
  cancellable?: boolean;
}

export interface ScrutarioPreloadApi {
  [namespace: string]: any;

  documents: {
    list(): Promise<LibraryDocument[]>;
    get(documentId: number): Promise<LibraryDocument | null>;
    import(input: ImportDocumentInput): Promise<OperationResult<LibraryDocument[]>>;
    remove(documentIds: number[]): Promise<OperationResult>;
    updateMetadata(documentId: number, metadata: Partial<LibraryDocument>): Promise<OperationResult<LibraryDocument>>;
  };
  search: {
    query(input: SearchInput): Promise<SearchHit[]>;
    rebuildIndex(): Promise<OperationResult>;
  };
  ocr: {
    listCapabilities(): Promise<OcrCapability[]>;
    start(documentId: number, capabilityId: string, runMode: RunMode, scanRules?: ScanRuleGroup[]): Promise<OperationResult>;
    pause(documentId: number): Promise<OperationResult>;
    resume(documentId: number): Promise<OperationResult>;
    cancel(documentId: number): Promise<OperationResult>;
    onProgress(callback: (progress: OcrTaskProgress) => void): () => void;
  };
  scanRules: {
    load(documentId: number): Promise<ScanRuleGroup[]>;
    save(documentId: number, groups: ScanRuleGroup[]): Promise<OperationResult<ScanRuleGroup[]>>;
  };
  bookmarks: {
    list(documentId?: number): Promise<Bookmark[]>;
    save(bookmark: Bookmark): Promise<OperationResult<Bookmark>>;
    remove(bookmarkId: string): Promise<OperationResult>;
  };
  packages: {
    list(): Promise<CapabilityPackageManifest[]>;
    install?(id: string): Promise<OperationResult<CapabilityPackageManifest[]>>;
    pause?(): Promise<OperationResult>;
    cancel?(): Promise<OperationResult>;
    importOffline(path: string): Promise<OperationResult<CapabilityPackageManifest>>;
    exportOffline(id: string, outputPath: string): Promise<OperationResult<string>>;
    onProgress(callback: (progress: PackageInstallProgress) => void): () => void;
  };
  training: {
    loadDataset(id?: string): Promise<TrainingDataset>;
    saveDataset(dataset: TrainingDataset): Promise<OperationResult<TrainingDataset>>;
    listModels(): Promise<TrainingModelInfo[]>;
    startTraining(datasetId: string, baseModelId: string, outputMode: 'replace' | 'save-as'): Promise<OperationResult<TrainingModelInfo>>;
  };
  updates: {
    check(): Promise<OperationResult<UpdateManifest>>;
    download(): Promise<OperationResult>;
    cancel(): Promise<OperationResult>;
    setEnabled(enabled: boolean): Promise<OperationResult>;
  };
  importFlow?: {
    show(options?: Record<string, unknown>): Promise<Record<string, unknown>>;
    getStartPayload(): Promise<Record<string, unknown>>;
    finish(payload?: Record<string, unknown>): void;
  };
}
