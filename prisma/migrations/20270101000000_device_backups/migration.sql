-- Native partitions and trigram indexes are owned by this schema, outside Prisma's public models.
CREATE SCHEMA backups;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE backups.device (
 id text PRIMARY KEY, name text NOT NULL, site text NOT NULL, ip inet NOT NULL,
 platform text NOT NULL CHECK (platform IN ('iosxe','nxos','apic')),
 credentials bytea NOT NULL,
 asset text REFERENCES public.device(id) ON DELETE SET NULL,
 stack text REFERENCES public.device_stack(id) ON DELETE SET NULL,
 serial text, CHECK (num_nonnulls(asset,stack)<=1)
);
CREATE TABLE backups.membership (
 group_name text NOT NULL, device text REFERENCES backups.device ON DELETE CASCADE,
 PRIMARY KEY (group_name,device)
);
CREATE TABLE backups.retention (category text PRIMARY KEY, days integer CHECK (days > 0));
INSERT INTO backups.retention VALUES ('configuration',null),('inventory',null),('network',180),('diagnostics',90),('logs',30),('apic',null);

-- Immutable ordered profile versions. The server validates command names against the catalog.
CREATE TABLE backups.profile (
 id text PRIMARY KEY, name text NOT NULL, version integer NOT NULL, platform text NOT NULL,
 commands text[] NOT NULL, exclusions text[] NOT NULL DEFAULT '{}', UNIQUE(name,version)
);
INSERT INTO backups.profile(id,name,version,platform,commands)
SELECT platform || '-' || slug, platform || ' / ' || slug, 1, platform,commands
FROM (VALUES ('iosxe'),('nxos')) platforms(platform)
CROSS JOIN (VALUES
 ('configuration',ARRAY['show run','show start']),
 ('inventory',ARRAY['show version','show inv']),
 ('network',ARRAY['show ip route','show ip arp','show mac address-table']),
 ('diagnostics',ARRAY['show interface','show processes memory']),
 ('logs',ARRAY['show logg'])
) profiles(slug,commands);
INSERT INTO backups.profile VALUES ('apic','APIC snapshot',1,'apic',ARRAY['snapshot'],'{}');

CREATE TABLE backups.schedule (
 id text PRIMARY KEY, group_name text NOT NULL, profile text NOT NULL REFERENCES backups.profile,
 enabled boolean NOT NULL DEFAULT false, zone text NOT NULL, minute integer NOT NULL CHECK(minute BETWEEN 0 AND 1439),
 hours integer NOT NULL CHECK(hours IN (1,2,3,4,6,8,12,24)), concurrency integer NOT NULL CHECK(concurrency BETWEEN 1 AND 50),
 timeout integer NOT NULL, retries integer NOT NULL, manual text, updated timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE backups.run (
 id text PRIMARY KEY, schedule text NOT NULL REFERENCES backups.schedule, profile text NOT NULL REFERENCES backups.profile,
 started timestamptz NOT NULL, finished timestamptz, status text NOT NULL DEFAULT 'running',
 expected jsonb NOT NULL, fingerprint text NOT NULL
);
CREATE INDEX ON backups.run(started DESC,id);
CREATE TABLE backups.content (
 hash text PRIMARY KEY, size integer NOT NULL, payload bytea NOT NULL
);
CREATE TABLE backups.document (
 hash text PRIMARY KEY REFERENCES backups.content ON DELETE CASCADE, body text NOT NULL
);
CREATE INDEX backup_text_trgm ON backups.document USING gin (body gin_trgm_ops);
CREATE TABLE backups.capture (
 id text PRIMARY KEY, run text NOT NULL REFERENCES backups.run, device text NOT NULL REFERENCES backups.device,
 name text NOT NULL, site text NOT NULL, platform text NOT NULL, collected timestamptz NOT NULL,
 status text NOT NULL, digest text, framing bytea, sync text, serial text,
 owner text, removed timestamptz, UNIQUE(run,device), UNIQUE(id,collected)
);
CREATE INDEX ON backups.capture(device,collected DESC);
CREATE INDEX ON backups.capture(collected DESC,id);
CREATE TABLE backups.result (
 capture text NOT NULL, collected timestamptz NOT NULL, device text NOT NULL, ordinal integer NOT NULL,
 command text NOT NULL, category text NOT NULL REFERENCES backups.retention, status text NOT NULL,
 hash text REFERENCES backups.content, normalized text, expires timestamptz, removed timestamptz,
 PRIMARY KEY (capture,collected,ordinal),
 FOREIGN KEY (capture,collected) REFERENCES backups.capture(id,collected) ON DELETE CASCADE
) PARTITION BY RANGE (collected);
CREATE INDEX ON backups.result(device,command,collected DESC,ordinal DESC);
CREATE INDEX ON backups.result(hash) WHERE hash IS NOT NULL;
CREATE INDEX ON backups.result(expires) WHERE expires IS NOT NULL AND removed IS NULL;

CREATE FUNCTION backups.ensure_month(ts timestamptz) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
 first_day date := date_trunc('month',ts AT TIME ZONE 'UTC')::date;
 partition_name text := 'result_' || to_char(first_day,'YYYYMM');
BEGIN
 IF to_regclass('backups.' || partition_name) IS NULL THEN
  PERFORM pg_advisory_xact_lock(721460902);
  EXECUTE format('CREATE TABLE IF NOT EXISTS backups.%I PARTITION OF backups.result FOR VALUES FROM (%L) TO (%L)',
    partition_name,first_day::timestamp AT TIME ZONE 'UTC',(first_day + interval '1 month') AT TIME ZONE 'UTC');
 END IF;
END $$;
SELECT backups.ensure_month(now());
SELECT backups.ensure_month(now()+interval '1 month');

-- Keep small receipts after clearing encrypted staging bytes, even after capture deletion.
CREATE TABLE backups.receipt (
 run text REFERENCES backups.run, device text NOT NULL, part integer NOT NULL, hash text NOT NULL,
 payload bytea, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(run,device,part)
);
CREATE TABLE backups.audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
 actor text NOT NULL, action text NOT NULL, target text NOT NULL, outcome integer NOT NULL
);
CREATE TABLE backups.worker (
 id boolean PRIMARY KEY DEFAULT true CHECK(id), seen timestamptz NOT NULL, health jsonb NOT NULL
);
