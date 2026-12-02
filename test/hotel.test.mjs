import test,{before} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/worker.mjs';
import {normRegion,validRange,destination} from '../src/logic.mjs';

let db,env;
function d1(sqlite){
 return {
   prepare(sql){return {bind(...args){
     const stmt=sqlite.prepare(sql);
     return {first:async()=>stmt.get(...args)||null,all:async()=>({results:stmt.all(...args)}),run:async()=>{
       const info=stmt.run(...args);return {meta:{changes:Number(info.changes),last_row_id:Number(info.lastInsertRowid)}};
     }};
   }};
   },
   async batch(stmts){sqlite.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}
 };
}
function req(path,method='GET',body,headers={}){return new Request('https://jogjastay.workers.dev'+path,{method,headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});}
const context={waitUntil(p){p.catch(()=>{});}};
async function call(path,method='GET',body,headers={}){const res=await worker.fetch(req(path,method,body,headers),env,context);let data;try{data=await res.json();}catch{data=null;}return {status:res.status,data,headers:res.headers};}
const addDays=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
before(()=>{
 db=new DatabaseSync(':memory:');db.exec(fs.readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));db.exec(fs.readFileSync(new URL('../db/seed.sql',import.meta.url),'utf8'));
 env={DB:d1(db),ADMIN_PASSWORD:'A_VeryStrongTestPasswordWithLength_123!',PARTNER_TOKEN:'hs_very_long_partner_test_token_1234567890',ASSETS:{fetch:async()=>new Response('<html>asset</html>',{headers:{'Content-Type':'text/html'}})}};
});
test('region normalization and validation',()=>{assert.equal(normRegion('Kabupaten Kulon Progo'),'Kulon Progo');assert.equal(normRegion('Gunung Kidul'),'Gunungkidul');assert.equal(normRegion('Banjarmasin'),null);assert.throws(()=>validRange('2026-02-30','2026-03-03'),{code:'INVALID_DATE'});assert.equal(destination({id:123,name:'Candi',city:'Sleman'},'Sleman').name,'Candi');});
test('50 hotel dan minimal 10 per wilayah',async()=>{const r=await call('/api/v1/regions');assert.equal(r.status,200);assert.equal(r.data.length,5);for(const x of r.data)assert.ok(x.hotelCount>=10);const h=await call('/api/v1/hotels');assert.equal(h.data.length,50);assert.ok((await call('/api/v1/hotels?city=Kulon%20Progo')).data.length>=10);});
test('rooms and availability',async()=>{let h=await call('/api/v1/hotels/H01');assert.ok(h.data.rooms.length);let r=await call('/api/v1/rooms?city=Sleman');assert.ok(r.data.length);r=await call(`/api/v1/hotels/H01/availability?checkIn=${addDays(10)}&checkOut=${addDays(12)}`);assert.equal(r.status,200);assert.equal(r.data.nights,2);});
test('CRS lodging catalog matches JogjaTrip S5 in all five regions',async()=>{
 const crs=JSON.parse(fs.readFileSync(new URL('../ontology/crs-vocabulary.json',import.meta.url),'utf8'));
 const hotels=await call('/api/v1/hotels');
 assert.equal(hotels.status,200);assert.equal(hotels.data.length,50);
 const seen=new Set();
 for(const region of crs.regions){
   const city=region.providerRepresentation.hotel;
   const result=await call('/api/v1/hotels?city='+encodeURIComponent(city));
   assert.equal(result.status,200);assert.ok(result.data.length>=10);
   for(const h of result.data){
     assert.equal(h.provider,'hotel');assert.equal(h.entityType,'lodging');
     assert.equal(typeof h.resourceId,'string');assert.equal(h.resourceId,h.hotelId);
     assert.equal(h.regionId,region.conceptId);assert.equal(h.city,city);
     assert.ok(typeof h.name==='string'&&h.name);
     assert.equal(h.currency,'IDR');assert.equal(h.priceUnit,'night');
     assert.equal(h.price,null);seen.add(h.hotelId);
     assert.deepEqual(h,hotels.data.find(x=>x.hotelId===h.hotelId));
   }
 }
 assert.equal(seen.size,hotels.data.length);
});
test('CRS room metadata follows parent hotel in list, detail and dated availability',async()=>{
 const hotels=(await call('/api/v1/hotels')).data;
 const byId=new Map(hotels.map(h=>[h.hotelId,h]));
 const roomCheck=(r,hotel,price)=>{
   assert.equal(r.provider,'hotel');assert.equal(r.entityType,'lodging');
   assert.equal(r.resourceId,r.roomId);assert.equal(r.regionId,hotel.regionId);
   assert.equal(r.currency,'IDR');assert.equal(r.priceUnit,'night');
   assert.equal(r.name,r.roomType);assert.equal(r.price,price);
 };
 const rooms=await call('/api/v1/rooms');
 assert.equal(rooms.status,200);assert.ok(rooms.data.length>=101);
 for(const r of rooms.data)roomCheck(r,byId.get(r.hotelId),r.pricePerNight);
 for(const city of new Set(hotels.map(h=>h.city))){
   const hotel=hotels.find(h=>h.city===city);
   const detail=await call('/api/v1/hotels/'+hotel.hotelId);
   assert.equal(detail.status,200);assert.equal(detail.data.regionId,hotel.regionId);
   for(const r of detail.data.rooms)roomCheck(r,hotel,r.pricePerNight);
   const dates='checkIn='+addDays(10)+'&checkOut='+addDays(12);
   const dated=await call('/api/v1/rooms?city='+encodeURIComponent(city)+'&'+dates);
   assert.equal(dated.status,200);assert.ok(dated.data.length);
   for(const r of dated.data){roomCheck(r,byId.get(r.hotelId),r.pricePerNight);assert.equal(r.totalPrice,2*r.pricePerNight);}
   const availability=await call('/api/v1/hotels/'+hotel.hotelId+'/availability?'+dates);
   assert.equal(availability.status,200);
   for(const r of availability.data.rooms){roomCheck(r,hotel,r.roomPrice);assert.equal(r.totalPrice,2*r.roomPrice);}
 }
});
let bookingId,accessToken;
test('guest booking with private token',async()=>{const room=(await call('/api/v1/hotels/H01')).data.rooms[0];const result=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Tamu Demo',guests:1,checkIn:addDays(10),checkOut:addDays(12)});assert.equal(result.status,201,JSON.stringify(result.data));assert.ok(result.data.bookingId);assert.ok(result.data.accessToken);bookingId=result.data.bookingId;accessToken=result.data.accessToken;});
test('unauthorized guest cannot read/pay/cancel',async()=>{const unauthorized=await call('/api/v1/hotel-bookings/'+bookingId);assert.equal(unauthorized.status,403);const cancel=await call('/api/v1/hotel-bookings/'+bookingId,'DELETE',{reason:'demo'});assert.equal(cancel.status,403);});
test('guest booking detail and simulation payment/refund',async()=>{const h={'X-Booking-Token':accessToken};let r=await call('/api/v1/hotel-bookings/'+bookingId,'GET',undefined,h);assert.equal(r.status,200);assert.equal(r.data.guestName,'Tamu Demo');r=await call('/api/v1/hotel-bookings/'+bookingId+'/pay','POST',{method:'qris'},h);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.payment.status,'paid');r=await call('/api/v1/hotel-bookings/'+bookingId,'DELETE',{reason:'demo'},h);assert.equal(r.status,200);assert.equal(r.data.status,'cancelled');assert.equal(r.data.refund.percent,100);});
let cookie;
test('staff bootstrap/login/session',async()=>{const r=await call('/api/v1/auth/login','POST',{username:'admin',password:env.ADMIN_PASSWORD});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.user.role,'admin');cookie=r.headers.get('set-cookie').split(';')[0];const me=await call('/api/v1/auth/me','GET',undefined,{Cookie:cookie});assert.equal(me.status,200);const dashboard=await call('/dashboard','GET',undefined,{Cookie:cookie});assert.equal(dashboard.status,200);});
test('PBKDF2 baru kompatibel Workers dan hash lama tidak menyebabkan HTTP 500',async()=>{
 const prior=db.prepare("SELECT password_hash FROM users WHERE username='admin'").get().password_hash;
 assert.match(prior,/^pbkdf2\$100000\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
 try{
  db.prepare("UPDATE users SET password_hash=? WHERE username='admin'").run(prior.replace('$100000$','$125000$'));
  const failed=await call('/api/v1/auth/login','POST',{username:'admin',password:env.ADMIN_PASSWORD});
  assert.equal(failed.status,401,JSON.stringify(failed.data));
  assert.equal(failed.data.code,'INVALID_CREDENTIALS');
 }finally{
  db.prepare("UPDATE users SET password_hash=? WHERE username='admin'").run(prior);
  db.prepare('DELETE FROM login_attempts').run();
 }
 const ok=await call('/api/v1/auth/login','POST',{username:'admin',password:env.ADMIN_PASSWORD});
 assert.equal(ok.status,200,JSON.stringify(ok.data));
});
test('login, dashboard, dan docs memakai URL asset kanonis tanpa redirect loop',async()=>{
 const original=env.ASSETS;const paths=[];
 env.ASSETS={fetch:async request=>{paths.push(new URL(request.url).pathname);return new Response('<html>halaman</html>',{status:200,headers:{'Content-Type':'text/html'}});}};
 try{
  let r=await worker.fetch(req('/login'),env,context);assert.equal(r.status,200);assert.equal(paths.at(-1),'/login');
  r=await worker.fetch(req('/dashboard','GET',undefined,{Cookie:cookie}),env,context);assert.equal(r.status,200);assert.equal(paths.at(-1),'/dashboard');
  r=await worker.fetch(req('/api/docs'),env,context);assert.equal(r.status,200);assert.equal(paths.at(-1),'/docs');
 }finally{env.ASSETS=original;}
});
test('dashboard stats, catalog, audit, partner',async()=>{const h={Cookie:cookie};let r=await call('/api/v1/admin/stats','GET',undefined,h);assert.equal(r.status,200,JSON.stringify(r.data));assert.ok(Array.isArray(r.data.bySource));r=await call('/api/v1/admin/bookings','GET',undefined,h);assert.equal(r.status,200);r=await call('/api/v1/admin/api-clients','GET',undefined,h);assert.equal(r.status,200);assert.equal(r.data.length,1);});
test('partner auth, room booking, ownership',async()=>{const h={Authorization:'Bearer '+env.PARTNER_TOKEN};let r=await call('/api/v1/partner/me','GET',undefined,h);assert.equal(r.status,200);const room=(await call('/api/v1/hotels/H01')).data.rooms[0];r=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Partner Demo',guests:1,checkIn:addDays(20),checkOut:addDays(22)},h);assert.equal(r.status,201);assert.equal(r.data.accessToken,undefined);const id=r.data.bookingId;const own=await call('/api/v1/hotel-bookings/'+id,'GET',undefined,h);assert.equal(own.status,200);const other=await call('/api/v1/hotel-bookings/'+id);assert.equal(other.status,403);});
test('partner contract: auth, replay, conflicting payload, ownership, bodyless DELETE and availability',async()=>{
 const path='/api/v1/partner/me', h={Authorization:'Bearer '+env.PARTNER_TOKEN};
 const missing=await call(path);assert.equal(missing.status,401);assert.equal(missing.data.code,'TOKEN_REQUIRED');
 const wrong=await call(path,'GET',undefined,{Authorization:'Bearer invalid-test-credential'});
 assert.equal(wrong.status,401);assert.equal(wrong.data.code,'INVALID_TOKEN');
 const me=await call(path,'GET',undefined,h);assert.equal(me.status,200);assert.equal(me.data.client.name,'Itinerary Yogyakarta');
 const alternate='test-other-client-'+crypto.randomUUID();
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(alternate))),b=>b.toString(16).padStart(2,'0')).join('');
 db.prepare('INSERT INTO api_clients(name,token_hash,token_prefix) VALUES(?,?,?)').run('Other test partner',digest,alternate.slice(0,8));
 const other={Authorization:'Bearer '+alternate};
 const room=(await call('/api/v1/hotels/H03')).data.rooms[0];
 const body={hotelId:'H03',roomId:room.roomId,guestName:'Unique Test Guest',guestEmail:'fixture@example.invalid',guestPhone:'080000000000',guests:1,checkIn:addDays(130),checkOut:addDays(132)};
 const auth={...h,'Idempotency-Key':'partner-contract-test-unique'};
 const availability='/api/v1/hotels/H03/availability?checkIn='+body.checkIn+'&checkOut='+body.checkOut;
 const stock=async()=>{const r=await call(availability);assert.equal(r.status,200);return r.data.rooms.find(x=>x.roomId===room.roomId);};
 const before=await stock();assert.ok(before.unitsAvailable>0);
 const created=await call('/api/v1/hotel-bookings','POST',body,auth);assert.equal(created.status,201);assert.equal(created.data.status,'confirmed');assert.equal(created.data.source,'Itinerary Yogyakarta');assert.equal(created.data.paymentState,'unpaid');assert.equal(created.data.accessToken,undefined);
 assert.equal(created.data.totalPrice,before.totalPrice);
 const id=created.data.bookingId,url='/api/v1/hotel-bookings/'+id;
 assert.equal((await stock()).unitsAvailable,before.unitsAvailable-1);
 const replay=await call('/api/v1/hotel-bookings','POST',body,auth);assert.equal(replay.status,200);assert.equal(replay.data.bookingId,id);
 const conflict=await call('/api/v1/hotel-bookings','POST',{...body,guestName:'Different Test Guest'},auth);assert.equal(conflict.status,409);assert.equal(conflict.data.code,'IDEMPOTENCY_CONFLICT');
 assert.equal((await stock()).unitsAvailable,before.unitsAvailable-1);
 assert.equal((await call(url,'GET',undefined,h)).data.source,'Itinerary Yogyakarta');
 for(const method of ['GET','DELETE']){
   assert.equal((await call(url,method,undefined,other)).status,404);
   assert.equal((await call(url,method)).status,403);
   assert.equal((await call('/api/v1/hotel-bookings/'+bookingId,method,undefined,h)).status,404);
 }
 const malformed=await worker.fetch(new Request('https://jogjastay.workers.dev'+url,{method:'DELETE',headers:{...h,'Content-Type':'application/json'},body:'{'}),env,context);assert.equal(malformed.status,400);
 const cancelled=await call(url,'DELETE',undefined,h);assert.equal(cancelled.status,200);assert.equal(cancelled.data.status,'cancelled');assert.equal(cancelled.data.refund.amount,0);
 assert.equal((await call(url,'GET',undefined,h)).data.status,'cancelled');
 assert.equal((await call(url,'DELETE',undefined,h)).status,409);
 assert.equal((await stock()).unitsAvailable,before.unitsAvailable);
 const log=db.prepare("SELECT detail FROM activity_log WHERE action='booking.create' AND target=?").get(id);
 assert.ok(log);assert.ok(!/Unique Test Guest|fixture@example|080000000000/.test(log.detail));
});
test('Wisata integration is truthful before configured',async()=>{const r=await call('/api/v1/hotels/H01/recommendations');assert.equal(r.status,503);assert.equal(r.data.code,'WISATA_UNCONFIGURED');});
test('idempotency key reuses same booking',async()=>{const room=(await call('/api/v1/hotels/H02')).data.rooms[0],body={hotelId:'H02',roomId:room.roomId,guestName:'Dina',guests:1,checkIn:addDays(25),checkOut:addDays(26)};const a=await call('/api/v1/hotel-bookings','POST',body,{'Idempotency-Key':'demo123'});const b=await call('/api/v1/hotel-bookings','POST',body,{'Idempotency-Key':'demo123'});assert.equal(a.status,201);assert.equal(b.status,200,JSON.stringify(b.data));assert.equal(a.data.bookingId,b.data.bookingId);});


