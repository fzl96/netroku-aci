CREATE TYPE "LegacyCollectionMode" AS ENUM ('monitor', 'endpoint', 'all');

CREATE TABLE "legacy_collection_device" (
    "deviceId" TEXT NOT NULL,
    "managementIp" TEXT NOT NULL,
    "deviceType" TEXT NOT NULL,
    "encUsername" TEXT NOT NULL,
    "encPassword" TEXT NOT NULL,
    "mode" "LegacyCollectionMode" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "legacy_collection_device_pkey" PRIMARY KEY ("deviceId"),
    CONSTRAINT "legacy_collection_device_deviceId_fkey" FOREIGN KEY ("deviceId")
        REFERENCES "legacy_device"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "legacy_collection_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "intervalMinutes" INTEGER NOT NULL DEFAULT 30,
    "nextRunAt" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3),
    "runId" TEXT,
    "startedAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "lastRun" JSONB,
    "arpLookup" JSONB,
    "arpFileCount" INTEGER NOT NULL DEFAULT 0,
    "arpEntryCount" INTEGER NOT NULL DEFAULT 0,
    "arpUpdatedAt" TIMESTAMP(3),
    CONSTRAINT "legacy_collection_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "legacy_collection_settings_singleton" CHECK ("id" = 1),
    CONSTRAINT "legacy_collection_settings_interval" CHECK ("intervalMinutes" BETWEEN 5 AND 10080)
);

INSERT INTO "legacy_collection_settings" ("id") VALUES (1);
