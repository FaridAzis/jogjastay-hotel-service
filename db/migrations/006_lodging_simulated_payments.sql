-- Additive receipt for incoming partner simulated payment.
CREATE TABLE IF NOT EXISTS lodging_simulated_payments (
 hold_id TEXT PRIMARY KEY REFERENCES lodging_holds(id),
 reference TEXT NOT NULL,
 amount INTEGER NOT NULL CHECK(amount>=0),
 confirm_key TEXT NOT NULL,
 created_at TEXT NOT NULL
);
