import { formatReportDateTime, isDateTimeString } from "./date.js";

/**
 * Universal CSV Export Utility with UTF-8 BOM for full Excel compatibility.
 * Optionally includes Company Name, Branch Name, Software Name and Generation Date in metadata header.
 */
export function exportToCSV(filename, rows, columns = [], meta = {}) {
  if (!rows || !rows.length) {
    console.warn("No records available to export.");
    return;
  }

  // Optional business metadata header lines
  const metaLines = [];
  if (meta.companyName) {
    metaLines.push(`"Company:","${String(meta.companyName).replace(/"/g, '""')}"`);
  }
  if (meta.branchName && !meta.omitBranch) {
    metaLines.push(`"Branch:","${String(meta.branchName).replace(/"/g, '""')}"`);
  }
  if (meta.softwareName) {
    metaLines.push(`"Software:","${String(meta.softwareName).replace(/"/g, '""')}"`);
  }
  if (meta.reportTitle) {
    metaLines.push(`"Report:","${String(meta.reportTitle).replace(/"/g, '""')}"`);
  }
  if (metaLines.length > 0) {
    metaLines.push(`"Exported Date:","${formatReportDateTime(new Date())}"`);
    metaLines.push(""); // empty row before table headers
  }

  // If columns are not specified, derive from first object keys
  const branchKeys = new Set(["branch_id", "branch_name", "branch_code", "branchId", "branchName", "branchCode"]);
  const cols = (columns.length > 0
    ? columns
    : Object.keys(rows[0]).map((key) => ({ key, label: key.replace(/_/g, " ").toUpperCase() })))
    .filter((col) => !meta.omitBranch || !branchKeys.has(col.key));

  const headers = cols.map((col) => `"${String(col.label || col.key).replace(/"/g, '""')}"`).join(",");

  const csvRows = rows.map((row) => {
    return cols
      .map((col) => {
        let val = row[col.key];
        if (val === null || val === undefined) val = "";
        // CSV date columns never carry seconds.
        if (isDateTimeString(val)) val = formatReportDateTime(val);
        if (typeof val === "object") val = JSON.stringify(val);
        const str = String(val).replace(/"/g, '""');
        return `"${str}"`;
      })
      .join(",");
  });

  const fullContentArray = [...metaLines, headers, ...csvRows];
  const csvContent = "\uFEFF" + fullContentArray.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}_${new Date().toISOString().slice(0, 10)}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const escapeXml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * Build a real Excel workbook (SpreadsheetML .xls, opens natively in
 * Excel/LibreOffice) with letterhead meta lines, a header row, numeric
 * cells kept numeric, and an optional totals row. Pure string builder so
 * it is unit-testable without a browser.
 * columns: [{ key, label, type: "number"|"text", align }]
 * totals:  { key: value } rendered as a bold "Total" row (label in the
 *          first column); keys absent from totals stay blank.
 */
export function buildExcelWorkbook({ sheetName = "Sheet1", metaLines = [], columns = [], rows = [], totals = null } = {}) {
  const cell = (value, col, styleId) => {
    const style = styleId ? ` ss:StyleID="${styleId}"` : "";
    if (value === null || value === undefined || value === "") {
      return `<Cell${style}/>`;
    }
    if (col?.type === "number" && Number.isFinite(Number(value))) {
      return `<Cell${style}><Data ss:Type="Number">${Number(value)}</Data></Cell>`;
    }
    return `<Cell${style}><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`;
  };

  const metaRows = metaLines
    .map(([label, value]) =>
      `<Row><Cell ss:StyleID="metaLabel"><Data ss:Type="String">${escapeXml(label)}:</Data></Cell>` +
      (Number.isFinite(Number(value)) && value !== "" && typeof value === "number"
        ? `<Cell><Data ss:Type="Number">${Number(value)}</Data></Cell>`
        : `<Cell><Data ss:Type="String">${escapeXml(value)}</Data></Cell>`) +
      `</Row>`
    )
    .join("");
  const headerRow = `<Row>${columns
    .map((col) => `<Cell ss:StyleID="header"><Data ss:Type="String">${escapeXml(col.label || col.key)}</Data></Cell>`)
    .join("")}</Row>`;
  const dataRows = rows
    .map((row) => `<Row>${columns.map((col) => cell(row[col.key], col, col.type === "number" ? "number" : undefined)).join("")}</Row>`)
    .join("");
  const totalsRow = totals
    ? `<Row>${columns
        .map((col, index) =>
          index === 0
            ? `<Cell ss:StyleID="total"><Data ss:Type="String">Total (${rows.length} records)</Data></Cell>`
            : cell(totals[col.key], col, "total")
        )
        .join("")}</Row>`
    : "";

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<?mso-application progid="Excel.Sheet"?>\n` +
    `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" ` +
    `xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
    `<Styles>` +
    `<Style ss:ID="metaLabel"><Font ss:Bold="1"/></Style>` +
    `<Style ss:ID="header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F766E" ss:Pattern="Solid"/></Style>` +
    `<Style ss:ID="number"><NumberFormat ss:Format="#,##0.00"/></Style>` +
    `<Style ss:ID="total"><Font ss:Bold="1"/><NumberFormat ss:Format="#,##0.00"/></Style>` +
    `</Styles>` +
    `<Worksheet ss:Name="${escapeXml(sheetName).slice(0, 31)}"><Table>` +
    (metaRows ? `${metaRows}<Row/>` : "") +
    headerRow +
    dataRows +
    totalsRow +
    `</Table></Worksheet></Workbook>`
  );
}

export function exportToExcel(filename, options = {}) {
  const { rows = [] } = options;
  if (!rows.length) {
    console.warn("No records available to export.");
    return;
  }
  const content = buildExcelWorkbook(options);
  const blob = new Blob(["\uFEFF" + content], { type: "application/vnd.ms-excel;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", `${filename}_${new Date().toISOString().slice(0, 10)}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
