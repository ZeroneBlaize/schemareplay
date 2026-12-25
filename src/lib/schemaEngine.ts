import { isNullishValue, profileTable, type ColumnProfile, type ColumnType, type ParsedTable } from './csvParser';

export type TransformOp =
  | 'trim'
  | 'normalize_nulls'
  | 'strip_currency'
  | 'iso_date'
  | 'lowercase'
  | 'uppercase';

export type DriftStatus = 'matched' | 'renamed' | 'type_drift' | 'missing' | 'added';

export interface ColumnMappingRule {
  targetColumn: string;
  expectedType: ColumnType;
  sourceColumn: string | null;
  status: DriftStatus;
  confidence: number;
  observedType: ColumnType | null;
  transforms: TransformOp[];
  defaultValue: string;
  /** Optional row-level validation contract */
  required?: boolean;
  enforceType?: boolean;
  unique?: boolean;
  /** Optional multi-column merge (e.g. ["first_name", "last_name"]) */
  mergeSources?: string[];
  mergeSeparator?: string;
  /** Optional column split (e.g. split "full_name" by " " taking part 0) */
  splitDelimiter?: string;
  splitPartIndex?: number;
}

export interface SchemaRecipe {
  version: '1.0';
  recipeName: string;
  deduplicateRows: boolean;
  dropUnmappedColumns: boolean;
  mappings: ColumnMappingRule[];
  unmappedIncoming: string[];
}

export interface ReplayStats {
  inputRows: number;
  outputRows: number;
  quarantinedCount: number;
  duplicatesRemoved: number;
  cellsCleaned: number;
  nullsNormalized: number;
  columnsRemapped: number;
  missingFilled: number;
}

export interface QuarantinedRow {
  rowNumber: number;
  reason: string;
  cells: string[];
}

export interface ReplayResult {
  headers: string[];
  rows: string[][];
  quarantinedRows: QuarantinedRow[];
  stats: ReplayStats;
}

const TOKEN_ALIASES: Record<string, string> = {
  cust: 'customer',
  acct: 'account',
  txn: 'transaction',
  inv: 'invoice',
  amt: 'amount',
  qty: 'quantity',
  dt: 'date',
  ts: 'timestamp',
  num: 'number',
  no: 'number',
  id: 'id',
  usd: 'amount',
  val: 'value',
  wh: 'warehouse',
  prod: 'product',
  sku: 'sku',
  cat: 'category',
  desc: 'description',
  addr: 'address',
  mail: 'email',
  ph: 'phone',
  sts: 'status',
};

function tokenizeHeader(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((tok) => TOKEN_ALIASES[tok] ?? tok);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function headerSimilarity(a: string, b: string, typeA?: ColumnType, typeB?: ColumnType): number {
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na === nb) return 1.0;

  const ta = new Set(tokenizeHeader(a));
  const tb = new Set(tokenizeHeader(b));
  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter += 1;
  }
  const union = new Set([...ta, ...tb]).size;
  const jaccard = union > 0 ? inter / union : 0;

  const flatA = [...ta].join('');
  const flatB = [...tb].join('');
  const maxLen = Math.max(flatA.length, flatB.length, 1);
  const editSim = 1 - levenshtein(flatA, flatB) / maxLen;

  let typeBonus = 0;
  if (typeA && typeB) {
    if (typeA === typeB) {
      typeBonus = 0.14;
    } else if (
      (typeA === 'float' && typeB === 'currency') ||
      (typeA === 'currency' && typeB === 'float') ||
      (typeA === 'integer' && typeB === 'float')
    ) {
      typeBonus = 0.12;
    }
  }

  return Math.min(0.99, jaccard * 0.62 + editSim * 0.34 + typeBonus);
}

function suggestTransforms(expected: ColumnType, observed: ColumnType | null): TransformOp[] {
  const ops: TransformOp[] = ['trim', 'normalize_nulls'];
  if (observed === 'currency') {
    ops.push('strip_currency');
  }
  if (expected === 'date' || observed === 'date') {
    ops.push('iso_date');
  }
  if (expected === 'email') {
    ops.push('lowercase');
  }
  return ops;
}

