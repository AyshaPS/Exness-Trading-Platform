-- AlterTable
ALTER TABLE "public"."Order" ADD COLUMN     "closePrice" INTEGER,
ADD COLUMN     "openPrice" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pnl" INTEGER;
