ALTER TABLE "Market" ADD COLUMN "cashbackEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Market" ADD COLUMN "cashbackRateBps" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "CashbackCredit" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "marketId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "amountCents" INTEGER NOT NULL,
  "rateBps" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'EARNED',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CashbackCredit_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CashbackCredit_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CashbackCredit_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "ProductSale" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "CashbackCredit_saleId_key" ON "CashbackCredit"("saleId");
CREATE INDEX "CashbackCredit_marketId_customerId_status_idx" ON "CashbackCredit"("marketId","customerId","status");