test('admin CRUD hotel dan kamar',async()=>{
 const h={Cookie:cookie};let r=await call('/api/v1/admin/hotels','POST',{name:'Hotel Demo Baru',address:'Jalan Demo',city:'Kabupaten Bantul',area:'Bantul',rating:4,description:'Uji',imageUrl:''},h);
 assert.equal(r.status,201,JSON.stringify(r.data));const id=r.data.hotelId;
 r=await call('/api/v1/admin/hotels/'+id,'PATCH',{name:'Hotel Demo Update'},h);assert.equal(r.status,200);assert.equal(r.data.name,'Hotel Demo Update');
 r=await call('/api/v1/admin/rooms','POST',{hotelId:id,roomType:'Deluxe',pricePerNight:250000,capacity:2,totalUnits:3,description:'Uji',facilities:['WiFi','AC']},h);
 assert.equal(r.status,201,JSON.stringify(r.data));const roomId=r.data.roomId;
 r=await call('/api/v1/admin/rooms/'+roomId,'PATCH',{pricePerNight:280000},h);assert.equal(r.status,200);assert.equal(r.data.pricePerNight,280000);
 r=await call('/api/v1/admin/rooms/'+roomId,'DELETE',{},h);assert.equal(r.status,200);assert.equal(r.data.deleted,true);
});
test('admin kelola user & penggantian token partner',async()=>{
 const h={Cookie:cookie};let r=await call('/api/v1/admin/users','POST',{username:'stafdemo',name:'Petugas Demo',role:'receptionist',password:'VeryLongPasswordTest_12345'},h);
 assert.equal(r.status,201,JSON.stringify(r.data));const id=r.data.id;
 r=await call('/api/v1/admin/users/'+id,'PATCH',{active:false},h);assert.equal(r.status,200);assert.equal(r.data.active,false);
 const partners=(await call('/api/v1/admin/api-clients','GET',undefined,h)).data;
 r=await call('/api/v1/admin/api-clients/'+partners[0].id+'/rotate','POST',{},h);assert.equal(r.status,200);assert.ok(r.data.token.startsWith('hs_'));
 const me=await call('/api/v1/partner/me','GET',undefined,{Authorization:'Bearer '+r.data.token});assert.equal(me.status,200);
 const old=await call('/api/v1/partner/me','GET',undefined,{Authorization:'Bearer '+env.PARTNER_TOKEN});assert.equal(old.status,401);
});
test('tolak booking kapasitas melebihi maksimum, tanggal tidak valid',async()=>{
 const room=(await call('/api/v1/hotels/H01')).data.rooms[0];let r=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Demo',guests:room.capacity+1,checkIn:addDays(15),checkOut:addDays(16)});assert.equal(r.status,400);assert.equal(r.data.code,'OVER_CAPACITY');
 r=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Demo',guests:1,checkIn:addDays(-4),checkOut:addDays(-3)});assert.equal(r.status,400);assert.equal(r.data.code,'DATE_IN_PAST');
});
test('tolak serangan cross-origin pada operasi publik',async()=>{
 const room=(await call('/api/v1/hotels/H01')).data.rooms[0];const r=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Demo',guests:1,checkIn:addDays(11),checkOut:addDays(12)},{Origin:'https://unknown.example'});
 assert.equal(r.status,403);assert.equal(r.data.code,'INVALID_ORIGIN');
});
test('server Hotel mengambil data rekomendasi dari API Wisata (stub terkontrol)',async()=>{
 const original=globalThis.fetch;
 env.WISATA_API_BASE_URL='https://wisata.example';
 globalThis.fetch=async()=>new Response(JSON.stringify({data:[{id:'W1',name:'Wisata Sleman',city:'Sleman',price:15000},{id:'W2',name:'Wisata Bantul',city:'Bantul'}]}),{headers:{'Content-Type':'application/json'}});
 try{const h=(await call('/api/v1/hotels?city=Sleman')).data[0];const r=await call(`/api/v1/hotels/${h.hotelId}/recommendations`);assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.destinations.length,1);assert.equal(r.data.destinations[0].wisataId,'W1');}
 finally{globalThis.fetch=original;delete env.WISATA_API_BASE_URL;}
});
test('stok kamar tidak bisa dipesan melebihi kapasitas (atomic SQL)',async()=>{
 const h={Cookie:cookie};const room=(await call('/api/v1/hotels/H02')).data.rooms[0];let r=await call('/api/v1/admin/rooms/'+room.roomId,'PATCH',{totalUnits:1},h);assert.equal(r.status,200);
 const body={hotelId:'H02',roomId:room.roomId,guestName:'Check stok',guests:1,checkIn:addDays(40),checkOut:addDays(41)};
 const a=await call('/api/v1/hotel-bookings','POST',body);assert.equal(a.status,201);
 const b=await call('/api/v1/hotel-bookings','POST',body);assert.equal(b.status,409,JSON.stringify(b.data));assert.equal(b.data.code,'ROOM_UNAVAILABLE');
});
test('health endpoint dan proteksi dashboard staf',async()=>{
 const h=await call('/health');assert.equal(h.status,200);assert.equal(h.data.hotels,51); // satu hotel baru dari uji CRUD
 const r=await worker.fetch(req('/dashboard'),env,context);assert.equal(r.status,302);assert.ok(r.headers.get('location').includes('/login'));
});