export function diffSchemas(
  baseline: ParsedTable,
  incoming: ParsedTable,
  recipeName = 'weekly_csv_cleaning',
): SchemaRecipe {
  const baseProfiles = profileTable(baseline);
  const inProfiles = profileTable(incoming);
  const inByName = new Map<string, ColumnProfile>(inProfiles.map((p) => [p.name, p]));
  const usedIncoming = new Set<string>();
  const mappings: ColumnMappingRule[] = [];

  // Pass 1: Exact name matches
  const unmatchedBase: ColumnProfile[] = [];
  for (const bp of baseProfiles) {
    const exact = inByName.get(bp.name);
    if (exact) {
      usedIncoming.add(exact.name);
      const drifted = bp.inferredType !== exact.inferredType;
      mappings.push({
        targetColumn: bp.name,
        expectedType: bp.inferredType,
        sourceColumn: exact.name,
        status: drifted ? 'type_drift' : 'matched',
        confidence: 1,
        observedType: exact.inferredType,
        transforms: suggestTransforms(bp.inferredType, exact.inferredType),
        defaultValue: '',
      });
    } else {
      unmatchedBase.push(bp);
    }
  }

  // Pass 2: Best fuzzy header match for renamed columns
  const candidatePairs: Array<{ base: ColumnProfile; inc: ColumnProfile; score: number }> = [];
  for (const bp of unmatchedBase) {
    for (const ip of inProfiles) {
      if (usedIncoming.has(ip.name)) continue;
      const score = headerSimilarity(bp.name, ip.name, bp.inferredType, ip.inferredType);
      if (score >= 0.42) {
        candidatePairs.push({ base: bp, inc: ip, score });
      }
    }
  }
  candidatePairs.sort((a, b) => b.score - a.score);

  const matchedBaseNames = new Set<string>();
  for (const pair of candidatePairs) {
    if (matchedBaseNames.has(pair.base.name) || usedIncoming.has(pair.inc.name)) continue;
    matchedBaseNames.add(pair.base.name);
    usedIncoming.add(pair.inc.name);
    mappings.push({
      targetColumn: pair.base.name,
      expectedType: pair.base.inferredType,
      sourceColumn: pair.inc.name,
      status: 'renamed',
      confidence: Number(pair.score.toFixed(2)),
      observedType: pair.inc.inferredType,
      transforms: suggestTransforms(pair.base.inferredType, pair.inc.inferredType),
      defaultValue: '',
    });
  }

  // Pass 3: Missing required baseline columns
  for (const bp of unmatchedBase) {
    if (matchedBaseNames.has(bp.name)) continue;
    mappings.push({
      targetColumn: bp.name,
      expectedType: bp.inferredType,
      sourceColumn: null,
      status: 'missing',
      confidence: 0,
      observedType: null,
      transforms: ['trim'],
      defaultValue: '',
    });
  }

  // Keep baseline column ordering deterministic
  const baseIndex = new Map(baseProfiles.map((p, idx) => [p.name, idx]));
  mappings.sort((a, b) => (baseIndex.get(a.targetColumn) ?? 999) - (baseIndex.get(b.targetColumn) ?? 999));

  const unmappedIncoming = inProfiles.filter((p) => !usedIncoming.has(p.name)).map((p) => p.name);

  return {
    version: '1.0',
    recipeName,
    deduplicateRows: true,
    dropUnmappedColumns: true,
    mappings,
    unmappedIncoming,
  };
}

