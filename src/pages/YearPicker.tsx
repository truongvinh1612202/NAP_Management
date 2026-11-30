import { useCallback, useEffect, useState } from "react";
import { Archive, CalendarDays, Loader2, Plus, AlertTriangle } from "lucide-react";
import type { YearDatabase, YearRegistry } from "../../electron/api";
import { confirmDialog } from "../components/ConfirmDialog";
import { toast } from "../components/Toast";

// Màn hình CHỌN NĂM trước khi vào app: mỗi năm (từ 2027) là 1 database riêng,
// dữ liệu cũ nằm ở "2026 trở về trước". Chọn thẻ nào → app mở database đó.

interface YearPickerProps {
  onSelected: (scope: YearDatabase) => void;
}

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

const YearPicker = ({ onSelected }: YearPickerProps) => {
  const [registry, setRegistry] = useState<YearRegistry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      setRegistry(await window.appApi.listYearDatabases());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleSelect = (key: string) => {
    if (busyKey) return;
    return openDatabase(key);
  };

  const openDatabase = async (key: string) => {
    setBusyKey(key);
    try {
      const scope = await window.appApi.selectYearDatabase(key);
      onSelected(scope);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Không mở được dữ liệu năm này.");
      setBusyKey(null);
    }
  };

  const handleCreate = async () => {
    if (!registry || busyKey) return;
    const year = registry.nextYear;
    const ok = await confirmDialog(
      `Tạo dữ liệu riêng cho năm ${year}? Dữ liệu năm ${year} sẽ bắt đầu TRỐNG (chưa có công ty, nhân viên, phiếu thu). Dữ liệu các năm trước không bị thay đổi.`,
      { title: `Tạo dữ liệu năm ${year}`, confirmText: "Tạo", cancelText: "Hủy", danger: false },
    );
    if (!ok) return;
    setBusyKey("create");
    try {
      const created = await window.appApi.createYearDatabase(year);
      toast.success(`Đã tạo dữ liệu năm ${year}.`);
      await load(); // hiện thẻ năm mới (phòng khi mở bị lỗi)
      await openDatabase(created.key);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Không tạo được dữ liệu năm mới.");
      setBusyKey(null);
    }
  };

  if (error) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-100 p-4">
        <p className="text-red-600 font-semibold">Lỗi: {error}</p>
      </div>
    );
  }

  if (!registry) {
    return (
      <div className="h-screen flex items-center justify-center bg-gray-100">
        <p className="text-gray-500">Đang tải...</p>
      </div>
    );
  }

  // Năm mới nhất lên đầu, "2026 trở về trước" cuối cùng.
  const databases = [...registry.databases].sort(
    (a, b) => (b.year ?? b.maxYear ?? 0) - (a.year ?? a.maxYear ?? 0),
  );

  return (
    <div className="h-screen overflow-auto bg-gray-100 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl shadow-lg border border-gray-200 p-6">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-10 h-10 rounded-lg bg-blue-600 text-white flex items-center justify-center font-black text-sm shrink-0">
            NAP
          </div>
          <div>
            <h1 className="text-lg font-black text-gray-900 leading-tight">Chọn năm làm việc</h1>
            <p className="text-xs text-gray-500">
              Mỗi năm là một bộ dữ liệu riêng. Có thể đổi năm bất cứ lúc nào trong menu.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label="Danh sách năm">
          {databases.map((d) => {
            const isArchive = d.year == null;
            const isLast = d.key === registry.lastKey;
            const isBusy = busyKey === d.key;
            return (
              <button
                key={d.key}
                onClick={() => handleSelect(d.key)}
                disabled={!d.exists || busyKey != null}
                aria-label={`Mở dữ liệu ${d.label}`}
                className={`text-left rounded-xl border-2 p-4 transition-all disabled:cursor-not-allowed ${
                  isLast
                    ? "border-blue-500 bg-blue-50"
                    : "border-gray-200 hover:border-blue-400 hover:bg-blue-50/50"
                } ${!d.exists ? "opacity-60" : ""}`}
              >
                <div className="flex items-center gap-2">
                  {isArchive ? (
                    <Archive size={20} className="text-gray-500 shrink-0" />
                  ) : (
                    <CalendarDays size={20} className="text-blue-600 shrink-0" />
                  )}
                  <span className="text-xl font-black text-gray-900">
                    {isArchive ? d.label : d.year}
                  </span>
                  {isBusy && <Loader2 size={18} className="animate-spin text-blue-600 ml-auto" />}
                  {!isBusy && isLast && (
                    <span className="ml-auto text-[10px] font-bold uppercase text-blue-600">
                      Dùng gần nhất
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-gray-500 truncate" title={d.filePath}>
                  {isArchive ? "Dữ liệu cũ · " : ""}
                  {fileName(d.filePath)}
                </p>
                {!d.exists && (
                  <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                    <AlertTriangle size={12} /> Không tìm thấy file dữ liệu
                  </p>
                )}
              </button>
            );
          })}

          <button
            onClick={handleCreate}
            disabled={busyKey != null}
            aria-label={`Tạo dữ liệu năm ${registry.nextYear}`}
            className="rounded-xl border-2 border-dashed border-gray-300 p-4 text-gray-500 hover:border-green-500 hover:text-green-700 hover:bg-green-50 transition-all flex items-center justify-center gap-2 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busyKey === "create" ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Plus size={18} />
            )}
            <span className="font-bold">Tạo dữ liệu năm {registry.nextYear}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default YearPicker;