test('kontrak asli Wisata Jogja: region slug, daftar JSON, foto dan deep link', async()=>{
 const oldFetch=globalThis.fetch;
 env.WISATA_API_BASE_URL='https://wisata-demo.example';
 let sentUrl;
 globalThis.fetch=async(url)=>{
  sentUrl=new URL(url);
  return new Response(JSON.stringify([
   {id:1,region:'kota-yogyakarta',name:'Keraton Yogyakarta',description:'Wisata budaya',price:15000,photos:['/static/img/1-1.jpg']},
   {id:2,region:'kabupaten-sleman',name:'Museum Sleman',description:'Lain wilayah',price:10000,photos:['/static/img/2-1.jpg']}
  ]),{headers:{'Content-Type':'application/json'}});
 };
 try{
  const hotel=(await call('/api/v1/hotels?city=Kota%20Yogyakarta')).data[0];
  const result=await call(`/api/v1/hotels/${hotel.hotelId}/recommendations`);
  assert.equal(result.status,200,JSON.stringify(result.data));
  assert.equal(sentUrl.pathname,'/api/v1/destinations');
  assert.equal(sentUrl.searchParams.get('region'),'kota-yogyakarta');
  assert.equal(result.data.destinations.length,1);
  assert.equal(result.data.destinations[0].name,'Keraton Yogyakarta');
  assert.equal(result.data.destinations[0].imageUrl,'https://wisata-demo.example/static/img/1-1.jpg');
  assert.equal(result.data.destinations[0].url,'https://wisata-demo.example/#/wisata/1');
 }finally{globalThis.fetch=oldFetch;delete env.WISATA_API_BASE_URL;}
});

