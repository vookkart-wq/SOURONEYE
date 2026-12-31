import ExcelJS from 'exceljs';
import Papa from 'papaparse';

export type ExportGroupKey = 'job' | 'primary' | 'b1' | 'b2' | 'b3';

export interface ExportColumnDef {
  key: string;
  group: ExportGroupKey;
  width: number;
  kind?: 'text' | 'url' | 'email_status' | 'confidence' | 'date' | 'phone' | 'jd';
  linkLabel?: string;
}

export const EXPORT_GROUP_COLORS: Record<ExportGroupKey, string> = {
  job: 'FF1E293B',      // Dark Slate
  primary: 'FFB45309',  // SouronEye Amber
  b1: 'FF1D4ED8',       // Deep Blue
  b2: 'FF0F766E',       // Deep Teal
  b3: 'FF475569'        // Slate Gray
};

export const EXPORT_COLUMNS: ExportColumnDef[] = [
  // Job & Company (frozen cols A & B: Company, Role)
  { key: 'Company', group: 'job', width: 26 },
  { key: 'Role', group: 'job', width: 34 },
  { key: 'Domain', group: 'job', width: 28 },
  { key: 'Co. LinkedIn', group: 'job', width: 18, kind: 'url', linkLabel: 'LinkedIn' },
  { key: 'Job Link', group: 'job', width: 16, kind: 'url', linkLabel: 'View Job' },
  { key: 'Location', group: 'job', width: 25 },
  { key: 'Workplace', group: 'job', width: 16 },
  { key: 'Posted', group: 'job', width: 15, kind: 'date' },

  // Primary Contact
  { key: 'Primary Name', group: 'primary', width: 24 },
  { key: 'Primary Title', group: 'primary', width: 28 },
  { key: 'Primary Email', group: 'primary', width: 36 },
  { key: 'Primary Status', group: 'primary', width: 17, kind: 'email_status' },
  { key: 'Primary Phone', group: 'primary', width: 22, kind: 'phone' },
  { key: 'Primary LinkedIn', group: 'primary', width: 22, kind: 'url', linkLabel: 'LinkedIn' },
  { key: 'Primary Why', group: 'primary', width: 42 },

  // Backup 1
  { key: 'B1 Name', group: 'b1', width: 24 },
  { key: 'B1 Title', group: 'b1', width: 28 },
  { key: 'B1 Email', group: 'b1', width: 36 },
  { key: 'B1 Status', group: 'b1', width: 16, kind: 'email_status' },
  { key: 'B1 Phone', group: 'b1', width: 22, kind: 'phone' },
  { key: 'B1 LinkedIn', group: 'b1', width: 18, kind: 'url', linkLabel: 'LinkedIn' },
  { key: 'B1 Why', group: 'b1', width: 42 },

  // Backup 2
  { key: 'B2 Name', group: 'b2', width: 24 },
  { key: 'B2 Title', group: 'b2', width: 28 },
  { key: 'B2 Email', group: 'b2', width: 36 },
  { key: 'B2 Status', group: 'b2', width: 16, kind: 'email_status' },
  { key: 'B2 Phone', group: 'b2', width: 22, kind: 'phone' },
  { key: 'B2 LinkedIn', group: 'b2', width: 18, kind: 'url', linkLabel: 'LinkedIn' },
  { key: 'B2 Why', group: 'b2', width: 42 },

  // Backup 3
  { key: 'B3 Name', group: 'b3', width: 24 },
  { key: 'B3 Title', group: 'b3', width: 28 },
  { key: 'B3 Email', group: 'b3', width: 36 },
  { key: 'B3 Status', group: 'b3', width: 16, kind: 'email_status' },
  { key: 'B3 Phone', group: 'b3', width: 22, kind: 'phone' },
  { key: 'B3 LinkedIn', group: 'b3', width: 18, kind: 'url', linkLabel: 'LinkedIn' },
  { key: 'B3 Why', group: 'b3', width: 42 },

  // Job Description at the far right so contacts stay immediately visible
  { key: 'JD', group: 'job', width: 50, kind: 'jd' }
];

