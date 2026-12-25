import { describe, expect, it } from 'vitest';
import { generateDuckDbSql, generatePandasScript } from '../codegen';
import { parseCsv, serializeCsv } from '../csvParser';
import { PRESETS } from '../presets';
import { diffSchemas, replayRecipe } from '../schemaEngine';

describe('schemareplay core engine', () => {
  it('parses RFC-4180 CSV with BOM, quoted commas, and semicolon auto-detection', () => {
    const bomCsv = '\uFEFFa,b,c\n"1,000","hello ""world""",ok\n';
    const parsed = parseCsv(bomCsv);
    expect(parsed.hadBom).toBe(true);
    expect(parsed.delimiter).toBe(',');
    expect(parsed.rows[0]).toEqual(['1,000', 'hello "world"', 'ok']);

    const semi = parseCsv(PRESETS[1].incomingCsv);
    expect(semi.delimiter).toBe(';');
    expect(semi.headers).toContain('SKU_Code');
  });

  it('diffs schema drift, fuzzy-remaps renamed headers, cleans cells, deduplicates rows, and generates pandas + DuckDB code', () => {
    const base = parseCsv(PRESETS[0].baselineCsv, PRESETS[0].baselineName);
    const inc = parseCsv(PRESETS[0].incomingCsv, PRESETS[0].incomingName);
    const recipe = diffSchemas(base, inc, 'saas_billing_recipe');

    const byTarget = new Map(recipe.mappings.map((m) => [m.targetColumn, m]));
    expect(byTarget.get('customer_id')?.sourceColumn).toBe('Cust_ID');
    expect(byTarget.get('invoice_date')?.sourceColumn).toBe('Txn Date');
    expect(byTarget.get('amount')?.sourceColumn).toBe('Amt_USD');
    expect(byTarget.get('contact_email')?.sourceColumn).toBe('Mail');
    expect(byTarget.get('plan_tier')?.status).toBe('missing');
    expect(recipe.unmappedIncoming).toContain('internal_note');

    const replay = replayRecipe(inc, recipe);
    expect(replay.headers).toEqual(['customer_id', 'invoice_date', 'amount', 'contact_email', 'plan_tier']);
    expect(replay.stats.duplicatesRemoved).toBe(1);
    expect(replay.stats.outputRows).toBe(3);
    expect(replay.rows[0]).toEqual(['CUST-1001', '2026-03-08', '1450.00', 'ops@northwind.io', '']);
    expect(replay.rows[2][2]).toBe('');

    const outCsv = serializeCsv(replay.headers, replay.rows);
    expect(outCsv).toContain('CUST-1001,2026-03-08,1450.00,ops@northwind.io,');

    const py = generatePandasScript(recipe);
    expect(py).toContain('"Cust_ID": "customer_id"');
    expect(py).toContain('drop_duplicates()');

    const sql = generateDuckDbSql(recipe);
    expect(sql).toContain('SELECT DISTINCT');
    expect(sql).toContain('AS "amount"');
  });
});
