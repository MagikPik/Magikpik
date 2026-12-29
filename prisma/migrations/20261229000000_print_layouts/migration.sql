-- CreateTable
CREATE TABLE "PrintLayout" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "gelatoTemplateId" TEXT NOT NULL,
    "layers" JSONB NOT NULL,
    "printFileRequirements" TEXT NOT NULL,
    "designedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrintLayout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrintLayout_shop_gelatoTemplateId_key" ON "PrintLayout"("shop", "gelatoTemplateId");