const LEGACY_HEADER_MAP: Record<string, string> = {
  'Company Name': 'Company',
  'Company Domain': 'Domain',
  'Company LinkedIn URL': 'Co. LinkedIn',
  'Job Title': 'Role',
  'Job URL': 'Job Link',
  'Location': 'Location',
  'Workplace Type': 'Workplace',
  'Posted Date': 'Posted',
  'Job Description': 'JD',
  'Primary Contact Name': 'Primary Name',
  'Primary Contact Title': 'Primary Title',
  'Primary Contact Email': 'Primary Email',
  'Primary Contact Email Status': 'Primary Status',
  'Email Status': 'Primary Status',
  'Primary Contact Phone': 'Primary Phone',
  'Primary Contact LinkedIn': 'Primary LinkedIn',
  'Primary Contact Reason': 'Primary Why',
  'Backup 1 Name': 'B1 Name',
  'Backup 1 Title': 'B1 Title',
  'Backup 1 Email': 'B1 Email',
  'Backup 1 Phone': 'B1 Phone',
  'Backup 1 LinkedIn': 'B1 LinkedIn',
  'Backup 1 Reason': 'B1 Why',
  'Backup 2 Name': 'B2 Name',
  'Backup 2 Title': 'B2 Title',
  'Backup 2 Email': 'B2 Email',
  'Backup 2 Phone': 'B2 Phone',
  'Backup 2 LinkedIn': 'B2 LinkedIn',
  'Backup 2 Reason': 'B2 Why',
  'Backup 3 Name': 'B3 Name',
  'Backup 3 Title': 'B3 Title',
  'Backup 3 Email': 'B3 Email',
  'Backup 3 Phone': 'B3 Phone',
  'Backup 3 LinkedIn': 'B3 LinkedIn',
  'Backup 3 Reason': 'B3 Why'
};

export function formatCleanExportDate(val?: string | null): string {
  if (!val) return '';
  const s = String(val).trim();
  if (!s) return '';
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return s;
}

function unquoteSanitizedCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  // Undo CSV formula guard quote ONLY for plain display inside XLSX string cells (never evaluated as formulas)
  if (/^'[=+\-@\t\r]/.test(s)) return s.slice(1);
  return s;
}

function normalizeUrl(val: string): string | null {
  const trimmed = val.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(www\.)?linkedin\.com\//i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

export function normalizeExportRowToCurrentSchema(
  rawRow: Record<string, unknown>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const col of EXPORT_COLUMNS) {
    out[col.key] = '';
  }

  for (const [origKey, rawVal] of Object.entries(rawRow)) {
    const cleanKey = origKey.replace(/^\uFEFF/, '').trim();
    const mappedKey = LEGACY_HEADER_MAP[cleanKey] || cleanKey;
    if (!(mappedKey in out)) continue;
    const val = unquoteSanitizedCell(rawVal);
    out[mappedKey] = mappedKey === 'Posted' ? formatCleanExportDate(val) : val;
  }

  return out;
}

function getStatusBadgeStyle(
  kind: 'email_status' | 'confidence',
  value: string
): { fill: string; font: string } | null {
  const v = value.toLowerCase().trim();
  if (!v) return null;
  if (kind === 'email_status') {
    if (v === 'verified' || v === 'valid' || v === 'safe') {
      return { fill: 'FFDCFCE7', font: 'FF166534' };
    }
    if (v === 'catch_all' || v === 'derived') {
      return { fill: 'FFFEF3C7', font: 'FF92400E' };
    }
    return { fill: 'FFF1F5F9', font: 'FF64748B' };
  }
  if (v === 'high') return { fill: 'FFDCFCE7', font: 'FF166534' };
  if (v === 'medium') return { fill: 'FFFEF3C7', font: 'FF92400E' };
  if (v === 'low') return { fill: 'FFFFE4E6', font: 'FF9F1239' };
  return null;
}

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
  right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
};

