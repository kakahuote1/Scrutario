const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument, rgb } = require('pdf-lib');
const { runPdfWorker } = require('./pdf-worker-host');

type RuleScope = 'all' | 'current' | 'range' | 'odd' | 'even' | 'periodic';
type RuleAction = 'scan' | 'skip';
type RegionType = 'include' | 'exclude';
type ScanDirection =
  | 'vertical-ttb-rtl'
  | 'vertical-ttb-ltr'
  | 'vertical-btt-rtl'
  | 'vertical-btt-ltr'
  | 'horizontal-ltr-ttb'
  | 'horizontal-rtl-ttb'
  | 'horizontal-ltr-btt'
  | 'horizontal-rtl-btt';

interface DirectionOption {
  layout: 'vertical' | 'horizontal';
  char: 'ttb' | 'btt' | 'ltr' | 'rtl';
  line: 'rtl' | 'ltr' | 'ttb' | 'btt';
}

interface RawRegion {
  id?: unknown;
  type?: unknown;
  label?: unknown;
  order?: unknown;
  layer?: unknown;
  direction?: unknown;
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
}

interface NormalizedRegion {
  id: string;
  type: RegionType;
  label: string;
  order: number;
  layer: number;
  direction: ScanDirection | '';
  x: number;
  y: number;
  width: number;
  height: number;
}

interface RuleProfileInput {
  id?: unknown;
  name?: unknown;
  action?: unknown;
  scope?: unknown;
  currentPage?: unknown;
  ranges?: unknown;
  periodStart?: unknown;
  periodStep?: unknown;
  direction?: unknown;
  applied?: unknown;
  priority?: unknown;
  autoOrder?: unknown;
  regions?: unknown;
}

interface NormalizedRuleProfile {
  id: string;
  name: string;
  action: RuleAction;
  scope: RuleScope;
  currentPage: number;
  ranges: string;
  periodStart: number;
  periodStep: number;
  direction: ScanDirection;
  applied: boolean;
  priority: number;
  autoOrder: boolean;
  regions: NormalizedRegion[];
  matchedProfiles?: string[];
}

interface ScanRulesInput extends RuleProfileInput {
  enabled?: unknown;
  limitRanges?: unknown;
  profiles?: unknown;
}

interface NormalizedScanRules extends NormalizedRuleProfile {
  enabled: boolean;
  limitRanges: string;
  defaultProfile: NormalizedRuleProfile;
  profiles: NormalizedRuleProfile[];
}

interface RuleProfileDefaults {
  scope: RuleScope;
  action: RuleAction;
  ranges: string;
  currentPage: number;
  periodStart: number;
  periodStep: number;
  direction: ScanDirection;
  autoOrder: boolean;
  regions: NormalizedRegion[];
}

interface ScanRulesDefaults extends RuleProfileDefaults {
  enabled: boolean;
  limitRanges: string;
  profiles: RuleProfileInput[];
}

