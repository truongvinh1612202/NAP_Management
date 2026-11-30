# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**NAP Management** — an Electron desktop app (Vietnamese UI) for an accounting firm to manage client companies, employees, and monthly service-fee payments. TypeScript throughout: React renderer + tRPC/Prisma backend running in the Electron main process.

> Note: `.github/copilot-instructions.md` and `DATABASE_SETUP.md` are **stale** — they describe a SQL Server DB with Vietnamese-named Prisma models (`DanhMucKhachHang`) that no longer exist. The live schema is **SQLite** with English models (`Employee`, `Company`, `CompanyEmployee`, `Payment`). Treat `electron/` and `prisma/schema.prisma` as authoritative.

## Commands

```sh
npm run dev          # Vite + Electron with hot reload (dev)
npm run build        # prisma generate + tsc + vite build + copy engines + install-mac-engines + electron-builder (cross-platform installer)
npm run build-win    # Windows-focused build; same chain as build (install-mac-engines is a no-op off macOS)
npm test             # vitest run (pretest builds with --mode=test); only test is test/e2e.spec.ts (Playwright-driven Electron e2e)
npm run seed         # tsx scripts/seedData.ts  (seed:reset to wipe first)
```

- **Node is pinned to 18** (`.nvmrc`, `engines: >=18.18 <19`).
- **e2e uses its own DB** `test/.e2e.db` (set in `vitest.config.ts`): `test/global-setup.ts` deletes it, runs `prisma migrate deploy`, then seeds with `--reset`. The suite is skipped on Linux.
- **Single test**: `npx vitest run test/e2e.spec.ts` or `npx vitest run -t "<name>"`.
- **No lint/ESLint/Prettier config exists.** Type-checking is via `tsc` (part of `build`). CI only lints Markdown, and does **not** run the Vitest suite.
- **After editing `prisma/schema.prisma`**: run `npx prisma generate` (writes to the non-default `generated/client`, not `node_modules/.prisma`). To create a migration: `npx prisma migrate dev --name <name>`, then bump the `latestMigration` constant in `electron/constants.ts`.
- **`prisma/prisma/dev.db` is real client data** (gitignored): never commit, wipe, or reset it.

## Architecture

### tRPC over Electron IPC (no HTTP server)
The single most important pattern. tRPC requests are marshalled over Electron IPC, not HTTP:

1. Renderer calls `useQuery(trpc.<proc>.queryOptions(input))` / `useMutation(trpc.<proc>.mutationOptions())` (TanStack Query + tRPC proxy).
2. `src/utils/trpc.ts` builds the client with `httpBatchLink({ url: "/trpc" })` but **overrides `fetch`** to package the request as an `IpcRequest` and call `window.appApi.trpc(req)`, then fakes a `Response` from the returned JSON.
3. `electron/preload/index.ts` exposes `appApi.trpc = (req) => ipcRenderer.invoke("trpc", req)` via `contextBridge`.
4. `electron/main/index.ts` `ipcMain.handle("trpc", ...)` → `electron/main/ipcRequestHandler.ts` builds a synthetic `Request` (fake `https://electron` origin so the URL parses), strips the `/trpc` prefix, and calls tRPC's `resolveResponse` against `appRouter`.

Type safety is end-to-end: `src/utils/trpc.ts` imports the `AppRouter` type directly from `electron/router.ts`. **`superjson` is the transformer on both client and server** — keep them matched.

