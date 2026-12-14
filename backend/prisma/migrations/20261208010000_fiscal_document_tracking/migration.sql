CREATE TABLE "FiscalDocument" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "marketId" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'FOCUS_NFE',
  "environment" TEXT NOT NULL DEFAULT 'HOMOLOGATION',
  "status" TEXT NOT NULL DEFAULT 'PREPARING',
  "providerStatus" TEXT,
  "accessKey" TEXT,
  "xmlPath" TEXT,
  "printPath" TEXT,
  "lastError" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "FiscalDocument_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FiscalDocument_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "ProductSale" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "FiscalDocument_saleId_key" ON "FiscalDocument"("saleId");
CREATE UNIQUE INDEX "FiscalDocument_reference_key" ON "FiscalDocument"("reference");
CREATE INDEX "FiscalDocument_marketId_status_idx" ON "FiscalDocument"("marketId", "status");
