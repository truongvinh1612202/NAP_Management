import * as XLSX from "xlsx";
import { normalizeVN } from "./helper";
import { parseMoneyCell } from "./excelUtils";
import { ROLE_SHORT_LABELS, type EmployeeRole } from "./roles";

// Đọc "file data tổng" danh mục công ty (vd TongHop_NAP.xlsx):
//   STT | MST | Tên doanh nghiệp | PHÍ DỊCH VỤ | DVKH | NHẬP LIỆU | LẬP SỔ |
//   XUẤT HÓA ĐƠN | BHXH | KHÁC | Tên khác trong các file
// - Dòng tiêu đề có thể nằm dưới vài dòng tiêu đề lớn → tự dò dòng chứa MST + Tên.
// - Tên cột so KHÔNG DẤU, không phân biệt hoa/thường; file mẫu cũ (MST, Tên công ty,
//   Phí DV, DVKH, NSL, LS) vẫn đọc được.

export interface CompanyMasterRow {
  rowNumber: number; // số dòng trong Excel (1-based) để báo lỗi
  taxId: string | null;
  companyName: string;
  serviceFee: number | null;
  otherTasks: string | null;
  aliases: string | null;
  assignments: { role: EmployeeRole; name: string }[];
}

export interface CompanyMasterSheet {
  sheetName: string;
  rows: CompanyMasterRow[];
  warnings: string[];
}

type Field = "mst" | "name" | "fee" | "other" | "aliases" | EmployeeRole;

const HEADER_ALIASES: Record<Field, string[]> = {
  mst: ["mst", "ma so thue"],
  name: ["ten doanh nghiep", "ten cong ty", "ten cty", "ten dn"],
  fee: ["phi dich vu", "phi dv"],
  DICH_VU_KH: ["dvkh", "dv kh", "dich vu kh", "dich vu khach hang"],
  NHAP_SO_LIEU: ["nhap lieu", "nsl", "nhap so lieu"],
  LAP_SO: ["lap so", "ls"],
  XUAT_HOA_DON: ["xuat hoa don", "xhd"],
  BHXH: ["bhxh"],
  other: ["khac", "cong viec khac"],
  aliases: ["ten khac trong cac file", "ten khac"],
};

const ROLE_FIELDS: EmployeeRole[] = [
  "DICH_VU_KH",
  "NHAP_SO_LIEU",
  "LAP_SO",
  "XUAT_HOA_DON",
  "BHXH",
];

const headerKey = (v: unknown) => normalizeVN(String(v ?? "")).trim().replace(/\s+/g, " ");
const cellText = (v: unknown) =>
  v === null || v === undefined ? "" : String(v).normalize("NFC").trim().replace(/\s+/g, " ");

/** Tìm dòng tiêu đề (trong 20 dòng đầu) + vị trí từng cột. */
function findHeader(aoa: unknown[][]): { row: number; cols: Partial<Record<Field, number>> } | null {
  for (let r = 0; r < Math.min(aoa.length, 20); r++) {
    const cols: Partial<Record<Field, number>> = {};
    (aoa[r] ?? []).forEach((cell, c) => {
      const key = headerKey(cell);
      if (!key) return;
      for (const [field, names] of Object.entries(HEADER_ALIASES) as [Field, string[]][]) {
        if (cols[field] === undefined && names.includes(key)) cols[field] = c;
      }
    });
    if (cols.mst !== undefined && cols.name !== undefined) return { row: r, cols };
  }
  return null;
}

// "X-Y hỗ trợ" → Y là người hỗ trợ (cũng được gán vai trò).
const SUPPORT_RE = /^(.+?)\s+(hỗ trợ|ho tro)$/i;

/**
 * Ô nhân viên → danh sách tên + ghi chú.
 *  "Hạnh, Chấm"            → Hạnh, Chấm
 *  "Chấm-Thư hỗ trợ"       → Chấm, Thư
 *  "Kiều-Hoàn tiền trả hàng" → Kiều  (+ ghi chú "Xuất Hóa Đơn: Hoàn tiền trả hàng")
 *  "DN"                    → (doanh nghiệp tự làm, không gán) + ghi chú
 */