interface PdfBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface EmbedBoundingBox {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

interface PageSegment {
  regionId: string;
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  outputX: number;
  outputY: number;
  outputWidth: number;
  outputHeight: number;
  direction?: ScanDirection | '';
}

interface PageTransform {
  originalPage?: number;
  outputWidth: number;
  outputHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  segments: PageSegment[];
}

interface PreparedPdfResult {
  pdfPath: string;
  pageMap: number[] | null;
  pageTransforms?: PageTransform[] | null;
  totalPages: number | null;
  cleanup: () => Promise<void>;
}

interface ScanRuleProgress {
  stage: string;
  processed: number;
  total: number;
  originalTotal?: number;
  message?: string;
}

interface PreparePdfOptions {
  shouldCancel?: () => boolean;
  waitIfPaused?: () => Promise<void> | void;
  yieldEveryPages?: unknown;
  tempRoot?: string;
  progress?: (progress: ScanRuleProgress) => void;
  useWorker?: boolean;
  timeoutMs?: number;
}

interface PreparedBlock {
  bounds?: PdfBox;
  pageWidth?: number;
  pageHeight?: number;
  page_width?: number;
  page_height?: number;
  sourceRegionId?: string;
  [key: string]: unknown;
}

interface PreparedPage {
  text: string;
  blocks: PreparedBlock[];
  [key: string]: unknown;
}

interface OcrError {
  startPage: number;
  pageCount: number;
  [key: string]: unknown;
}

type PreparedPages = PreparedPage[] & {
  pageMap?: number[];
  pageTransforms?: PageTransform[];
  totalPages?: number;
  ocrErrors?: OcrError[];
};

interface ScanRuleTemplate {
  format?: string;
  version?: number;
  exportedAt?: string;
  scanRules?: ScanRulesInput;
}

const DEFAULT_PROFILE: RuleProfileDefaults = {
  scope: 'all',
  action: 'scan',
  ranges: '',
  currentPage: 1,
  periodStart: 1,
  periodStep: 2,
  direction: 'horizontal-ltr-ttb',
  autoOrder: true,
  regions: []
};

const DEFAULT_RULES: ScanRulesDefaults = {
  enabled: false,
  limitRanges: '',
  ...DEFAULT_PROFILE,
  profiles: []
};

const DIRECTION_OPTIONS: Record<ScanDirection, DirectionOption> = {
  'vertical-ttb-rtl': { layout: 'vertical', char: 'ttb', line: 'rtl' },
  'vertical-ttb-ltr': { layout: 'vertical', char: 'ttb', line: 'ltr' },
  'vertical-btt-rtl': { layout: 'vertical', char: 'btt', line: 'rtl' },
  'vertical-btt-ltr': { layout: 'vertical', char: 'btt', line: 'ltr' },
  'horizontal-ltr-ttb': { layout: 'horizontal', char: 'ltr', line: 'ttb' },
  'horizontal-rtl-ttb': { layout: 'horizontal', char: 'rtl', line: 'ttb' },
  'horizontal-ltr-btt': { layout: 'horizontal', char: 'ltr', line: 'btt' },
  'horizontal-rtl-btt': { layout: 'horizontal', char: 'rtl', line: 'btt' }
};
const LEGACY_DIRECTIONS: Record<string, ScanDirection> = {
  'vertical-rtl': 'vertical-ttb-rtl',
  'vertical-rl': 'vertical-ttb-rtl',
  'vertical-ltr': 'vertical-btt-rtl',
  'vertical-lr': 'vertical-ttb-ltr',
  'horizontal-ltr': 'horizontal-ltr-ttb',
  'horizontal-rtl': 'horizontal-rtl-ttb'
};
const VALID_DIRECTIONS = Object.keys(DIRECTION_OPTIONS) as ScanDirection[];
const VALID_SCOPES: RuleScope[] = ['all', 'current', 'range', 'odd', 'even', 'periodic'];
const VALID_ACTIONS: RuleAction[] = ['scan', 'skip'];
const RANGE_CACHE_LIMIT = 512;
const rangeCache = new Map<string, Set<number>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function yieldControl(): Promise<void> {
  await sleep(0);
}

function clamp(value: unknown, min: number, max: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.min(max, number));
}

function normalizeDirection(direction: unknown): ScanDirection {
  const value = String(direction || '').trim();
  if (VALID_DIRECTIONS.includes(value as ScanDirection)) return value as ScanDirection;
  return LEGACY_DIRECTIONS[value] || DEFAULT_RULES.direction;
}

function normalizeRegion(region: RawRegion = {}, index = 0): NormalizedRegion {
  const width = clamp(region.width, 0.0015, 1);
  const height = clamp(region.height, 0.0015, 1);
  const x = clamp(region.x, 0, 1 - width);
  const y = clamp(region.y, 0, 1 - height);
  return {
    id: String(region.id || `region-${index + 1}`),
    type: region.type === 'exclude' ? 'exclude' : 'include',
    label: String(region.label || '').trim(),
    order: Number.isFinite(Number(region.order)) ? Number(region.order) : index + 1,
    layer: Number.isFinite(Number(region.layer)) ? Number(region.layer) : index + 1,
    direction: region.direction ? normalizeDirection(region.direction) : '',
    x,
    y,
    width,
    height
  };
}