test('pemetaan seluruh 5 wilayah Hotel ke kode region API Wisata',()=>{
 const cities={
  'Kota Yogyakarta':'kota-yogyakarta',
  Sleman:'kabupaten-sleman',
  Bantul:'kabupaten-bantul',
  Gunungkidul:'kabupaten-gunungkidul',
  'Kulon Progo':'kabupaten-kulon-progo'
 };
 for(const [city,slug] of Object.entries(cities)){
  assert.equal(normRegion(slug),city);
  assert.equal(destination({id:8,name:'Wisata Uji',region:slug,price:20000},city).city,city);
 }
});

test('API Wisata gagal: Hotel tidak membuat destinasi palsu',async()=>{
 const oldFetch=globalThis.fetch;env.WISATA_API_BASE_URL='https://wisata-demo.example';
 globalThis.fetch=async()=>new Response('Service unavailable',{status:503});
 try{const r=await call('/api/v1/hotels/H01/recommendations');assert.equal(r.status,502);assert.equal(r.data.code,'WISATA_UPSTREAM_ERROR');}
 finally{globalThis.fetch=oldFetch;delete env.WISATA_API_BASE_URL;}
});

test('endpoint semantik memaparkan 5 konsep wilayah dan 17 atribut',async()=>{
 const r=await call('/api/v1/semantic/regions');
 assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal(r.data.regions.length,5);
 assert.equal(r.data.fieldConcepts.length,21);
 assert.ok(r.data.statusMappings.wisataBooking.PAID==='reserved');
});
test('endpoint katalog Hotel juga memahami slug Wisata tanpa mengubah database Hotel',async()=>{
 const a=await call('/api/v1/hotels?city=kabupaten-sleman');
 const b=await call('/api/v1/hotels?city=Sleman');
 assert.equal(a.status,200);assert.equal(a.data.length,b.data.length);
});


