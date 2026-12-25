export type ColumnType = 'integer' | 'float' | 'currency' | 'date' | 'boolean' | 'email' | 'string';

export interface ParsedTable {
  name: string;
  delimiter: string;
  hadBom: boolean;
  headers: string[];
  rows: string[][];
}

export interface ColumnProfile {
  name: string;
  inferredType: ColumnType;
  nullCount: number;
  nonNullCount: number;
  distinctCount: number;
  samples: string[];
}

const NULL_TOKENS = new Set(['', 'null', 'none', 'na', 'n/a', 'nan', '-', '--', 'nil', 'undefined']);
const CURRENCY_RE = /^[+-]?\s*[$€£¥₹]\s*\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^[+-]?\s*\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const INT_RE = /^[+-]?\d+$/;
const FLOAT_RE = /^[+-]?(?:\d+\.\d+|\d+\.\d*|\.\d+)$/;
const BOOL_RE = /^(?:true|false|yes|no|y|n|0|1)$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_RE =
  /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})$/;

export function isNullishValue(raw: string): boolean {
  return NULL_TOKENS.has(raw.trim().toLowerCase());
}

export function detectDelimiter(text: string): string {
  const firstLines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 5);
  if (firstLines.length === 0) return ',';
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = firstLines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === delim && !inQuotes) {
          count += 1;
        }
      }
      return count;
    });
    const minC = Math.min(...counts);
    const maxC = Math.max(...counts);
    if (minC === 0) continue;
    const consistencyBonus = minC === maxC ? 10 : 0;
    const score = minC + consistencyBonus;
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

export function parseCsv(rawText: string, name = 'dataset.csv'): ParsedTable {
  const hadBom = rawText.charCodeAt(0) === 0xfeff;
  const text = hadBom ? rawText.slice(1) : rawText;
  const delimiter = detectDelimiter(text);

  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    records.push(row);
  }

  const nonEmpty = records.filter((r) => !(r.length === 1 && r[0].trim() === ''));
  if (nonEmpty.length === 0) {
    return { name, delimiter, hadBom, headers: [], rows: [] };
  }

  const headers = nonEmpty[0].map((h, idx) => h.trim() || `column_${idx + 1}`);
  const rows = nonEmpty.slice(1).map((r) => {
    const padded = r.slice(0, headers.length);
    while (padded.length < headers.length) padded.push('');
    return padded;
  });

  return { name, delimiter, hadBom, headers, rows };
}

export function inferColumnType(values: string[]): ColumnType {
  const clean = values.map((v) => v.trim()).filter((v) => !isNullishValue(v));
  if (clean.length === 0) return 'string';

  const ratio = (re: RegExp) => clean.filter((v) => re.test(v)).length / clean.length;

  if (ratio(EMAIL_RE) >= 0.85) return 'email';
  if (ratio(DATE_RE) >= 0.85) return 'date';
  if (ratio(INT_RE) >= 0.9) return 'integer';
  if (ratio(FLOAT_RE) >= 0.9 || (ratio(INT_RE) + ratio(FLOAT_RE) >= 0.9 && ratio(FLOAT_RE) > 0)) {
    return 'float';
  }
  if (ratio(CURRENCY_RE) >= 0.6) return 'currency';
  if (ratio(BOOL_RE) >= 0.9) return 'boolean';
  return 'string';
}

export function profileTable(table: ParsedTable): ColumnProfile[] {
  return table.headers.map((header, colIdx) => {
    const colVals = table.rows.map((r) => r[colIdx] ?? '');
    let nullCount = 0;
    const distinct = new Set<string>();
    const samples: string[] = [];

    for (const v of colVals) {
      if (isNullishValue(v)) {
        nullCount += 1;
      } else {
        const trimmed = v.trim();
        distinct.add(trimmed);
        if (samples.length < 3 && !samples.includes(trimmed)) {
          samples.push(trimmed);
        }
      }
    }

    return {
      name: header,
      inferredType: inferColumnType(colVals),
      nullCount,
      nonNullCount: colVals.length - nullCount,
      distinctCount: distinct.size,
      samples,
    };
  });
}

export function serializeCsv(headers: string[], rows: string[][]): string {
  const escapeCell = (val: string) => {
    if (/[",\r\n]/.test(val)) {
      return `"${val.replace(/"/g, '""')}"`;
    }
    return val;
  };
  const lines = [headers.map(escapeCell).join(',')];
  for (const row of rows) {
    lines.push(row.map((c) => escapeCell(c ?? '')).join(','));
  }
  return `${lines.join('\n')}\n`;
}
