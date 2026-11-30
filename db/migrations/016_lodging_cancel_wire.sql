-- Preserve unpaid on new cancellations without rewriting historical replay.
CREATE TABLE IF NOT EXISTS lodging_cancel_wire (
 hold_id TEXT PRIMARY KEY REFERENCES lodging_cancellations(hold_id),
 payment_state TEXT NOT NULL CHECK(payment_state='unpaid')
);
CREATE TRIGGER IF NOT EXISTS lodging_cancel_wire_v1 AFTER INSERT ON lodging_cancellations
WHEN NEW.payment_state='not_applicable' BEGIN
 INSERT INTO lodging_cancel_wire(hold_id,payment_state) VALUES(NEW.hold_id,'unpaid');
END;
