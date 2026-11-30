-- One paid transition owns both the local room receipt and gross basket receipt.
CREATE TRIGGER IF NOT EXISTS hotel_origin_pay_v1 BEFORE UPDATE OF payment_state ON hotel_origin_orders
WHEN OLD.payment_state='unpaid' AND NEW.payment_state='paid' BEGIN
 SELECT CASE WHEN NEW.state<>'PAID_CONFIRMING' OR OLD.state<>'PREPARING' OR NEW.owner IS NULL OR NEW.owner IS NOT OLD.owner
 OR NOT EXISTS(SELECT 1 FROM bookings b WHERE b.id=NEW.booking_id AND b.source='website' AND b.status='confirmed' AND b.payment_status='unpaid' AND b.total_price=NEW.room_total)
 OR NEW.total<>NEW.room_total+COALESCE((SELECT SUM(amount) FROM hotel_origin_items WHERE booking_id=NEW.booking_id),0)
 OR (NOT EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=NEW.booking_id) AND NOT EXISTS(SELECT 1 FROM hotel_origin_review_history WHERE booking_id=NEW.booking_id AND new_reference=NEW.reference))
 OR EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=NEW.booking_id AND (state<>'HELD' OR hold_id IS NULL OR expires_at IS NULL OR julianday(expires_at) IS NULL OR julianday(expires_at)<=julianday('now','+30 seconds')))
 THEN RAISE(ABORT,'Origin payment prerequisites changed') END;
 UPDATE bookings SET payment_status='paid',payment_method=NEW.method,paid_amount=total_price,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.booking_id;
END;
