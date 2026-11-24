// Read-only validation of the deployed lodging catalog against the pinned CRS.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const crs=JSON.parse(readFileSync(new URL('../ontology/crs-vocabulary.json',import.meta.url),'utf8'));
const base=(process.env.BASE_URL||'https://jogjastay-hotel-service.jogjawisata.workers.dev').replace(/\/$/,'');
async function get(path){
 const r=await fetch(base+path,{headers:{Accept:'application/json'},cache:'no-store',signal:AbortSignal.timeout(20000)});
 assert.ok(r.ok,path+' HTTP '+r.status);return r.json();
}
const liveCrs=await get('/api/v1/semantic');assert.deepEqual(liveCrs,crs);
let count=0,roomCount=0;
const hotels=new Map();
function lodging(x,region,id,price){
 assert.equal(x.provider,'hotel');assert.equal(x.entityType,'lodging');
 assert.equal(typeof x.resourceId,'string');assert.equal(x.resourceId,id);assert.ok(id);
 assert.equal(x.regionId,region);assert.ok(typeof x.name==='string'&&x.name);
 assert.equal(x.currency,'IDR');assert.equal(x.priceUnit,'night');assert.equal(x.price,price);
}
for(const region of crs.regions){
 const city=region.providerRepresentation.hotel;
 const rows=await get('/api/v1/hotels?city='+encodeURIComponent(city));
 assert.ok(Array.isArray(rows)&&rows.length);
 for(const h of rows){lodging(h,region.conceptId,h.hotelId,null);assert.equal(h.city,city);assert.ok(!hotels.has(h.hotelId));hotels.set(h.hotelId,h);}
 count+=rows.length;
 const rooms=await get('/api/v1/rooms?city='+encodeURIComponent(city));
 assert.ok(Array.isArray(rooms)&&rooms.length);
 for(const r of rooms){assert.ok(hotels.has(r.hotelId));lodging(r,region.conceptId,r.roomId,r.pricePerNight);}
 roomCount+=rooms.length;
 console.log('PASS '+city+': '+rows.length+' hotel, '+rooms.length+' tipe kamar');
}
console.log('PASS S5: '+count+' hotel dan '+roomCount+' tipe kamar memenuhi CRS v'+crs.version+'. GET saja; tidak ada transaksi.');