### Backend (Prisma + tRPC)
- `electron/router.ts` — one **flat** `appRouter` (no sub-routers). Zod-validated procedures grouped by domain: Company (`companies`, `companiesWithPayments`, `companyById`, `create/update/deleteCompany`), Employee (`employees`, `employeeById`, `create/update/deleteEmployee`), assignments (`companyEmployees`, `assign/removeEmployeeFromCompany`), Payment (`payments`, `create/update/deletePayment`, `deletePayments` for bulk delete by id list), and `bulkCreatePayments`. `createContext` returns `{}` — no auth.
- **`bulkCreatePayments` = "phiếu thu theo lô"**: takes an `items: {companyId, month, year}[]` list (one line per **company × period**, so a single phiếu can span **multiple T/Q periods** — the same company can appear in several months), creates one `PaymentBatch` (or reuses one when `batchId` is passed → "add to existing phiếu"), skips existing `companyId+month+year`, takes optional per-item `amount`/`note` (`amount` falls back to `serviceFee`, `note` to `input.note`), tags each created `Payment` with `batchId`, and returns `{createdCount, skipped[], failedCount, periods[], batchId}`. If nothing new is created **and** it created the batch, it deletes the empty batch. The batch's `month/year` is just the **representative period** (first line); real periods live on each `Payment`. Callers: `BulkPaymentModal` (line-item UI; also reused by `ThongKePhieuThu` via the `targetBatch` prop to add to an existing phiếu) and `ImportPaymentsModal` (Excel import of phiếu; kỳ as `MM/YYYY` or `Q1/2026`). `ThongKePhieuThu` groups/splits payments by batch and already aggregates multiple periods per phiếu.
- `prisma/schema.prisma` — **SQLite**, client output to `generated/client`. Models: `Company` (taxId **nullable** unique — some HKD have no MST, so always handle `null`; serviceFee; `otherTasks` = "Công việc khác"; `aliases` = "Tên khác", searched via hidden grid column), `Employee`, `CompanyEmployee` join with `EmployeeRole` enum (`LAP_SO`/`NHAP_SO_LIEU`/`DICH_VU_KH`/`XUAT_HOA_DON`/`BHXH` — UI lists/labels come only from `src/utils/roles.ts`, never hard-code role lists), `Payment` (unique on `companyId+month+year`, optional `amount`/`collectionDate`/`batchId`), `PaymentBatch` (a collection receipt: `month`/`year` = **representative period only** since a batch may hold multiple periods, `collectionDate`, `isComplete`, `enteredById` → Employee). `Payment.batch` cascades `SetNull` (deleting a batch keeps its payments); other FKs cascade-delete.
- `electron/prisma.ts` — exports a **mutable `prisma` singleton**. `applyDatabaseConfig()` disconnects and recreates the client to switch DBs at runtime; `testDatabaseConnection()` runs `SELECT 1` on a throwaway client. `PrismaClient` is built with an undocumented `__internal.engine.binaryPath` pointing at the platform query engine.

### DB config & startup migrations (non-obvious)
- `electron/constants.ts` resolves `dbUrl` at import time: dev uses `.env DATABASE_URL`; else reads `database-config.json` in Electron `userData`; else defaults to `nap-management.db` in `userData`. Config shape is `{ filePath }` → `file:<path>`.
- **One DB per year** (`electron/yearScope.ts`): the original DB is registered as `archive` = "2026 trở về trước" (`maxYear: 2026`); each year from 2027 is its own empty `nap-<year>.db` next to it. The registry lives in `database-config.json` (`yearDatabases`, `lastKey`; top-level `filePath` stays = archive). `saveDatabaseConfig` **merges**, so never write the whole file. App opens on `src/pages/YearPicker.tsx` → IPC `select-year-database` swaps the prisma client; renderer gets the scope via `useYearScope()` (`src/utils/yearScope.tsx`) for default year/year dropdowns. Router payment mutations call `assertYearInScope` to block writing a period outside the open DB.
- **Migrations run automatically on startup**: `app.whenReady()` → `ensureMigrationsApplied()` **forks** `node_modules/prisma/build/index.js` with `migrate deploy` (Prisma has no programmatic migration API), passing engine binary paths (`mePath`/`qePath`) via env vars.
- Prisma engines ship as electron-builder `extraResources` and are located per-platform in `constants.ts` (`platformToExecutables`). `scripts/copy-prisma-engines.js` rewrites the generated client's `process.cwd()` to `app.getAppPath()` and copies engines into the build.
- The DB settings UI (`src/components/DatabaseConfigModal.tsx`) calls `appApi` DB methods **directly, not via tRPC** (`load/save/test-database-config`, `select-db-file`, `restart-app`).

