CREATE TABLE IF NOT EXISTS hotel_origin_recovery (
 booking_id TEXT PRIMARY KEY REFERENCES hotel_origin_orders(booking_id),
 started_ms INTEGER NOT NULL, deadline_ms INTEGER NOT NULL, next_attempt_ms INTEGER NOT NULL,
 lease_id TEXT, lease_until_ms INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','manual_required'))
);
CREATE INDEX IF NOT EXISTS hotel_origin_recovery_due ON hotel_origin_recovery(state,next_attempt_ms);
CREATE TRIGGER IF NOT EXISTS hotel_origin_recovery_start_v1 AFTER UPDATE OF payment_state ON hotel_origin_orders
WHEN OLD.payment_state='unpaid' AND NEW.payment_state='paid' BEGIN
 INSERT INTO hotel_origin_recovery(booking_id,started_ms,deadline_ms,next_attempt_ms)
 VALUES(NEW.booking_id,NEW.updated_ms,NEW.updated_ms+1800000,NEW.updated_ms+120000) ON CONFLICT(booking_id) DO NOTHING;
END;