function normalizeIsoDate(raw: string): string {
  const s = raw.trim();
  if (!s) return s;

  // YYYY-MM-DD or YYYY/MM/DD
  const ymd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }

  // MM/DD/YYYY or DD/MM/YYYY (disambiguate when first part > 12)
  const slash = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (slash) {
    const p1 = Number.parseInt(slash[1], 10);
    const p2 = Number.parseInt(slash[2], 10);
    const yr = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    const month = p1 > 12 ? p2 : p1;
    const day = p1 > 12 ? p1 : p2;
    return `${yr}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const y = parsed.getUTCFullYear();
    const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
    const d = String(parsed.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return s;
}

function stripCurrency(raw: string): string {
  const s = raw.trim();
  if (!s) return s;
  const cleaned = s.replace(/[$€£¥₹,\s]/g, '');
  if (/^[+-]?\d+(?:\.\d+)?$/.test(cleaned)) {
    return cleaned;
  }
  return s;
}

export function applyCellTransforms(
  raw: string,
  ops: TransformOp[],
): { value: string; changed: boolean; normalizedNull: boolean } {
  let val = raw;
  let normalizedNull = false;

  if (ops.includes('trim')) {
    val = val.trim();
  }
  if (ops.includes('normalize_nulls') && isNullishValue(val)) {
    if (val !== '') normalizedNull = true;
    val = '';
    return { value: val, changed: val !== raw, normalizedNull };
  }
  if (ops.includes('strip_currency')) {
    val = stripCurrency(val);
  }
  if (ops.includes('iso_date')) {
    val = normalizeIsoDate(val);
  }
  if (ops.includes('lowercase')) {
    val = val.toLowerCase();
  }
  if (ops.includes('uppercase')) {
    val = val.toUpperCase();
  }

  return { value: val, changed: val !== raw, normalizedNull };
}

function checkExpectedType(val: string, expected: ColumnType): boolean {
  if (val === '') return true;
  if (expected === 'integer') return /^[+-]?\d+$/.test(val);
  if (expected === 'float' || expected === 'currency') return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(val);
  if (expected === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(val);
  if (expected === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
  if (expected === 'boolean') return /^(?:true|false|yes|no|0|1)$/i.test(val);
  return true;
}

export function replayRecipe(incoming: ParsedTable, recipe: SchemaRecipe): ReplayResult {
  const inIdx = new Map(incoming.headers.map((h, i) => [h, i]));
  const extraCols = recipe.dropUnmappedColumns ? [] : recipe.unmappedIncoming;
  const outHeaders = [...recipe.mappings.map((m) => m.targetColumn), ...extraCols];

  let cellsCleaned = 0;
  let nullsNormalized = 0;
  let missingFilled = 0;
  let duplicatesRemoved = 0;
  const seenRowKeys = new Set<string>();
  const uniqueTrackers = new Map<string, Set<string>>();
  for (const rule of recipe.mappings) {
    if (rule.unique) uniqueTrackers.set(rule.targetColumn, new Set<string>());
  }

  const outRows: string[][] = [];
  const quarantinedRows: QuarantinedRow[] = [];

  for (let rowIdx = 0; rowIdx < incoming.rows.length; rowIdx++) {
    const row = incoming.rows[rowIdx];
    const built: string[] = [];
    const rowErrors: string[] = [];

    for (const rule of recipe.mappings) {
      let cellVal = '';
      if (rule.mergeSources && rule.mergeSources.length > 0) {
        const sep = rule.mergeSeparator ?? ' ';
        const parts = rule.mergeSources
          .map((src) => {
            const idx = inIdx.get(src);
            return idx !== undefined ? (row[idx] ?? '').trim() : '';
          })
          .filter(Boolean);
        const res = applyCellTransforms(parts.join(sep), rule.transforms);
        cellVal = res.value;
        cellsCleaned += 1;
      } else if (rule.sourceColumn && inIdx.has(rule.sourceColumn)) {
        let rawVal = row[inIdx.get(rule.sourceColumn)!] ?? '';
        if (rule.splitDelimiter !== undefined && rule.splitDelimiter !== '') {
          const parts = rawVal.split(rule.splitDelimiter);
          rawVal = parts[rule.splitPartIndex ?? 0] ?? '';
        }
        const res = applyCellTransforms(rawVal, rule.transforms);
        if (res.changed) cellsCleaned += 1;
        if (res.normalizedNull) nullsNormalized += 1;
        cellVal = res.value;
      } else {
        missingFilled += 1;
        cellVal = rule.defaultValue;
      }

      if (rule.required && cellVal === '') {
        rowErrors.push(`${rule.targetColumn}: required value is empty`);
      }
      if (rule.enforceType && cellVal !== '' && !checkExpectedType(cellVal, rule.expectedType)) {
        rowErrors.push(`${rule.targetColumn}: "${cellVal}" is not valid ${rule.expectedType}`);
      }
      if (rule.unique && cellVal !== '') {
        const tracker = uniqueTrackers.get(rule.targetColumn)!;
        if (tracker.has(cellVal)) {
          rowErrors.push(`${rule.targetColumn}: duplicate unique value "${cellVal}"`);
        }
      }

      built.push(cellVal);
    }

    for (const extra of extraCols) {
      const idx = inIdx.get(extra);
      built.push(idx !== undefined ? (row[idx] ?? '').trim() : '');
    }

    if (recipe.deduplicateRows) {
      const key = JSON.stringify(built);
      if (seenRowKeys.has(key)) {
        duplicatesRemoved += 1;
        continue;
      }
      seenRowKeys.add(key);
    }

    if (rowErrors.length > 0) {
      quarantinedRows.push({
        rowNumber: rowIdx + 2,
        reason: rowErrors.join('; '),
        cells: built,
      });
      continue;
    }

    // Record unique keys only for accepted clean rows
    recipe.mappings.forEach((rule, idx) => {
      if (rule.unique && built[idx] !== '') {
        uniqueTrackers.get(rule.targetColumn)?.add(built[idx]);
      }
    });

    outRows.push(built);
  }

  const columnsRemapped = recipe.mappings.filter(
    (m) => m.sourceColumn !== null && m.sourceColumn !== m.targetColumn,
  ).length;

  return {
    headers: outHeaders,
    rows: outRows,
    quarantinedRows,
    stats: {
      inputRows: incoming.rows.length,
      outputRows: outRows.length,
      quarantinedCount: quarantinedRows.length,
      duplicatesRemoved,
      cellsCleaned,
      nullsNormalized,
      columnsRemapped,
      missingFilled,
    },
  };
}