### Frontend
- `src/App.tsx` — `HashRouter` (required for Electron `file://`) with a single `/` route → `Main`. **Navigation is NOT router-based**: `src/pages/Main.tsx` uses `useState('activeView')` + a `switch`. `NavigationMenu` calls `onItemClick(id)`; id `"database-config"` opens the config modal instead of switching views.
- Pages (`src/pages/`): `DanhMucKhachHang` (companies), `DanhMucNhanVien` (employees), `PaymentList`, `QuanLyTienThu` (collections), `QuanLyPhiDichVu` (service fees, view id `"phi-dich-vu"`), `ThongKePhieuThu` (payment stats). `PaymentList` still has a `switch` case but **no menu item**, so it can't be reached from the UI.
- **State**: no Redux/Zustand. Server state = TanStack Query via the tRPC proxy (shared `queryClient` singleton from `src/utils/trpc.ts`); local UI state = `useState`.
- **AG Grid Enterprise** is the primary data surface (registered globally in `src/main.tsx` with AG Charts Enterprise). `src/utils/gridConfig.ts` centralizes `DEFAULT_GRID_OPTIONS` (Vietnamese locale, pagination), per-page presets (`PAGE_GRID_OPTIONS.{masterData,detail,modal}`), shared `CELL_RENDERERS` (VND currency, `vi-VN` dates, status badges), and `COMMON_COLUMNS`. The actions column uses a global `window.agGridActionHandler` callback.
- **Company master import** (`ImportModal` → `importCompanyMaster`): reads the "file data tổng" (`TongHop_NAP.xlsx` layout: header row auto-detected, cols MST / Tên doanh nghiệp / PHÍ DỊCH VỤ / DVKH / NHẬP LIỆU / LẬP SỔ / XUẤT HÓA ĐƠN / BHXH / KHÁC / Tên khác) via `src/utils/companyMasterImport.ts`. Cell rules: `,` splits names, `X-Y hỗ trợ` → both, `X-note` → X + note, `DN` → none, KHÁC `<Tên>_BHXH` → BHXH role. Server upserts by MST (no MST → by name), is re-runnable, only overwrites `serviceFee` when the file has one, and resets each imported company's assignments to match the file. `exportToExcel` writes the same layout so exports re-import. All real Excel files (`TongHop_NAP.xlsx`, `maunhap*.xlsx`…) live in `excel/`, which is gitignored (client data) — never commit them; e2e uses the fake `test/fixtures/tonghop-mau.xlsx`.
- **Excel import/export** via `xlsx` in `src/utils/excelUtils.ts` (exports plus parse helpers `parseKy`/`parseMoneyCell`/`parseVNDateKey`), driven by `ImportModal`, `ImportPaymentsModal`, `BulkPaymentModal`.
- **Date input**: `src/components/DatePickerVN.tsx` is the shared VN date field. It is **uncontrolled**: it formats to dd/mm/yyyy on blur, and the calendar opens only from the icon, never on focus. Prefer it over raw `<input type="date">`.
- Import alias `@/` → `src/`.

## Conventions (from copilot-instructions, still valid)
- Use **AG Grid Enterprise** for tables; **TailwindCSS** for styling; `lucide-react` for icons.
- Event handlers prefixed `handle*`; early returns for loading/error. Loading/error UI is Vietnamese: `Đang tải...` / `Lỗi: {error.message}`.
- **Never use `window.confirm`/`alert`/`prompt`.** Electron's native dialog leaves the renderer without keyboard focus until the app restarts. Use `confirmDialog()` (`src/components/ConfirmDialog.tsx`) and `toast.*` (`src/components/Toast.tsx`).
- **Keep money, date and search inputs uncontrolled.** Controlled inputs break the Vietnamese IME (Unikey/EVKey), e.g. 2.000.000 was saved as 2.200.000. Use `MoneyInput` for money and `DatePickerVN` for dates, and don't convert them to controlled.
- `src/utils/helper.ts`: `normalizeVN` for diacritic-insensitive search, `formatDateVN` for display. Store `collectionDate` at **12:00 UTC** (`dayKeyToNoonIso`/`localDateToNoonIso`) so the day doesn't shift across timezones.

### Adding a new business entity/feature
1. Model in `prisma/schema.prisma` → `npx prisma generate` (+ migration, bump `latestMigration`).
2. Procedure(s) in `electron/router.ts` (Zod input, call `prisma`).
3. Page in `src/pages/`, wire into the `switch` in `Main.tsx` and the menu in `NavigationMenu.tsx`.
4. Renderer imports the `AppRouter` type from `electron/router.ts` and Prisma model types from `generated/client` — no manual DTOs.

## Key files
- IPC/tRPC: `src/utils/trpc.ts`, `electron/preload/index.ts`, `electron/main/index.ts`, `electron/main/ipcRequestHandler.ts`, `electron/api.d.ts`
- Backend: `electron/router.ts`, `electron/prisma.ts`, `electron/constants.ts`, `prisma/schema.prisma`
- Frontend shell: `src/main.tsx`, `src/App.tsx`, `src/pages/Main.tsx`, `src/components/NavigationMenu.tsx`
- Shared utils: `src/utils/gridConfig.ts`, `src/utils/excelUtils.ts`
- Build: `vite.config.ts`, `electron-builder.json`, `scripts/copy-prisma-engines.js`
