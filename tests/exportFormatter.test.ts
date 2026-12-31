import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import {
  EXPORT_COLUMNS,
  buildStyledXlsxBufferFromCsv,
  formatCleanExportDate,
  normalizeExportRowToCurrentSchema
} from '../server/services/exportFormatter';

describe('exportFormatter', () => {
  it('defines 37 symmetric columns with Company & Role first, Status on all contacts, no Confidence, and JD last', () => {
    expect(EXPORT_COLUMNS).toHaveLength(37);
    expect(EXPORT_COLUMNS[0].key).toBe('Company');
    expect(EXPORT_COLUMNS[1].key).toBe('Role');
    expect(EXPORT_COLUMNS[EXPORT_COLUMNS.length - 1].key).toBe('JD');
    const keys = EXPORT_COLUMNS.map((c) => c.key);
    expect(keys).not.toContain('Confidence');
    expect(keys).toContain('Primary Status');
    expect(keys).toContain('B1 Status');
    expect(keys).toContain('B2 Status');
    expect(keys).toContain('B3 Status');
    expect(keys).toContain('B1 Phone');
    expect(keys).toContain('B2 Phone');
    expect(keys).toContain('B3 Phone');
    expect(keys).toContain('B1 Why');
    expect(keys).toContain('B2 Why');
    expect(keys).toContain('B3 Why');
  });

  it('cleans ISO timestamps to YYYY-MM-DD and converts legacy verbose CSV headers', () => {
    expect(formatCleanExportDate('2026-12-30T14:22:01.000Z')).toBe('2026-12-30');
    expect(formatCleanExportDate('2026-12-28')).toBe('2026-12-28');

    const normalized = normalizeExportRowToCurrentSchema({
      'Company Name': 'Dexmate',
      'Job Title': 'Robotics Engineer',
      'Posted Date': '2026-12-30T10:15:00.000Z',
      'Primary Contact Email Status': 'verified',
      'Primary Contact Phone': "'+14155551234",
      'Backup 1 Reason': 'Budget owner',
      'Job Description': 'Build robots.'
    });

    expect(normalized.Company).toBe('Dexmate');
    expect(normalized.Role).toBe('Robotics Engineer');
    expect(normalized.Posted).toBe('2026-12-30');
    expect(normalized['Primary Status']).toBe('verified');
    expect(normalized['Primary Phone']).toBe('+14155551234');
    expect(normalized['B1 Why']).toBe('Budget owner');
    expect(normalized.JD).toBe('Build robots.');
  });

  it('builds a styled XLSX workbook with frozen panes, hyperlinks, colors, and autoFilter', async () => {
    const csv = Papa.unparse([
      {
        Company: 'Dexmate',
        Role: 'Head of Robotics',
        Domain: 'dexmate.ai',
        'Co. LinkedIn': 'https://www.linkedin.com/company/dexmate',
        'Job Link': 'https://www.linkedin.com/jobs/view/123',
        Location: 'Singapore',
        Workplace: 'On-site',
        Posted: '2026-12-30T08:00:00Z',
        'Primary Name': 'Jane Doe',
        'Primary Title': 'CTO',
        'Primary Email': 'jane@dexmate.ai',
        'Primary Status': 'verified',
        'Primary Phone': "'+14155550001",
        'Primary LinkedIn': 'https://www.linkedin.com/in/janedoe',
        'Primary Why': 'Direct hiring manager',
        'B1 Name': 'Bob Smith',
        'B1 Status': 'catch_all',
        'B1 Phone': "'+14155550002",
        'B1 Why': 'Executive budget signer',
        JD: 'Full long job description text here.'
      }
    ]);

    const buf = await buildStyledXlsxBufferFromCsv(csv, 'SouronEye Jobs');
    expect(buf.byteLength).toBeGreaterThan(1000);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const ws = wb.worksheets[0];

    expect(ws.rowCount).toBe(2);
    expect(ws.getRow(1).getCell(1).value).toBe('Company');
    expect(ws.getRow(1).getCell(2).value).toBe('Role');
    expect(ws.getRow(1).getCell(37).value).toBe('JD');
    expect(ws.getRow(2).getCell(8).value).toBe('2026-12-30');
    expect(ws.getRow(2).getCell(12).value).toBe('verified');
    expect(ws.getRow(2).getCell(13).value).toBe('+14155550001');
    expect(ws.getRow(2).getCell(19).value).toBe('catch_all');
    expect(ws.getRow(2).getCell(20).value).toBe('+14155550002');
    expect(ws.getRow(2).getCell(22).value).toBe('Executive budget signer');
    expect(ws.getRow(2).getCell(5).value).toEqual({
      text: 'View Job',
      hyperlink: 'https://www.linkedin.com/jobs/view/123'
    });
    expect(ws.getRow(2).height).toBe(40);
    expect(ws.getRow(1).height).toBe(36);
    expect(ws.autoFilter).toBe('A1:AK2');
    expect(ws.views[0]).toMatchObject({ state: 'frozen', xSplit: 2, ySplit: 1 });
  });
});
