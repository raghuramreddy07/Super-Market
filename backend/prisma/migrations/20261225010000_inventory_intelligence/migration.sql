-- CreateEnum
CREATE TYPE "forecast_status" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "forecast_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "day" DATE NOT NULL,
    "trigger" VARCHAR(16) NOT NULL,
    "status" "forecast_status" NOT NULL DEFAULT 'RUNNING',
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),
    "error" TEXT,

    CONSTRAINT "forecast_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_forecasts" (
    "run_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "forecast" JSONB NOT NULL,
    "recommendation" JSONB NOT NULL,

    CONSTRAINT "inventory_forecasts_pkey" PRIMARY KEY ("run_id","product_id")
);

-- CreateIndex
CREATE INDEX "forecast_runs_status_started_at_idx" ON "forecast_runs"("status", "started_at");

-- CreateIndex
CREATE INDEX "forecast_runs_day_status_idx" ON "forecast_runs"("day", "status");

-- CreateIndex
CREATE INDEX "inventory_forecasts_product_id_idx" ON "inventory_forecasts"("product_id");

-- AddForeignKey
ALTER TABLE "inventory_forecasts" ADD CONSTRAINT "inventory_forecasts_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "forecast_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_forecasts" ADD CONSTRAINT "inventory_forecasts_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Only one worker may own the forecast lease across all API replicas.
CREATE UNIQUE INDEX forecast_single_worker ON forecast_runs (status) WHERE status = 'RUNNING';
