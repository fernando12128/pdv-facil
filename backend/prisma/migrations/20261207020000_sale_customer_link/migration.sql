ALTER TABLE "ProductSale" ADD COLUMN "customerId" TEXT REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "ProductSale_customerId_idx" ON "ProductSale"("customerId");