test('wisata tiket nonaktif sampai partner menjamin PENDING dan penyimpanan permanen',async()=>{
  const cap=await call('/api/v1/wisata/tickets/capability');
  assert.equal(cap.status,200);assert.equal(cap.data.bookingAvailable,false);
  const r=await call('/api/v1/wisata/tickets/book','POST',{destinationId:'1',visitDate:addDays(5),qty:2,name:'Tamu',email:'tamu@example.com'},{'Idempotency-Key':'1234567890123456'});
  assert.equal(r.status,503);assert.equal(r.data.code,'WISATA_BOOKING_NOT_READY');
});

test('cek kuota wisata asli diproksi aman via JogjaStay',async()=>{
  const savedFetch=globalThis.fetch;env.WISATA_API_BASE_URL='https://wisata.example';
  let visited;
  globalThis.fetch=async(url)=>{visited=new URL(url);return new Response(JSON.stringify({destination_id:12,date:addDays(7),qty:2,available:true,remaining:11,unit_price:15000,total:30000}),{headers:{'Content-Type':'application/json'}});};
  try{
    let r=await call('/api/v1/wisata/destinations/12/availability?date='+addDays(7)+'&qty=2');
    assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.total,30000);
    assert.equal(visited.pathname,'/api/v1/destinations/12/availability');
    assert.equal(visited.searchParams.get('tier'),'base');
    r=await call('/api/v1/wisata/destinations/../../availability?date='+addDays(7)+'&qty=2');assert.equal(r.status,404);
    r=await call('/api/v1/wisata/destinations/12/availability?date=2020-01-01&qty=2');assert.equal(r.status,400);
    r=await call('/api/v1/wisata/destinations/12/availability?date=2026-99-99&qty=2');assert.equal(r.status,400);
    r=await call('/api/v1/wisata/destinations/12/availability?date='+addDays(7)+'&qty=21');assert.equal(r.status,400);
  }finally{globalThis.fetch=savedFetch;delete env.WISATA_API_BASE_URL;}
});

test('partner wisata butuh kontrak aman sebelum mengirim pesanan',async()=>{
  const savedFetch=globalThis.fetch;env.WISATA_API_BASE_URL='https://wisata.example';
  env.WISATA_TICKET_BOOKING_READY='true';env.WISATA_PARTNER_TOKEN='tok_example_super_long_12345678';
  let nPost=0;
  globalThis.fetch=async(url,opts)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/capabilities'))return new Response(JSON.stringify({bookingStatus:'PAID',durableStorage:false,idempotentBooking:true}),{headers:{'Content-Type':'application/json'}});
    if(opts?.method==='POST')nPost++;
    return new Response('Not ready',{status:503});
  };
  try{
    const r=await call('/api/v1/wisata/tickets/book','POST',{destinationId:'1',visitDate:addDays(5),qty:1,name:'Tamu',email:'tamu@example.com'},{'Idempotency-Key':'idempotencykey123456789'});
    assert.equal(r.status,503);assert.equal(nPost,0);
  }finally{globalThis.fetch=savedFetch;delete env.WISATA_API_BASE_URL;delete env.WISATA_TICKET_BOOKING_READY;delete env.WISATA_PARTNER_TOKEN;}
});


test('partner wisata dengan kontrak PENDING dapat menerima pesanan melalui backend',async()=>{
  const savedFetch=globalThis.fetch;env.WISATA_API_BASE_URL='https://wisata.example';
  env.WISATA_TICKET_BOOKING_READY='true';env.WISATA_PARTNER_TOKEN='tok_example_super_long_12345678';
  let posted;
  globalThis.fetch=async(url,opts)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/capabilities'))return new Response(JSON.stringify({bookingStatus:'PENDING',durableStorage:true,idempotentBooking:true}),{headers:{'Content-Type':'application/json'}});
    if(path.endsWith('/partner/bookings')){
      assert.equal(opts.headers.Authorization,'Bearer tok_example_super_long_12345678');
      posted=JSON.parse(opts.body);
      return new Response(JSON.stringify({code:'WJ-TEST123',status:'PENDING'}),{status:201,headers:{'Content-Type':'application/json'}});
    }
    throw Error('Unexpected endpoint');
  };
  try{
    const cap=await call('/api/v1/wisata/tickets/capability');assert.equal(cap.data.bookingAvailable,true);
    const r=await call('/api/v1/wisata/tickets/book','POST',{destinationId:'12',visitDate:addDays(9),qty:2,name:'Nama Pemesan',email:'customer@example.org',phone:''},{'Idempotency-Key':'idempotencykey123456789'});
    assert.equal(r.status,201,JSON.stringify(r.data));assert.equal(r.data.status,'PENDING');
    assert.equal(posted.destination_id,12);assert.equal(posted.customer.email,'customer@example.org');
    assert.equal(posted.external_ref,'JS-idempotencykey123456789');
  }finally{globalThis.fetch=savedFetch;delete env.WISATA_API_BASE_URL;delete env.WISATA_TICKET_BOOKING_READY;delete env.WISATA_PARTNER_TOKEN;}
});

