BEGIN;
-- Live collection references are evidence. Only inventory_source can write technical fields.
CREATE TABLE inventory.relationship (
 kind text NOT NULL CHECK(kind IN ('ACI','LEGACY','BACKUP')), ref text NOT NULL,
 managed text NOT NULL REFERENCES inventory.managed, basis text NOT NULL,
 linked timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(kind,ref)
);
CREATE INDEX relationship_owner ON inventory.relationship(managed);
CREATE TRIGGER relationship_events AFTER INSERT OR UPDATE OR DELETE ON inventory.relationship
 FOR EACH ROW EXECUTE FUNCTION inventory.record_event('managed');

CREATE TABLE inventory.redirect (
 entity text NOT NULL CHECK(entity IN ('device','managed')), old_id text NOT NULL, survivor text NOT NULL,
 PRIMARY KEY(entity,old_id), CHECK(old_id<>survivor)
);
CREATE INDEX redirect_survivor ON inventory.redirect(entity,survivor);
CREATE TRIGGER redirect_events AFTER INSERT OR UPDATE ON inventory.redirect
 FOR EACH ROW EXECUTE FUNCTION inventory.record_event('survivor');

CREATE TABLE inventory.replacement (
 id text PRIMARY KEY, managed text NOT NULL REFERENCES inventory.managed,
 outgoing text NOT NULL REFERENCES device, incoming text NOT NULL REFERENCES device,
 member int NOT NULL, expected text NOT NULL, disposition "DeviceStatus" NOT NULL,
 starts timestamptz NOT NULL, expires timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'Approved' CHECK(state IN ('Approved','Completed','Cancelled')),
 completed timestamptz, CHECK(outgoing<>incoming AND starts<expires)
);
CREATE UNIQUE INDEX reserved_asset ON inventory.replacement(incoming) WHERE state='Approved';
CREATE UNIQUE INDEX planned_swap ON inventory.replacement(outgoing) WHERE state='Approved';
CREATE INDEX completed_swaps ON inventory.replacement(managed,completed);
CREATE TRIGGER replacement_events AFTER INSERT OR UPDATE ON inventory.replacement
 FOR EACH ROW EXECUTE FUNCTION inventory.record_event('managed');

-- Keep the source interval even after a collector is unlinked or a device is merged.
CREATE TABLE inventory.legacy_period (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ref text NOT NULL,
 managed text NOT NULL REFERENCES inventory.managed, started timestamptz NOT NULL,
 ended timestamptz
);
CREATE UNIQUE INDEX active_legacy ON inventory.legacy_period(ref) WHERE ended IS NULL;
CREATE INDEX legacy_history ON inventory.legacy_period(managed,started);
CREATE FUNCTION inventory.track_legacy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' AND OLD.kind='LEGACY' THEN
   UPDATE inventory.legacy_period SET ended=now() WHERE ref=OLD.ref AND ended IS NULL;
 END IF;
 IF TG_OP<>'DELETE' AND NEW.kind='LEGACY' THEN
   INSERT INTO inventory.legacy_period(ref,managed,started) VALUES(NEW.ref,NEW.managed,now());
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER legacy_history AFTER INSERT OR DELETE OR UPDATE OF managed ON inventory.relationship
 FOR EACH ROW EXECUTE FUNCTION inventory.track_legacy();

CREATE FUNCTION inventory.guard_asset_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target text;
BEGIN
 IF TG_TABLE_NAME='assignment' THEN target:=NEW.asset;
 ELSIF TG_TABLE_NAME='inventory_source' THEN target:=NEW."deviceId";
 ELSE target:=NEW.id;
 END IF;
 IF EXISTS(SELECT FROM inventory.redirect WHERE entity='device' AND old_id=target) THEN
  RAISE EXCEPTION 'Use the surviving asset';
 END IF;
 IF TG_TABLE_NAME<>'device' AND EXISTS(SELECT FROM inventory.replacement WHERE state='Approved' AND incoming=target) THEN
  RAISE EXCEPTION 'Spare reserved for replacement';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_redirect BEFORE UPDATE ON device FOR EACH ROW EXECUTE FUNCTION inventory.guard_asset_reference();
CREATE TRIGGER guard_assignment BEFORE INSERT ON inventory.assignment FOR EACH ROW EXECUTE FUNCTION inventory.guard_asset_reference();
CREATE TRIGGER guard_source BEFORE INSERT OR UPDATE OF "deviceId" ON inventory_source FOR EACH ROW EXECUTE FUNCTION inventory.guard_asset_reference();

