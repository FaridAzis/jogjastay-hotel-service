// Public, read-only provider contract checks. No tokens or personal data in output.
import assert from 'node:assert/strict';
const base=(process.env.BASE_URL||'https://jogjastay-hotel-service.jogjawisata.workers.dev').replace(/\/$/,'');
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
async function get(path,expected=200,headers={}){
 const r=await fetch(base+path,{headers:{Accept:'application/json',...headers},cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.equal(r.status,expected,path+' HTTP status');
 return r.json();
}
assert.equal((await get('/api/v1/health')).status,'ok');
assert.equal((await get('/api/v1/partner/me',401)).code,'TOKEN_REQUIRED');
assert.equal((await get('/api/v1/partner/me',401,{Authorization:'Bearer invalid-readonly-test-credential'})).code,'INVALID_TOKEN');
console.log('PASS public health and negative partner auth (GET only)');
const hotels=await get('/api/v1/hotels?city=Sleman');
assert.ok(hotels.length);
const dates=new URLSearchParams({checkIn:day(10),checkOut:day(12)});
const detail=await get('/api/v1/hotels/'+encodeURIComponent(hotels[0].hotelId));
const availability=await get('/api/v1/hotels/'+encodeURIComponent(detail.hotelId)+'/availability?'+dates);
assert.equal(availability.nights,2);
assert.ok(availability.rooms.length);
for(const room of availability.rooms){
 const source=detail.rooms.find(r=>r.roomId===room.roomId);
 assert.ok(source);assert.equal(room.roomPrice,source.pricePerNight);assert.equal(room.totalPrice,2*room.roomPrice);
 assert.equal(room.currency,'IDR');assert.equal(room.priceUnit,'night');assert.equal(room.regionId,detail.regionId);
 assert.ok(Number.isInteger(room.unitsAvailable)&&room.unitsAvailable>=0);
}
console.log('PASS hotel availability and price contract');
const rentals=await get('/api/v1/integrations/rentals?'+new URLSearchParams({checkIn:day(10),checkOut:day(12),type:'mobil',withDriver:'false'}));
assert.equal(rentals.simulation,true);assert.equal(rentals.priceType,'SIMULATED');assert.ok(Number.isFinite(Date.parse(rentals.retrievedAt)));
assert.ok(rentals.vehicles.length);
for(const v of rentals.vehicles){assert.equal(v.priceType,'SIMULATED');assert.equal(v.priceUnit,'day');assert.equal(v.currency,'IDR');assert.equal(v.startDate,day(10));assert.equal(v.endDate,day(12));}
console.log('PASS rental quote metadata and date mapping');
console.log('SKIP live partner identity and booking/cancel: execute from authorized JogjaTrip server / approved isolated demo.');
console.log('PASS read-only provider checks; no production transactions.');
