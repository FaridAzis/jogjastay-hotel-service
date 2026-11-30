CREATE TABLE IF NOT EXISTS hotel_origin_cancellations (
 booking_id TEXT NOT NULL, item_id TEXT NOT NULL,
 cancel_key TEXT NOT NULL UNIQUE, reference TEXT NOT NULL UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('requested','pending_confirmation','done','rejected','manual_required')),
 armed INTEGER NOT NULL DEFAULT 0, owner TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 refund_amount INTEGER CHECK(refund_amount IS NULL OR refund_amount>=0), payment_state TEXT, error_code TEXT,
 PRIMARY KEY(booking_id,item_id), FOREIGN KEY(booking_id,item_id) REFERENCES hotel_origin_items(booking_id,item_id)
);