function compareRegionGeometry(direction: unknown, a: NormalizedRegion, b: NormalizedRegion): number {
  const rowEpsilon = 0.03;
  const columnEpsilon = 0.03;
  const option = DIRECTION_OPTIONS[normalizeDirection(direction)];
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

function orderRegionsForReading(
  regions: NormalizedRegion[] = [],
  rules: Pick<NormalizedRuleProfile, 'direction' | 'autoOrder'> | Partial<Pick<NormalizedRuleProfile, 'direction' | 'autoOrder'>> = {}
): NormalizedRegion[] {
  const direction = normalizeDirection(rules.direction);
  const ordered = [...regions];
  if (rules.autoOrder !== false) {
    ordered.sort((a, b) => compareRegionGeometry(direction, a, b) || a.order - b.order);
  } else {
    ordered.sort((a, b) => a.order - b.order);
  }
  return ordered.map((region, index) => ({
    ...region,
    order: index + 1,
    direction: region.direction || direction
  }));
}

function normalizeRuleProfile(profile: RuleProfileInput = {}, index = 0): NormalizedRuleProfile {
  const source = { ...DEFAULT_PROFILE, ...(profile || {}) };
  const scope = VALID_SCOPES.includes(source.scope as RuleScope) ? source.scope as RuleScope : 'all';
  const action = VALID_ACTIONS.includes(source.action as RuleAction) ? source.action as RuleAction : 'scan';
  const rawRegions = Array.isArray(source.regions)
    ? source.regions.map(normalizeRegion)
    : [];
  const direction = normalizeDirection(source.direction);
  const autoOrder = source.autoOrder !== false;
  return {
    id: String(source.id || `profile-${index + 1}`),
    name: String(source.name || `规则 ${index + 1}`).trim(),
    action,
    scope,
    currentPage: Math.max(1, Number(source.currentPage || 1)),
    ranges: String(source.ranges || ''),
    periodStart: Math.max(1, Number(source.periodStart || DEFAULT_RULES.periodStart)),
    periodStep: Math.max(1, Number(source.periodStep || DEFAULT_RULES.periodStep)),
    direction,
    applied: source.id === '__default__' ? true : source.applied !== false,
    priority: Number.isFinite(Number(source.priority)) ? Number(source.priority) : index + 1,
    autoOrder,
    regions: orderRegionsForReading(rawRegions, { direction, autoOrder })
  };
}

function normalizeScanRules(rules: ScanRulesInput = {}): NormalizedScanRules {
  const source = { ...DEFAULT_RULES, ...(rules || {}) };
  const defaultProfile = normalizeRuleProfile({
    id: '__default__',
    name: '系统默认',
    action: source.action || 'scan',
    scope: source.scope || 'all',
    currentPage: source.currentPage,
    ranges: source.ranges,
    periodStart: source.periodStart,
    periodStep: source.periodStep,
    direction: source.direction,
    autoOrder: source.autoOrder,
    regions: source.regions
  }, 0);
  const sourceProfiles = Array.isArray(source.profiles) ? source.profiles as RuleProfileInput[] : [];
  const profiles = sourceProfiles.map(normalizeRuleProfile);
  const primary = profiles[0] || defaultProfile;
  return {
    enabled: Boolean(source.enabled),
    limitRanges: String(source.limitRanges || ''),
    defaultProfile,
    ...primary,
    profiles
  };
}

function parsePageRanges(value: unknown, totalPages: number): Set<number> {
  const cacheKey = `${totalPages}:${String(value || '')}`;
  const cached = rangeCache.get(cacheKey);
  if (cached) return cached;

  const pages = new Set<number>();
  for (const part of String(value || '').split(',')) {
    const token = part.trim();
    if (!token) continue;
    const match = token.match(/^(\d+)(?:-(\d+))?$/);
    if (!match) continue;
    const start = clamp(match[1], 1, totalPages);
    const end = clamp(match[2] || match[1], 1, totalPages);
    const min = Math.min(start, end);
    const max = Math.max(start, end);
    for (let page = min; page <= max; page += 1) {
      pages.add(page);
    }
  }
  rangeCache.set(cacheKey, pages);
  if (rangeCache.size > RANGE_CACHE_LIMIT) {
    const oldest = rangeCache.keys().next().value;
    if (oldest) rangeCache.delete(oldest);
  }
  return pages;
}

function pageMatchesRules(pageNumber: number, rules: NormalizedRuleProfile, totalPages: number): boolean {
  if (rules.applied === false) return false;
  if (rules.scope === 'all') return true;
  if (rules.scope === 'current') return pageNumber === clamp(rules.currentPage, 1, totalPages);
  if (rules.scope === 'odd') return pageNumber % 2 === 1;
  if (rules.scope === 'even') return pageNumber % 2 === 0;
  if (rules.scope === 'periodic') return pageNumber >= rules.periodStart && (pageNumber - rules.periodStart) % rules.periodStep === 0;
  if (rules.scope === 'range') return parsePageRanges(rules.ranges, totalPages).has(pageNumber);
  return true;
}

function addProfileCandidatePages(profile: NormalizedRuleProfile, totalPages: number, pages: Set<number>): boolean {
  if (profile.scope === 'current') {
    pages.add(clamp(profile.currentPage, 1, totalPages));
    return true;
  }
  if (profile.scope === 'range') {
    for (const page of parsePageRanges(profile.ranges, totalPages)) pages.add(page);
    return true;
  }
  if (profile.scope === 'odd' || profile.scope === 'even') {
    const first = profile.scope === 'odd' ? 1 : 2;
    for (let page = first; page <= totalPages; page += 2) pages.add(page);
    return true;
  }
  if (profile.scope === 'periodic') {
    const start = clamp(profile.periodStart, 1, totalPages);
    const step = Math.max(1, Math.floor(Number(profile.periodStep || 1)));
    for (let page = start; page <= totalPages; page += step) pages.add(page);
    return true;
  }
  return false;
}

function candidatePagesForRules(rules: NormalizedScanRules, totalPages: number): number[] | null {
  if (!rules.enabled) return null;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
    if (effectiveRulesForPage(pageNumber, rules, totalPages)) pages.push(pageNumber);
  }
  return pages;
}

