-- Additive migration; safe to apply repeatedly. Existing bookings are preserved.
CREATE TABLE IF NOT EXISTS booking_partner_interests (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE,
  choices_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
