BEGIN;
-- The current worker pair is the only execution adapter until the shared engine ships.
CREATE TABLE collection.worker (
 id text PRIMARY KEY, name text UNIQUE NOT NULL, enabled boolean NOT NULL DEFAULT true,
 zones text[] NOT NULL CHECK(cardinality(zones)>0)
);
INSERT INTO collection.worker VALUES ('local','Existing collectors',true,ARRAY['default']);

CREATE TABLE collection.credential (
 id text PRIMARY KEY, name text UNIQUE NOT NULL,
 kind text NOT NULL CHECK(kind IN ('password','key','api')),
 elevated boolean NOT NULL DEFAULT false, revision int NOT NULL DEFAULT 1,
 restricted text REFERENCES inventory.managed
);
-- Only metadata participates in review, audit, history and enrollment decisions.
CREATE TABLE collection.secret (
 credential text PRIMARY KEY REFERENCES collection.credential ON DELETE CASCADE,
 ciphertext text NOT NULL
);
CREATE TABLE collection.fleet (
 id text PRIMARY KEY, name text UNIQUE NOT NULL,
 members text[] NOT NULL DEFAULT '{}', criteria jsonb,
 CHECK((criteria IS NULL AND cardinality(members)>0) OR
 (criteria IS NOT NULL AND criteria<>'{}'::jsonb AND cardinality(members)=0))
);
CREATE TABLE collection.policy (
 id text PRIMARY KEY, name text UNIQUE NOT NULL,
 service text NOT NULL CHECK(service IN ('legacy','backup','diagnostics')),
 managed text REFERENCES inventory.managed, fleet text REFERENCES collection.fleet,
 priority int NOT NULL CHECK(priority BETWEEN 0 AND 10000), enabled boolean NOT NULL, automatic boolean NOT NULL,
 credential text REFERENCES collection.credential, driver text, mode text,
 during_maintenance boolean NOT NULL DEFAULT false,
 schedule text REFERENCES backups.schedule,
 CHECK(num_nonnulls(managed,fleet)<=1),
 CHECK(service='legacy' OR NOT enabled OR schedule IS NOT NULL),
 CHECK(managed IS NOT NULL OR fleet IS NOT NULL OR credential IS NULL)
);
CREATE UNIQUE INDEX device_policy ON collection.policy(managed,service) WHERE managed IS NOT NULL;
CREATE UNIQUE INDEX default_policy ON collection.policy(service) WHERE managed IS NULL AND fleet IS NULL;
CREATE UNIQUE INDEX group_policy ON collection.policy(fleet,service) WHERE fleet IS NOT NULL;
CREATE TABLE collection.preference (
 managed text NOT NULL REFERENCES inventory.managed, service text NOT NULL CHECK(service IN ('default','legacy','backup','diagnostics')),
 credential text NOT NULL REFERENCES collection.credential, PRIMARY KEY(managed,service)
);
CREATE TABLE collection.maintenance (
 id text PRIMARY KEY, managed text REFERENCES inventory.managed, fleet text REFERENCES collection.fleet,
 services text[] NOT NULL CHECK(cardinality(services)>0), starts timestamptz NOT NULL, ends timestamptz NOT NULL,
 CHECK(starts<ends AND num_nonnulls(managed,fleet)=1)
);
CREATE TABLE collection.enrollment (
 managed text NOT NULL REFERENCES inventory.managed, service text NOT NULL CHECK(service IN ('legacy','backup','diagnostics')),
 ref text NOT NULL, signature text NOT NULL, paused boolean NOT NULL DEFAULT false,
 PRIMARY KEY(managed,service), UNIQUE(service,ref)
);
CREATE INDEX enrollment_target ON collection.enrollment(ref);

CREATE TRIGGER zone_events AFTER INSERT OR UPDATE OR DELETE ON collection.zone FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER worker_events AFTER INSERT OR UPDATE OR DELETE ON collection.worker FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER credential_events AFTER INSERT OR UPDATE OR DELETE ON collection.credential FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER fleet_events AFTER INSERT OR UPDATE OR DELETE ON collection.fleet FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER policy_events AFTER INSERT OR UPDATE OR DELETE ON collection.policy FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER preference_events AFTER INSERT OR UPDATE OR DELETE ON collection.preference FOR EACH ROW EXECUTE FUNCTION inventory.record_event('managed');
CREATE TRIGGER maintenance_events AFTER INSERT OR UPDATE OR DELETE ON collection.maintenance FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER enrollment_events AFTER INSERT OR UPDATE OR DELETE ON collection.enrollment FOR EACH ROW EXECUTE FUNCTION inventory.record_event('managed');
COMMIT;