function ruleSpecificity(rules: Pick<NormalizedRuleProfile, 'scope'>): number {
  return {
    current: 60,
    range: 50,
    periodic: 40,
    odd: 30,
    even: 30,
    all: 10
  }[rules.scope] || 0;
}

function profileRank(profile: NormalizedRuleProfile, index: number): number {
  const priority = Number(profile.priority || 0);
  return priority * 100000 + ruleSpecificity(profile) * 1000 + index;
}

function effectiveRulesForPage(pageNumber: number, rules: NormalizedScanRules, totalPages: number): NormalizedRuleProfile | null {
  if (!rules.enabled) return normalizeRuleProfile({}, 0);
  if (rules.limitRanges && !parsePageRanges(rules.limitRanges, totalPages).has(pageNumber)) return null;
  const matched = [];
  for (let index = 0; index < rules.profiles.length; index += 1) {
    const profile = rules.profiles[index];
    if (profile.applied === false) continue;
    if (!pageMatchesRules(pageNumber, profile, totalPages)) continue;
    matched.push({ profile, index, rank: profileRank(profile, index) });
  }
  if (!matched.length) {
    const fallback = rules.defaultProfile || normalizeRuleProfile({}, 0);
    if (!pageMatchesRules(pageNumber, fallback, totalPages)) return null;
    if (fallback.action === 'skip') return null;
    return {
      ...fallback,
      matchedProfiles: ['__default__']
    };
  }

  matched.sort((a, b) => a.rank - b.rank);
  const decisive = matched[matched.length - 1];
  if (decisive.profile.action === 'skip') return null;

  const scanMatches = matched.filter((item) => item.profile.action === 'scan');
  const directionSource = [...scanMatches].reverse().find((item) => VALID_DIRECTIONS.includes(item.profile.direction))?.profile;
  const direction = directionSource?.direction || DEFAULT_PROFILE.direction;
  const autoOrder = directionSource?.autoOrder !== false;
  const includeMatches = scanMatches.filter((item) => item.profile.regions.some((region) => region.type === 'include'));
  const includeRank = includeMatches.length ? includeMatches[includeMatches.length - 1].rank : null;
  const mergedRegions = [];

  for (const item of scanMatches) {
    for (const region of item.profile.regions) {
      if (region.type === 'exclude') {
        mergedRegions.push({
          ...region,
          direction: region.direction || item.profile.direction || direction
        });
        continue;
      }
      if (includeRank !== null && item.rank === includeRank) {
        mergedRegions.push({
          ...region,
          direction: region.direction || item.profile.direction || direction
        });
      }
    }
  }

  return {
    ...decisive.profile,
    action: 'scan',
    direction,
    autoOrder,
    regions: orderRegionsForReading(mergedRegions, { direction, autoOrder }),
    matchedProfiles: matched.map((item) => item.profile.id)
  };
}

