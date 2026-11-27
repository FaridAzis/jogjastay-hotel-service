-- Additive consumer journal, one independent ticket selection per hotel booking.
CREATE TABLE IF NOT EXISTS booking_wisata_checkout (
 booking_id TEXT PRIMARY KEY REFERENCES bookings(id),
 request_hash TEXT NOT NULL,
 selection_json TEXT NOT NULL,
 offer_id TEXT NOT NULL,
 external_ref TEXT NOT NULL UNIQUE,
 hold_id TEXT UNIQUE,
 state TEXT NOT NULL CHECK(state IN ('HOLD_PENDING','HELD','CONFIRM_PENDING','RELEASE_PENDING','PAID','FAILED')),
 provider_state TEXT,
 voucher_json TEXT,
 lease_owner TEXT,
 lease_until INTEGER NOT NULL DEFAULT 0
);
