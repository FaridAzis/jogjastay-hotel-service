import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/worker.mjs';
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const schema=readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8');
const seed=readFileSync(new URL('../db/seed.sql',import.meta.url),'utf8');
function fixture(host='hotel.example.test'){
 const db=new DatabaseSync(':memory:');db.exec(schema);db.exec(seed);
 const D1={prepare(sql){return{bind(...args){const s=db.prepare(sql);return{first:async()=>s.get(...args)||null,all:async()=>({results:s.all(...args)}),run:async()=>{const r=s.run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};}};},async batch(stmts){db.exec('BEGIN');try{const out=[];for(const s of stmts)out.push(await s.run());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
 const room=db.prepare('SELECT id,hotel_id FROM rooms WHERE capacity>=1 AND total_units>0 LIMIT 1').get();
 const hotel={hotelId:room.hotel_id,roomId:room.id,guestName:'Dummy QA',guestEmail:'guest@example.test',guestPhone:'0000000000',guests:1,checkIn:day(20),checkOut:day(22),paymentMethod:'tunai',lookupMode:'email'};
 const offer={provider:'transport',entityType:'vehicle_rental',resourceId:'BRIO',name:'Dummy vehicle',type:'mobil',offerId:'offer-fixture',startDate:hotel.checkIn,endDate:hotel.checkOut,withDriver:false,totalPrice:300000,unitsAvailable:1,seats:4,currency:'IDR',priceType:'SIMULATED',simulation:true,expiresAt:new Date(Date.now()+300000).toISOString()};
 const payload={hotel,rental:{offerId:offer.offerId,expectedTotalPrice:offer.totalPrice,consent:true}};
 const events=[],holds=new Map();let caps=true,paymentCap=false,failConfirm=false,loseHold=false,failGet=false,failRelease=false;
 const token='local-mock-transport-partner-token';
 const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
 const env={DB:D1,TRANSPORT_INTEROP_ENABLED:'true',TRANSPORT_PARTNER_TOKEN:token,ASSETS:{fetch:async()=>new Response('asset')},TRANSPORT_SERVICE:{async fetch(req){
  assert.equal(req.headers.get('Authorization'),'Bearer '+token);
  const u=new URL(req.url),p=u.pathname.split('/api/v1/interop/')[1],key=req.headers.get('Idempotency-Key');
  events.push({path:p,method:req.method,key});
  if(p==='capabilities')return json({contract:'0.2.0',provider:'transport',holds:caps,durableStorage:true,holdTtlMinutes:15,entityTypes:['vehicle_rental'],...(paymentCap?{paymentSupported:true,paymentMode:'simulated'}:{})});
  if(p==='offers'){assert.equal(u.searchParams.get('startDate'),hotel.checkIn);assert.equal(u.searchParams.get('endDate'),hotel.checkOut);return json({provider:'transport',offers:[offer]});}
  if(p==='holds'){
   const b=await req.json();assert.equal(b.consent,true);assert.deepEqual(b.customer,{name:hotel.guestName,phone:hotel.guestPhone});assert.equal(b.customer.email,undefined);
   let hold=holds.get(key);
   if(!hold){hold={...offer,holdId:'IH-'+crypto.randomUUID(),externalRef:b.externalRef,reservationState:'awaiting_payment',paymentState:'unpaid',fulfillmentState:'not_assigned',voucher:null,expiresAt:new Date(Date.now()+900000).toISOString()};holds.set(key,hold);}
   if(loseHold){loseHold=false;throw Error('lost response');}
   return json(hold,201);
  }
  const [,id,action]=p.split('/');const hold=[...holds.values()].find(h=>h.holdId===id);if(!hold)return json({code:'NOT_FOUND'},404);
  if(action==='confirm'){
   const raw=await req.text();
   if(raw){const {payment}=JSON.parse(raw);assert.equal(payment.method,'simulated');assert.equal(payment.amount,hold.totalPrice);assert.match(payment.reference,/^PAY-/);hold.paymentState='paid';}
   hold.reservationState='reserved';hold.fulfillmentState='recorded';hold.voucher={bookingId:'RT-'+id.slice(3),vehicleId:hold.resourceId,totalPrice:hold.totalPrice,startDate:hold.startDate,endDate:hold.endDate,withDriver:false};
   if(failConfirm)throw Error('lost confirm');
  }
  if(action==='release'){if(failRelease)throw Error('release timeout');hold.reservationState='cancelled';}
  if(!action&&failGet)throw Error('get timeout');
  return json(hold);
 }}};
 const call=async(path,{method='GET',body,key,headers={}}={})=>{
  const request=new Request('https://'+host+'/api/v1'+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
  const res=await worker.fetch(request,env,{waitUntil:p=>p.catch(()=>{})});return {status:res.status,data:await res.json()};
 };
 const submit=(key,body=payload)=>call('/interop/rental/checkout',{method:'POST',body,key});
 return {db,env,hotel,offer,payload,events,holds,call,submit,off:()=>{caps=false;},payReady:()=>{paymentCap=true;env.TRANSPORT_SIMULATED_PAYMENT_ENABLED='true';},lose:()=>{loseHold=true;},loseConfirm:()=>{failConfirm=true;failGet=true;},restore:()=>{failGet=false;failConfirm=false;failRelease=false;},loseRelease:()=>{failRelease=true;}};
}
const count=(f,table)=>f.db.prepare('SELECT COUNT(*) n FROM '+table).get().n;
const key=()=>crypto.randomUUID();
test('disabled or unavailable capability leaves room-only checkout working; no consent means no partner write',async()=>{
 const f=fixture();f.off();
 assert.deepEqual((await f.call('/interop/rental/capabilities')).data,{enabled:true,bookingAvailable:false});
 const bad=await f.submit(key(),{...f.payload,rental:{...f.payload.rental,consent:false}});assert.equal(bad.status,400);
 assert.equal(f.events.filter(e=>e.method==='POST').length,0);
 const room=await f.call('/hotel-bookings',{method:'POST',body:f.hotel,key:key()});assert.equal(room.status,201);
 f.db.close();
});
test('offers are provider-sourced; hold -> hotel -> confirm; stable retry; guarded voucher',async()=>{
 const f=fixture(),k=key();
 const offers=await f.call('/interop/rental/offers?checkIn='+f.hotel.checkIn+'&checkOut='+f.hotel.checkOut+'&type=mobil');assert.equal(offers.status,200);assert.equal(offers.data.vehicles[0].totalPrice,f.offer.totalPrice);
 const a=await f.submit(k);assert.equal(a.status,201,JSON.stringify(a.data));assert.equal(a.data.rentalInterop.state,'RESERVED');assert.ok(a.data.rentalInterop.voucher.bookingId);
 assert.deepEqual(f.events.filter(e=>e.method==='POST').map(e=>e.path.split('/').at(-1)),['holds','confirm']);
 assert.equal(count(f,'bookings'),1);assert.equal(count(f,'booking_interop_groups'),1);assert.equal(f.holds.size,1);
 const b=await f.submit(k);assert.equal(b.status,201);assert.equal(b.data.bookingId,a.data.bookingId);assert.equal(b.data.rentalInterop.voucher.bookingId,a.data.rentalInterop.voucher.bookingId);
 assert.equal((await f.submit(k,{...f.payload,rental:{...f.payload.rental,expectedTotalPrice:1}})).status,409);
 const path='/hotel-bookings/'+a.data.bookingId;
 assert.equal((await f.call(path)).status,403);
 const detail=await f.call(path,{headers:{'X-Booking-Email':encodeURIComponent(f.hotel.guestEmail)}});assert.equal(detail.data.rentalInterop.state,'RESERVED');
 assert.ok(!JSON.stringify(a.data).includes(f.env.TRANSPORT_PARTNER_TOKEN));
 f.db.close();
});
test('room unavailable after hold: release and GET verify, no booking',async()=>{
 const f=fixture();f.db.prepare('UPDATE rooms SET total_units=0 WHERE id=?').run(f.hotel.roomId);
 const r=await f.submit(key());assert.equal(r.status,409,JSON.stringify(r.data));assert.equal(r.data.code,'ROOM_UNAVAILABLE');
 assert.equal(count(f,'bookings'),0);assert.equal([...f.holds.values()][0].reservationState,'cancelled');
 assert.equal(f.db.prepare('SELECT state FROM booking_interop_groups').get().state,'RELEASED');
 assert.ok(f.events.some(e=>e.path.endsWith('/release')));assert.ok(f.events.some(e=>e.path.startsWith('holds/')&&e.method==='GET'));
 f.db.close();
});
test('lost hold response replays same key; no second hold or hotel',async()=>{
 const f=fixture();f.lose();const k=key();
 const a=await f.submit(k);assert.equal(a.status,503);assert.equal(a.data.code,'HOLD_PENDING');assert.equal(count(f,'bookings'),0);
 const b=await f.submit(k);assert.equal(b.status,201,JSON.stringify(b.data));assert.equal(f.holds.size,1);
 const posts=f.events.filter(e=>e.path==='holds');assert.equal(posts.length,2);assert.equal(posts[0].key,posts[1].key);
 assert.equal(count(f,'bookings'),1);f.db.close();
});
test('confirm response and GET lost: room survives, authorized read reconciles',async()=>{
 const f=fixture();f.loseConfirm();const a=await f.submit(key());assert.equal(a.status,201,JSON.stringify(a.data));
 assert.equal(a.data.rentalInterop.state,'VEHICLE_CONFIRMATION_PENDING');assert.equal(a.data.rentalInterop.voucher,null);assert.equal(count(f,'bookings'),1);
 f.restore();const d=await f.call('/hotel-bookings/'+a.data.bookingId,{headers:{'X-Booking-Email':encodeURIComponent(f.hotel.guestEmail)}});
 assert.equal(d.status,200);assert.equal(d.data.rentalInterop.state,'RESERVED');assert.ok(d.data.rentalInterop.voucher.bookingId);
 assert.equal(f.events.filter(e=>e.path.endsWith('/confirm')).length,1);assert.equal(f.holds.size,1);f.db.close();
});
test('release timeout is durable and retry reconciles without a new hold',async()=>{
 const f=fixture(),k=key();f.db.prepare('UPDATE rooms SET total_units=0 WHERE id=?').run(f.hotel.roomId);f.loseRelease();
 const a=await f.submit(k);assert.equal(a.status,503);assert.equal(a.data.code,'RELEASE_PENDING');
 assert.equal(f.db.prepare('SELECT state FROM booking_interop_groups').get().state,'RELEASE_PENDING');
 f.restore();const b=await f.submit(k);assert.equal(b.status,409);assert.equal(f.holds.size,1);assert.equal(count(f,'bookings'),0);assert.equal([...f.holds.values()][0].reservationState,'cancelled');f.db.close();
});
test('externalRef respects the Contract 0.2 limit of 64 characters',async()=>{
 const f=fixture();const a=await f.submit(key());assert.equal(a.status,201,JSON.stringify(a.data));
 const ref=[...f.holds.values()][0].externalRef;assert.match(ref,/^JS-[a-f0-9]{32}$/);
 f.db.close();
});
test('provider origin is configurable and https-only; contract error codes get specific wording',async()=>{
 const f=fixture('jogjastay-interop-02.jogjawisata.workers.dev'),seen=[],inner=f.env.TRANSPORT_SERVICE.fetch;
 f.env.TRANSPORT_ORIGIN='https://jogjatrans-interop-02.jogjawisata.workers.dev';
 f.env.TRANSPORT_SERVICE={fetch:async req=>{seen.push(new URL(req.url).origin);
  if(req.method==='POST'&&new URL(req.url).pathname.endsWith('/holds'))return new Response(JSON.stringify({code:'CONSENT_REQUIRED'}),{status:400,headers:{'Content-Type':'application/json'}});
  return inner(req);}};
 await f.call('/interop/rental/capabilities');assert.equal(seen[0],'https://jogjatrans-interop-02.jogjawisata.workers.dev');
 const r=await f.submit(key());assert.equal(r.status,400);assert.equal(r.data.code,'CONSENT_REQUIRED');assert.match(r.data.message,/Persetujuan/);
 f.env.TRANSPORT_ORIGIN='http://evil.example.test';seen.length=0;await f.call('/interop/rental/capabilities');
 assert.deepEqual(seen,[]);
 f.db.close();
});
test('staging rejects a production or untrusted origin before forwarding partner credentials',async()=>{
  const f=fixture('jogjastay-interop-02.jogjawisata.workers.dev');
  for(const origin of ['https://jogjatrans-service.jogjawisata.workers.dev','https://other.example.test','http://localhost:8787','not a URL','https://jogjatrans-interop-02.jogjawisata.workers.dev/path']){
    f.env.TRANSPORT_ORIGIN=origin;
    const response=await f.call('/interop/rental/capabilities');
    assert.equal(response.data.bookingAvailable,false,origin);
    assert.equal(f.events.length,0);
  }
  f.db.close();
});
test('specific rejections stop the hold and an unfamiliar response retains the journal',async()=>{
  for(const [status,code,pattern] of [
    [400,'CONSENT_REQUIRED',/Persetujuan/],[409,'HOLD_EXPIRED',/kedaluwarsa/],
    [409,'HOLD_RELEASED',/dilepas/],[422,'INVALID_OFFER',/penawaran baru/i],
    [409,'NOT_AVAILABLE',/tidak tersedia/],[503,'INTEROP_NOT_CONFIGURED',/ditolak/],
    [409,'UNRECOGNIZED',/belum pasti/]
  ]){
    const f=fixture(),original=f.env.TRANSPORT_SERVICE.fetch;
    f.env.TRANSPORT_SERVICE.fetch=req=>req.method==='POST'
      ? Response.json({code},{status}) : original(req);
    const res=await f.submit(key());
    const unknown=code==='UNRECOGNIZED';
    assert.equal(res.status,unknown?503:status);
    assert.equal(res.data.code,unknown?'HOLD_PENDING':code);
    assert.match(res.data.message,pattern);
    assert.equal(f.db.prepare('SELECT state FROM booking_interop_groups').get().state,unknown?'HOLD_PENDING':'HOLD_FAILED');
    assert.equal(count(f,'bookings'),0);
    f.db.close();
  }
});
test('retry of pre-migration ambiguous hold uses the journal reference and original key',async()=>{
  const f=fixture(),k=key(); f.lose();
  assert.equal((await f.submit(k)).data.code,'HOLD_PENDING');
  const row=f.db.prepare('SELECT id FROM booking_interop_groups').get();
  const legacy='JS-'+row.id;
  f.db.prepare('UPDATE booking_interop_groups SET external_ref=? WHERE id=?').run(legacy,row.id);
  const original=[...f.holds.values()][0];
  original.externalRef=legacy;
  const adapter=f.env.TRANSPORT_SERVICE.fetch;
  f.env.TRANSPORT_SERVICE.fetch=async req=>{
    if(req.method==='POST'&&new URL(req.url).pathname.endsWith('/holds')){
      assert.equal((await req.clone().json()).externalRef,legacy);
      assert.equal(req.headers.get('Idempotency-Key'),'hold-'+row.id);
    }
    return adapter(req);
  };
  assert.equal((await f.submit(k)).data.rentalInterop.state,'RESERVED');
  assert.equal(f.holds.size,1);assert.equal(count(f,'bookings'),1);f.db.close();
});
test('definite expiry or release at confirm keeps the room and its known partial outcome',async()=>{
  for(const [code,state] of [['HOLD_EXPIRED','expired'],['HOLD_RELEASED','cancelled']]){
    const f=fixture(),original=f.env.TRANSPORT_SERVICE.fetch;
    f.env.TRANSPORT_SERVICE.fetch=req=>new URL(req.url).pathname.endsWith('/confirm')
      ? Response.json({code},{status:409}) : original(req);
    const k=key(),res=await f.submit(k);
    assert.equal(res.status,201);assert.equal(res.data.rentalInterop.state,'PARTIAL');
    assert.equal(res.data.rentalInterop.reservationState,state);
    const retry=await f.submit(k);
    assert.equal(retry.data.bookingId,res.data.bookingId);assert.equal(count(f,'bookings'),1);
    assert.equal(f.holds.size,1);f.db.close();
  }
});

test('optional direct rental simulation requires capability and records provider payment, not a client claim',async()=>{
 const f=fixture(),body={...f.payload,rental:{...f.payload.rental,payNow:true}};
 const blocked=await f.submit(key(),body);assert.equal(blocked.data.code,'TRANSPORT_PAYMENT_NOT_READY');assert.equal(f.events.filter(e=>e.method==='POST').length,0);
 f.payReady();
 assert.equal((await f.call('/interop/rental/capabilities')).data.paymentAvailable,true);
 const k=key(),r=await f.submit(k,body);
 assert.equal(r.status,201,JSON.stringify(r.data));assert.equal(r.data.rentalInterop.voucher.paymentState,'paid');
 const replay=await f.submit(k,body);assert.equal(replay.data.bookingId,r.data.bookingId);assert.equal(replay.data.rentalInterop.voucher.paymentState,'paid');
 assert.equal(f.holds.size,1);
 assert.equal(count(f,'bookings'),1);f.db.close();
});

test('pay an existing rental from the authorized hotel booking, without another hold or room',async()=>{
 const f=fixture(),k=key(),a=await f.submit(k);
 assert.equal(a.status,201);
 const path='/hotel-bookings/'+a.data.bookingId+'/rental-pay';
 const body={method:'simulated',consent:true,expectedTotalPrice:f.offer.totalPrice},headers={'X-Booking-Email':encodeURIComponent(f.hotel.guestEmail)};
 f.payReady();
 assert.equal((await f.call(path,{method:'POST',body})).status,403);
 assert.equal((await f.call(path,{method:'POST',body:{...body,expectedTotalPrice:1},headers})).status,409);
 const p=await f.call(path,{method:'POST',body,headers});
 assert.equal(p.status,200,JSON.stringify(p.data));assert.equal(p.data.voucher.paymentState,'paid');assert.equal(p.data.voucher.bookingId,a.data.rentalInterop.voucher.bookingId);
 const replay=await f.call(path,{method:'POST',body,headers});assert.equal(replay.data.voucher.paymentState,'paid');
 assert.equal(f.holds.size,1);assert.equal(count(f,'bookings'),1);
 assert.equal(f.events.filter(e=>e.method==='POST'&&e.path.endsWith('/confirm')).length,2);
 f.db.close();
});
