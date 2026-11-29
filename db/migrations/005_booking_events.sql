
-- Transactional booking notifications; no guest data or access credential is copied.
CREATE TABLE IF NOT EXISTS booking_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 event_type TEXT NOT NULL, resource_id TEXT NOT NULL, visit_date TEXT NOT NULL,
 end_date TEXT NOT NULL, quantity INTEGER NOT NULL, status TEXT NOT NULL,
 previous_date TEXT, previous_status TEXT, payment_state TEXT NOT NULL, occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS booking_event_insert_v1 AFTER INSERT ON bookings BEGIN
 INSERT INTO booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,payment_state,occurred_at)
 VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,NEW.status,NEW.payment_status,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS booking_event_update_v1 AFTER UPDATE ON bookings
WHEN OLD.status IS NOT NEW.status OR OLD.check_in_date IS NOT NEW.check_in_date OR OLD.check_out_date IS NOT NEW.check_out_date
 OR OLD.room_id IS NOT NEW.room_id OR OLD.payment_status IS NOT NEW.payment_status
BEGIN
 INSERT INTO booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_date,previous_status,payment_state,occurred_at)
 VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,NEW.status,OLD.check_in_date,OLD.status,NEW.payment_status,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TABLE IF NOT EXISTS booking_event_inbox (
 scope TEXT NOT NULL, provider TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL,
 received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(scope,provider,sequence)
);
