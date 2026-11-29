-- Origin basket journal; independent of incoming lodging holds and legacy add-ons.
CREATE TABLE IF NOT EXISTS hotel_origin_orders (
 booking_id TEXT PRIMARY KEY REFERENCES bookings(id), fingerprint TEXT NOT NULL,
 state TEXT NOT NULL, payment_state TEXT NOT NULL DEFAULT 'unpaid', reference TEXT NOT NULL UNIQUE,
 method TEXT NOT NULL, room_total INTEGER NOT NULL, total INTEGER NOT NULL,
 owner TEXT, updated_ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hotel_origin_items (
 booking_id TEXT NOT NULL REFERENCES hotel_origin_orders(booking_id), item_id TEXT NOT NULL,
 provider TEXT NOT NULL, offer_id TEXT NOT NULL, resource_id TEXT NOT NULL,
 start_date TEXT NOT NULL, end_date TEXT NOT NULL, quantity INTEGER NOT NULL,
 amount INTEGER NOT NULL, state TEXT NOT NULL, hold_id TEXT, expires_at TEXT,
 voucher TEXT, error_code TEXT, PRIMARY KEY(booking_id,item_id)
);
