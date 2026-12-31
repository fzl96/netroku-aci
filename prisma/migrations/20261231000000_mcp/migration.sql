-- AlterTable
ALTER TABLE "apic_host" ADD COLUMN     "lastEndpointSyncAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "mcp_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "retention" INTEGER NOT NULL DEFAULT 90,
    "pageSize" INTEGER NOT NULL DEFAULT 10,
    "maxPage" INTEGER NOT NULL DEFAULT 50,
    "timeout" INTEGER NOT NULL DEFAULT 10,
    "rpm" INTEGER NOT NULL DEFAULT 60,
    "concurrency" INTEGER NOT NULL DEFAULT 5,

    CONSTRAINT "mcp_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_token" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "tools" TEXT[],
    "networks" TEXT[],
    "links" BOOLEAN NOT NULL DEFAULT true,
    "rpm" INTEGER NOT NULL,
    "concurrency" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "mcp_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_event" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT,
    "tokenId" TEXT,
    "client" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "params" JSONB,
    "count" INTEGER,
    "duration" INTEGER NOT NULL,
    "ip" TEXT,
    "outcome" TEXT NOT NULL,

    CONSTRAINT "mcp_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mcp_token_name_key" ON "mcp_token"("name");

-- CreateIndex
CREATE UNIQUE INDEX "mcp_token_digest_key" ON "mcp_token"("digest");

-- CreateIndex
CREATE INDEX "mcp_event_at_idx" ON "mcp_event"("at");

-- CreateIndex
CREATE INDEX "mcp_event_tokenId_at_idx" ON "mcp_event"("tokenId", "at");
