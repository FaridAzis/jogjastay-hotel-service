-- Additive journal for the Hotel -> Transport Contract 0.2 draft.
-- No guest PII or partner token is duplicated in this journal.
CREATE TABLE IF NOT EXISTS booking_interop_groups (
  id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  external_ref TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'transport' CHECK(provider='transport'),
  offer_id TEXT NOT NULL,
  hold_id TEXT UNIQUE,
  hold_expiry TEXT,
  hotel_booking_id TEXT UNIQUE REFERENCES bookings(id),
  state TEXT NOT NULL CHECK(state IN ('HOLD_PENDING','HOLD_CREATED','HOTEL_PENDING','RELEASE_PENDING','RELEASED','HOLD_FAILED','VEHICLE_CONFIRMATION_PENDING','RESERVED','PARTIAL')),
  voucher_json TEXT,
  provider_state TEXT,
  error_code TEXT,
  lease_owner TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_booking_interop_state ON booking_interop_groups(state,updated_at);
