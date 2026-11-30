CREATE TABLE IF NOT EXISTS hotel_origin_primary_cancellations (
 booking_id TEXT PRIMARY KEY REFERENCES hotel_origin_orders(booking_id), reference TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('requested','done','manual_required')),
 refund_amount INTEGER CHECK(refund_amount IS NULL OR refund_amount>=0),payment_state TEXT,error_code TEXT
);
DROP TRIGGER IF EXISTS hotel_origin_primary_cancel_v1;
CREATE TRIGGER IF NOT EXISTS hotel_origin_primary_cancel_v2 BEFORE UPDATE OF state ON hotel_origin_primary_cancellations
WHEN OLD.state<>'done' AND NEW.state='done' BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bookings b JOIN hotel_origin_orders o ON o.booking_id=b.id
 WHERE b.id=NEW.booking_id AND b.source='website' AND b.status='confirmed' AND b.payment_status='paid'
 AND b.paid_amount=o.room_total AND b.total_price=o.room_total AND o.payment_state='paid' AND o.state IN ('CONFIRMED','PARTIAL') AND o.owner IS NULL
 AND b.check_out_date>date('now','+7 hours') AND NEW.refund_amount=CAST(ROUND(b.paid_amount * CASE WHEN julianday(b.check_in_date)-julianday(date('now','+7 hours'))>=3 THEN 1.0 WHEN b.check_in_date>date('now','+7 hours') THEN 0.5 ELSE 0 END) AS INTEGER))
 OR EXISTS(SELECT 1 FROM hotel_origin_items i LEFT JOIN hotel_origin_cancellations c ON c.booking_id=i.booking_id AND c.item_id=i.item_id
 WHERE i.booking_id=NEW.booking_id AND NOT ((i.state='CONFIRMED' AND c.state IS 'done') OR (i.state='CONFIRM_FAILED' AND EXISTS(SELECT 1 FROM hotel_origin_refunds f WHERE f.booking_id=i.booking_id AND f.item_id=i.item_id AND f.amount=i.amount))))
 THEN RAISE(ABORT,'Primary cancellation prerequisites changed') END;
 UPDATE bookings SET status='cancelled',cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancel_reason='customer_request',refund_amount=NEW.refund_amount,payment_status=NEW.payment_state WHERE id=NEW.booking_id;
END;
