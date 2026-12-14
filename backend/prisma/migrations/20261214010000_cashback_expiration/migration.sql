ALTER TABLE "Market" ADD COLUMN "cashbackExpirationDays" INTEGER;
ALTER TABLE "CashbackCredit" ADD COLUMN "expiresAt" DATETIME;
CREATE INDEX "CashbackCredit_marketId_customerId_expiresAt_idx" ON "CashbackCredit"("marketId","customerId","expiresAt");
