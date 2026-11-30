import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Upload, AlertTriangle, X, Loader2, FileSpreadsheet } from "lucide-react";
import { trpc } from "../utils/trpc";
import {
  parseCompanyMasterFile,
  type CompanyMasterSheet,
} from "../utils/companyMasterImport";
import { ROLES, ROLE_SHORT_LABELS, type EmployeeRole } from "../utils/roles";
import { toast } from "./Toast";

// Nhập danh mục công ty từ "file data tổng" (vd TongHop_NAP.xlsx) hoặc file mẫu cũ.
// Chạy lại được nhiều lần: khớp theo MST (không MST → theo tên), cập nhật chứ không
// tạo trùng; ô phí trống → giữ phí đang có; phân công đặt lại đúng theo file.

interface ImportModalProps {
  onClose: () => void;
  onSuccess: () => void;
}

const nameKey = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();

const ImportModal = ({ onClose, onSuccess }: ImportModalProps) => {
  const [fileName, setFileName] = useState<string>("");
  const [sheets, setSheets] = useState<CompanyMasterSheet[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  const [isReading, setIsReading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: employeeList } = useQuery(trpc.employees.queryOptions());
  const { data: companyList } = useQuery(trpc.companies.queryOptions());
  const queryClient = useQueryClient();
  const importMaster = useMutation(trpc.importCompanyMaster.mutationOptions());

  const sheet = sheets[sheetIdx];

  // Dự kiến: bao nhiêu công ty mới / cập nhật, nhân viên nào sẽ được tạo mới.
  const preview = useMemo(() => {
    if (!sheet) return null;
    const taxIds = new Set((companyList ?? []).filter((c) => c.taxId).map((c) => c.taxId!.trim()));
    const noTaxNames = new Set(
      (companyList ?? []).filter((c) => !c.taxId).map((c) => nameKey(c.companyName)),
    );
    const empNames = new Set((employeeList ?? []).map((e) => nameKey(e.fullName)));
    let created = 0;
    let updated = 0;
    const newEmployees = new Map<string, string>();
    for (const r of sheet.rows) {
      const exists = r.taxId ? taxIds.has(r.taxId) : noTaxNames.has(nameKey(r.companyName));
      if (exists) updated++;
      else created++;
      for (const a of r.assignments) {
        const k = nameKey(a.name);
        if (!empNames.has(k) && !newEmployees.has(k)) newEmployees.set(k, a.name);
      }
    }
    const withFee = sheet.rows.filter((r) => r.serviceFee != null).length;
    return { created, updated, newEmployees: [...newEmployees.values()].sort(), withFee };
  }, [sheet, companyList, employeeList]);

  const handleFileSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ""; // chọn lại cùng file vẫn kích hoạt
    if (!file) return;
    setFileName(file.name);
    setSheets([]);
    setSheetIdx(0);
    setReadError(null);
    setIsReading(true);
    try {
      const parsed = await parseCompanyMasterFile(file);
      if (parsed.length === 0) {
        setReadError(
          "Không tìm thấy bảng dữ liệu: file cần có dòng tiêu đề với cột MST và Tên doanh nghiệp (hoặc Tên công ty).",
        );
      }
      setSheets(parsed);
    } catch (error) {
      setReadError(`Lỗi đọc file: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsReading(false);
    }
  };

  const handleImport = async () => {
    if (!sheet) return;
    try {
      const res = await importMaster.mutateAsync({
        rows: sheet.rows.map(({ rowNumber: _r, ...row }) => row),
      });
      const parts = [
        `${res.created} công ty mới`,
        `${res.updated} công ty cập nhật`,
        res.employeesCreated.length ? `${res.employeesCreated.length} nhân viên mới` : "",
      ].filter(Boolean);
      toast.success(`Đã nhập: ${parts.join(", ")}.`);
      // Công ty + nhân viên + phân công đều đổi → làm mới mọi trang.
      await queryClient.invalidateQueries();
      onSuccess();
      onClose();
    } catch (error) {
      toast.error(`Lỗi nhập dữ liệu: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const isBusy = isReading || importMaster.isPending;
  const rolesOf = (r: CompanyMasterSheet["rows"][number], role: EmployeeRole) =>
    r.assignments
      .filter((a) => a.role === role)
      .map((a) => a.name)
      .join(", ");

  return (
    // Không đóng khi bấm nền (tránh mất bản xem trước); đóng bằng × hoặc Hủy.
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-3">
      <div
        className="bg-white rounded-lg shadow-lg w-[1150px] max-w-full max-h-full flex flex-col"
        role="dialog"
        aria-label="Nhập danh mục công ty từ Excel"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-200 shrink-0">
          <h3 className="text-lg font-bold text-gray-900">Nhập Danh Mục Công Ty Từ Excel</h3>
          <button
            onClick={onClose}
            disabled={importMaster.isPending}
            className="p-1 rounded hover:bg-gray-100 text-gray-500"
            aria-label="Đóng"
          >
            <X size={20} />
          </button>
        </div>

        <div className="px-5 py-3 flex flex-col gap-3 min-h-0 flex-1 overflow-hidden">
          {/* Chọn file + sheet */}
          <div className="flex items-center gap-3 flex-wrap shrink-0">
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={isBusy}
              className="flex items-center gap-2 px-4 py-2 border-2 border-dashed border-gray-300 rounded-lg text-sm text-gray-700 hover:border-blue-500 hover:bg-blue-50 disabled:opacity-50"
            >
              {isReading ? <Loader2 size={18} className="animate-spin" /> : <Upload size={18} />}
              {fileName ? "Chọn file khác" : "Chọn file Excel"}
            </button>
            {fileName && (
              <span className="flex items-center gap-1 text-sm text-gray-700">
                <FileSpreadsheet size={16} className="text-green-600" /> {fileName}
              </span>
            )}
            {sheets.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-gray-700 ml-auto">
                Sheet:
                <select
                  value={sheetIdx}
                  onChange={(e) => setSheetIdx(Number(e.target.value))}
                  className="border border-gray-300 rounded px-2 py-1"
                  aria-label="Chọn sheet"
                >
                  {sheets.map((s, i) => (
                    <option key={s.sheetName} value={i}>
                      {s.sheetName} ({s.rows.length} dòng)
                    </option>
                  ))}
                </select>
              </label>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileSelect}
              className="hidden"
              aria-label="File Excel danh mục công ty"
            />
          </div>

          {!fileName && (
            <p className="text-sm text-gray-500">
              File cần có dòng tiêu đề gồm <b>MST</b>, <b>Tên doanh nghiệp</b>; các cột tuỳ chọn:
              PHÍ DỊCH VỤ, DVKH, NHẬP LIỆU, LẬP SỔ, XUẤT HÓA ĐƠN, BHXH, KHÁC, Tên khác. Nhập lại
              cùng file nhiều lần không tạo trùng; ô phí trống sẽ giữ phí đang có.
            </p>
          )}

          {readError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
              {readError}
            </div>
          )}

          {sheet && preview && (
            <>
              <div className="flex flex-wrap gap-2 text-sm shrink-0">
                <span className="px-2.5 py-1 rounded-full bg-gray-100 font-semibold">
                  {sheet.rows.length} công ty
                </span>
                <span className="px-2.5 py-1 rounded-full bg-green-100 text-green-800 font-semibold">
                  {preview.created} mới
                </span>
                <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800 font-semibold">
                  {preview.updated} cập nhật
                </span>
                <span className="px-2.5 py-1 rounded-full bg-gray-100 text-gray-700">
                  {preview.withFee} có phí DV
                </span>
                {preview.newEmployees.length > 0 && (
                  <span
                    className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800"
                    title="Kiểm tra tên trước khi nhập — tên khác nhau sẽ là nhân viên khác nhau"
                  >
                    Nhân viên mới ({preview.newEmployees.length}): {preview.newEmployees.join(", ")}
                  </span>
                )}
              </div>

              {sheet.warnings.length > 0 && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800 max-h-20 overflow-y-auto shrink-0">
                  <p className="font-semibold flex items-center gap-1 mb-1">
                    <AlertTriangle size={14} /> {sheet.warnings.length} lưu ý (vẫn nhập được):
                  </p>
                  {sheet.warnings.map((w) => (
                    <p key={w}>• {w}</p>
                  ))}
                </div>
              )}

              <div className="overflow-auto border border-gray-200 rounded-lg min-h-0 flex-1">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-gray-100 border-b border-gray-200">
                    <tr className="text-left text-gray-700">
                      <th className="px-2 py-1.5">MST</th>
                      <th className="px-2 py-1.5">Tên doanh nghiệp</th>
                      <th className="px-2 py-1.5 text-right">Phí DV</th>
                      {ROLES.map((r) => (
                        <th key={r} className="px-2 py-1.5 whitespace-nowrap">
                          {ROLE_SHORT_LABELS[r]}
                        </th>
                      ))}
                      <th className="px-2 py-1.5">Công việc khác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {sheet.rows.map((r) => (
                      <tr key={r.rowNumber} className="hover:bg-gray-50">
                        <td className="px-2 py-1 whitespace-nowrap">
                          {r.taxId ?? <span className="text-amber-600">Chưa có MST</span>}
                        </td>
                        <td className="px-2 py-1">{r.companyName}</td>
                        <td className="px-2 py-1 text-right whitespace-nowrap">
                          {r.serviceFee != null ? r.serviceFee.toLocaleString("vi-VN") : "-"}
                        </td>
                        {ROLES.map((role) => (
                          <td key={role} className="px-2 py-1 whitespace-nowrap">
                            {rolesOf(r, role) || "-"}
                          </td>
                        ))}
                        <td className="px-2 py-1 text-gray-600">{r.otherTasks ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="flex justify-end gap-3 px-5 py-3 border-t border-gray-200 shrink-0">
          <button
            onClick={onClose}
            disabled={importMaster.isPending}
            className="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            onClick={handleImport}
            disabled={isBusy || !sheet}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-2"
          >
            {importMaster.isPending && <Loader2 size={16} className="animate-spin" />}
            {importMaster.isPending
              ? "Đang nhập..."
              : sheet
                ? `Nhập ${sheet.rows.length} công ty`
                : "Nhập Dữ Liệu"}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ImportModal;