function rulesNeedPreparedPdf(rules: NormalizedScanRules, totalPages: number): boolean {
  if (!rules.enabled) return false;
  if (rules.limitRanges && parsePageRanges(rules.limitRanges, totalPages).size < totalPages) return true;
  if (rules.defaultProfile?.regions?.length) return true;
  if (rules.profiles.some((profile) => profile.action === 'skip')) return true;
  if (rules.profiles.some((profile) => Array.isArray(profile.regions) && profile.regions.length > 0)) return true;
  const candidatePages = candidatePagesForRules(rules, totalPages);
  return Array.isArray(candidatePages) && candidatePages.length < totalPages;
}

function percentRegionToPdfBox(region: NormalizedRegion, pageWidth: number, pageHeight: number): PdfBox {
  const x = region.x * pageWidth;
  const width = region.width * pageWidth;
  const height = region.height * pageHeight;
  const y = pageHeight - (region.y * pageHeight) - height;
  return { x, y, width, height };
}

function pdfBoxToEmbedBoundingBox(box: PdfBox): EmbedBoundingBox {
  return {
    left: box.x,
    bottom: box.y,
    right: box.x + box.width,
    top: box.y + box.height
  };
}

function fullPageTransform(pageNumber: number, width: number, height: number): PageTransform {
  return {
    originalPage: pageNumber,
    outputWidth: width,
    outputHeight: height,
    sourceWidth: width,
    sourceHeight: height,
    segments: [{
      regionId: 'full-page',
      sourceX: 0,
      sourceY: 0,
      sourceWidth: width,
      sourceHeight: height,
      outputX: 0,
      outputY: 0,
      outputWidth: width,
      outputHeight: height
    }]
  };
}

async function createPreparedPdfPath(tempRoot?: string): Promise<string> {
  const root = tempRoot || path.join(os.tmpdir(), 'scrutario-rules');
  await fs.mkdir(root, { recursive: true });
  return path.join(root, `scan-rules-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`);
}

async function addFullPageWithExclusions(
  outputPdf: any,
  sourcePage: any,
  regions: NormalizedRegion[]
): Promise<void> {
  const { width, height } = sourcePage.getSize();
  const embedded = await outputPdf.embedPage(sourcePage);
  const page = outputPdf.addPage([width, height]);
  page.drawPage(embedded, { x: 0, y: 0, width, height });

  for (const region of regions.filter((item) => item.type === 'exclude')) {
    const box = percentRegionToPdfBox(region, width, height);
    page.drawRectangle({
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      color: rgb(1, 1, 1),
      borderColor: rgb(1, 1, 1)
    });
  }
}