export function parseEmployeeCell(
  raw: unknown,
  role: EmployeeRole,
): { names: string[]; notes: string[] } {
  const names: string[] = [];
  const notes: string[] = [];
  for (const part of cellText(raw).split(/[,;]/).map((p) => p.trim()).filter(Boolean)) {
    if (headerKey(part) === "dn") {
      notes.push(`${ROLE_SHORT_LABELS[role]}: DN tự làm`);
      continue;
    }
    const m = part.match(/^(.+?)\s*-\s*(.+)$/);
    if (!m) {
      names.push(part);
      continue;
    }
    names.push(m[1].trim());
    const rest = m[2].trim();
    const sup = rest.match(SUPPORT_RE);
    if (sup) names.push(sup[1].trim());
    else notes.push(`${ROLE_SHORT_LABELS[role]}: ${rest}`);
  }
  return { names, notes };
}

/** Ô KHÁC: "<Tên>_BHXH" → gán BHXH; phần còn lại giữ làm "Công việc khác". */
export function parseOtherCell(raw: unknown): { text: string[]; bhxh: string[] } {
  const text: string[] = [];
  const bhxh: string[] = [];
  for (const part of cellText(raw).split(",").map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(.+?)\s*_\s*bhxh$/i);
    if (m) bhxh.push(m[1].trim());
    else text.push(part);
  }
  return { text, bhxh };
}

/** Đọc 1 sheet (mảng 2 chiều). null nếu sheet không có dòng tiêu đề hợp lệ. */
export function parseCompanyMasterRows(
  aoa: unknown[][],
  sheetName = "",
): CompanyMasterSheet | null {
  const header = findHeader(aoa);
  if (!header) return null;
  const { cols } = header;
  const get = (r: unknown[], f: Field) => (cols[f] === undefined ? undefined : r[cols[f]!]);

  const rows: CompanyMasterRow[] = [];
  const warnings: string[] = [];
  const seenTax = new Map<string, number>();

  for (let i = header.row + 1; i < aoa.length; i++) {
    const r = aoa[i] ?? [];
    const rowNumber = i + 1;
    const taxId = cellText(get(r, "mst")) || null;
    const companyName = cellText(get(r, "name"));
    if (!taxId && !companyName) continue; // dòng trống
    if (!companyName) {
      warnings.push(`Dòng ${rowNumber}: có MST ${taxId} nhưng thiếu tên — bỏ qua.`);
      continue;
    }
    if (!taxId) warnings.push(`Dòng ${rowNumber}: "${companyName}" chưa có MST.`);
    if (taxId) {
      const prev = seenTax.get(taxId);
      if (prev) warnings.push(`Dòng ${rowNumber}: MST ${taxId} trùng với dòng ${prev}.`);
      else seenTax.set(taxId, rowNumber);
    }

    const assignments: CompanyMasterRow["assignments"] = [];
    const seen = new Set<string>();
    const add = (role: EmployeeRole, name: string) => {
      const k = `${role}|${name.toLowerCase()}`;
      if (seen.has(k)) return;
      seen.add(k);
      assignments.push({ role, name });
    };
    const notes: string[] = [];
    for (const role of ROLE_FIELDS) {
      const { names, notes: n } = parseEmployeeCell(get(r, role), role);
      names.forEach((name) => add(role, name));
      notes.push(...n);
    }
    const other = parseOtherCell(get(r, "other"));
    other.bhxh.forEach((name) => add("BHXH", name));

    const otherTasks = [other.text.join(", "), ...notes].filter(Boolean).join("; ");
    rows.push({
      rowNumber,
      taxId,
      companyName,
      serviceFee: parseMoneyCell(get(r, "fee")),
      otherTasks: otherTasks || null,
      aliases: cellText(get(r, "aliases")) || null,
      assignments,
    });
  }
  return { sheetName, rows, warnings };
}

/** Mọi sheet có dòng tiêu đề hợp lệ, theo thứ tự trong file. */
export function parseCompanyMasterWorkbook(wb: XLSX.WorkBook): CompanyMasterSheet[] {
  const out: CompanyMasterSheet[] = [];
  for (const name of wb.SheetNames) {
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });
    const parsed = parseCompanyMasterRows(aoa, name);
    if (parsed && parsed.rows.length > 0) out.push(parsed);
  }
  return out;
}

export async function parseCompanyMasterFile(file: File): Promise<CompanyMasterSheet[]> {
  const buf = await file.arrayBuffer();
  return parseCompanyMasterWorkbook(XLSX.read(new Uint8Array(buf), { type: "array" }));
}
