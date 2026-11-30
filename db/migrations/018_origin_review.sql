-- Review retries may only supersede unpaid, fully compensated attempts.
CREATE TABLE IF NOT EXISTS hotel_origin_review_history (
 booking_id TEXT NOT NULL, prior_reference TEXT PRIMARY KEY, new_reference TEXT NOT NULL UNIQUE,
 order_snapshot TEXT NOT NULL, item_snapshot TEXT NOT NULL, price_snapshot TEXT NOT NULL, created_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS hotel_origin_review_history_booking ON hotel_origin_review_history(booking_id);
CREATE TABLE IF NOT EXISTS hotel_origin_review_prices (
 booking_id TEXT NOT NULL,item_id TEXT NOT NULL,observed_total INTEGER NOT NULL CHECK(observed_total>=0),
 PRIMARY KEY(booking_id,item_id)
);
