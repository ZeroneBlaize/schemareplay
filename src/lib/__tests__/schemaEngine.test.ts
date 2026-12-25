import { describe, expect, it } from 'vitest';
import { generateDuckDbSql, generatePandasScript, generatePolarsScript } from '../codegen';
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

    const polars = generatePolarsScript(recipe);
    expect(polars).toContain('import polars as pl');
    expect(polars).toContain('.alias("amount")');
  });

  it('quarantines bad rows failing required/type/unique contracts and supports split & merge transforms', () => {
    const base = parseCsv('id,amount,first_name,full_label\n1,10.50,Alice,A-1\n');
    const inc = parseCsv(
      'id,amount,full_name,code_a,code_b\n' +
        '1,10.50,Alice Smith,A,1\n' +
        '2,NOT_A_NUMBER,Bob Jones,B,2\n' +
        '1,22.00,Carol Lee,C,3\n',
    );
    const recipe = diffSchemas(base, inc, 'contract_test');
    const updated = {
      ...recipe,
      mappings: recipe.mappings.map((m) => {
        if (m.targetColumn === 'id') return { ...m, required: true, unique: true };
        if (m.targetColumn === 'amount') return { ...m, required: true, enforceType: true };
        if (m.targetColumn === 'first_name') {
          return { ...m, sourceColumn: 'full_name', splitDelimiter: ' ', splitPartIndex: 0 };
        }
        if (m.targetColumn === 'full_label') {
          return { ...m, mergeSources: ['code_a', 'code_b'], mergeSeparator: '-' };
        }
        return m;
      }),
    };

    const res = replayRecipe(inc, updated);
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]).toEqual(['1', '10.50', 'Alice', 'A-1']);
    expect(res.quarantinedRows).toHaveLength(2);
    expect(res.quarantinedRows[0].reason).toContain('not valid float');
    expect(res.quarantinedRows[1].reason).toContain('duplicate unique value');
  });
});
