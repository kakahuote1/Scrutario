export type DocumentStatus =
  | 'empty'
  | 'queued'
  | 'ocr_running'
  | 'ocr_paused'
  | 'ocr_cancelled'
  | 'ocr_failed'
  | 'ocr_partial'
  | 'ready'
  | 'indexed';

export type ImportSourceKind =
  | 'pdf'
  | 'image'
  | 'txt'
  | 'doc'
  | 'docx'
  | 'epub'
  | 'html'
  | 'md'
  | 'rtf'
  | 'unknown';

export interface LibraryDocument {
  id: number;
  title: string;
  author?: string;
  version?: string;
  category?: string;
  description?: string;
  sourcePath?: string;
  storedPath?: string;
  sourceKind: ImportSourceKind;
  pageCount: number;
  status: DocumentStatus;
  hash?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface DocumentPage {
  documentId: number;
  pageNumber: number;
  text: string;
  readingText?: string;
  imagePath?: string;
  width?: number;
  height?: number;
  blocks?: OcrTextBlock[];
}

export type OcrTaskStage =
  | 'queued'
  | 'preparing'
  | 'ocr_running'
  | 'ocr_paused'
  | 'ocr_resume'
  | 'ocr_cancel_requested'
  | 'ocr_cancelled'
  | 'ocr_done'
  | 'ocr_partial'
  | 'ocr_failed';

export interface OcrTaskProgress {
  documentId: number;
  stage: OcrTaskStage;
  processed?: number;
  total?: number;
  percent?: number;
  page?: number;
  message?: string;
}

export interface OcrTextBlock {
  id?: string;
  pageNumber: number;
  text: string;
  confidence?: number;
  bbox?: NormalizedRect | PixelRect;
  regionId?: string;
  lineIndex?: number;
}

export interface NormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ScanRegionKind = 'include' | 'exclude';

export type ReadingDirectionAxis = 'top-to-bottom' | 'bottom-to-top' | 'left-to-right' | 'right-to-left';

export interface ReadingDirection {
  primary: ReadingDirectionAxis;
  secondary: ReadingDirectionAxis;
}

export type PageApplyMode = 'all' | 'current' | 'specific' | 'range' | 'odd' | 'even' | 'interval';

export interface ScanRegion {
  id: string;
  kind: ScanRegionKind;
  rect: NormalizedRect;
  direction?: ReadingDirection;
  layer: number;
  name?: string;
}

export interface ScanRuleGroup {
  id: string;
  name: string;
  color: string;
  enabled: boolean;
  applyMode: PageApplyMode;
  pageRanges?: string;
  intervalStart?: number;
  intervalStep?: number;
  regions: ScanRegion[];
}

export type SearchMode = 'fuzzy' | 'exact';

export interface SearchHit {
  documentId: number;
  pageNumber: number;
  title: string;
  snippet: string;
  matchStart?: number;
  matchEnd?: number;
  score?: number;
}

export interface Bookmark {
  id: string;
  documentId: number;
  pageNumber: number;
  name: string;
  color: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CapabilityKind = 'ocr' | 'converter' | 'training' | 'app';

export interface CapabilityPackageManifest {
  id: string;
  kind: CapabilityKind;
  name: string;
  version: string;
  description?: string;
  entry?: string;
  files?: string[];
  createdAt?: string;
}

export type RunMode = 'efficiency' | 'balanced' | 'precision';

export interface OcrCapability {
  id: string;
  name: string;
  version: string;
  packageId?: string;
  installed?: boolean;
  enabled?: boolean;
  runModes: RunMode[];
  defaultMode: RunMode;
  strengths?: string;
  limitations?: string;
}

export interface UpdateManifestItem {
  kind: CapabilityKind;
  id: string;
  name: string;
  version: string;
  asset: string;
  size?: number;
  sha256?: string;
}

export interface UpdateManifest {
  version: string;
  channel: string;
  generatedAt: string;
  notes?: string;
  items: UpdateManifestItem[];
}

export interface TrainingSample {
  id: string;
  imagePath: string;
  text: string;
  direction?: ReadingDirection;
  createdAt: string;
  usedInTraining?: boolean;
}

export interface TrainingDataset {
  id: string;
  name: string;
  samples: TrainingSample[];
  updatedAt: string;
}

export interface TrainingModelInfo {
  id: string;
  name: string;
  baseModelId: string;
  version: string;
  packagePath?: string;
  createdAt: string;
  notes?: string;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppLogRecord {
  time: string;
  level: LogLevel;
  sessionId: string;
  seq: number;
  pid: number;
  event: string;
  details?: Record<string, unknown>;
}
