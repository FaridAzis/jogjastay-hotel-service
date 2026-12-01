"""Exercise the complete ordered migration chain on synthetic pre-interop SQLite data."""
from pathlib import Path
import sqlite3
from contextlib import closing

root=Path(__file__).resolve().parents[1]/'db'
schema=(root/'schema.sql').read_text()
marker='CREATE TABLE IF NOT EXISTS booking_partner_interests ('
assert schema.count(marker)==1
migrations=sorted((root/'migrations').glob('*.sql'))
assert [int(p.name[:3]) for p in migrations]==list(range(1,22))

def objects(db):
    return set(db.execute("SELECT type,name FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%'"))

with closing(sqlite3.connect(':memory:')) as db, closing(sqlite3.connect(':memory:')) as fresh:
    db.execute('PRAGMA foreign_keys=ON')
    db.executescript(schema.split(marker)[0])
    db.executescript((root/'seed.sql').read_text())
    db.execute("""INSERT INTO bookings(id,hotel_id,room_id,guest_name,check_in_date,check_out_date,total_price,payment_status,paid_amount,paid_at)
      SELECT 'HB-MIGRATION-QA',hotel_id,id,'Synthetic legacy','2030-01-03','2030-01-04',price_per_night,'paid',price_per_night,'2026-01-01T00:00:00.000Z' FROM rooms LIMIT 1""")
    db.commit()
    before=db.execute("SELECT * FROM bookings WHERE id='HB-MIGRATION-QA'").fetchone()
    for repeat in range(2):
        for file in migrations:
            db.executescript(file.read_text())
        assert db.execute("SELECT * FROM bookings WHERE id='HB-MIGRATION-QA'").fetchone()==before
        assert db.execute('PRAGMA foreign_key_check').fetchall()==[]
        assert db.execute('PRAGMA integrity_check').fetchone()==('ok',)
    fresh.executescript(schema)
    assert objects(db)==objects(fresh),(objects(db)-objects(fresh),objects(fresh)-objects(db))
    assert ('trigger','hotel_origin_pay_v1') in objects(db)
    assert ('trigger','hotel_origin_primary_cancel_v2') in objects(db)
    assert ('trigger','hotel_origin_primary_cancel_v1') not in objects(db)
print('PASS all 21 Hotel migrations twice; legacy paid booking, integrity and fresh schema parity')
