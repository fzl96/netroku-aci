BEGIN;
ALTER TYPE "DeviceStatus" ADD VALUE 'IN_STOCK';
ALTER TYPE "DeviceStatus" ADD VALUE 'SPARE';
ALTER TYPE "DeviceStatus" ADD VALUE 'STAGING';
ALTER TYPE "DeviceStatus" ADD VALUE 'IN_TRANSIT';
ALTER TYPE "DeviceStatus" ADD VALUE 'FAULTY';
ALTER TYPE "DeviceStatus" ADD VALUE 'RMA';
ALTER TYPE "DeviceStatus" ADD VALUE 'DISPOSED';
ALTER TYPE "DeviceStatus" ADD VALUE 'LOST';

CREATE SCHEMA inventory;
CREATE SCHEMA collection;
CREATE TABLE collection.zone (id text PRIMARY KEY, name text UNIQUE NOT NULL);
INSERT INTO collection.zone VALUES ('default','Default');
CREATE TABLE inventory.site_type(name text PRIMARY KEY);
INSERT INTO inventory.site_type VALUES ('Data Center'),('Disaster Recovery Center'),('Head Office'),
 ('Regional Office'),('Branch'),('Warehouse'),('Other');
ALTER TABLE site ADD COLUMN classification text NOT NULL DEFAULT 'Other' REFERENCES inventory.site_type,
 ADD COLUMN code text UNIQUE, ADD COLUMN region text, ADD COLUMN city text;

