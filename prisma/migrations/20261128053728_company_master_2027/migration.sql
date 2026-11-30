-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Company" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyName" TEXT NOT NULL,
    "taxId" TEXT,
    "serviceFee" REAL,
    "otherTasks" TEXT,
    "aliases" TEXT
);
INSERT INTO "new_Company" ("companyName", "id", "serviceFee", "taxId") SELECT "companyName", "id", "serviceFee", "taxId" FROM "Company";
DROP TABLE "Company";
ALTER TABLE "new_Company" RENAME TO "Company";
CREATE UNIQUE INDEX "Company_taxId_key" ON "Company"("taxId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