async function addIncludedRegions(
  outputPdf: any,
  sourcePage: any,
  rules: NormalizedRuleProfile
): Promise<Omit<PageTransform, 'originalPage'>> {
  const { width, height } = sourcePage.getSize();
  const includeRegions = orderRegionsForReading(
    rules.regions.filter((item) => item.type === 'include'),
    rules
  );
  const excludeRegions = rules.regions.filter((item) => item.type === 'exclude');
  const regionBoxes = includeRegions.map((region) => ({
    region,
    box: percentRegionToPdfBox(region, width, height)
  }));
  const boxes = regionBoxes.map((item) => item.box);
  const pageWidth = Math.max(1, ...boxes.map((box) => box.width));
  const pageHeight = Math.max(1, boxes.reduce((sum, box) => sum + box.height, 0));
  const page = outputPdf.addPage([pageWidth, pageHeight]);

  let cursorY = pageHeight;
  let outputTop = 0;
  const segments: PageSegment[] = [];
  for (const { region, box } of regionBoxes) {
    const embedded = await outputPdf.embedPage(sourcePage, pdfBoxToEmbedBoundingBox(box));
    cursorY -= box.height;
    page.drawPage(embedded, {
      x: 0,
      y: cursorY,
      width: box.width,
      height: box.height
    });
    for (const excludeRegion of excludeRegions) {
      const excludeBox = percentRegionToPdfBox(excludeRegion, width, height);
      const x1 = Math.max(box.x, excludeBox.x);
      const y1 = Math.max(box.y, excludeBox.y);
      const x2 = Math.min(box.x + box.width, excludeBox.x + excludeBox.width);
      const y2 = Math.min(box.y + box.height, excludeBox.y + excludeBox.height);
      if (x2 <= x1 || y2 <= y1) continue;
      page.drawRectangle({
        x: x1 - box.x,
        y: cursorY + (y1 - box.y),
        width: x2 - x1,
        height: y2 - y1,
        color: rgb(1, 1, 1),
        borderColor: rgb(1, 1, 1)
      });
    }
    segments.push({
      regionId: region.id,
      sourceX: box.x,
      sourceY: height - box.y - box.height,
      sourceWidth: box.width,
      sourceHeight: box.height,
      outputX: 0,
      outputY: outputTop,
      outputWidth: box.width,
      outputHeight: box.height,
      direction: region.direction || rules.direction || DEFAULT_RULES.direction
    });
    outputTop += box.height;
  }
  return {
    outputWidth: pageWidth,
    outputHeight: pageHeight,
    sourceWidth: width,
    sourceHeight: height,
    segments
  };
}

async function preparePdfForScanRulesLocal(
  pdfPath: string,
  rawRules: ScanRulesInput | NormalizedScanRules = {},
  options: PreparePdfOptions = {}
): Promise<PreparedPdfResult> {
  const rules = normalizeScanRules(rawRules);
  if (!rules.enabled) {
    return { pdfPath, pageMap: null, totalPages: null, cleanup: async () => {} };
  }

  const shouldCancel = typeof options.shouldCancel === 'function' ? options.shouldCancel : () => false;
  const waitIfPaused = typeof options.waitIfPaused === 'function' ? options.waitIfPaused : async () => {};
  const yieldEveryPages = Math.max(1, Math.min(50, Number(options.yieldEveryPages || 8)));

  const sourceBytes = await fs.readFile(pdfPath);
  const sourcePdf = await PDFDocument.load(sourceBytes, {
    ignoreEncryption: false,
    updateMetadata: false
  });
  const outputPdf = await PDFDocument.create();
  const totalPages = sourcePdf.getPageCount();
  if (!rulesNeedPreparedPdf(rules, totalPages)) {
    return { pdfPath, pageMap: null, totalPages, cleanup: async () => {} };
  }
  const pagesToVisit = candidatePagesForRules(rules, totalPages)
    || Array.from({ length: totalPages }, (_value, index) => index + 1);
  const pageMap: number[] = [];
  const pageTransforms: PageTransform[] = [];

  options.progress?.({
    stage: 'ocr_rules_preparing',
    processed: 0,
    total: totalPages,
    message: '正在应用扫描规则'
  });

  for (let visitIndex = 0; visitIndex < pagesToVisit.length; visitIndex += 1) {
    const pageNumber = pagesToVisit[visitIndex];
    if (visitIndex === 0 || visitIndex % yieldEveryPages === 0) {
      await waitIfPaused();
      if (shouldCancel()) throw new Error('扫描规则处理已取消?');
      options.progress?.({
        stage: 'ocr_rules_preparing',
        processed: Math.min(pageNumber - 1, totalPages),
        total: totalPages,
        message: `正在应用扫描规则 ${Math.min(pageNumber - 1, totalPages)}/${totalPages} 页`
      });
      await yieldControl();
    }

    const pageRules = effectiveRulesForPage(pageNumber, rules, totalPages);
    if (!pageRules) continue;

    const sourcePage = sourcePdf.getPage(pageNumber - 1);
    const { width, height } = sourcePage.getSize();
    const includeRegions = pageRules.regions.filter((region) => region.type === 'include');
    const hasRegions = pageRules.regions.length > 0;
    let transform: PageTransform | Omit<PageTransform, 'originalPage'>;
    if (includeRegions.length) {
      transform = await addIncludedRegions(outputPdf, sourcePage, pageRules);
    } else if (hasRegions) {
      await addFullPageWithExclusions(outputPdf, sourcePage, pageRules.regions);
      transform = fullPageTransform(pageNumber, width, height);
    } else {
      const [copied] = await outputPdf.copyPages(sourcePdf, [pageNumber - 1]);
      outputPdf.addPage(copied);
      transform = fullPageTransform(pageNumber, width, height);
    }
    pageMap.push(pageNumber);
    pageTransforms.push({
      ...transform,
      originalPage: pageNumber
    });
  }

  await waitIfPaused();
  if (shouldCancel()) throw new Error('扫描规则处理已取消?');

  if (!pageMap.length) {
    throw new Error('扫描规则没有匹配任何页?');
  }

  const preparedPath = await createPreparedPdfPath(options.tempRoot);
  const bytes = await outputPdf.save();
  await fs.writeFile(preparedPath, Buffer.from(bytes));
  options.progress?.({
    stage: 'ocr_rules_applied',
    processed: 0,
    total: pageMap.length,
    originalTotal: totalPages,
    message: `扫描规则已应用：${pageMap.length}/${totalPages} 页`
  });

  return {
    pdfPath: preparedPath,
    pageMap,
    pageTransforms,
    totalPages,
    cleanup: async () => {
      await fs.rm(preparedPath, { force: true }).catch(() => {});
    }
  };
}