export async function buildStyledXlsxBufferFromCsv(
  csvContent: string,
  sheetTitle = 'SouronEye Leads'
): Promise<Buffer> {
  const stripped = csvContent.replace(/^\uFEFF/, '');
  const parsed = Papa.parse<Record<string, unknown>>(stripped, {
    header: true,
    skipEmptyLines: true
  });

  const rows = (parsed.data || []).map(normalizeExportRowToCurrentSchema);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'SouronEye';
  wb.created = new Date();

  const safeSheetName = sheetTitle.replace(/[\\/*?:[\]]/g, '').trim().slice(0, 31) || 'Leads';
  const ws = wb.addWorksheet(safeSheetName, {
    views: [{ state: 'frozen', xSplit: 2, ySplit: 1, showGridLines: true }]
  });

  ws.columns = EXPORT_COLUMNS.map((col) => ({
    header: col.key,
    key: col.key,
    width: col.width
  }));

  // Styled color-coded header row
  const headerRow = ws.getRow(1);
  headerRow.height = 36;
  EXPORT_COLUMNS.forEach((col, idx) => {
    const cell = headerRow.getCell(idx + 1);
    const isCentered =
      col.kind === 'url' || col.kind === 'date' || col.kind === 'email_status' || col.kind === 'confidence';
    cell.value = col.key;
    cell.font = {
      name: 'Calibri',
      size: 12,
      bold: true,
      color: { argb: 'FFFFFFFF' }
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: EXPORT_GROUP_COLORS[col.group] }
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: isCentered ? 'center' : 'left',
      indent: isCentered ? 0 : 1,
      wrapText: true
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF0F172A' } },
      bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
      left: { style: 'thin', color: { argb: '33FFFFFF' } },
      right: { style: 'thin', color: { argb: '33FFFFFF' } }
    };
  });

  // Data rows
  rows.forEach((rowObj, rIdx) => {
    const excelRow = ws.addRow(rowObj);
    // Keep row height neat & uniform so huge JDs don't blow out the sheet
    excelRow.height = 40;
    const isAlt = rIdx % 2 === 1;
    const baseFill = isAlt ? 'FFF8FAFC' : 'FFFFFFFF';

    EXPORT_COLUMNS.forEach((col, cIdx) => {
      const cell = excelRow.getCell(cIdx + 1);
      const rawStr = rowObj[col.key] || '';
      const isCentered =
        col.kind === 'url' || col.kind === 'date' || col.kind === 'email_status' || col.kind === 'confidence';

      cell.border = THIN_BORDER;
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: baseFill }
      };
      cell.font = {
        name: 'Calibri',
        size: 11,
        color: { argb: 'FF1E293B' },
        bold: col.key === 'Company'
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: isCentered ? 'center' : 'left',
        indent: isCentered ? 0 : 1,
        wrapText: true
      };

      if (col.kind === 'url') {
        const href = normalizeUrl(rawStr);
        if (href) {
          cell.value = { text: col.linkLabel || 'Open Link', hyperlink: href };
          cell.font = {
            name: 'Calibri',
            size: 11,
            color: { argb: 'FF0A66C2' },
            underline: true
          };
        } else {
          cell.value = '';
        }
      } else if (col.kind === 'email_status' || col.kind === 'confidence') {
        cell.value = rawStr;
        const badge = getStatusBadgeStyle(col.kind, rawStr);
        if (badge) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: badge.fill } };
          cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: badge.font } };
        }
      } else if (col.kind === 'phone') {
        cell.numFmt = '@';
        cell.value = rawStr;
      } else {
        cell.value = rawStr;
      }
    });
  });

  // Enable Excel filter dropdowns across all headers
  const lastColLetter = ws.getColumn(EXPORT_COLUMNS.length).letter;
  ws.autoFilter = `A1:${lastColLetter}${Math.max(1, rows.length + 1)}`;

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
