import { useCallback, useState } from "react";
import { HashRouter as Router, Routes, Route, Navigate } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./utils/trpc";
import Main from "./pages/Main";
import YearPicker from "./pages/YearPicker";
import { YearScopeProvider } from "./utils/yearScope";
import { Toaster } from "./components/Toast";
import { ConfirmHost } from "./components/ConfirmDialog";
import type { YearDatabase } from "../electron/api";
import "./App.css";

function App() {
  // Database (năm) đang mở. null → hiện màn hình chọn năm trước khi vào app.
  const [scope, setScope] = useState<YearDatabase | null>(null);

  const handleSelected = useCallback((selected: YearDatabase) => {
    // Bỏ cache của database trước để không lẫn dữ liệu giữa các năm.
    queryClient.clear();
    setScope(selected);
  }, []);

  const handleChangeYear = useCallback(() => {
    setScope(null); // unmount Main trước → không còn query nào chạy
    queryClient.clear();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      {scope ? (
        <YearScopeProvider scope={scope} onChangeYear={handleChangeYear}>
          <Router>
            <Routes>
              {/* key theo năm → mọi state cục bộ của các trang được làm mới khi đổi năm */}
              <Route path="/" element={<Main key={scope.key} />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Router>
        </YearScopeProvider>
      ) : (
        <YearPicker onSelected={handleSelected} />
      )}
      <Toaster />
      <ConfirmHost />
    </QueryClientProvider>
  );
}

export default App;
