-- Incoming room reservations are independent of the outbound rental journal.
CREATE TABLE IF NOT EXISTS lodging_holds (
  id TEXT PRIMARY KEY,
  partner_id INTEGER NOT NULL REFERENCES api_clients(id),
  idempotency_key TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  external_ref TEXT NOT NULL,
  offer_id TEXT NOT NULL,
  hotel_id TEXT NOT NULL REFERENCES hotels(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  check_in_date TEXT NOT NULL,
  check_out_date TEXT NOT NULL CHECK (check_out_date > check_in_date),
  total_price INTEGER NOT NULL CHECK (total_price >= 0),
  state TEXT NOT NULL CHECK (state IN ('awaiting_payment','reserved','cancelled','expired')),
  expires_at INTEGER NOT NULL,
  booking_id TEXT NOT NULL UNIQUE,
  customer_name TEXT,
  customer_phone TEXT,
  UNIQUE(partner_id,idempotency_key),
  UNIQUE(partner_id,external_ref)
);
CREATE INDEX IF NOT EXISTS idx_lodging_inventory ON lodging_holds(room_id,state,check_in_date,check_out_date);
CREATE INDEX IF NOT EXISTS idx_lodging_expiry ON lodging_holds(state,expires_at);
CREATE VIEW IF NOT EXISTS room_inventory_commitments AS
SELECT room_id, check_in_date, check_out_date FROM bookings WHERE status IN ('confirmed','checked_in')
UNION ALL
SELECT room_id, check_in_date, check_out_date FROM lodging_holds
WHERE state='awaiting_payment' AND expires_at > CAST((julianday('now')-2440587.5)*86400000 AS INTEGER);