async function preparePdfForScanRules(
  pdfPath: string,
  rawRules: ScanRulesInput | NormalizedScanRules = {},
  options: PreparePdfOptions = {}
): Promise<PreparedPdfResult> {
  const rules = normalizeScanRules(rawRules);
  if (process.env.SCRUTARIO_PDF_WORKER_CHILD === '1' || options.useWorker === false || !rules.enabled) {
    return preparePdfForScanRulesLocal(pdfPath, rules, options);
  }

  const result = await runPdfWorker('preparePdfForScanRules', {
    pdfPath,
    rawRules: rules,
    options: {
      tempRoot: options.tempRoot,
      yieldEveryPages: options.yieldEveryPages,
      useWorker: false
    }
  }, {
    timeoutMs: options.timeoutMs || 15 * 60 * 1000,
    shouldCancel: options.shouldCancel,
    progress: options.progress
  });

  return {
    pdfPath: result.pdfPath || pdfPath,
    pageMap: result.pageMap || null,
    pageTransforms: result.pageTransforms || null,
    totalPages: result.totalPages || null,
    cleanup: async () => {
      if (result.createdTemp && result.pdfPath) {
        await fs.rm(result.pdfPath, { force: true }).catch(() => {});
      }
    }
  };
}

function transformPreparedBlock(block: PreparedBlock, transform?: PageTransform | null): PreparedBlock {
  if (!block?.bounds || !transform || !Array.isArray(transform.segments) || !transform.segments.length) {
    return block;
  }
  const outputWidth = Number(transform.outputWidth || 0);
  const outputHeight = Number(transform.outputHeight || 0);
  const blockPageWidth = Number(block.pageWidth || block.page_width || outputWidth);
  const blockPageHeight = Number(block.pageHeight || block.page_height || outputHeight);
  if (outputWidth <= 0 || outputHeight <= 0 || blockPageWidth <= 0 || blockPageHeight <= 0) return block;

  const bounds = {
    x: Number(block.bounds.x || 0) * (outputWidth / blockPageWidth),
    y: Number(block.bounds.y || 0) * (outputHeight / blockPageHeight),
    width: Number(block.bounds.width || 0) * (outputWidth / blockPageWidth),
    height: Number(block.bounds.height || 0) * (outputHeight / blockPageHeight)
  };
  if (bounds.width <= 0 || bounds.height <= 0) return block;

  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;
  const segment = transform.segments.find((item) => (
    centerX >= item.outputX
    && centerX <= item.outputX + item.outputWidth
    && centerY >= item.outputY
    && centerY <= item.outputY + item.outputHeight
  )) || transform.segments.reduce<{ item: PageSegment; distance: number } | null>((best, item) => {
    const clampedY = Math.max(item.outputY, Math.min(item.outputY + item.outputHeight, centerY));
    const distance = Math.abs(centerY - clampedY);
    if (!best || distance < best.distance) return { item, distance };
    return best;
  }, null)?.item;
  if (!segment) return block;

  const sourceScaleX = Number(segment.sourceWidth || segment.outputWidth) / Math.max(1, Number(segment.outputWidth || 1));
  const sourceScaleY = Number(segment.sourceHeight || segment.outputHeight) / Math.max(1, Number(segment.outputHeight || 1));
  const relativeX = Math.max(0, Math.min(Number(segment.outputWidth || 0), bounds.x - Number(segment.outputX || 0)));
  const relativeY = Math.max(0, Math.min(Number(segment.outputHeight || 0), bounds.y - Number(segment.outputY || 0)));
  const sourceWidth = Number(transform.sourceWidth || outputWidth);
  const sourceHeight = Number(transform.sourceHeight || outputHeight);

  return {
    ...block,
    sourceRegionId: segment.regionId || block.sourceRegionId || '',
    pageWidth: sourceWidth,
    pageHeight: sourceHeight,
    bounds: {
      x: Number(segment.sourceX || 0) + relativeX * sourceScaleX,
      y: Number(segment.sourceY || 0) + relativeY * sourceScaleY,
      width: Math.min(bounds.width * sourceScaleX, sourceWidth),
      height: Math.min(bounds.height * sourceScaleY, sourceHeight)
    }
  };
}