-- A target can be reused across multiple identities. Persist ownership per capture.
CREATE TABLE inventory.capture_owner (
 capture text PRIMARY KEY REFERENCES backups.capture ON DELETE CASCADE,
 managed text NOT NULL REFERENCES inventory.managed, asset text REFERENCES device, basis text NOT NULL
);
CREATE INDEX capture_history ON inventory.capture_owner(managed);
CREATE FUNCTION inventory.capture_live() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.archive_path IS NULL THEN
 INSERT INTO inventory.capture_owner(capture,managed,asset,basis)
 SELECT NEW.id,r.managed,
 CASE WHEN d."serialNumber" IS NOT NULL AND lower(trim(d."serialNumber"))=lower(trim(NEW.serial))
 THEN d.id END,'Live target'
 FROM inventory.relationship r JOIN backups.device b ON b.id=r.ref AND NOT b.archive
 JOIN inventory.managed m ON m.id=r.managed AND m.status<>'DECOMMISSIONED'
 LEFT JOIN inventory.assignment a ON m.kind='Standalone' AND a.managed=m.id AND a.started<=NEW.collected
 AND (a.ended IS NULL OR a.ended>NEW.collected)
 LEFT JOIN device d ON d.id=a.asset
 WHERE r.kind='BACKUP' AND r.ref=NEW.device AND NEW.collected>=r.linked;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER capture_live AFTER INSERT ON backups.capture FOR EACH ROW EXECUTE FUNCTION inventory.capture_live();

-- Whole local days must fit in a single identity period. A current address alone is insufficient.
CREATE VIEW inventory.unowned AS
 SELECT c.id,c.device,c.name,b.site,host(b.ip) ip,c.collected,c.archive_date,c.serial,
 CASE WHEN b.review OR p.matches<>1 OR (c.serial IS NOT NULL AND NOT EXISTS(
 SELECT FROM inventory.assignment a JOIN device d ON d.id=a.asset
 WHERE a.managed=p.candidate AND a.started<=c.collected AND (a.ended IS NULL OR a.ended>c.collected)
 AND lower(trim(d."serialNumber"))=lower(trim(c.serial)))) THEN NULL ELSE p.candidate END candidate,
 coalesce(b.review,false) OR p.matches>1 AS ambiguous
 FROM backups.capture c JOIN backups.device b ON b.id=c.device
 LEFT JOIN LATERAL (
 SELECT CASE WHEN count(*)=1 THEN min(coalesce(r.survivor,h.managed)) END candidate,count(*) matches
 FROM inventory.identity_period h
 LEFT JOIN inventory.redirect r ON r.entity='managed' AND r.old_id=h.managed
 WHERE h.zone='default' AND h.ip=b.ip AND lower(trim(h.name))=lower(trim(c.name))
 AND h.started<=coalesce(c.archive_date::timestamp AT TIME ZONE 'Asia/Jakarta',c.collected)
 AND (h.ended IS NULL OR CASE WHEN c.archive_date IS NULL THEN h.ended>c.collected
 ELSE h.ended>=(c.archive_date+1)::timestamp AT TIME ZONE 'Asia/Jakarta' END)
 ) p ON true
 WHERE c.removed IS NULL AND NOT EXISTS(SELECT FROM inventory.capture_owner o WHERE o.capture=c.id);

CREATE VIEW inventory.evidence AS
 SELECT 'ACI'::text kind,n.id ref,n.name,n."oobMgmtAddr" ip,n.serial,n.present available,
 s."deviceId" asset,s."deviceStackId" stack,s."conflictReason" conflict
 FROM node_snapshot n LEFT JOIN inventory_source s ON s."nodeSnapshotId"=n.id
 UNION ALL SELECT 'LEGACY',l.id,l.hostname,l."managementIp",l."serialNumber",l.active,
 s."deviceId",s."deviceStackId",coalesce(l."inventoryMetadataConflict",s."conflictReason")
 FROM legacy_device l LEFT JOIN inventory_source s ON s."legacyDeviceId"=l.id
 UNION ALL SELECT 'BACKUP',b.id,b.name,host(b.ip),c.serial,true,b.asset,b.stack,
 CASE WHEN c.sync='conflict' THEN 'Backup identity conflict' END
 FROM backups.device b LEFT JOIN LATERAL (
 SELECT serial,sync FROM backups.capture WHERE device=b.id AND removed IS NULL ORDER BY collected DESC,id DESC LIMIT 1
 ) c ON true WHERE NOT b.archive;
COMMIT;
