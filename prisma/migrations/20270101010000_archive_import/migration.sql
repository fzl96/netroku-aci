-- Historical devices have no SSH credentials or schedules. APIC filenames may have no IP.
ALTER TABLE backups.device
  ADD COLUMN archive boolean NOT NULL DEFAULT false,
  ADD COLUMN review boolean NOT NULL DEFAULT false,
  ALTER COLUMN ip DROP NOT NULL,
  ALTER COLUMN credentials DROP NOT NULL,
  DROP CONSTRAINT device_platform_check,
  ADD CONSTRAINT device_origin CHECK (
    (archive AND credentials IS NULL AND platform IN ('archive','apic'))
    OR (NOT archive AND credentials IS NOT NULL AND ip IS NOT NULL AND platform IN ('iosxe','nxos','apic'))
  );
CREATE INDEX archive_names ON backups.device(site,lower(name));
CREATE INDEX archive_ips ON backups.device(site,ip);
ALTER TABLE backups.run ALTER COLUMN schedule DROP NOT NULL;
ALTER TABLE backups.capture ADD COLUMN archive_path text, ADD COLUMN archive_date date;
INSERT INTO backups.profile(id,name,version,platform,commands)
VALUES ('archive-cli','Historical CLI',1,'archive','{}'),('archive-apic','Historical APIC',1,'archive','{}');

CREATE TABLE backups.import_job (
  id text PRIMARY KEY,
  started timestamptz NOT NULL DEFAULT now(),
  updated timestamptz NOT NULL DEFAULT now(),
  progress jsonb NOT NULL
);
CREATE INDEX import_job_recent ON backups.import_job(updated DESC);
-- A receipt survives deletion, so a later cron scan cannot silently restore purged data.
CREATE TABLE backups.import_receipt (
  source_key text PRIMARY KEY,
  capture text NOT NULL UNIQUE REFERENCES backups.capture,
  job text NOT NULL REFERENCES backups.import_job,
  verified timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX import_receipt_job ON backups.import_receipt(job);
CREATE INDEX pending_compliance ON backups.capture(id) WHERE sync='pending';