function transformPreparedPage(page: PreparedPage | undefined, transform?: PageTransform | null): PreparedPage {
  if (!page || !Array.isArray(page.blocks) || !transform) return page || { text: '', blocks: [] };
  return {
    ...page,
    blocks: page.blocks.map((block) => transformPreparedBlock(block, transform))
  };
}

function mapPreparedPagesToOriginal(
  pages: PreparedPages,
  pageMap: number[] | null,
  totalPages: number | null,
  pageTransforms: PageTransform[] | null = null
): PreparedPages {
  if (!Array.isArray(pageMap) || !pageMap.length || !totalPages) return pages;
  const mapped = Array.from({ length: totalPages }, () => ({ text: '', blocks: [] as PreparedBlock[] })) as PreparedPages;
  for (let index = 0; index < pageMap.length; index += 1) {
    mapped[pageMap[index] - 1] = transformPreparedPage(pages[index] || { text: '', blocks: [] }, pageTransforms?.[index]);
  }
  mapped.pageMap = [...pageMap];
  if (Array.isArray(pageTransforms)) mapped.pageTransforms = pageTransforms;
  mapped.totalPages = totalPages;
  if (Array.isArray(pages.ocrErrors)) {
    mapped.ocrErrors = pages.ocrErrors.map((error) => {
      const pageNumbers = pageMap.slice(error.startPage - 1, error.startPage - 1 + error.pageCount);
      return {
        ...error,
        startPage: pageNumbers[0] || error.startPage,
        pageCount: pageNumbers.length || error.pageCount,
        pageNumbers
      };
    });
  }
  return mapped;
}

function buildScanRuleTemplate(scanRules: ScanRulesInput = {}): Required<Pick<ScanRuleTemplate, 'format' | 'version' | 'exportedAt' | 'scanRules'>> {
  return {
    format: 'scrutario.rules',
    version: 1,
    exportedAt: new Date().toISOString(),
    scanRules
  };
}

function parseScanRuleTemplate(payload: ScanRuleTemplate = {}): ScanRulesInput {
  if (payload?.format === 'scrutario.rules') {
    if (payload.version !== 1) throw new Error('扫描规则模板版本不支持?');
    return payload.scanRules || {};
  }
  return payload?.scanRules || (payload as ScanRulesInput) || {};
}

module.exports = {
  buildScanRuleTemplate,
  effectiveRulesForPage,
  mapPreparedPagesToOriginal,
  normalizeScanRules,
  normalizeRuleProfile,
  orderRegionsForReading,
  pageMatchesRules,
  parseScanRuleTemplate,
  parsePageRanges,
  preparePdfForScanRules,
  preparePdfForScanRulesLocal,
  rulesNeedPreparedPdf,
  transformPreparedBlock
};
