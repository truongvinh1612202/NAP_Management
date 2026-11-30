// Sổ đăng ký database theo năm.
//
// - DB cũ (đang chạy thật trên máy khách) được ĐĂNG KÝ làm kho "2026 trở về trước"
//   (key "archive") — không di chuyển, không đổi tên, không sửa nội dung file.
// - Từ 2027 trở đi mỗi năm 1 file SQLite riêng, khởi tạo TRỐNG, đặt cùng thư mục với
//   DB archive: nap-<year>.db.
// - Danh sách lưu trong database-config.json (trường yearDatabases/lastKey), giữ nguyên
//   trường filePath cũ (= đường dẫn DB archive) để tương thích ngược.
import fs from "fs";
import path from "path";
import log from "electron-log";
import {
  dbUrl,
  isDev,
  schemaPath,
  loadDatabaseConfig,
  saveDatabaseConfig,
} from "./constants";
import { applyDatabaseConfig, runPrismaCommand } from "./prisma";
import type { YearDatabase, YearDatabaseInfo, YearRegistry } from "./api";

export const ARCHIVE_KEY = "archive";
export const ARCHIVE_MAX_YEAR = 2026;
const ARCHIVE_LABEL = `${ARCHIVE_MAX_YEAR} trở về trước`;
const MAX_SUPPORTED_YEAR = 2100;

/** "file:./x.db" → đường dẫn tuyệt đối (tương đối thì tính theo thư mục schema, giống Prisma). */
export function urlToFilePath(url: string): string {
  const raw = url.replace(/^file:/, "").split("?")[0];
  return path.isAbsolute(raw) ? raw : path.resolve(path.dirname(schemaPath), raw);
}

export const filePathToUrl = (filePath: string) => `file:${filePath}`;

function isValidEntry(d: any): d is YearDatabase {
  return (
    d &&
    typeof d.key === "string" &&
    typeof d.label === "string" &&
    typeof d.filePath === "string" &&
    d.filePath.length > 0
  );
}

/** Đọc danh sách DB; tự "nâng cấp" config cũ (chỉ có filePath) thành 1 mục archive. */
export function loadYearDatabases(): YearDatabase[] {
  const cfg = loadDatabaseConfig();
  const list: YearDatabase[] = Array.isArray(cfg?.yearDatabases)
    ? cfg!.yearDatabases!.filter(isValidEntry)
    : [];

  // DB archive = DB mà app vẫn mở mặc định (dbUrl). Ở dev/e2e luôn bám theo
  // DATABASE_URL để không trỏ nhầm sang DB của máy khác.
  const archivePath = urlToFilePath(dbUrl);
  const archive = list.find((d) => d.key === ARCHIVE_KEY);
  if (!archive) {
    list.unshift({
      key: ARCHIVE_KEY,
      label: ARCHIVE_LABEL,
      maxYear: ARCHIVE_MAX_YEAR,
      filePath: archivePath,
    });
  } else if (isDev) {
    archive.filePath = archivePath;
  }

  return list.sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
}

function persist(databases: YearDatabase[], lastKey?: string | null) {
  const cfg = loadDatabaseConfig();
  const archive = databases.find((d) => d.key === ARCHIVE_KEY);
  saveDatabaseConfig({
    // filePath gốc giữ = DB archive → lần khởi động sau dbUrl vẫn là DB cũ.
    filePath: archive?.filePath ?? cfg?.filePath ?? urlToFilePath(dbUrl),
    yearDatabases: databases,
    lastKey: lastKey === undefined ? (cfg?.lastKey ?? null) : lastKey,
  });
}

function nextYearOf(databases: YearDatabase[]): number {
  const years = databases.map((d) => d.year ?? d.maxYear ?? ARCHIVE_MAX_YEAR);
  return Math.max(ARCHIVE_MAX_YEAR, ...years) + 1;
}

export function getYearRegistry(): YearRegistry {
  const databases = loadYearDatabases();
  const cfg = loadDatabaseConfig();
  const lastKey =
    cfg?.lastKey && databases.some((d) => d.key === cfg.lastKey) ? cfg.lastKey : null;
  const withInfo: YearDatabaseInfo[] = databases.map((d) => ({
    ...d,
    exists: fs.existsSync(d.filePath),
  }));
  return { databases: withInfo, lastKey, nextYear: nextYearOf(databases) };
}

