-- Separate candidate stream: do not replace legacy cursor or advertise until cutover.
CREATE TABLE IF NOT EXISTS canonical_booking_event_outbox (
 sequence INTEGER PRIMARY KEY AUTOINCREMENT,
 event_type TEXT NOT NULL CHECK(event_type IN ('booking.created','booking.changed')),
 resource_id TEXT NOT NULL, visit_date TEXT NOT NULL, end_date TEXT,
 quantity INTEGER NOT NULL CHECK(quantity>0),
 status TEXT NOT NULL CHECK(status IN ('awaiting_payment','reserved','released','expired','cancelled')),
 previous_status TEXT CHECK(previous_status IN ('awaiting_payment','reserved','released','expired','cancelled')),
 previous_date TEXT,
 payment_state TEXT CHECK(payment_state IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable')),
 occurred_at TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS canonical_hold_insert_v1 AFTER INSERT ON lodging_holds
WHEN NEW.state='awaiting_payment' BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,'awaiting_payment',NULL,'unpaid',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_hold_change_v1 AFTER UPDATE OF state ON lodging_holds
WHEN OLD.state='awaiting_payment' AND NEW.state IN ('reserved','cancelled','expired') BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.state='cancelled' THEN 'released' ELSE NEW.state END,'awaiting_payment','unpaid',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_provider_cancel_v1 AFTER INSERT ON lodging_cancellations BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at)
 SELECT 'booking.changed',h.room_id,h.check_in_date,h.check_out_date,1,'cancelled','reserved',NEW.payment_state,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM lodging_holds h WHERE h.id=NEW.hold_id;
END;
CREATE TRIGGER IF NOT EXISTS canonical_direct_booking_insert_v1 AFTER INSERT ON bookings
WHEN NOT EXISTS(SELECT 1 FROM lodging_holds WHERE booking_id=NEW.id) BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at) VALUES('booking.created',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,NULL,CASE WHEN NEW.payment_status IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable') THEN NEW.payment_status ELSE NULL END,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
CREATE TRIGGER IF NOT EXISTS canonical_booking_change_v1 AFTER UPDATE ON bookings
WHEN (OLD.status IS NOT NEW.status OR OLD.check_in_date IS NOT NEW.check_in_date OR OLD.check_out_date IS NOT NEW.check_out_date OR OLD.room_id IS NOT NEW.room_id OR OLD.payment_status IS NOT NEW.payment_status)
 AND NOT EXISTS(SELECT 1 FROM lodging_holds h JOIN lodging_cancellations c ON c.hold_id=h.id WHERE h.booking_id=NEW.id)
BEGIN
 INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,end_date,quantity,status,previous_status,payment_state,occurred_at,previous_date)
 VALUES('booking.changed',NEW.room_id,NEW.check_in_date,NEW.check_out_date,1,CASE WHEN NEW.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,CASE WHEN OLD.status='cancelled' THEN 'cancelled' ELSE 'reserved' END,CASE WHEN NEW.payment_status IN ('unpaid','paid','failed','refunded','partially_refunded','not_applicable') THEN NEW.payment_status ELSE NULL END,strftime('%Y-%m-%dT%H:%M:%fZ','now'),OLD.check_in_date);
END;

