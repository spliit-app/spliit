-- AlterTable
ALTER TABLE "Expense" ADD COLUMN "recurrenceInterval" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "recurrenceEndDate" DATE;
