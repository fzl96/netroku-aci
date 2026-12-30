BEGIN;

-- One stock source for the whole application. The token is encrypted by the app.
CREATE TABLE warehouse_source (
    "id" TEXT NOT NULL DEFAULT 'default',
    "url" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "pairedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "warehouse_source_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "warehouse_source_single" CHECK ("id" = 'default')
);

COMMIT;