test('optional payment preference is recorded unpaid and invalid methods rejected',async()=>{
  const room=(await call('/api/v1/hotels/H01')).data.rooms[0];
  const body={hotelId:'H01',roomId:room.roomId,guestName:'Uji metode',guestEmail:'test@example.com',guests:1,checkIn:addDays(70),checkOut:addDays(71)};
  const bad=await call('/api/v1/hotel-bookings','POST',{...body,paymentMethod:'unknown'});
  assert.equal(bad.status,400);
  const result=await call('/api/v1/hotel-bookings','POST',{...body,paymentMethod:'transfer'});
  assert.equal(result.status,201,JSON.stringify(result.data));
  assert.equal(result.data.paymentMethod,'transfer');
  assert.equal(result.data.paymentState,'unpaid');
  const detail=await call('/api/v1/hotel-bookings/'+result.data.bookingId,'GET',undefined,{'X-Booking-Token':result.data.accessToken});
  assert.equal(detail.data.payment.method,'transfer');
  assert.equal(detail.data.payment.status,'unpaid');
  assert.equal(detail.data.payment.paidAmount,0);
});

test('automatic confirmation runs after persisted booking and only once on idempotent retry',async()=>{
  const room=(await call('/api/v1/hotels/H01')).data.rooms[0];
  const body={hotelId:'H01',roomId:room.roomId,guestName:'Email test',guestEmail:'test@example.com',guests:1,checkIn:addDays(75),checkOut:addDays(76),paymentMethod:'transfer'};
  const original=globalThis.fetch;
  env.BREVO_API_KEY='mock-only-key';env.BOOKING_EMAIL_FROM='sender@example.com';
  let sends=0;
  try{
    globalThis.fetch=async(url,options)=>{
      assert.equal(url,'https://api.brevo.com/v3/smtp/email');
      assert.equal(options.headers['api-key'],'mock-only-key');
      const payload=JSON.parse(options.body);
      assert.equal(payload.to[0].email,'test@example.com');
      const match=payload.subject.match(/HB-[A-Z0-9]+/);
      assert.ok(match);
      assert.ok(db.prepare('SELECT id FROM bookings WHERE id=?').get(match[0]),'Booking must already be stored');
      assert.match(payload.textContent,/Belum dibayar/);
      assert.match(payload.textContent,/Halo Email test/);
      assert.match(payload.textContent,/Terima kasih/);
      assert.match(payload.htmlContent,/Terima kasih atas reservasi Anda/);
      assert.doesNotMatch(payload.htmlContent,/mock-only-key|accessToken/);
      sends++;
      return Response.json({messageId:'test-confirmation'},{status:201});
    };
    const h={'Idempotency-Key':'email-confirmation-test-001'};
    const a=await call('/api/v1/hotel-bookings','POST',body,h);
    assert.equal(a.status,201,JSON.stringify(a.data));assert.equal(a.data.emailStatus,'accepted');
    const b=await call('/api/v1/hotel-bookings','POST',body,h);
    assert.equal(b.status,200);assert.equal(b.data.bookingId,a.data.bookingId);assert.equal(b.data.emailStatus,'accepted');
    assert.equal(sends,1);
    globalThis.fetch=async()=>Response.json({code:'provider-error'},{status:503});
    const c=await call('/api/v1/hotel-bookings','POST',{...body,checkIn:addDays(78),checkOut:addDays(79)},{'Idempotency-Key':'email-confirmation-failure-001'});
    assert.equal(c.status,201);assert.equal(c.data.emailStatus,'failed');
    assert.ok(db.prepare('SELECT id FROM bookings WHERE id=?').get(c.data.bookingId));
  }finally{globalThis.fetch=original;delete env.BREVO_API_KEY;delete env.BOOKING_EMAIL_FROM;}
});

test('public CRS endpoint serves the exact pinned shared vocabulary and legacy ontology remains',async()=>{
 const expected=JSON.parse(fs.readFileSync(new URL('../ontology/crs-vocabulary.json',import.meta.url),'utf8'));
 const response=await call('/api/v1/semantic');
 assert.equal(response.status,200);assert.equal(response.data.version,'0.1.1');assert.deepEqual(response.data,expected);
 const local=await call('/api/v1/semantic/regions');assert.equal(local.status,200);
 const health=await call('/api/v1/health');assert.equal(health.status,200);
});
test('Wisata proxy region parameter selects exactly the matching hotel region',async()=>{
 for(const city of ['Sleman','Bantul','Gunungkidul','Kulon Progo','Kota Yogyakarta']){
  const slug=city==='Kota Yogyakarta'?'kota-yogyakarta':'kabupaten-'+city.toLowerCase().replaceAll(' ','-');
  const a=await call('/api/v1/hotels?region='+slug);
  const b=await call('/api/v1/hotels?city='+encodeURIComponent(city));
  assert.equal(a.status,200);assert.deepEqual(a.data,b.data);assert.ok(a.data.length>=10);assert.ok(a.data.every(h=>h.city===city));
 }
 assert.equal((await call('/api/v1/hotels?city=Sleman&region=kabupaten-bantul')).status,400);
 assert.equal((await call('/api/v1/hotels?region=Jogja')).status,400);
});

