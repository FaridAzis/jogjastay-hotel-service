
-- Separate catalogue invalidation stream; booking feed cursors are unchanged.
CREATE TABLE IF NOT EXISTS catalog_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL,
 resource_id TEXT NOT NULL, price_changed INTEGER NOT NULL,
 capacity_changed INTEGER NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS catalog_room_insert_v1 AFTER INSERT ON rooms  BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.created',NEW.id,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_room_update_v1 AFTER UPDATE ON rooms WHEN OLD.hotel_id IS NOT NEW.hotel_id OR OLD.room_type IS NOT NEW.room_type OR OLD.price_per_night IS NOT NEW.price_per_night OR OLD.capacity IS NOT NEW.capacity OR OLD.total_units IS NOT NEW.total_units OR OLD.description IS NOT NEW.description OR OLD.facilities IS NOT NEW.facilities OR OLD.image_url IS NOT NEW.image_url OR OLD.size_m2 IS NOT NEW.size_m2 OR OLD.bed_type IS NOT NEW.bed_type BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.changed',NEW.id,(OLD.price_per_night IS NOT NEW.price_per_night),(OLD.capacity IS NOT NEW.capacity OR OLD.total_units IS NOT NEW.total_units),strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_room_delete_v1 AFTER DELETE ON rooms  BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 VALUES('catalog.deleted',OLD.id,1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS catalog_hotel_update_v1 AFTER UPDATE ON hotels
WHEN OLD.name IS NOT NEW.name OR OLD.address IS NOT NEW.address OR OLD.city IS NOT NEW.city OR OLD.rating IS NOT NEW.rating OR OLD.description IS NOT NEW.description OR OLD.image_url IS NOT NEW.image_url OR OLD.area IS NOT NEW.area
BEGIN
 INSERT INTO catalog_event_outbox(event_type,resource_id,price_changed,capacity_changed,occurred_at)
 SELECT 'catalog.changed',id,0,0,strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM rooms WHERE hotel_id=NEW.id;
END;

CREATE TABLE IF NOT EXISTS catalog_event_inbox (
 scope TEXT NOT NULL, provider TEXT NOT NULL, sequence INTEGER NOT NULL,
 payload TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(scope,provider,sequence)
);
CREATE TRIGGER IF NOT EXISTS catalog_inbox_immutable_v1 BEFORE UPDATE OF payload ON catalog_event_inbox
WHEN OLD.payload IS NOT NEW.payload BEGIN
 SELECT RAISE(ABORT,'Conflicting catalogue replay');
END;