CREATE TABLE inventory.catalog (
 id text PRIMARY KEY, vendor text NOT NULL, model text NOT NULL, kind text NOT NULL,
 aliases text[] NOT NULL DEFAULT '{}', height int NOT NULL CHECK (height BETWEEN 1 AND 60),
 updated timestamptz NOT NULL DEFAULT now(), family text, stackable boolean NOT NULL DEFAULT false, UNIQUE(vendor,model)
);
-- Preserve physical primary keys, old stack membership, technical sources and backup FKs.
ALTER TABLE device ALTER COLUMN "serialNumber" DROP NOT NULL,
 ADD COLUMN asset_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
 ADD COLUMN kind text NOT NULL DEFAULT 'Unclassified',
 ADD COLUMN site_id text REFERENCES site(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD COLUMN location text, ADD COLUMN notes text;
UPDATE device d SET site_id=r."siteId" FROM rack r WHERE r.id=d."rackId";
CREATE INDEX device_site_idx ON device(site_id);

CREATE TABLE inventory.managed (
 id text PRIMARY KEY, name text NOT NULL, kind text NOT NULL CHECK(kind IN ('Standalone','Stack')),
 platform text, ip inet, zone text NOT NULL DEFAULT 'default' REFERENCES collection.zone,
 site_id text REFERENCES site(id), status text NOT NULL CHECK(status IN ('PLANNED','ACTIVE','MAINTENANCE','SUSPENDED','DECOMMISSIONED')),
 created timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
 UNIQUE(zone,ip), CHECK(status <> 'DECOMMISSIONED' OR ip IS NULL)
);
CREATE TABLE inventory.assignment (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 managed text NOT NULL REFERENCES inventory.managed, asset text NOT NULL REFERENCES device,
 member int NOT NULL CHECK(member BETWEEN 1 AND 32),
 started timestamptz NOT NULL DEFAULT now(), ended timestamptz,
 CHECK(ended IS NULL OR ended >= started)
);
CREATE UNIQUE INDEX active_asset ON inventory.assignment(asset) WHERE ended IS NULL;
CREATE UNIQUE INDEX active_member ON inventory.assignment(managed,member) WHERE ended IS NULL;
CREATE INDEX asset_history ON inventory.assignment(asset,started);
CREATE INDEX managed_history ON inventory.assignment(managed,started);
CREATE TABLE inventory.identity_period (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, managed text NOT NULL REFERENCES inventory.managed,
 name text NOT NULL, zone text NOT NULL, ip inet, started timestamptz NOT NULL DEFAULT now(), ended timestamptz
);
CREATE UNIQUE INDEX active_identity ON inventory.identity_period(managed) WHERE ended IS NULL;
CREATE INDEX previous_hostname ON inventory.identity_period(lower(name));
CREATE INDEX previous_address ON inventory.identity_period(zone,ip);
CREATE FUNCTION inventory.record_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
   IF OLD.status='DECOMMISSIONED' THEN RAISE EXCEPTION 'Device is decommissioned'; END IF;
   IF (OLD.name,OLD.ip,OLD.zone) IS NOT DISTINCT FROM (NEW.name,NEW.ip,NEW.zone)
     AND NEW.status<>'DECOMMISSIONED' THEN RETURN NEW; END IF;
   UPDATE inventory.identity_period SET ended=now() WHERE managed=NEW.id AND ended IS NULL;
 END IF;
 IF NEW.status<>'DECOMMISSIONED' THEN
   INSERT INTO inventory.identity_period(managed,name,zone,ip) VALUES(NEW.id,NEW.name,NEW.zone,NEW.ip);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER identity_history AFTER INSERT OR UPDATE ON inventory.managed
 FOR EACH ROW EXECUTE FUNCTION inventory.record_identity();

CREATE FUNCTION inventory.place_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."rackId" IS NOT NULL THEN
   SELECT "siteId" INTO STRICT NEW.site_id FROM rack WHERE id=NEW."rackId";
 ELSE
   NEW."rackPosition":=NULL;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER place_asset BEFORE INSERT OR UPDATE OF "rackId","rackPosition",site_id ON device
 FOR EACH ROW EXECUTE FUNCTION inventory.place_asset();
CREATE FUNCTION inventory.move_rack() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE device SET site_id=NEW."siteId","updatedAt"=now() WHERE "rackId"=NEW.id;
 RETURN NEW;
END $$;
CREATE TRIGGER move_rack AFTER UPDATE OF "siteId" ON rack FOR EACH ROW
 WHEN (OLD."siteId" IS DISTINCT FROM NEW."siteId") EXECUTE FUNCTION inventory.move_rack();

-- A bulk move may temporarily span two sites. Check the resulting group at commit.
CREATE FUNCTION inventory.check_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text;
BEGIN
 IF TG_TABLE_NAME='device' THEN
   SELECT managed INTO target FROM inventory.assignment WHERE asset=NEW.id AND ended IS NULL;
 ELSE target:=NEW.managed;
 END IF;
 IF target IS NOT NULL AND EXISTS (
   SELECT FROM inventory.assignment a JOIN device d ON d.id=a.asset JOIN inventory.managed m ON m.id=a.managed
   WHERE a.managed=target AND a.ended IS NULL GROUP BY m.kind,m.status
   HAVING count(DISTINCT d.site_id)>1 OR (m.kind='Standalone' AND max(a.member)>1) OR m.status='DECOMMISSIONED'
 ) THEN RAISE EXCEPTION 'Incompatible hardware assignment'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER placement_consistency AFTER UPDATE OF site_id,"rackId" ON device
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory.check_assignment();
CREATE CONSTRAINT TRIGGER membership_consistency AFTER INSERT OR UPDATE ON inventory.assignment
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION inventory.check_assignment();

CREATE TABLE inventory.event (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(),
 actor text NOT NULL, source text NOT NULL, entity text NOT NULL, target text NOT NULL,
 previous jsonb, current_value jsonb, reason text, ticket text
);
CREATE INDEX event_target ON inventory.event(entity,target,id DESC);
CREATE FUNCTION inventory.record_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior jsonb; nextrow jsonb; key text;
BEGIN
 IF TG_OP<>'INSERT' THEN prior:=to_jsonb(OLD)-'updatedAt'-'updated'; END IF;
 IF TG_OP<>'DELETE' THEN nextrow:=to_jsonb(NEW)-'updatedAt'-'updated'; END IF;
 IF prior IS NOT DISTINCT FROM nextrow THEN RETURN NULL; END IF;
 key:=COALESCE(nextrow,prior)->>TG_ARGV[0];
 INSERT INTO inventory.event(actor,source,entity,target,previous,current_value,reason,ticket)
 VALUES(COALESCE(NULLIF(current_setting('inventory.actor',true),''),'system'),
 COALESCE(NULLIF(current_setting('inventory.source',true),''),'compatibility'),
 TG_TABLE_NAME,key,prior,nextrow,NULLIF(current_setting('inventory.reason',true),''),NULLIF(current_setting('inventory.ticket',true),''));
 RETURN NULL;
END $$;
CREATE TRIGGER asset_events AFTER INSERT OR UPDATE OR DELETE ON device FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER site_events AFTER INSERT OR UPDATE OR DELETE ON site FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER catalog_events AFTER INSERT OR UPDATE OR DELETE ON inventory.catalog FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER managed_events AFTER INSERT OR UPDATE ON inventory.managed FOR EACH ROW EXECUTE FUNCTION inventory.record_event('id');
CREATE TRIGGER assignment_events AFTER INSERT OR UPDATE ON inventory.assignment FOR EACH ROW EXECUTE FUNCTION inventory.record_event('managed');
CREATE TRIGGER type_events AFTER INSERT ON inventory.site_type FOR EACH ROW EXECUTE FUNCTION inventory.record_event('name');

-- A compatibility delete must not cascade away other modules' history.
CREATE FUNCTION inventory.protect_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF EXISTS(SELECT FROM inventory_source WHERE "deviceId"=OLD.id)
 OR EXISTS(SELECT FROM inventory_config WHERE "deviceId"=OLD.id)
 OR EXISTS(SELECT FROM backups.device WHERE asset=OLD.id)
 OR EXISTS(SELECT FROM inventory.event WHERE entity='device' AND target=OLD.id AND previous IS NOT NULL)
 THEN RAISE EXCEPTION 'Retire this asset to preserve its history'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER protect_asset BEFORE DELETE ON device FOR EACH ROW EXECUTE FUNCTION inventory.protect_asset();
COMMIT;
