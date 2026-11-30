import type { EmployeeRole } from "../../generated/client";

// Danh sách vai trò nhân viên — NGUỒN DUY NHẤT cho mọi trang/ô/xuất Excel.
// Thêm vai trò mới: sửa enum EmployeeRole (schema.prisma) + employeeRoleSchema (router) + ở đây.
export type { EmployeeRole };

/** Thứ tự hiển thị (giống thứ tự cột trong file tổng TongHop_NAP.xlsx). */
export const ROLES: EmployeeRole[] = [
  "DICH_VU_KH",
  "NHAP_SO_LIEU",
  "LAP_SO",
  "XUAT_HOA_DON",
  "BHXH",
];

/** Nhãn cột "NV …" (lưới, form, bảng kê). */
export const ROLE_LABELS: Record<EmployeeRole, string> = {
  DICH_VU_KH: "NV Dịch Vụ KH",
  NHAP_SO_LIEU: "NV Nhập Số Liệu",
  LAP_SO: "NV Lập Sổ",
  XUAT_HOA_DON: "NV Xuất Hóa Đơn",
  BHXH: "NV BHXH",
};

/** Nhãn ngắn (tên công việc, không có "NV"). */
export const ROLE_SHORT_LABELS: Record<EmployeeRole, string> = {
  DICH_VU_KH: "Dịch Vụ KH",
  NHAP_SO_LIEU: "Nhập Số Liệu",
  LAP_SO: "Lập Sổ",
  XUAT_HOA_DON: "Xuất Hóa Đơn",
  BHXH: "BHXH",
};

/** Tên nhân viên theo vai trò, nối bằng ", " ("" nếu không có). */
export const namesByRole = (
  assignments: { role: string; employee: { fullName: string } }[] | undefined,
  role: EmployeeRole,
): string =>
  (assignments ?? [])
    .filter((a) => a.role === role)
    .map((a) => a.employee.fullName)
    .join(", ");
