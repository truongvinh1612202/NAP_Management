export type IpcRequest = {
  body: any;
  headers: any;
  method: string;
  url: string;
};

export type IpcResponse = {
  body: any;
  headers: any;
  status: number;
};

export interface DatabaseConfig {
  filePath: string;
}

// Một database theo năm. Archive: maxYear (vd 2026 = "2026 trở về trước"); năm riêng: year.
export interface YearDatabase {
  key: string;
  label: string;
  filePath: string;
  year?: number;
  maxYear?: number;
}

export interface YearDatabaseInfo extends YearDatabase {
  exists: boolean;
}

export interface YearRegistry {
  databases: YearDatabaseInfo[];
  lastKey: string | null;
  nextYear: number;
}

export interface DatabaseTestResult {
  success: boolean;
  error?: string;
}

export interface IElectronAPI {
  node: () => string;
  chrome: () => string;
  electron: () => string;
  trpc: (req: IpcRequest) => Promise<IpcResponse>;

  // Database configuration methods
  loadDatabaseConfig: () => Promise<DatabaseConfig | null>;
  saveDatabaseConfig: (config: DatabaseConfig) => Promise<void>;
  testDatabaseConnection: (
    config: DatabaseConfig,
  ) => Promise<DatabaseTestResult>;
  selectDbFile: () => Promise<string | null>;
  restartApp: () => Promise<void>;

  // Database theo năm
  listYearDatabases: () => Promise<YearRegistry>;
  selectYearDatabase: (key: string) => Promise<YearDatabase>;
  createYearDatabase: (year: number) => Promise<YearDatabase>;
}

declare global {
  interface Window {
    appApi: IElectronAPI;
  }
}
