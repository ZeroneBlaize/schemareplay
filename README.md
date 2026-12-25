# schemareplay

![schemareplay — Browser-local CSV schema-drift diff, fuzzy header remapper & replayable cleaning recipe studio](docs/social-preview.png)

**Browser-local CSV schema-drift diff, fuzzy header remapper, replayable `.schemareplay.json` cleaning recipe studio, and 1-click Python `pandas` / DuckDB codegen PWA.**

[Launch Live App](https://zeroneblaize.github.io/schemareplay/) · [Security Policy](SECURITY.md) · [Credits](CREDITS.md)

---

## Why `schemareplay`?

Recurring vendor, CRM, and ERP CSV drops routinely break weekly data pipelines: headers get renamed (`Cust_ID` instead of `customer_id`, `Txn Date` instead of `invoice_date`), delimiters switch to semicolons, currency symbols (`"$1,450.00"`) or `"N/A"` tokens corrupt numeric columns, required columns vanish, and duplicate rows creep in.

`schemareplay` solves recurring CSV drift **100% inside your browser** (zero cloud upload, zero Java server install):

- **RFC 4180 Parser & Dialect Auto-Detector** — strips UTF-8 BOMs, auto-detects `,`, `;`, `TAB`, and `|` delimiters, and infers semantic types (`integer`, `float`, `currency`, `date`, `boolean`, `email`, `string`).
- **Schema-Drift Diff & Fuzzy Header Remapper** — compares your Baseline Contract CSV against any new incoming drop using alias-aware tokenization + Levenshtein similarity + type compatibility, classifying every column as `matched`, `renamed`, `type drift`, or `missing`.
- **Interactive Per-Column Cleaning Pipeline** — toggle `trim`, `nulls`, `$->num` currency stripping, `ISO date` normalization, `lower`/`upper`, default backfills, duplicate row removal, and extra-column dropping.
- **Replayable `.schemareplay.json` Recipes** — save your mapping + cleaning rules once, then drop Week 3 / Week 4 CSV exports onto the same recipe.
- **1-Click `pandas` & DuckDB Codegen** — copy or download deterministic, safely escaped Python `pandas` and DuckDB SQL scripts directly from your active recipe.

---

## Screenshots

| Desktop (`1440×900`) | Mobile (`390×844`) |
| :---: | :---: |
| ![schemareplay desktop](docs/screenshots/desktop.png) | ![schemareplay mobile](docs/screenshots/mobile.png) |

---

## Local Development

```bash
npm ci
npm run verify   # tsc --noEmit && eslint src && vitest run && vite build
npm run dev
```

---

## License & Credits

MIT License — see [LICENSE](LICENSE), [CREDITS.md](CREDITS.md), and [SECURITY.md](SECURITY.md).
