import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { YearDatabase } from "../../electron/api";

// Năm (database) đang mở — chọn ở màn hình YearPicker trước khi vào app.
// - DB archive ("2026 trở về trước"): mặc định năm maxYear, cho chọn 10 năm trở về trước.
// - DB 1 năm (2027, 2028...): chỉ đúng năm đó.

export interface YearScopeValue {
  scope: YearDatabase | null;
  /** Năm mặc định cho các bộ lọc / form nhập. */
  defaultYear: number;
  /** Danh sách năm cho các dropdown "Năm" (giảm dần). */
  yearOptions: number[];
  isYearAllowed: (year: number) => boolean;
  /** Quay lại màn hình chọn năm. */
  changeYear: () => void;
}

const YEARS_BACK = 10;

export function buildYearScope(
  scope: YearDatabase | null,
  changeYear: () => void = () => {},
): YearScopeValue {
  if (scope?.year != null) {
    const y = scope.year;
    return {
      scope,
      defaultYear: y,
      yearOptions: [y],
      isYearAllowed: (year) => year === y,
      changeYear,
    };
  }
  // Archive (maxYear) hoặc chưa chọn → giữ hành vi cũ, giới hạn trên theo maxYear.
  const top = scope?.maxYear ?? new Date().getFullYear();
  const defaultYear = Math.min(new Date().getFullYear(), top);
  return {
    scope,
    defaultYear,
    yearOptions: Array.from({ length: YEARS_BACK }, (_, i) => top - i),
    isYearAllowed: (year) => year <= top,
    changeYear,
  };
}

const YearScopeContext = createContext<YearScopeValue>(buildYearScope(null));

export const YearScopeProvider = ({
  scope,
  onChangeYear,
  children,
}: {
  scope: YearDatabase;
  onChangeYear: () => void;
  children: ReactNode;
}) => {
  const value = useMemo(() => buildYearScope(scope, onChangeYear), [scope, onChangeYear]);
  return <YearScopeContext.Provider value={value}>{children}</YearScopeContext.Provider>;
};

export const useYearScope = () => useContext(YearScopeContext);
