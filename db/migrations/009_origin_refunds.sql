
-- Local simulated refunds of verified unallocated, unfulfilled origin lines only.
CREATE TABLE IF NOT EXISTS hotel_origin_refunds (
 booking_id TEXT NOT NULL REFERENCES hotel_origin_orders(booking_id),
 item_id TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>=0),
 reference TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(booking_id,item_id),
 FOREIGN KEY(booking_id,item_id) REFERENCES hotel_origin_items(booking_id,item_id)
);
CREATE TRIGGER IF NOT EXISTS hotel_origin_refund_guard_v1 BEFORE INSERT ON hotel_origin_refunds
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM hotel_origin_orders o JOIN hotel_origin_items i ON i.booking_id=o.booking_id
 WHERE o.booking_id=NEW.booking_id AND i.item_id=NEW.item_id AND o.payment_state='paid' AND o.owner IS NOT NULL
 AND o.state='REFUND_VERIFYING' AND i.state='CONFIRM_FAILED' AND i.hold_id IS NOT NULL AND i.amount=NEW.amount)
 THEN RAISE(ABORT,'Refund prerequisites changed') END;
END;
