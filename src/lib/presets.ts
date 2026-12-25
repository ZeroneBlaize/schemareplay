export interface CsvDriftPreset {
  id: string;
  label: string;
  description: string;
  baselineName: string;
  incomingName: string;
  baselineCsv: string;
  incomingCsv: string;
}

export const PRESETS: CsvDriftPreset[] = [
  {
    id: 'saas-billing',
    label: 'SaaS Billing Drift (Week 1 vs Week 2)',
    description:
      'Vendor renamed Cust_ID, Txn Date & Amt_USD, injected currency strings ("$1,450.00"), dropped plan_tier, added internal_note, and duplicated row #2.',
    baselineName: 'billing_week1_contract.csv',
    incomingName: 'billing_week2_export.csv',
    baselineCsv: [
      'customer_id,invoice_date,amount,contact_email,plan_tier',
      'CUST-1001,2026-03-01,1450.00,ops@northwind.io,enterprise',
      'CUST-1002,2026-03-02,299.50,billing@kestrel.dev,pro',
      'CUST-1003,2026-03-03,89.00,finance@solaris.co,starter',
    ].join('\n'),
    incomingCsv: [
      'Cust_ID,Txn Date,Amt_USD,Mail,internal_note',
      ' CUST-1001 ,03/08/2026,"$1,450.00",OPS@NORTHWIND.IO,renewed',
      'CUST-1002,03/09/2026,$299.50,billing@kestrel.dev,ok',
      'CUST-1002,03/09/2026,$299.50,billing@kestrel.dev,ok',
      'CUST-1004,03/10/2026,N/A,finance@verge.ai,pending_wire',
    ].join('\n'),
  },
  {
    id: 'erp-inventory',
    label: 'Supply Chain ERP Drift',
    description:
      'Warehouse ERP switched delimiters to semicolons, renamed SKU_Code & Qty_OnHand, shifted unit_cost to Euro currency, and added warehouse_zone.',
    baselineName: 'erp_inventory_baseline.csv',
    incomingName: 'erp_inventory_drop.csv',
    baselineCsv: [
      'sku,warehouse_id,quantity,unit_cost,restock_date',
      'SKU-4401,WH-EAST,120,18.50,2026-04-01',
      'SKU-4402,WH-WEST,45,62.00,2026-04-03',
    ].join('\n'),
    incomingCsv: [
      'SKU_Code;WH_ID;Qty_OnHand;Unit_Cost_EUR;Restock Dt;warehouse_zone',
      'SKU-4401;WH-EAST; 118 ;€18.50;2026/04/08;A-04',
      'SKU-4402;WH-WEST;N/A;€62.00;2026/04/10;B-11',
      'SKU-4409;WH-NORTH;300;€9.25;2026/04/12;C-02',
    ].join('\n'),
  },
];
