// The outer query supplies the rooms alias r. Bind check-in and exclusive check-out.
// Peak nightly occupancy permits a stay spanning two adjacent reservations.
export const peakUsage = `(WITH RECURSIVE nights(day) AS (
  SELECT ? UNION ALL SELECT date(day,'+1 day') FROM nights WHERE date(day,'+1 day') < ?
) SELECT MAX((SELECT COUNT(*) FROM room_inventory_commitments c
  WHERE c.room_id=r.id AND c.check_in_date<=nights.day AND c.check_out_date>nights.day))
  FROM nights)`;