test('optional provider interests are saved by booking owner without partner writes or changing hotel cost',async()=>{
 const migration=fs.readFileSync(new URL('../db/migrations/001_partner_interests.sql',import.meta.url),'utf8');
 db.exec(migration);db.exec(migration);
 const hotel=(await call('/api/v1/hotels?city=Sleman')).data[0];
 const room=(await call('/api/v1/hotels/'+hotel.hotelId)).data.rooms[0];
 const a=addDays(90),b=addDays(92),body={hotelId:hotel.hotelId,roomId:room.roomId,guestName:'Uji pilihan',guests:1,checkIn:a,checkOut:b};
 const result=await call('/api/v1/hotel-bookings','POST',body);
 assert.equal(result.status,201);
 const id=result.data.bookingId,path='/api/v1/hotel-bookings/'+id+'/interests',h={'X-Booking-Token':result.data.accessToken};
 const old=globalThis.fetch;env.WISATA_API_BASE_URL='https://wisata.example';
 let calls=0;
 globalThis.fetch=async(url,opts)=>{
   assert.ok(!opts?.method||opts.method==='GET','Only read partner catalogs');
   const u=new URL(url);calls++;
   if(u.hostname==='jogjatrans-service.jogjawisata.workers.dev'){
     const startDate=u.searchParams.get('startDate'),endDate=u.searchParams.get('endDate'),type=u.searchParams.get('type'),withDriver=u.searchParams.get('withDriver')==='true';
     const v={id:'BRIO',name:'Honda Brio',type,withDriver,startDate,endDate,totalPrice:750000,unitsAvailable:2,available:true,seats:5};
     return Response.json({startDate,endDate,vehicles:[v,{...v,id:'FULL',available:false,unitsAvailable:0}]});
   }
   assert.equal(u.searchParams.get('region'),'kabupaten-sleman');
   return Response.json([{id:101,name:'Candi',region:'kabupaten-sleman',price:15000},{id:102,name:'Lain wilayah',region:'kabupaten-bantul'}]);
 };
 try{
   const q=await call('/api/v1/integrations/rentals?checkIn='+a+'&checkOut='+b+'&type=mobil&withDriver=true');
   assert.equal(q.status,200);assert.equal(q.data.vehicles.length,1);assert.equal(q.data.vehicles[0].id,'BRIO');
   assert.equal((await call('/api/v1/integrations/rentals?checkIn='+a+'&checkOut='+b+'&type=motor&withDriver=true')).status,400);
   const long=await call('/api/v1/integrations/rentals?checkIn='+a+'&checkOut='+addDays(120));
   assert.equal(long.status,200);assert.equal(long.data.endDate,addDays(119));
   const input={vehicle:{id:'BRIO',type:'mobil',withDriver:true},wisata:[{id:'101',visitDate:a}]};
   assert.equal((await call(path,'POST',input)).status,403);
   assert.equal((await call(path,'GET',undefined,h)).data.vehicle,null);
   const saved=await call(path,'POST',input,h);
   assert.equal(saved.status,200,JSON.stringify(saved.data));assert.equal(saved.data.vehicle.id,'BRIO');assert.equal(saved.data.wisata[0].name,'Candi');
   const reopened=await call(path,'GET',undefined,h);assert.deepEqual(reopened.data,saved.data);
   assert.equal((await call(path,'POST',{...input,vehicle:{...input.vehicle,id:'FULL'}},h)).status,409);
   assert.equal((await call(path,'POST',{...input,wisata:[{id:'102',visitDate:a}]},h)).status,400);
   assert.equal((await call(path,'POST',{...input,wisata:[{id:'101',visitDate:'2026-02-30'}]},h)).status,400);
   assert.deepEqual((await call(path,'GET',undefined,h)).data,saved.data);
   const booking=await call('/api/v1/hotel-bookings/'+id,'GET',undefined,h);
   assert.equal(booking.data.totalPrice,result.data.totalPrice);assert.equal(booking.data.payment.status,'unpaid');
   assert.ok(calls>0);
   assert.equal((await call(path,'POST',{vehicle:null,wisata:[]},h)).status,200);
   assert.deepEqual((await call(path,'GET',undefined,h)).data,{vehicle:null,wisata:[]});
 }finally{globalThis.fetch=old;delete env.WISATA_API_BASE_URL;}
});

test('same-account rental catalog uses HTTP service binding instead of public Worker fetch',async()=>{
 const old=globalThis.fetch;
 let bound=0;
 env.TRANSPORT_SERVICE={fetch:async request=>{
   assert.equal(request.method,'GET');
   const url=new URL(request.url);
   assert.equal(url.pathname,'/api/v1/rentals/vehicles');
   assert.equal(url.searchParams.get('type'),'mobil');
   assert.equal(url.searchParams.get('withDriver'),'true');
   assert.equal(request.headers.get('accept'),'application/json');
   const startDate=url.searchParams.get('startDate'),endDate=url.searchParams.get('endDate');
   bound++;
   return Response.json({startDate,endDate,vehicles:[{id:'BRIO',name:'Honda Brio',type:'mobil',withDriver:true,startDate,endDate,totalPrice:600000,unitsAvailable:2,available:true,seats:5}]});
 }};
 globalThis.fetch=async()=>{throw Error('Public same-zone fetch must not be used when binding exists');};
 try{
   const a=addDays(10),b=addDays(12);
   const result=await call('/api/v1/integrations/rentals?checkIn='+a+'&checkOut='+b+'&type=mobil&withDriver=true');
   assert.equal(result.status,200,JSON.stringify(result.data));
   assert.equal(result.data.vehicles[0].id,'BRIO');assert.equal(result.data.priceType,'SIMULATED');assert.equal(result.data.simulation,true);assert.ok(Number.isFinite(Date.parse(result.data.retrievedAt)));assert.equal(result.data.vehicles[0].priceType,'SIMULATED');assert.equal(result.data.vehicles[0].priceUnit,'day');assert.equal(bound,1);
   env.TRANSPORT_SERVICE.fetch=async()=>new Response('Unavailable',{status:503});
   const unavailable=await call('/api/v1/integrations/rentals?checkIn='+a+'&checkOut='+b+'&type=mobil&withDriver=true');
   assert.equal(unavailable.status,502);assert.equal(unavailable.data.code,'TRANSPORT_UNAVAILABLE');
 }finally{globalThis.fetch=old;delete env.TRANSPORT_SERVICE;}
});

