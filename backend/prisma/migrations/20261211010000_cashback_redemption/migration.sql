ALTER TABLE "ProductSale" ADD COLUMN "cashbackUsedCents" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "CashbackCredit" ADD COLUMN "redeemedCents" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "CashbackUsage" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "marketId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "creditId" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'APPLIED',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CashbackUsage_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CashbackUsage_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CashbackUsage_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "ProductSale"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CashbackUsage_creditId_fkey" FOREIGN KEY ("creditId") REFERENCES "CashbackCredit"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CashbackUsage_saleId_creditId_key" ON "CashbackUsage"("saleId","creditId");
CREATE INDEX "CashbackUsage_marketId_customerId_status_idx" ON "CashbackUsage"("marketId","customerId","status");
