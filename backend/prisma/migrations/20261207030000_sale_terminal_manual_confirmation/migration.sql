ALTER TABLE "ProductSale" ADD COLUMN "terminalRuleId" TEXT;
ALTER TABLE "ProductSale" ADD COLUMN "terminalProviderName" TEXT;
ALTER TABLE "ProductSale" ADD COLUMN "paymentConfirmationMode" TEXT NOT NULL DEFAULT 'LEGACY_UNVERIFIED';
CREATE INDEX "ProductSale_terminalRuleId_idx" ON "ProductSale"("terminalRuleId");