test('email lookup mode: no private token, protected detail and interests, normalized email and rate limit',async()=>{
 const room=(await call('/api/v1/hotels/H01')).data.rooms[0];
 const body={hotelId:'H01',roomId:room.roomId,guestName:'Email lookup test',guestEmail:'Lookup+Test@example.com',guests:1,checkIn:addDays(101),checkOut:addDays(103),lookupMode:'email'};
 const created=await call('/api/v1/hotel-bookings','POST',body);
 assert.equal(created.status,201,JSON.stringify(created.data));
 assert.equal(created.data.accessToken,undefined);
 const id=created.data.bookingId,path='/api/v1/hotel-bookings/'+id;
 const h={'X-Booking-Email':encodeURIComponent(' lookup+test@EXAMPLE.com '),'CF-Connecting-IP':'192.0.2.11'};
 const wrong={'X-Booking-Email':'wrong@example.com','CF-Connecting-IP':'192.0.2.12'};
 assert.equal((await call(path)).status,403);
 assert.equal((await call(path,'GET',undefined,wrong)).status,403);
 const detail=await call(path,'GET',undefined,h);assert.equal(detail.status,200);assert.equal(detail.data.guestName,body.guestName);
 assert.equal((await call(path+'/interests','GET',undefined,h)).status,200);
 assert.equal((await call(path+'/interests','POST',{vehicle:null,wisata:[]},h)).status,200);
 assert.equal((await call(path+'/interests','POST',{vehicle:null,wisata:[]},wrong)).status,403);
 assert.equal((await call(path,'DELETE',{reason:'wrong email'},wrong)).status,403);
 const missing=await call('/api/v1/hotel-bookings/HB-0000000000000000','GET',undefined,wrong);
 assert.equal(missing.status,403);assert.equal(missing.data.code,'BOOKING_ACCESS_DENIED');
 for(let i=0;i<6;i++)assert.equal((await call(path,'GET',undefined,wrong)).status,403);
 assert.equal((await call(path,'GET',undefined,wrong)).status,429);
 assert.equal((await call(path,'DELETE',{reason:'test cleanup'},h)).status,200);
 assert.equal((await call('/api/v1/hotel-bookings','POST',{...body,guestEmail:''})).status,400);
 const legacy=await call('/api/v1/hotel-bookings','POST',{...body,lookupMode:undefined,checkIn:addDays(105),checkOut:addDays(106)});
 assert.equal(legacy.status,201);assert.ok(legacy.data.accessToken);
 assert.equal((await call('/api/v1/hotel-bookings/'+legacy.data.bookingId,'GET',undefined,h)).status,200);
});

test('website email-authorized simulation payment records exact room amount only once',async()=>{
 const room=(await call('/api/v1/hotels/H01')).data.rooms[0];
 const email='payment-direct@example.test';
 const booking=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Payment Demo',guestEmail:email,guests:1,checkIn:addDays(132),checkOut:addDays(133),paymentMethod:'qris',lookupMode:'email'});
 assert.equal(booking.status,201);
 const path='/api/v1/hotel-bookings/'+booking.data.bookingId+'/pay';
 assert.equal((await call(path,'POST',{method:'qris'})).status,403);
 const headers={'X-Booking-Email':encodeURIComponent(email)};
 const paid=await call(path,'POST',{method:'qris',amount:1},headers);
 assert.equal(paid.status,200);
 assert.equal(paid.data.payment.paidAmount,booking.data.totalPrice);
 assert.equal((await call(path,'POST',{method:'qris'},headers)).data.code,'ALREADY_PAID');
});


test('safe unpaid review can be abandoned; paid, held, unknown and claimed reviews stay protected',async()=>{
 const room=(await call('/api/v1/hotels/H01')).data.rooms[0];
 const cases=[
  {state:'REVIEW_REQUIRED',line:'RELEASED',allowed:true},
  {state:'REVIEW_REQUIRED',line:'HOLD_FAILED',allowed:true},
  {state:'REVIEW_REQUIRED',line:'HELD'},
  {state:'REVIEW_REQUIRED',line:'RELEASE_UNKNOWN'},
  {state:'UNKNOWN_BEFORE_PAYMENT',line:'HOLD_UNKNOWN'},
  {state:'REVIEW_REQUIRED',line:'RELEASED',owner:'retry-owner'},
  {state:'REVIEW_REQUIRED',line:'CONFIRMED'},
 ];
 for(let i=0;i<cases.length;i++){
  const x=cases[i],email='abandon-review-'+i+'@example.test';
  const made=await call('/api/v1/hotel-bookings','POST',{hotelId:'H01',roomId:room.roomId,guestName:'Synthetic review',guestEmail:email,guestPhone:'080000000000',guests:1,checkIn:addDays(100+i*3),checkOut:addDays(101+i*3),lookupMode:'email'});
  assert.equal(made.status,201);
  const id=made.data.bookingId,url='/api/v1/hotel-bookings/'+id,h={'X-Booking-Email':encodeURIComponent(email)};
  db.prepare("INSERT INTO hotel_origin_orders(booking_id,fingerprint,state,payment_state,reference,method,room_total,total,owner,updated_ms) VALUES(?,?,?,'unpaid',?,'qris',?,?,?,?)").run(id,'fingerprint-'+id,x.state,'PAY-'+id,made.data.totalPrice,made.data.totalPrice+100,x.owner??null,Date.now());
  db.prepare("INSERT INTO hotel_origin_items(booking_id,item_id,provider,offer_id,resource_id,start_date,end_date,quantity,amount,state) VALUES(?,?,'wisata','offer','66',?,?,1,100,?)").run(id,'line-'+id,addDays(100+i*3),addDays(100+i*3),x.line);
  assert.equal((await call(url,'DELETE',{reason:'wrong owner'})).status,403);
  assert.equal((await call(url+'/pay','POST',{method:'qris'},h)).status,409);
  const cancelled=await call(url,'DELETE',{reason:'decline revised price'},h);
  assert.equal(cancelled.status,x.allowed?200:409,JSON.stringify(cancelled.data));
  const row=db.prepare('SELECT status,payment_status,paid_amount FROM bookings WHERE id=?').get(id);
  assert.equal(row.status,x.allowed?'cancelled':'confirmed');assert.equal(row.payment_status,'unpaid');assert.equal(row.paid_amount,0);
  if(x.allowed)assert.equal(cancelled.data.refund.amount,0);
  assert.equal(db.prepare('SELECT state FROM hotel_origin_orders WHERE booking_id=?').get(id).state,x.state);
  assert.equal(db.prepare('SELECT state FROM hotel_origin_items WHERE booking_id=?').get(id).state,x.line);
  if(x.allowed)assert.equal((await call(url+'/pay','POST',{method:'qris'},h)).status,409);
 }
});
