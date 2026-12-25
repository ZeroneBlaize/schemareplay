import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  ClipboardPaste,
  Code2,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  GitCompareArrows,
  Moon,
  Scissors,
  Sun,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import { generateDuckDbSql, generatePandasScript, generatePolarsScript } from './lib/codegen';
import { parseCsv, serializeCsv, type ParsedTable } from './lib/csvParser';
import { PRESETS } from './lib/presets';
import {
  diffSchemas,
  replayRecipe,
  type DriftStatus,
  type SchemaRecipe,
  type TransformOp,
} from './lib/schemaEngine';

type ActiveTab = 'diff' | 'preview' | 'code';

const ALL_OPS: Array<{ op: TransformOp; label: string }> = [
  { op: 'trim', label: 'trim' },
  { op: 'normalize_nulls', label: 'nulls' },
  { op: 'strip_currency', label: '$->num' },
  { op: 'iso_date', label: 'ISO date' },
  { op: 'lowercase', label: 'lower' },
  { op: 'uppercase', label: 'upper' },
];

function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const RECIPE_LIB_KEY = 'schemareplay_library_v1';

interface SavedRecipeEntry {
  id: string;
  name: string;
  savedAt: string;
  recipe: SchemaRecipe;
}

function loadRecipeLibrary(): SavedRecipeEntry[] {
  try {
    const raw = localStorage.getItem(RECIPE_LIB_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedRecipeEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [activeTab, setActiveTab] = useState<ActiveTab>('diff');
  const [presetId, setPresetId] = useState<string>(PRESETS[0].id);

  const [baseline, setBaseline] = useState<ParsedTable>(() =>
    parseCsv(PRESETS[0].baselineCsv, PRESETS[0].baselineName),
  );
  const [incoming, setIncoming] = useState<ParsedTable>(() =>
    parseCsv(PRESETS[0].incomingCsv, PRESETS[0].incomingName),
  );
  const [recipe, setRecipe] = useState<SchemaRecipe>(() =>
    diffSchemas(
      parseCsv(PRESETS[0].baselineCsv, PRESETS[0].baselineName),
      parseCsv(PRESETS[0].incomingCsv, PRESETS[0].incomingName),
      PRESETS[0].id,
    ),
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [recipeMessage, setRecipeMessage] = useState<string>('');
  const [pasteTarget, setPasteTarget] = useState<'baseline' | 'incoming' | null>(null);
  const [pasteText, setPasteText] = useState<string>('');
  const [dragTarget, setDragTarget] = useState<'baseline' | 'incoming' | null>(null);
  const [library, setLibrary] = useState<SavedRecipeEntry[]>(() => loadRecipeLibrary());
  const [saveName, setSaveName] = useState<string>('');
  const [expandedSplitCol, setExpandedSplitCol] = useState<string | null>(null);

  const baseInputRef = useRef<HTMLInputElement | null>(null);
  const incInputRef = useRef<HTMLInputElement | null>(null);
  const recipeInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(RECIPE_LIB_KEY, JSON.stringify(library));
    } catch {
      // ignore storage quota failures
    }
  }, [library]);

  const replay = useMemo(() => replayRecipe(incoming, recipe), [incoming, recipe]);
  const pandasCode = useMemo(() => generatePandasScript(recipe, incoming.name), [recipe, incoming.name]);
  const polarsCode = useMemo(() => generatePolarsScript(recipe, incoming.name), [recipe, incoming.name]);
  const duckDbSql = useMemo(() => generateDuckDbSql(recipe, incoming.name), [recipe, incoming.name]);

  const loadPreset = (id: string) => {
    const found = PRESETS.find((p) => p.id === id);
    if (!found) return;
    const b = parseCsv(found.baselineCsv, found.baselineName);
    const inc = parseCsv(found.incomingCsv, found.incomingName);
    setPresetId(id);
    setBaseline(b);
    setIncoming(inc);
    setRecipe(diffSchemas(b, inc, id));
    setRecipeMessage('');
  };

  const ingestFiles = async (role: 'baseline' | 'incoming', files: File[]) => {
    if (files.length === 0) return;
    if (role === 'baseline' || files.length === 1) {
      const f = files[0];
      const text = await f.text();
      const parsed = parseCsv(text, f.name);
      if (role === 'baseline') {
        setBaseline(parsed);
        setRecipe(diffSchemas(parsed, incoming, f.name.replace(/\.[^.]+$/, '')));
      } else {
        setIncoming(parsed);
        setRecipe(diffSchemas(baseline, parsed, recipe.recipeName));
      }
      setPresetId('custom');
      setRecipeMessage(`Loaded ${f.name} (${parsed.rows.length} rows, ${parsed.headers.length} columns).`);
      return;
    }

    // Batch multi-file incoming replay: parse and union rows across all dropped weekly CSVs
    const tables = await Promise.all(files.map(async (f) => parseCsv(await f.text(), f.name)));
    const first = tables[0];
    const unionHeaders = Array.from(new Set(tables.flatMap((t) => t.headers)));
    const mergedRows: string[][] = [];
    for (const tbl of tables) {
      const idxMap = new Map(tbl.headers.map((h, i) => [h, i]));
      for (const r of tbl.rows) {
        mergedRows.push(unionHeaders.map((h) => (idxMap.has(h) ? (r[idxMap.get(h)!] ?? '') : '')));
      }
    }
    const batchTable: ParsedTable = {
      name: `${files.length}_files_batch.csv`,
      delimiter: first.delimiter,
      hadBom: tables.some((t) => t.hadBom),
      headers: unionHeaders,
      rows: mergedRows,
    };
    setIncoming(batchTable);
    setRecipe(diffSchemas(baseline, batchTable, recipe.recipeName));
    setPresetId('custom');
    setRecipeMessage(
      `Batch merged ${files.length} incoming CSV files (${mergedRows.length} total rows, ${unionHeaders.length} columns).`,
    );
  };

  const handleCsvUpload = (role: 'baseline' | 'incoming') => (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) void ingestFiles(role, files);
    e.target.value = '';
  };

  const handleDropZone = (role: 'baseline' | 'incoming') => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragTarget(null);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) void ingestFiles(role, files);
  };

  const handleApplyPaste = () => {
    if (!pasteTarget || !pasteText.trim()) return;
    const parsed = parseCsv(pasteText, `pasted_${pasteTarget}.csv`);
    if (pasteTarget === 'baseline') {
      setBaseline(parsed);
      setRecipe(diffSchemas(parsed, incoming, 'pasted_recipe'));
    } else {
      setIncoming(parsed);
      setRecipe(diffSchemas(baseline, parsed, recipe.recipeName));
    }
    setPresetId('custom');
    setRecipeMessage(
      `Parsed pasted ${pasteTarget} data (${parsed.rows.length} rows, delimiter "${parsed.delimiter === '\t' ? 'TAB' : parsed.delimiter}").`,
    );
    setPasteTarget(null);
    setPasteText('');
  };

  const toggleConstraint = (targetColumn: string, key: 'required' | 'enforceType' | 'unique') => {
    setRecipe((prev) => ({
      ...prev,
      mappings: prev.mappings.map((m) =>
        m.targetColumn === targetColumn ? { ...m, [key]: !m[key] } : m,
      ),
    }));
  };

  const handleSaveToLibrary = () => {
    const name = (saveName.trim() || recipe.recipeName || 'Vendor Recipe').slice(0, 48);
    const entry: SavedRecipeEntry = {
      id: `rec_${Date.now()}`,
      name,
      savedAt: new Date().toISOString().slice(0, 10),
      recipe: { ...recipe, recipeName: name },
    };
    setLibrary((prev) => [entry, ...prev.filter((r) => r.name !== name)].slice(0, 20));
    setSaveName('');
    setRecipeMessage(`Saved "${name}" to browser Recipe Library.`);
  };

  const updateSplitRule = (targetColumn: string, delimiter: string, partIndex: number) => {
    setRecipe((prev) => ({
      ...prev,
      mappings: prev.mappings.map((m) =>
        m.targetColumn === targetColumn
          ? {
              ...m,
              splitDelimiter: delimiter || undefined,
              splitPartIndex: delimiter ? Math.max(0, partIndex) : undefined,
              mergeSources: undefined,
            }
          : m,
      ),
    }));
  };

  const updateMergeRule = (targetColumn: string, secondCol: string, separator: string) => {
    setRecipe((prev) => ({
      ...prev,
      mappings: prev.mappings.map((m) => {
        if (m.targetColumn !== targetColumn) return m;
        if (!secondCol || !m.sourceColumn) {
          return { ...m, mergeSources: undefined, mergeSeparator: undefined };
        }
        return {
          ...m,
          mergeSources: [m.sourceColumn, secondCol],
          mergeSeparator: separator,
          splitDelimiter: undefined,
        };
      }),
    }));
  };

  const handleRecipeImport = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as SchemaRecipe;
        if (parsed.version === '1.0' && Array.isArray(parsed.mappings)) {
          setRecipe(parsed);
          setRecipeMessage(`Replayed recipe "${parsed.recipeName}" (${parsed.mappings.length} column rules).`);
        } else {
          setRecipeMessage('Invalid .schemareplay.json format.');
        }
      } catch {
        setRecipeMessage('Could not parse JSON recipe file.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const updateSourceColumn = (targetColumn: string, sourceColumn: string) => {
    setRecipe((prev) => {
      const nextMappings = prev.mappings.map((m) => {
        if (m.targetColumn !== targetColumn) return m;
        const src = sourceColumn === '__MISSING__' ? null : sourceColumn;
        const status: DriftStatus =
          src === null ? 'missing' : src === m.targetColumn ? 'matched' : 'renamed';
        return { ...m, sourceColumn: src, status, confidence: src ? 1 : 0 };
      });
      const used = new Set(nextMappings.map((m) => m.sourceColumn).filter(Boolean));
      const unmappedIncoming = incoming.headers.filter((h) => !used.has(h));
      return { ...prev, mappings: nextMappings, unmappedIncoming };
    });
  };

  const toggleTransform = (targetColumn: string, op: TransformOp) => {
    setRecipe((prev) => ({
      ...prev,
      mappings: prev.mappings.map((m) => {
        if (m.targetColumn !== targetColumn) return m;
        const exists = m.transforms.includes(op);
        return {
          ...m,
          transforms: exists ? m.transforms.filter((t) => t !== op) : [...m.transforms, op],
        };
      }),
    }));
  };

  const updateDefaultValue = (targetColumn: string, val: string) => {
    setRecipe((prev) => ({
      ...prev,
      mappings: prev.mappings.map((m) =>
        m.targetColumn === targetColumn ? { ...m, defaultValue: val } : m,
      ),
    }));
  };

  const copySnippet = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  const driftCount = recipe.mappings.filter((m) => m.status !== 'matched').length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              SR
            </div>
            <div>
              <div className="brand-title">schemareplay</div>
              <div className="brand-sub">Browser-Local CSV Schema-Drift Diff &amp; Replay Studio</div>
            </div>
          </div>

          <div className="nav-controls">
            <div className="tab-group" role="tablist" aria-label="Workspace tabs">
              <button
                type="button"
                role="tab"
                className="tab-btn"
                aria-selected={activeTab === 'diff'}
                onClick={() => setActiveTab('diff')}
              >
                <GitCompareArrows size={14} />
                Diff &amp; Remap
              </button>
              <button
                type="button"
                role="tab"
                className="tab-btn"
                aria-selected={activeTab === 'preview'}
                onClick={() => setActiveTab('preview')}
              >
                <Table2 size={14} />
                Preview &amp; Export
              </button>
              <button
                type="button"
                role="tab"
                className="tab-btn"
                aria-selected={activeTab === 'code'}
                onClick={() => setActiveTab('code')}
              >
                <Code2 size={14} />
                Codegen
              </button>
            </div>

            <button
              type="button"
              className="icon-btn"
              aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            >
              {theme === 'light' ? <Moon size={15} /> : <Sun size={15} />}
            </button>
          </div>
        </div>
      </header>

      <main className="main-wrap">
        <section className="panel">
          <div className="panel-body">
            <div className="preset-row">
              <div className="btn-group" role="group" aria-label="Sample drift presets">
                {PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="preset-pill"
                    aria-pressed={presetId === p.id}
                    onClick={() => loadPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="btn-group">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => recipeInputRef.current?.click()}
                >
                  <Upload size={14} />
                  Load Recipe (.json)
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    downloadText(
                      `${recipe.recipeName}.schemareplay.json`,
                      JSON.stringify(recipe, null, 2),
                      'application/json',
                    )
                  }
                >
                  <FileJson size={14} />
                  Save Recipe
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() =>
                    downloadText(
                      'normalized_output.csv',
                      serializeCsv(replay.headers, replay.rows),
                      'text/csv;charset=utf-8',
                    )
                  }
                >
                  <Download size={14} />
                  Export Clean CSV
                </button>
              </div>
            </div>

            <input
              ref={baseInputRef}
              type="file"
              accept=".csv,.tsv,.txt"
              hidden
              onChange={handleCsvUpload('baseline')}
            />
            <input
              ref={incInputRef}
              type="file"
              multiple
              accept=".csv,.tsv,.txt"
              hidden
              onChange={handleCsvUpload('incoming')}
            />
            <input
              ref={recipeInputRef}
              type="file"
              accept=".json"
              hidden
              onChange={handleRecipeImport}
            />

            <div className="upload-grid">
              <div
                className={`upload-card ${dragTarget === 'baseline' ? 'drag-active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragTarget('baseline');
                }}
                onDragLeave={() => setDragTarget(null)}
                onDrop={handleDropZone('baseline')}
              >
                <div>
                  <div className="upload-meta">Baseline Contract CSV (drop or paste)</div>
                  <div className="upload-name">{baseline.name}</div>
                  <div className="upload-meta">
                    {baseline.headers.length} cols &middot; {baseline.rows.length} rows &middot; delimiter{' '}
                    <code>{baseline.delimiter === '\t' ? 'TAB' : baseline.delimiter}</code>
                  </div>
                </div>
                <div className="btn-group">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPasteTarget(pasteTarget === 'baseline' ? null : 'baseline');
                      setPasteText('');
                    }}
                  >
                    <ClipboardPaste size={14} />
                    Paste
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => baseInputRef.current?.click()}
                  >
                    <FileSpreadsheet size={14} />
                    Replace
                  </button>
                </div>
              </div>

              <div
                className={`upload-card ${dragTarget === 'incoming' ? 'drag-active' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragTarget('incoming');
                }}
                onDragLeave={() => setDragTarget(null)}
                onDrop={handleDropZone('incoming')}
              >
                <div>
                  <div className="upload-meta">Incoming Drop CSV(s) — drop 1+ files for batch replay</div>
                  <div className="upload-name">{incoming.name}</div>
                  <div className="upload-meta">
                    {incoming.headers.length} cols &middot; {incoming.rows.length} rows &middot; delimiter{' '}
                    <code>{incoming.delimiter === '\t' ? 'TAB' : incoming.delimiter}</code>
                  </div>
                </div>
                <div className="btn-group">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPasteTarget(pasteTarget === 'incoming' ? null : 'incoming');
                      setPasteText('');
                    }}
                  >
                    <ClipboardPaste size={14} />
                    Paste
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => incInputRef.current?.click()}
                  >
                    <FileSpreadsheet size={14} />
                    Upload 1+
                  </button>
                </div>
              </div>
            </div>

            {pasteTarget && (
              <div className="paste-box">
                <label htmlFor="csv-paste-area" className="upload-meta">
                  Paste raw CSV / TSV from Excel or Slack for <strong>{pasteTarget}</strong>:
                </label>
                <textarea
                  id="csv-paste-area"
                  className="paste-textarea"
                  placeholder="col_a,col_b&#10;val_1,val_2"
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
                <div className="btn-group" style={{ marginTop: 8 }}>
                  <button type="button" className="btn-primary" onClick={handleApplyPaste}>
                    Parse Pasted Data
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setPasteTarget(null);
                      setPasteText('');
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {recipeMessage && <p className="banner-note">{recipeMessage}</p>}

            <div className="library-bar" aria-label="Local Recipe Library">
              <div className="library-save-group">
                <input
                  type="text"
                  className="default-input"
                  placeholder="Save recipe name (e.g. Stripe Weekly)..."
                  aria-label="Recipe library name"
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="save-library-btn"
                  onClick={handleSaveToLibrary}
                >
                  <BookmarkPlus size={14} />
                  Save Local
                </button>
              </div>
              {library.length > 0 && (
                <div className="library-chips">
                  {library.map((entry) => (
                    <span key={entry.id} className="lib-chip">
                      <button
                        type="button"
                        className="lib-chip-load"
                        onClick={() => {
                          setRecipe(entry.recipe);
                          setRecipeMessage(`Loaded local recipe "${entry.name}" (${entry.savedAt}).`);
                        }}
                      >
                        {entry.name}
                      </button>
                      <button
                        type="button"
                        className="lib-chip-del"
                        aria-label={`Delete saved recipe ${entry.name}`}
                        onClick={() => setLibrary((prev) => prev.filter((r) => r.id !== entry.id))}
                      >
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="stats-grid" aria-label="Schema drift summary">
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-drift">
              {driftCount}
            </div>
            <div className="stat-lbl">Schema Drift Rules</div>
          </div>
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-remapped">
              {replay.stats.columnsRemapped}
            </div>
            <div className="stat-lbl">Headers Remapped</div>
          </div>
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-cleaned">
              {replay.stats.cellsCleaned}
            </div>
            <div className="stat-lbl">Cells Normalized</div>
          </div>
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-dupes">
              {replay.stats.duplicatesRemoved}
            </div>
            <div className="stat-lbl">Duplicates Removed</div>
          </div>
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-rows">
              {replay.stats.outputRows}
            </div>
            <div className="stat-lbl">Clean Output Rows</div>
          </div>
          <div className="stat-card">
            <div className="stat-val" data-testid="stat-quarantined">
              {replay.stats.quarantinedCount}
            </div>
            <div className="stat-lbl">Quarantined Rows</div>
          </div>
        </section>

        {activeTab === 'diff' && (
          <section className="panel">
            <div className="panel-head">
              <h1 className="panel-title">Column Drift Diff &amp; Cleaning Transforms</h1>
              <div className="toggle-row" style={{ marginTop: 0 }}>
                <label className="toggle-label">
                  <input
                    type="checkbox"
                    checked={recipe.deduplicateRows}
                    onChange={(e) =>
                      setRecipe((prev) => ({ ...prev, deduplicateRows: e.target.checked }))
                    }
                  />
                  Deduplicate identical rows
                </label>
                <label className="toggle-label">
                  <input
                    type="checkbox"
                    checked={recipe.dropUnmappedColumns}
                    onChange={(e) =>
                      setRecipe((prev) => ({ ...prev, dropUnmappedColumns: e.target.checked }))
                    }
                  />
                  Drop unmapped extra columns ({recipe.unmappedIncoming.length})
                </label>
              </div>
            </div>

            <div className="panel-body">
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Baseline Column</th>
                      <th>Status</th>
                      <th>Incoming Source Mapping</th>
                      <th>Types (Expected -&gt; Seen)</th>
                      <th>Cleaning Transforms / Default</th>
                      <th>Row Contract</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipe.mappings.map((rule) => (
                      <tr key={rule.targetColumn}>
                        <td>
                          <code>{rule.targetColumn}</code>
                        </td>
                        <td>
                          <span className={`status-badge status-${rule.status}`}>
                            {rule.status === 'renamed'
                              ? `renamed ${Math.round(rule.confidence * 100)}%`
                              : rule.status.replace('_', ' ')}
                          </span>
                        </td>
                        <td>
                          <select
                            aria-label={`Source column for ${rule.targetColumn}`}
                            className="map-select"
                            value={rule.sourceColumn ?? '__MISSING__'}
                            onChange={(e) => updateSourceColumn(rule.targetColumn, e.target.value)}
                          >
                            <option value="__MISSING__">-- missing (use default) --</option>
                            {incoming.headers.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <code>
                            {rule.expectedType} -&gt; {rule.observedType ?? 'none'}
                          </code>
                        </td>
                        <td>
                          {rule.sourceColumn ? (
                            <div>
                              <div className="ops-wrap">
                                {ALL_OPS.map((item) => (
                                  <button
                                    key={item.op}
                                    type="button"
                                    className="op-chip"
                                    aria-pressed={rule.transforms.includes(item.op)}
                                    onClick={() => toggleTransform(rule.targetColumn, item.op)}
                                  >
                                    {item.label}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  className="op-chip"
                                  aria-pressed={
                                    expandedSplitCol === rule.targetColumn ||
                                    Boolean(rule.splitDelimiter) ||
                                    Boolean(rule.mergeSources?.length)
                                  }
                                  onClick={() =>
                                    setExpandedSplitCol((curr) =>
                                      curr === rule.targetColumn ? null : rule.targetColumn,
                                    )
                                  }
                                  title="Configure column Split or Merge"
                                >
                                  <Scissors size={10} style={{ marginRight: 3, verticalAlign: 'middle' }} />
                                  split/merge
                                </button>
                              </div>
                              {expandedSplitCol === rule.targetColumn && (
                                <div className="split-merge-row">
                                  <input
                                    type="text"
                                    className="mini-input"
                                    placeholder="Split delim"
                                    aria-label={`Split delimiter for ${rule.targetColumn}`}
                                    value={rule.splitDelimiter ?? ''}
                                    onChange={(e) =>
                                      updateSplitRule(
                                        rule.targetColumn,
                                        e.target.value,
                                        rule.splitPartIndex ?? 0,
                                      )
                                    }
                                  />
                                  <input
                                    type="number"
                                    min={0}
                                    max={9}
                                    className="mini-input num"
                                    aria-label={`Split part index for ${rule.targetColumn}`}
                                    value={rule.splitPartIndex ?? 0}
                                    onChange={(e) =>
                                      updateSplitRule(
                                        rule.targetColumn,
                                        rule.splitDelimiter ?? ' ',
                                        Number.parseInt(e.target.value, 10) || 0,
                                      )
                                    }
                                  />
                                  <select
                                    className="mini-select"
                                    aria-label={`Merge second column into ${rule.targetColumn}`}
                                    value={rule.mergeSources?.[1] ?? ''}
                                    onChange={(e) =>
                                      updateMergeRule(
                                        rule.targetColumn,
                                        e.target.value,
                                        rule.mergeSeparator ?? ' ',
                                      )
                                    }
                                  >
                                    <option value="">+ Merge col...</option>
                                    {incoming.headers
                                      .filter((h) => h !== rule.sourceColumn)
                                      .map((h) => (
                                        <option key={h} value={h}>
                                          + {h}
                                        </option>
                                      ))}
                                  </select>
                                </div>
                              )}
                            </div>
                          ) : (
                            <input
                              type="text"
                              className="default-input"
                              placeholder="Backfill default..."
                              aria-label={`Default value for ${rule.targetColumn}`}
                              value={rule.defaultValue}
                              onChange={(e) => updateDefaultValue(rule.targetColumn, e.target.value)}
                            />
                          )}
                        </td>
                        <td>
                          <div className="ops-wrap">
                            <button
                              type="button"
                              className="op-chip"
                              aria-pressed={Boolean(rule.required)}
                              onClick={() => toggleConstraint(rule.targetColumn, 'required')}
                            >
                              req
                            </button>
                            <button
                              type="button"
                              className="op-chip"
                              aria-pressed={Boolean(rule.enforceType)}
                              onClick={() => toggleConstraint(rule.targetColumn, 'enforceType')}
                            >
                              type
                            </button>
                            <button
                              type="button"
                              className="op-chip"
                              aria-pressed={Boolean(rule.unique)}
                              onClick={() => toggleConstraint(rule.targetColumn, 'unique')}
                            >
                              uniq
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {recipe.unmappedIncoming.length > 0 && (
                <p className="banner-note">
                  Surprise extra incoming column(s):{' '}
                  {recipe.unmappedIncoming.map((col) => (
                    <code key={col} style={{ marginRight: 8 }}>
                      {col}
                    </code>
                  ))}
                  {recipe.dropUnmappedColumns ? '(will be dropped to protect contract)' : '(appended at end)'}
                </p>
              )}
            </div>
          </section>
        )}

        {activeTab === 'preview' && (
          <>
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">
                  Normalized Output Preview ({replay.stats.outputRows} rows &times; {replay.headers.length}{' '}
                  columns)
                </h2>
                <div className="btn-group">
                  {replay.quarantinedRows.length > 0 && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        downloadText(
                          'quarantined_rows.csv',
                          serializeCsv(
                            ['source_row', 'quarantine_reason', ...replay.headers],
                            replay.quarantinedRows.map((q) => [String(q.rowNumber), q.reason, ...q.cells]),
                          ),
                          'text/csv;charset=utf-8',
                        )
                      }
                    >
                      <AlertTriangle size={14} />
                      Export Quarantined ({replay.quarantinedRows.length})
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() =>
                      downloadText(
                        'normalized_output.csv',
                        serializeCsv(replay.headers, replay.rows),
                        'text/csv;charset=utf-8',
                      )
                    }
                  >
                    <Download size={14} />
                    Download Clean CSV
                  </button>
                </div>
              </div>
              <div className="panel-body">
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        {replay.headers.map((h) => (
                          <th key={h}>
                            <code>{h}</code>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {replay.rows.slice(0, 50).map((row, rIdx) => (
                        <tr key={`row-${rIdx}`}>
                          <td>{rIdx + 1}</td>
                          {row.map((cell, cIdx) => (
                            <td key={`cell-${rIdx}-${cIdx}`}>
                              {cell === '' ? <span style={{ color: 'var(--ink-muted)' }}>NULL</span> : cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>

            {replay.quarantinedRows.length > 0 && (
              <section className="panel">
                <div className="panel-head">
                  <h2 className="panel-title">
                    Quarantined Rows Failing Contract ({replay.quarantinedRows.length})
                  </h2>
                </div>
                <div className="panel-body">
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>CSV Row</th>
                          <th>Failure Reason</th>
                          {replay.headers.map((h) => (
                            <th key={`qh-${h}`}>
                              <code>{h}</code>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {replay.quarantinedRows.slice(0, 50).map((q) => (
                          <tr key={`qrow-${q.rowNumber}`}>
                            <td>#{q.rowNumber}</td>
                            <td style={{ color: 'var(--danger)' }}>{q.reason}</td>
                            {q.cells.map((cell, cIdx) => (
                              <td key={`qcell-${q.rowNumber}-${cIdx}`}>{cell || 'NULL'}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </section>
            )}
          </>
        )}

        {activeTab === 'code' && (
          <div className="code-grid">
            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Python pandas Replay Script</h2>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void copySnippet('pandas', pandasCode)}
                >
                  {copiedKey === 'pandas' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'pandas' ? 'Copied' : 'Copy Python'}
                </button>
              </div>
              <div className="panel-body">
                <pre className="code-pre">
                  <code>{pandasCode}</code>
                </pre>
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <h2 className="panel-title">Python Polars Replay Script</h2>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void copySnippet('polars', polarsCode)}
                >
                  {copiedKey === 'polars' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'polars' ? 'Copied' : 'Copy Polars'}
                </button>
              </div>
              <div className="panel-body">
                <pre className="code-pre">
                  <code>{polarsCode}</code>
                </pre>
              </div>
            </section>

            <section className="panel" style={{ gridColumn: '1 / -1' }}>
              <div className="panel-head">
                <h2 className="panel-title">DuckDB SQL Replay Query</h2>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void copySnippet('duckdb', duckDbSql)}
                >
                  {copiedKey === 'duckdb' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'duckdb' ? 'Copied' : 'Copy SQL'}
                </button>
              </div>
              <div className="panel-body">
                <pre className="code-pre">
                  <code>{duckDbSql}</code>
                </pre>
              </div>
            </section>
          </div>
        )}
      </main>

      <footer className="footer">
        100% browser-local CSV processing &mdash; your files never leave this device &middot;{' '}
        <a href="https://github.com/ZeroneBlaize/schemareplay" target="_blank" rel="noreferrer">
          ZeroneBlaize/schemareplay
        </a>
      </footer>
    </div>
  );
}