// ─── DB đang mở ──────────────────────────────────────────────────────────────
let currentScope: YearDatabase | null = null;

export function getCurrentScope(): YearDatabase | null {
  return currentScope;
}

/** Năm có thuộc DB đang mở không. Chưa chọn DB → không chặn. */
export function isYearInScope(year: number, scope = currentScope): boolean {
  if (!scope) return true;
  if (scope.year != null) return year === scope.year;
  if (scope.maxYear != null) return year <= scope.maxYear;
  return true;
}

/** Ném lỗi tiếng Việt nếu ghi kỳ không thuộc DB đang mở. */
export function assertYearInScope(month: number, year: number): void {
  const scope = currentScope;
  if (!scope || isYearInScope(year, scope)) return;
  const ky = `${String(month).padStart(2, "0")}/${year}`;
  const hint =
    year <= ARCHIVE_MAX_YEAR
      ? `hãy mở dữ liệu "${ARCHIVE_LABEL}"`
      : `hãy mở dữ liệu năm ${year}`;
  throw new Error(`Kỳ ${ky} không thuộc dữ liệu "${scope.label}" — ${hint}.`);
}

export async function selectYearDatabase(key: string): Promise<YearDatabase> {
  const databases = loadYearDatabases();
  const target = databases.find((d) => d.key === key);
  if (!target) throw new Error("Không tìm thấy dữ liệu năm đã chọn.");
  if (!fs.existsSync(target.filePath)) {
    throw new Error(`Không tìm thấy file dữ liệu: ${target.filePath}`);
  }
  await applyDatabaseConfig(filePathToUrl(target.filePath));
  currentScope = target;
  persist(databases, key);
  log.info("Opened year database", target.key, target.filePath);
  return target;
}

/** Tạo DB trống cho 1 năm mới (≥ 2027). File đã tồn tại thì dùng lại, KHÔNG ghi đè. */
export async function createYearDatabase(year: number): Promise<YearDatabase> {
  if (!Number.isInteger(year) || year <= ARCHIVE_MAX_YEAR || year > MAX_SUPPORTED_YEAR) {
    throw new Error(`Năm không hợp lệ: ${year}`);
  }
  const databases = loadYearDatabases();
  if (databases.some((d) => d.year === year)) {
    throw new Error(`Dữ liệu năm ${year} đã có.`);
  }
  const archive = databases.find((d) => d.key === ARCHIVE_KEY)!;
  const filePath = path.join(path.dirname(archive.filePath), `nap-${year}.db`);
  const existed = fs.existsSync(filePath);

  // migrate deploy tạo file mới + bảng; với file có sẵn chỉ áp migration còn thiếu.
  await runPrismaCommand({
    command: ["migrate", "deploy", "--schema", schemaPath],
    dbUrl: filePathToUrl(filePath),
  });

  const entry: YearDatabase = { key: String(year), label: `Năm ${year}`, year, filePath };
  persist([...databases, entry]);
  log.info(existed ? "Re-registered year database" : "Created year database", year, filePath);
  return entry;
}

/** Chạy migrate deploy cho các DB năm (archive đã được ensureMigrationsApplied lo). */
export async function migrateYearDatabases(): Promise<void> {
  for (const d of loadYearDatabases()) {
    if (d.key === ARCHIVE_KEY || !fs.existsSync(d.filePath)) continue;
    try {
      await runPrismaCommand({
        command: ["migrate", "deploy", "--schema", schemaPath],
        dbUrl: filePathToUrl(d.filePath),
      });
    } catch (e) {
      // Không chặn khởi động vì 1 DB năm lỗi; khi chọn năm đó sẽ báo lỗi.
      log.error("Migration failed for year database", d.key, e);
    }
  }
}

/** Ô "Cấu hình Database" đổi đường dẫn → cập nhật mục của DB đang mở. */
export function updateCurrentScopeFilePath(filePath: string): void {
  const databases = loadYearDatabases();
  const key = currentScope?.key ?? ARCHIVE_KEY;
  const entry = databases.find((d) => d.key === key);
  if (!entry) return;
  entry.filePath = filePath;
  if (currentScope) currentScope = entry;
  persist(databases);
}
