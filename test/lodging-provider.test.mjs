import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/worker.mjs';

const sql=file=>readFileSync(new URL('../db/'+file,import.meta.url),'utf8');
const key=()=>crypto.randomUUID();
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'jogjastay-'));
  const filename=join(directory,'hotel.sqlite');
  let db=new DatabaseSync(filename);
  db.exec(sql('schema.sql'));db.exec(sql('seed.sql'));
  const room=db.prepare('SELECT id,hotel_id FROM rooms ORDER BY id LIMIT 1').get();
  db.prepare('UPDATE rooms SET total_units=1 WHERE id=?').run(room.id);
  const tokens=[key(),key()];
  for(const token of tokens)db.prepare('INSERT INTO api_clients(name,token_hash,token_prefix) VALUES(?,?,?)')
    .run('test-'+token.slice(0,8),createHash('sha256').update(token).digest('hex'),'test');
  const env={LODGING_INTEROP_ENABLED:'true',LODGING_OFFER_SIGNING_KEY:key(),DB:{
    prepare(query){return {bind(...args){const stmt=db.prepare(query);return {
      first:async()=>stmt.get(...args)||null,all:async()=>({results:stmt.all(...args)}),
      run:async()=>({meta:{changes:stmt.run(...args).changes}})};
    }};},
    async batch(statements){db.exec('BEGIN');try{
      const out=[];for(const s of statements)out.push(await s.run());db.exec('COMMIT');return out;
    }catch(e){db.exec('ROLLBACK');throw e;}}
  }};
  const restart=()=>{db.close();db=new DatabaseSync(filename);};
  t.after(()=>{db.close();rmSync(directory,{force:true,recursive:true});});
  async function call(path,{method='GET',token=tokens[0],body,idem,raw,contentType='application/json',bookingEmail}={}){
    const headers={};if(token)headers.Authorization='Bearer '+token;
    if(idem)headers['Idempotency-Key']=idem;
    if(bookingEmail)headers['X-Booking-Email']=encodeURIComponent(bookingEmail);
    if(body||raw!==undefined)headers['Content-Type']=contentType;
    const res=await worker.fetch(new Request('https://local.example/api/v1'+path,{method,headers,...(raw!==undefined?{body:raw}:body?{body:JSON.stringify(body)}:{})}),env,{waitUntil(){}});
    return {status:res.status,data:await res.json()};
  }
  const list=(start=20,end=22,extra='')=>call('/interop/offers?resourceId='+room.id+'&startDate='+day(start)+'&endDate='+day(end)+extra);
  const body=offer=>({externalRef:key(),offerId:offer.offerId,quantity:1,consent:true,customer:{name:'Uji kamar',phone:'0000000000',email:'uji@example.test'}});
  const hold=(b,idem=key(),token=tokens[0])=>call('/interop/holds',{method:'POST',body:b,idem,token});
  const book=(start=20,end=22)=>call('/hotel-bookings',{method:'POST',token:null,body:{
    hotelId:room.hotel_id,roomId:room.id,checkIn:day(start),checkOut:day(end),guestName:'Uji situs',guests:1}});
  return {call,list,hold,book,body,room,tokens,env,restart,get db(){return db;}};
}
test('lodging partner authentication, activation, offer signature, region and exclusive prices',async t=>{
  const f=fixture(t);
  assert.equal((await f.call('/interop/capabilities',{token:null})).status,401);
  f.env.LODGING_INTEROP_ENABLED='false';assert.equal((await f.call('/interop/capabilities')).status,503);
  f.env.LODGING_INTEROP_ENABLED='true';assert.equal((await f.call('/interop/capabilities')).data.endDateExclusive,true);
  const {data:{offers:[o]}}=await f.list();assert.equal(o.price*2,o.totalPrice);assert.equal(o.entityType,'lodging');
  assert.equal((await f.list(20,22,'&regionId='+o.regionId)).data.offers.length,1);
  assert.equal((await f.list(20,22,'&quantity=2')).data.offers.length,0);
  assert.equal((await f.list(20,20)).status,400);
  const b=f.body(o);
  assert.equal((await f.hold({...b,consent:false})).data.code,'CONSENT_REQUIRED');
  assert.equal((await f.hold({...b,externalRef:'a'.repeat(65)})).status,400);
  assert.equal((await f.hold({...b,externalRef:'not allowed'})).data.code,'INVALID_HOLD');
  assert.equal((await f.call('/interop/holds',{method:'POST',body:b})).data.code,'IDEMPOTENCY_REQUIRED');
  assert.equal((await f.call('/interop/holds',{method:'POST',idem:key(),raw:'not JSON'})).data.code,'BAD_JSON');
  assert.equal((await f.call('/interop/holds',{method:'POST',idem:key(),body:b,contentType:'text/plain'})).data.code,'UNSUPPORTED_MEDIA_TYPE');
  assert.equal((await f.hold({...b,offerId:'x'+o.offerId})).data.code,'INVALID_OFFER');
  assert.equal((await f.hold(b,key(),f.tokens[1])).status,422);
  f.db.prepare('UPDATE rooms SET price_per_night=price_per_night+1 WHERE id=?').run(f.room.id);
  assert.equal((await f.hold(b)).status,422);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lodging_holds').get().n,0);
});
test('lodging hold survives restart, blocks native checkout and confirms once with an unpaid voucher',async t=>{
  const f=fixture(t),b=f.body((await f.list()).data.offers[0]),idem=key();
  const h=await f.hold(b,idem);assert.equal(h.status,201,JSON.stringify(h.data));
  const path='/interop/holds/'+h.data.holdId;
  assert.equal((await f.book()).data.code,'ROOM_UNAVAILABLE');
  assert.equal((await f.list()).data.offers.length,0);
  assert.equal((await f.list(22,24)).data.offers.length,1);
  f.restart();
  assert.equal((await f.hold(b,idem)).data.holdId,h.data.holdId);
  assert.equal((await f.hold({...b,quantity:1,notes:'changed'},idem)).status,409);
  assert.equal((await f.call(path,{token:f.tokens[1]})).status,404);
  assert.equal((await f.call(path+'/confirm',{method:'POST'})).data.code,'IDEMPOTENCY_REQUIRED');
  const action={method:'POST',idem:key()};
  assert.equal((await f.call(path+'/confirm',{...action,token:f.tokens[1]})).status,404);
  const confirmed=(await f.call(path+'/confirm',action)).data;
  assert.equal(confirmed.reservationState,'reserved');assert.equal(confirmed.paymentState,'unpaid');
  assert.match(confirmed.voucher.code,/^HB-[A-F0-9]{16}$/);
  f.restart();assert.deepEqual((await f.call(path+'/confirm',action)).data,confirmed);
  assert.equal((await f.call(path+'/release',action)).data.code,'ALREADY_CONFIRMED');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,1);
  assert.equal(f.db.prepare('SELECT customer_phone FROM lodging_holds').get().customer_phone,null);
  assert.equal((await f.book()).status,409);assert.equal((await f.book(22,24)).status,201);
});
test('release and expiry restore stock, hide contacts and reject late confirmation',async t=>{
  const f=fixture(t);
  for(const kind of ['release','expiry']){
    const b=f.body((await f.list()).data.offers[0]),h=(await f.hold(b)).data,path='/interop/holds/'+h.holdId;
    if(kind==='release'){
      for(let i=0;i<2;i++)assert.equal((await f.call(path+'/release',{method:'POST',idem:key()})).data.reservationState,'cancelled');
    }else f.db.prepare('UPDATE lodging_holds SET expires_at=0 WHERE id=?').run(h.holdId);
    assert.equal((await f.list()).data.offers[0].remaining,1);
    assert.equal((await f.call(path+'/confirm',{method:'POST',idem:key()})).data.code,kind==='release'?'HOLD_RELEASED':'HOLD_EXPIRED');
    assert.equal(f.db.prepare('SELECT customer_name FROM lodging_holds WHERE id=?').get(h.holdId).customer_name,null);
  }
});
test('simultaneous hold and website booking share last unit; migration replay retains historical rows',async t=>{
  const f=fixture(t),b=f.body((await f.list()).data.offers[0]);
  const outcomes=await Promise.all([f.hold(b),f.book()]);
  assert.deepEqual(outcomes.map(x=>x.status).sort(),[201,409]);
  const before=f.db.prepare('SELECT * FROM bookings').all();
  f.db.exec(sql('migrations/003_lodging_holds.sql'));f.db.exec(sql('migrations/003_lodging_holds.sql'));
  assert.deepEqual(f.db.prepare('SELECT * FROM bookings').all(),before);
  assert.equal((await f.list()).data.offers.length,0);
});
test('two adjacent reservations occupy one unit per night across their shared boundary',async t=>{
  const f=fixture(t);
  assert.equal((await f.book(20,21)).status,201);assert.equal((await f.book(21,22)).status,201);
  f.db.prepare('UPDATE rooms SET total_units=2 WHERE id=?').run(f.room.id);
  assert.equal((await f.list()).data.offers[0].remaining,1);
  assert.equal((await f.book()).status,201);
});
test('upgrade from the pre-lodging schema preserves every column of an existing booking',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(sql('schema.sql').split('-- Incoming room reservations')[0]);db.exec(sql('seed.sql'));
    db.exec("INSERT INTO bookings(id,hotel_id,room_id,guest_name,check_in_date,check_out_date,total_price) SELECT 'HB-LEGACY',hotel_id,id,'Arsip uji','2030-01-03','2030-01-04',price_per_night FROM rooms LIMIT 1");
    const previous=db.prepare('SELECT * FROM bookings').all();
    db.exec(sql('migrations/003_lodging_holds.sql'));
    assert.deepEqual(db.prepare('SELECT * FROM bookings').all(),previous);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM room_inventory_commitments').get().n,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{db.close();}
});
test('contract shape: offers carry available, voucher appears only once reserved',async t=>{
  const f=fixture(t);
  const {data:{offers:[o]}}=await f.list();
  assert.equal(o.available,true);
  const h=await f.hold(f.body(o));assert.equal(h.status,201);
  assert.equal(Object.hasOwn(h.data,'voucher'),false);
  const g=await f.call('/interop/holds/'+h.data.holdId);assert.equal(Object.hasOwn(g.data,'voucher'),false);
  const c=await f.call('/interop/holds/'+h.data.holdId+'/confirm',{method:'POST',idem:key()});
  assert.equal(c.status,200);assert.equal(typeof c.data.voucher.code,'string');
});
test('contract shape: offers carry description and an absolute https imageUrl or null',async t=>{
  const f=fixture(t);
  const {data}=await f.list();assert.ok(data.generatedAt);
  for(const o of data.offers){
    assert.equal(typeof o.description,'string');
    assert.ok(o.imageUrl===null||/^https:\/\/\S+$/.test(o.imageUrl),String(o.imageUrl));
    assert.ok(Object.hasOwn(o,'regionId')&&typeof o.attributes==='object');
  }
});

test('paid lodging confirm is gated, exact, atomic and durable; replay cannot charge twice',async t=>{
  const f=fixture(t),offer=(await f.list()).data.offers[0],h=(await f.hold(f.body(offer))).data;
  const path='/interop/holds/'+h.holdId,idem=key(),pay={payment:{method:'simulated',reference:'PAY-'+key(),amount:h.totalPrice}};
  assert.equal((await f.call('/interop/capabilities')).data.paymentSupported,false);
  assert.equal((await f.call(path+'/confirm',{method:'POST',idem,body:pay})).status,503);
  f.env.LODGING_SIMULATED_PAYMENT_ENABLED='true';
  assert.equal((await f.call('/interop/capabilities')).data.paymentSupported,true);
  assert.equal((await f.call(path+'/confirm',{method:'POST',idem,body:{payment:{...pay.payment,amount:h.totalPrice+1}}})).data.code,'INVALID_PAYMENT');
  assert.equal((await f.call(path+'/confirm',{method:'POST',idem,body:pay,token:f.tokens[1]})).status,404);
  assert.equal((await f.call(path)).data.reservationState,'awaiting_payment');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,0);
  const paid=await f.call(path+'/confirm',{method:'POST',idem,body:pay});
  assert.equal(paid.status,200,JSON.stringify(paid.data));assert.equal(paid.data.paymentState,'paid');assert.deepEqual({...paid.data.payment,paidAt:undefined},{...pay.payment,paidAt:undefined});assert.ok(Number.isFinite(Date.parse(paid.data.payment.paidAt)));
  assert.equal(paid.data.reservationState,'reserved');assert.equal((await f.list()).data.offers.length,0);
  f.restart();
  assert.deepEqual((await f.call(path)).data,paid.data);
  assert.deepEqual((await f.call(path+'/confirm',{method:'POST',idem,body:pay})).data,paid.data);
  assert.equal((await f.call(path+'/confirm',{method:'POST',idem:key(),body:pay})).data.code,'IDEMPOTENCY_CONFLICT');
  assert.equal((await f.call(path+'/confirm',{method:'POST',idem,body:{payment:{...pay.payment,reference:'PAY-'+key()}}})).data.code,'IDEMPOTENCY_CONFLICT');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lodging_simulated_payments').get().n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,1);
  assert.equal(f.db.prepare('SELECT paid_amount FROM bookings').get().paid_amount,h.totalPrice);
  assert.equal(f.db.prepare("SELECT COUNT(*) n FROM booking_event_outbox WHERE payment_state='paid'").get().n,1);
  f.env.LODGING_SIMULATED_PAYMENT_ENABLED='false';
  assert.deepEqual((await f.call(path)).data.payment,paid.data.payment);
});
test('paid lodging confirmation after an unpaid reservation reuses booking, expiry cannot charge',async t=>{
  const f=fixture(t);f.env.LODGING_SIMULATED_PAYMENT_ENABLED='true';
  const h=(await f.hold(f.body((await f.list()).data.offers[0]))).data,path='/interop/holds/'+h.holdId;
  const old=await f.call(path+'/confirm',{method:'POST',idem:key()});
  assert.equal(old.data.paymentState,'unpaid');assert.equal(old.data.payment,undefined);
  const paid=await f.call(path+'/confirm',{method:'POST',idem:key(),body:{payment:{method:'simulated',reference:'PAY-'+key(),amount:h.totalPrice}}});
  assert.equal(paid.status,200);assert.equal(paid.data.voucher.code,old.data.voucher.code);
  const h2=(await f.hold(f.body((await f.list(25,27)).data.offers[0]))).data;
  f.db.prepare('UPDATE lodging_holds SET expires_at=0 WHERE id=?').run(h2.holdId);
  const rejected=await f.call('/interop/holds/'+h2.holdId+'/confirm',{method:'POST',idem:key(),body:{payment:{method:'simulated',reference:'PAY-'+key(),amount:h2.totalPrice}}});
  assert.equal(rejected.data.code,'HOLD_EXPIRED');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lodging_simulated_payments').get().n,1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,1);
});
test('payment migration additive and fail closed without receipt table',async t=>{
  const f=fixture(t);f.env.LODGING_SIMULATED_PAYMENT_ENABLED='true';
  f.db.exec('DROP TABLE lodging_simulated_payments');
  assert.equal((await f.call('/interop/capabilities')).data.paymentSupported,false);
  f.db.exec(sql('migrations/006_lodging_simulated_payments.sql'));
  f.db.exec(sql('migrations/006_lodging_simulated_payments.sql'));
  assert.equal((await f.call('/interop/capabilities')).data.paymentSupported,true);
});

function originFixture(t){
  const f=fixture(t);let seq=0;const holds=new Map(),calls=[],traces=[];
  const dayA=day(20),dayB=day(21);
  const picks=[{provider:'transport',offerId:'vehicle-a',resourceId:'V-1',startDate:dayA,endDate:dayB,quantity:1,expectedTotalPrice:300000},{provider:'wisata',offerId:'ticket-a',resourceId:'1',startDate:dayA,endDate:dayA,quantity:2,expectedTotalPrice:40000},{provider:'wisata',offerId:'ticket-b',resourceId:'2',startDate:dayB,endDate:dayB,quantity:1,expectedTotalPrice:50000}];
  const controls={reject:null,lost:null,expire:null,priceChange:null,outage:null};
  const adapter=peer=>({async fetch(req){
    const p=new URL(req.url).pathname.split('/api/v1/interop/')[1];
    traces.push({traceparent:req.headers.get('traceparent'),correlation:req.headers.get('X-Correlation-ID')});
    const json=(v,s=200)=>Response.json(v,{status:s});
    if(p==='capabilities')return json({contract:'0.2.0',provider:peer,holds:true,durableStorage:true,holdTtlMinutes:15,paymentSupported:true,paymentMode:'simulated',entityTypes:[peer==='transport'?'vehicle_rental':'tourist_attraction'],requiredCustomerFields:['name','phone','email'],maxQuantity:20});
    if(p==='holds'){
      const b=await req.json(),pick=picks.find(i=>i.offerId===b.offerId);calls.push('hold:'+b.offerId);
      if(controls.reject===b.offerId)return json({code:'NOT_AVAILABLE'},409);
      assert.ok(pick);assert.equal(b.quantity,pick.quantity);
      const h={provider:peer,holdId:'H-'+(++seq),externalRef:b.externalRef,offerId:b.offerId,resourceId:pick.resourceId,startDate:pick.startDate,endDate:pick.endDate,quantity:pick.quantity,totalPrice:pick.expectedTotalPrice+(controls.priceChange===b.offerId?1:0),currency:'IDR',simulation:true,expiresAt:new Date(Date.now()+900000).toISOString(),reservationState:'awaiting_payment',paymentState:'unpaid',withDriver:false};
      holds.set(h.holdId,h);return json(h,201);
    }
    const [,id,action]=p.split('/'),h=holds.get(id);
    if(!h||h.provider!==peer)return json({code:'NOT_FOUND'},404);
    if(action==='release'){calls.push('release:'+h.offerId);h.reservationState='cancelled';return json(h);}
    if(action==='confirm'){
      calls.push('confirm:'+h.offerId);
      const {payment}=await req.json();assert.equal(payment.amount,h.totalPrice);
      if(controls.expire===h.offerId){h.reservationState='expired';return json({code:'HOLD_EXPIRED'},409);}
      Object.assign(h,{reservationState:'reserved',paymentState:'paid',payment,voucher:{code:'V-'+id,bookingId:'V-'+id,vehicleId:h.resourceId,totalPrice:h.totalPrice}});
      if(controls.lost===h.offerId)throw Error('lost response');
      return json(h);
    }
    calls.push('get:'+h.offerId);
    if(controls.outage===peer)throw Error('peer unreachable');
    return json(h);
  }});
  Object.assign(f.env,{HOTEL_ORIGIN_CHECKOUT_ENABLED:'true',TRANSPORT_INTEROP_ENABLED:'true',TRANSPORT_SIMULATED_PAYMENT_ENABLED:'true',
    TRANSPORT_PARTNER_TOKEN:'fixture-transport-token-123456789',TRANSPORT_ORIGIN:'https://jogjatrans-service.jogjawisata.workers.dev',TRANSPORT_SERVICE:adapter('transport'),
    WISATA_INTEROP_CHECKOUT_ENABLED:'true',WISATA_INTEROP_ORIGIN:'https://wisata.example.test',WISATA_PARTNER_TOKEN:'fixture-wisata-token-123456789',WISATA_SERVICE:adapter('wisata')});
  return {...f,picks,holds,calls,traces,controls,db:()=>f.db};
}
test('Hotel origin one payment for three distinct add-ons, restart, replay and payment bypass guard',async t=>{
  const f=originFixture(t),db=f.db(),id='HB-ORIGIN-QA';
  db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
  const {originCheckout,originStatus}=await import('../src/origin-checkout.mjs');
  const booking=db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
  const input={consent:true,method:'qris',addons:f.picks};
  f.controls.lost='ticket-b';
  const result=await originCheckout(f.env,booking,input);
  assert.equal(result.status,'CONFIRMED',JSON.stringify(result));assert.equal(result.order.totalPrice,890000);
  assert.equal(result.order.allocatedTotal,890000);assert.equal(result.order.pendingAllocation,0);
  assert.ok(result.addons.every(i=>i.voucher&&i.paymentState==='paid'));
  assert.equal(new Set([...f.holds.values()].map(h=>h.payment.reference)).size,1);
  assert.equal(db.prepare('SELECT paid_amount FROM bookings WHERE id=?').get(id).paid_amount,500000);
  const before=f.calls.length;
  f.restart();assert.deepEqual(await originStatus(f.env,id),result);
  assert.deepEqual(await originCheckout(f.env,booking,{...input,addons:[...f.picks].reverse()}),result);
  assert.equal(f.calls.length,before);
  await assert.rejects(originCheckout(f.env,booking,{...input,addons:f.picks.slice(0,1)}),{code:'IDEMPOTENCY_CONFLICT'});
});
test('Hotel origin rejects selected unavailable service without room payment; release verified previous hold',async t=>{
  const f=originFixture(t),db=f.db(),id='HB-ORIGIN-FAIL';
  db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
  const {originCheckout}=await import('../src/origin-checkout.mjs');
  f.controls.reject='ticket-a';
  const r=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks.slice(0,2)});
  assert.equal(r.status,'REVIEW_REQUIRED',JSON.stringify(r));assert.equal(r.order.paymentState,'unpaid');
  assert.equal(db.prepare('SELECT payment_status FROM bookings WHERE id=?').get(id).payment_status,'unpaid');
  assert.deepEqual(f.calls,['hold:vehicle-a','hold:ticket-a','release:vehicle-a','get:vehicle-a']);
});

test('owner-only Hotel origin API blocks separate payment, cancellation and legacy checkout',async t=>{
  const f=originFixture(t),email='origin-owner@example.test';
  const room=await f.call('/hotel-bookings',{method:'POST',token:null,body:{hotelId:f.room.hotel_id,roomId:f.room.id,guestName:'Synthetic Owner',guestEmail:email,guestPhone:'0000000000',checkIn:day(20),checkOut:day(22),guests:1,lookupMode:'email'}});
  assert.equal(room.status,201);
  const path='/hotel-bookings/'+room.data.bookingId,auth={token:null,bookingEmail:email};
  const payload={consent:true,method:'qris',addons:f.picks};
  assert.equal((await f.call(path+'/origin-checkout',{method:'POST',token:null,body:payload})).status,403);
  const r=await f.call(path+'/origin-checkout',{...auth,method:'POST',body:payload});
  assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.status,'CONFIRMED');
  assert.equal((await f.call(path+'/pay',{...auth,method:'POST',body:{method:'qris'}})).data.code,'BASKET_EXISTS');
  assert.equal((await f.call(path,{...auth,method:'DELETE',body:{reason:'QA'}})).data.code,'BASKET_EXISTS');
  assert.equal((await f.call(path+'/wisata-checkout',{...auth,method:'POST',body:{}})).data.code,'USE_ORIGIN_CHECKOUT');
  assert.deepEqual((await f.call(path+'/origin-checkout',auth)).data,r.data);
});

test('Hotel unfulfilled refund requires fresh exact evidence and replays without another provider call',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-REFUND-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 const {originCheckout,refundOriginUnfulfilled,originStatus}=await import('../src/origin-checkout.mjs');
 f.controls.expire='ticket-a';
 const r=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks.slice(0,2)});
 assert.equal(r.status,'PARTIAL');
 const failed=r.addons.find(i=>i.provider==='wisata'),confirmed=r.addons.find(i=>i.provider==='transport');
 assert.equal(failed.refundEligible,true);
 await assert.rejects(refundOriginUnfulfilled(f.env,id,{consent:true,itemIds:[confirmed.itemId]}),{code:'REFUND_NOT_ELIGIBLE'});
 const input={consent:true,itemIds:[failed.itemId]};
 const h=[...f.holds.values()].find(h=>h.offerId==='ticket-a');h.totalPrice++;
 await assert.rejects(refundOriginUnfulfilled(f.env,id,input),{code:'REFUND_NOT_ELIGIBLE'});
 assert.equal((await originStatus(f.env,id)).order.refundedTotal,0);h.totalPrice--;
 const before=f.calls.length,result=await refundOriginUnfulfilled(f.env,id,input);
 assert.deepEqual(f.calls.slice(before),['get:ticket-a']);
 assert.equal(result.order.refundedTotal,40000);assert.equal(result.order.pendingAllocation,0);
 assert.equal(result.order.netPaid,800000);
 const after=f.calls.length;
 assert.deepEqual(await refundOriginUnfulfilled(f.env,id,input),result);assert.equal(f.calls.length,after);
 f.restart();assert.deepEqual(await originStatus(f.env,id),result);
});

test('partner cancellation journals legacy and paid refunds, replays and restores inventory',async t=>{
  const f=fixture(t);
  f.env.LODGING_SIMULATED_PAYMENT_ENABLED='true';
  for(const [start,paid,pct] of [[20,false,0],[10,true,100],[2,true,50]]){
    const o=(await f.list(start,start+2)).data.offers[0];
    const h=await f.hold(f.body(o));assert.equal(h.status,201);
    const path='/interop/holds/'+h.data.holdId;
    const confirm={method:'POST',idem:key(),...(paid?{body:{payment:{method:'simulated',reference:key(),amount:o.totalPrice}}}:{})};
    assert.equal((await f.call(path+'/confirm',confirm)).status,200);
    const cancel={method:'POST',idem:key(),body:{reason:'customer_request',refund:{method:'simulated',reference:key()}}};
    f.env.INTEROP_CANCEL_ENABLED='false';
    assert.equal((await f.call(path+'/cancel',cancel)).status,503);
    assert.equal((await f.call('/interop/capabilities')).data.cancelSupported,undefined);
    const before=(await f.call(path)).data;assert.equal(before.reservationState,'reserved');assert.equal(before.paymentState,paid?'paid':'unpaid');
    f.env.INTEROP_CANCEL_ENABLED='true';
    assert.equal((await f.call('/interop/capabilities')).data.cancelSupported,true);
    assert.equal((await f.call(path+'/cancel',{...cancel,token:f.tokens[1]})).status,404);
    const expected={reservationState:'cancelled',paymentState:!paid?'unpaid':pct===100?'refunded':'partially_refunded',refundAmount:paid?Math.round(o.totalPrice*pct/100):0};
    const result=await f.call(path+'/cancel',cancel);
    assert.equal(result.status,200,JSON.stringify(result.data));
    assert.deepEqual(result.data,expected);
    f.restart();
    assert.deepEqual((await f.call(path+'/cancel',cancel)).data,expected);
    assert.equal((await f.call(path+'/cancel',{...cancel,idem:key()})).data.code,'CANCEL_NOT_ALLOWED');
    assert.equal((await f.call(path+'/cancel',{...cancel,body:{...cancel.body,refund:{method:'simulated',reference:key()}}})).data.code,'IDEMPOTENCY_CONFLICT');
    const snapshot=(await f.call(path)).data;
    assert.equal(snapshot.reservationState,'cancelled');assert.equal(snapshot.paymentState,expected.paymentState);assert.equal(snapshot.refundAmount,expected.refundAmount);
    assert.equal(snapshot.voucher,undefined);assert.deepEqual(snapshot.payment,before.payment);if(paid)assert.ok(Number.isFinite(Date.parse(snapshot.payment.paidAt)));
    assert.equal((await f.list(start,start+2)).data.offers[0].remaining,1);
    assert.equal((await f.call(path+'/confirm',confirm)).status,409);
    assert.equal(f.db.prepare('SELECT refund_amount FROM bookings WHERE id=(SELECT booking_id FROM lodging_holds WHERE id=?)').get(h.data.holdId).refund_amount,expected.refundAmount);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lodging_cancellations').get().n,3);
  f.db.exec(sql('migrations/010_lodging_cancellations.sql'));
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lodging_cancellations').get().n,3);
});


test('hotel origin cancellation reuses request after timeout and reverses only verified amount',async t=>{
 const f=fixture(t),db=f.db,id='ORIGIN-CANCEL-QA',iid='item-cancel-fixture';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,check_in_date,check_out_date,total_price,payment_status) VALUES(?,?,?,?,?,?,?,'paid')").run(id,f.room.hotel_id,f.room.id,'Fixture',day(10),day(12),100);
 db.prepare("INSERT INTO hotel_origin_orders(booking_id,fingerprint,state,reference,method,room_total,total,payment_state,updated_ms) VALUES(?,?,'CONFIRMED','PAY-QA','simulated',100,400,'paid',0)").run(id,'fp');
 db.prepare("INSERT INTO hotel_origin_items(booking_id,item_id,provider,offer_id,resource_id,start_date,end_date,quantity,amount,state,hold_id,voucher) VALUES(?,?,'transport','offer','car',?,?,1,300,'CONFIRMED','H-1','{\"code\":\"V-1\"}')").run(id,iid,day(10),day(11));
 const {cancelOriginAddons}=await import('../src/origin-checkout.mjs');
 const d={holdId:'H-1',provider:'transport',externalRef:'JSB-'+iid,offerId:'offer',resourceId:'car',totalPrice:300,startDate:day(10),endDate:day(11),quantity:1,currency:'IDR',simulation:true,reservationState:'reserved',paymentState:'paid',payment:{method:'simulated',reference:'PAY-QA',amount:300},voucher:{code:'V-1'}};
 const calls=[];const client=async()=>({cap:{cancelSupported:true},get:async()=>({...d}),cancel:async(h,k,b)=>{calls.push([h,k,b]);Object.assign(d,{reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:150});if(calls.length===1)throw Error('timeout');return {reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:150};}});
 const input={consent:true,itemIds:[iid]};
 await assert.rejects(cancelOriginAddons(f.env,id,input,{client}),e=>e.code==='CANCEL_DISABLED');
 f.env.HOTEL_ORIGIN_CANCEL_ENABLED='true';
 const first=await cancelOriginAddons(f.env,id,input,{client});assert.equal(first.status,'CANCEL_PENDING');assert.equal(first.order.refundedTotal,0);assert.equal(first.addons[0].voucher,null);
 const second=await cancelOriginAddons(f.env,id,input,{client});assert.equal(second.status,'PARTIALLY_FULFILLED');assert.deepEqual(calls[0],calls[1]);assert.equal(second.order.refundedTotal,150);assert.equal(second.order.allocatedTotal,250);assert.equal(second.order.pendingAllocation,0);assert.equal(second.order.netPaid,250);
 await cancelOriginAddons(f.env,id,input,{client});assert.equal(calls.length,2);
});


test('whole hotel basket cancellation waits for all provider evidence and atomically refunds room',async t=>{
 const f=fixture(t),db=f.db,id='WHOLE-QA',iid='item-whole-fixture';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,check_in_date,check_out_date,total_price,payment_status,paid_amount) VALUES(?,?,?,?,?,?,?,'paid',?)").run(id,f.room.hotel_id,f.room.id,'Fixture',day(10),day(12),100,100);
 db.prepare("INSERT INTO hotel_origin_orders(booking_id,fingerprint,state,reference,method,room_total,total,payment_state,updated_ms) VALUES(?,?,'CONFIRMED','PAY-QA','simulated',100,400,'paid',0)").run(id,'fp');
 db.prepare("INSERT INTO hotel_origin_items(booking_id,item_id,provider,offer_id,resource_id,start_date,end_date,quantity,amount,state,hold_id,voucher) VALUES(?,?,'transport','offer','car',?,?,1,300,'CONFIRMED','H-1','{\"code\":\"V-1\"}')").run(id,iid,day(10),day(11));
 const {cancelWholeOrigin}=await import('../src/origin-checkout.mjs');
 const d={holdId:'H-1',provider:'transport',externalRef:'JSB-'+iid,offerId:'offer',resourceId:'car',totalPrice:300,startDate:day(10),endDate:day(11),quantity:1,currency:'IDR',simulation:true,reservationState:'reserved',paymentState:'paid',payment:{method:'simulated',reference:'PAY-QA',amount:300},voucher:{code:'V-1'}};
 let supported=false,posts=0;
 const client=async()=>({cap:{cancelSupported:supported},get:async()=>({...d}),cancel:async()=>{posts++;Object.assign(d,{reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:150});return {reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:150};}});
 f.env.HOTEL_ORIGIN_CANCEL_ENABLED='true';
 const input={consent:true,cancelAll:true};
 const first=await cancelWholeOrigin(f.env,id,input,{client});assert.equal(first.status,'CANCEL_PENDING');assert.equal(posts,0);assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(id).status,'confirmed');
 supported=true;
 const done=await cancelWholeOrigin(f.env,id,input,{client});assert.equal(done.status,'CANCELLED');assert.equal(done.orderStatus,'cancelled');assert.equal(done.order.canonical.paymentState,'partially_refunded');assert.equal(done.addons[0].canonical.reservationState,'cancelled');assert.equal(done.addons[0].canonical.refundState,'done');assert.equal(done.order.refundedTotal,250);assert.equal(done.order.allocatedTotal,150);assert.equal(done.order.pendingAllocation,0);
 assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(id).status,'cancelled');
 assert.deepEqual(await cancelWholeOrigin(f.env,id,input,{client}),done);assert.equal(posts,1);
});

test('canonical order and sync evidence stay separate from uncertain outcomes',async()=>{
 const {canonicalOrderStatus}=await import('../src/origin-checkout.mjs');
 assert.equal(canonicalOrderStatus('PARTIAL',[{state:'CONFIRM_UNKNOWN'}]),'pending_confirmation');
 assert.equal(canonicalOrderStatus('PARTIAL',[{state:'CONFIRM_FAILED'}]),'partially_fulfilled');
 const {bookingSyncView}=await import('../src/booking-events.mjs');
 const env={BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_SYNC_ENABLED:'true',DB:{prepare(){return {bind(scope){assert.equal(scope,'staging');return {all:async()=>({results:[{provider:'transport',sync_state:'current',last_success_ms:1000},{provider:'wisata',sync_state:'failed',last_success_ms:1000}]})}}}}}};
 const result=await bookingSyncView(env,{clock:()=>300000});assert.equal(result.transport.syncState,'lagging');assert.equal(result.wisata.syncState,'failed');
 assert.deepEqual(await bookingSyncView({...env,BOOKING_EVENT_SYNC_ENABLED:'false'}),{});
});

test('failed first paid line does not prevent confirmation of remaining paid holds',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-CONTINUE-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 const {originCheckout}=await import('../src/origin-checkout.mjs');
 f.controls.expire='vehicle-a';
 const result=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks});
 assert.equal(result.status,'PARTIAL');assert.equal(result.addons.filter(x=>x.state==='CONFIRMED').length,2);
 assert.equal(result.addons.find(x=>x.provider==='transport').state,'CONFIRM_FAILED');
 assert.equal(f.calls.filter(x=>x.startsWith('confirm:')).length,3);
 assert.equal(new Set([...f.holds.values()].filter(x=>x.payment).map(x=>x.payment.reference)).size,1);
});


test('automatic recovery has durable deadline, two-minute cadence and no repeat refund',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-AUTO-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 const {originCheckout,scheduledOriginRecovery}=await import('../src/origin-checkout.mjs');
 f.controls.expire='ticket-a';
 const view=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks.slice(0,2)});
 assert.equal(view.status,'PARTIAL');
 const job=db.prepare('SELECT * FROM hotel_origin_recovery WHERE booking_id=?').get(id);
 assert.equal(job.deadline_ms-job.started_ms,1800000);
 assert.equal(job.next_attempt_ms-job.started_ms,120000);
 const before=f.calls.length;
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job.next_attempt_ms})).status,'disabled');
 Object.assign(f.env,{HOTEL_ORIGIN_RECOVERY_ENABLED:'true',BOOKING_EVENT_SCOPE:'staging'});
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job.next_attempt_ms-1})).processed,0);
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job.next_attempt_ms})).processed,1);
 assert.equal(db.prepare('SELECT state FROM hotel_origin_recovery WHERE booking_id=?').get(id).state,'done');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM hotel_origin_refunds WHERE booking_id=?').get(id).n,1);
 assert.ok(f.calls.slice(before).every(x=>x.startsWith('get:')));
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job.next_attempt_ms+120000})).processed,0);
});


test('automatic hotel recovery deadline escalates without guessing refund or payment failure',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-DEADLINE-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 const {originCheckout,scheduledOriginRecovery}=await import('../src/origin-checkout.mjs');
 f.controls.expire='ticket-a';
 await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks.slice(0,2)});
 const j=db.prepare('SELECT * FROM hotel_origin_recovery WHERE booking_id=?').get(id);
 Object.assign(f.env,{HOTEL_ORIGIN_RECOVERY_ENABLED:'true',BOOKING_EVENT_SCOPE:'staging'});
 const before=f.calls.length;
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>j.deadline_ms})).processed,0);
 assert.equal(db.prepare('SELECT state FROM hotel_origin_recovery WHERE booking_id=?').get(id).state,'manual_required');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM hotel_origin_refunds WHERE booking_id=?').get(id).n,0);
 assert.equal(f.calls.length,before);
 assert.equal(db.prepare('SELECT payment_state FROM hotel_origin_orders WHERE booking_id=?').get(id).payment_state,'paid');
});

test('E6: a lost confirmation survives a peer outage and the next scheduled read reconciles it',async t=>{
 const f=originFixture(t),id='HB-E6-OUTAGE-QA';
 let db=f.db();
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 const {originCheckout,scheduledOriginRecovery,originStatus}=await import('../src/origin-checkout.mjs');
 const booking=db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
 const input={consent:true,method:'qris',addons:f.picks.slice(0,2)};
 Object.assign(f.controls,{lost:'ticket-a',outage:'wisata'});
 const first=await originCheckout(f.env,booking,input);
 assert.equal(first.orderStatus,'pending_confirmation');
 assert.equal(first.order.paymentState,'paid');
 assert.equal(first.addons.find(x=>x.provider==='wisata').state,'CONFIRM_UNKNOWN');
 const before=f.calls.length;
 f.restart();
 db=f.db();
 const job=()=>db.prepare('SELECT * FROM hotel_origin_recovery WHERE booking_id=?').get(id);
 Object.assign(f.env,{HOTEL_ORIGIN_RECOVERY_ENABLED:'true',BOOKING_EVENT_SCOPE:'staging'});
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job().next_attempt_ms})).processed,1);
 assert.equal(job().state,'pending');
 assert.equal(job().attempts,1);
 assert.equal((await originStatus(f.env,id)).orderStatus,'pending_confirmation');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM hotel_origin_refunds WHERE booking_id=?').get(id).n,0);
 f.controls.outage=null;
 assert.equal((await scheduledOriginRecovery(f.env,{clock:()=>job().next_attempt_ms})).processed,1);
 assert.equal(job().state,'done');
 assert.equal(job().attempts,2);
 const recovered=await originStatus(f.env,id);
 assert.equal(recovered.status,'CONFIRMED');
 assert.equal(recovered.order.paymentReference,first.order.paymentReference);
 assert.equal(recovered.order.allocatedTotal,recovered.order.totalPrice);
 assert.deepEqual(await originCheckout(f.env,booking,input),recovered);
 assert.equal(f.calls.filter(x=>x==='confirm:ticket-a').length,1);
 assert.ok(f.calls.slice(before).every(x=>x==='get:ticket-a'));
});


test('new opt-in origin correlation and payment reference survive replay without changing legacy orders',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-CORRELATION-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 f.env.INTEROP_CORRELATION_ENABLED='true';
 const {originCheckout,originStatus}=await import('../src/origin-checkout.mjs');
 const b=db.prepare('SELECT * FROM bookings WHERE id=?').get(id),input={consent:true,method:'qris',addons:f.picks};
 const view=await originCheckout(f.env,b,input);
 assert.equal(view.status,'CONFIRMED');assert.equal(view.order.correlationId,'STY-'+id);assert.equal(view.order.paymentReference,'PAY-STY-'+id);
 assert.deepEqual([...f.holds.values()].map(h=>h.externalRef).sort(),[1,2,3].map(n=>'STY-'+id+'-L'+n));
 assert.ok(f.traces.length>=6);assert.ok(f.traces.every(x=>x.correlation==='STY-'+id&&/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/.test(x.traceparent)));
 assert.equal(new Set(f.traces.map(x=>x.traceparent.split('-')[1])).size,1);
 assert.equal(new Set(f.traces.map(x=>x.traceparent.split('-')[2])).size,f.traces.length);
 f.env.INTEROP_CORRELATION_ENABLED='false';
 assert.deepEqual(await originCheckout(f.env,b,input),view);assert.deepEqual(await originStatus(f.env,id),view);
});

test('traceparent parsing rejects invalid and all-zero identifiers',async()=>{
 const {parseTraceparent}=await import('../src/trace-context.mjs');
 assert.equal(parseTraceparent('00-'+'0'.repeat(32)+'-'+'1'.repeat(16)+'-01'),null);
 assert.equal(parseTraceparent('00-'+'1'.repeat(32)+'-'+'0'.repeat(16)+'-01'),null);
 assert.equal(parseTraceparent('ff-'+'1'.repeat(32)+'-'+'1'.repeat(16)+'-01'),null);
 assert.deepEqual(parseTraceparent('00-'+'1'.repeat(32)+'-'+'2'.repeat(16)+'-01'),{traceId:'1'.repeat(32),flags:'01'});
});

test('cancelSupported is not advertised before the cancellation wire migration',async t=>{
 const f=fixture(t);f.env.INTEROP_CANCEL_ENABLED='true';
 f.db.exec('DROP TRIGGER lodging_cancel_wire_v1; DROP TABLE lodging_cancel_wire;');
 assert.equal((await f.call('/interop/capabilities')).data.cancelSupported,undefined);
 f.db.exec(sql('migrations/016_lodging_cancel_wire.sql'));
 f.db.exec(sql('migrations/016_lodging_cancel_wire.sql'));
 assert.equal((await f.call('/interop/capabilities')).data.cancelSupported,true);
});

test('canonical log endpoint validates token, sanitizes, paginates, exports CSV and prunes aged evidence',async t=>{
 const f=fixture(t),secret=key()+key();
 Object.assign(f.env,{INTEROP_LOG_ENABLED:'true',INTEROP_LOG_READ_TOKEN:secret});
 const {recordLog,pruneLog,logPage,incomingTrace}=await import('../src/interop-log.mjs');
 const trace={traceId:'a'.repeat(32)};
 for(let i=0;i<3;i++)await recordLog(f.env,{peer:'transport',op:'CANCEL',status:200,data:{reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:25,customer:{name:'PRIVATE-NAME'},token:'PRIVATE-TOKEN'},trace,correlation:'STY-HB-TEST'});
 assert.equal((await f.call('/interop/log')).status,401);
 const first=await f.call('/interop/log?correlationId=STY-HB-TEST&limit=1',{token:secret});assert.equal(first.status,200);assert.equal(first.data.logs.length,1);assert.ok(first.data.hasMore);assert.equal(first.data.logs[0].after_json.refundAmount,25);assert.ok(!JSON.stringify(first.data).includes('PRIVATE'));
 const second=await f.call('/interop/log?limit=1&after='+first.data.nextCursor,{token:secret});assert.equal(second.status,200);assert.notEqual(second.data.nextCursor,first.data.nextCursor);
 const csv=await worker.fetch(new Request('https://local.example/api/v1/interop/log',{headers:{Authorization:'Bearer '+secret,Accept:'text/csv'}}),f.env,{waitUntil(){}});
 assert.equal(csv.status,200);assert.match(await csv.text(),/log_id,correlation_id,trace_id/);
 assert.equal((await f.call('/interop/log?limit=1001',{token:secret})).status,400);
 f.env.BOOKING_EVENT_FEED_KEYS='transport:'+secret;assert.equal((await f.call('/interop/log',{token:secret})).status,401);
 f.db.exec("UPDATE interop_log SET created_at='2000-01-01T00:00:00.000Z' WHERE seq=1");await pruneLog(f.env);
 assert.equal(f.db.prepare('SELECT COUNT(*) n FROM interop_log').get().n,2);
 assert.equal(incomingTrace(new Request('https://local.example',{headers:{traceparent:'invalid'}})).replaced,true);
});

test('provider cancellation monitor joins canonical correlation through owned hold, retains receipt evidence and rejects partner reader',async t=>{
 const f=fixture(t),secret=key()+key(),correlation='TRN-RT-'+key().slice(0,16);
 f.db.prepare("UPDATE api_clients SET name='JogjaTrans' WHERE token_hash=?").run(createHash('sha256').update(f.tokens[0]).digest('hex'));
 Object.assign(f.env,{INTEROP_LOG_ENABLED:'true',INTEROP_LOG_READ_TOKEN:secret,INTEROP_CANCEL_ENABLED:'true'});
 const o=(await f.list()).data.offers[0],h=await f.hold({...f.body(o),externalRef:correlation+'-L1'});
 assert.equal(h.status,201);
 const path='/interop/holds/'+h.data.holdId;
 assert.equal((await f.call(path+'/confirm',{method:'POST',idem:key()})).status,200);
 assert.equal((await f.call(path+'/cancel',{method:'POST',idem:key(),body:{reason:'customer_request',refund:{method:'simulated',reference:key()}}})).status,200);
 const log=await f.call('/interop/log?correlationId='+correlation,{token:secret});
 assert.equal(log.status,200);assert.ok(log.data.logs.some(r=>r.operation==='CANCEL'&&r.after_json.refundAmount===0));
 assert.equal((await f.call('/interop/log')).status,401);
});

test('one-rupiah price drift stops payment and verifies release of the actual unpaid hold',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-PRICE-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 f.controls.priceChange='ticket-a';
 const {originCheckout}=await import('../src/origin-checkout.mjs');
 const view=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks});
 assert.equal(view.status,'REVIEW_REQUIRED',JSON.stringify(view));assert.equal(view.order.paymentState,'unpaid');
 assert.ok(view.addons.some(x=>x.errorCode==='OFFER_CHANGED'&&x.state==='RELEASED'));
 assert.ok([...f.holds.values()].every(h=>h.reservationState==='cancelled'&&h.paymentState==='unpaid'));
 assert.ok(!f.calls.some(x=>x.startsWith('confirm:')));
 assert.equal(db.prepare('SELECT payment_status FROM bookings WHERE id=?').get(id).payment_status,'unpaid');
});

test('explicit hotel review retry archives unpaid attempt, rotates correlation and permits primary-only',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-REVIEW-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 Object.assign(f.env,{HOTEL_ORIGIN_REVIEW_RETRY_ENABLED:'true',INTEROP_CORRELATION_ENABLED:'true'});
 const {originCheckout}=await import('../src/origin-checkout.mjs'),b=db.prepare('SELECT * FROM bookings WHERE id=?').get(id);
 const input={consent:true,method:'qris',addons:f.picks.slice(0,2)};
 f.controls.priceChange='ticket-a';
 const first=await originCheckout(f.env,b,input);
 assert.equal(first.status,'REVIEW_REQUIRED');
 assert.equal(first.addons.find(i=>i.errorCode==='OFFER_CHANGED').observedTotalPrice,40001);
 assert.equal(first.addons.find(i=>i.errorCode==='OFFER_CHANGED').reviewSelection.expectedTotalPrice,40001);
 assert.equal(first.order.reviewMethod,'qris');
 const retry={consent:true,method:'qris',addons:[],retryFrom:first.order.reviewToken,reviewConsent:true};
 const before=f.calls.length;
 await assert.rejects(originCheckout(f.env,b,{...retry,reviewConsent:false}),{code:'REVIEW_CONSENT_REQUIRED'});
 assert.equal(f.calls.length,before);
 const last=await originCheckout(f.env,b,retry);
 assert.equal(last.status,'CONFIRMED');assert.equal(last.order.totalPrice,500000);assert.deepEqual(last.addons,[]);
 assert.equal(last.order.correlationId,'STY-'+id+'-R2');
 assert.equal(f.calls.length,before);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM hotel_origin_review_history WHERE booking_id=?').get(id).n,1);
 assert.deepEqual(await originCheckout(f.env,b,retry),last);
 assert.equal(f.calls.length,before);
 await assert.rejects(originCheckout(f.env,b,{...retry,addons:input.addons}),{code:'IDEMPOTENCY_CONFLICT'});
});

test('partial paid hotel basket cancels only verified remaining services after failed line refunded',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-PARTIAL-CANCEL-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 Object.assign(f.env,{HOTEL_ORIGIN_CANCEL_ENABLED:'true'});
 const {originCheckout,refundOriginUnfulfilled,cancelWholeOrigin}=await import('../src/origin-checkout.mjs');
 f.controls.expire='ticket-a';
 const first=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks.slice(0,2)});
 const failed=first.addons.find(i=>i.state==='CONFIRM_FAILED');
 let posts=0;
 const client=async()=>({cap:{cancelSupported:true},get:async id=>({...f.holds.get(id)}),cancel:async id=>{posts++;const h=f.holds.get(id);Object.assign(h,{reservationState:'cancelled',paymentState:'partially_refunded',refundAmount:h.totalPrice/2});return {...h};}});
 await assert.rejects(cancelWholeOrigin(f.env,id,{consent:true,cancelAll:true},{client}),{code:'PRIMARY_CANCEL_NOT_ALLOWED'});
 assert.equal(posts,0);
 await refundOriginUnfulfilled(f.env,id,{consent:true,itemIds:[failed.itemId]});
 const done=await cancelWholeOrigin(f.env,id,{consent:true,cancelAll:true},{client});
 assert.equal(done.status,'CANCELLED');assert.ok(!done.order.cancelAllEligible);assert.equal(done.order.refundedTotal,690000);assert.equal(done.order.pendingAllocation,0);assert.equal(done.order.netPaid,150000);
 assert.deepEqual(await cancelWholeOrigin(f.env,id,{consent:true,cancelAll:true},{client}),done);assert.equal(posts,1);
});

test('primary payment failure rolls back both receipts and releases all partner holds',async t=>{
 const f=originFixture(t),db=f.db(),id='HB-PRIMARY-FAIL-QA';
 db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run(id,f.room.hotel_id,f.room.id,'Synthetic','demo@example.test','0000000000',day(20),day(22),500000);
 db.exec("CREATE TRIGGER qa_reject_origin_payment AFTER UPDATE OF payment_state ON hotel_origin_orders WHEN NEW.payment_state='paid' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
 const {originCheckout}=await import('../src/origin-checkout.mjs');
 const out=await originCheckout(f.env,db.prepare('SELECT * FROM bookings WHERE id=?').get(id),{consent:true,method:'qris',addons:f.picks});
 assert.equal(out.status,'REVIEW_REQUIRED');assert.equal(out.order.paymentState,'unpaid');
 assert.ok(out.addons.every(i=>i.state==='RELEASED'));assert.ok(!f.calls.some(x=>x.startsWith('confirm:')));
 assert.equal(db.prepare('SELECT payment_status FROM bookings WHERE id=?').get(id).payment_status,'unpaid');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM hotel_origin_recovery WHERE booking_id=?').get(id).n,0);
});

test('canonical event capability requires dedicated reader and ready journal',async t=>{
 const f=fixture(t),reader=key();
 f.env.BOOKING_EVENT_FEED_KEYS='transport:'+reader;
 assert.equal((await f.call('/interop/capabilities')).data.bookingEvents,undefined);
 f.env.BOOKING_EVENT_CANONICAL_ENABLED='true';
 const cap=await f.call('/interop/capabilities');
 assert.equal(cap.data.contract,'0.2.0');assert.equal(cap.data.bookingEvents,true);
 assert.equal((await f.call('/interop/booking-events',{token:reader})).status,200);
 assert.equal((await f.call('/interop/capabilities',{token:reader})).status,401);
 assert.equal((await f.call('/interop/booking-events')).status,401);
 f.env.BOOKING_EVENT_FEED_KEYS='transport:'+f.tokens[0];
 assert.equal((await f.call('/interop/capabilities')).data.bookingEvents,undefined);
 assert.equal((await f.call('/interop/booking-events')).status,401);
 f.env.BOOKING_EVENT_FEED_KEYS='transport:'+reader+',wisata:'+reader;
 assert.equal((await f.call('/interop/capabilities')).data.bookingEvents,undefined);
 f.env.BOOKING_EVENT_FEED_KEYS='transport:'+reader;
 f.db.exec('DROP TABLE canonical_booking_event_outbox');
 assert.equal((await f.call('/interop/capabilities')).data.bookingEvents,undefined);
});


test('30 concurrent partner holds cannot oversell the last room',async t=>{
 const f=fixture(t),offer=(await f.list(60,62)).data.offers[0];
 assert.equal(offer.remaining,1);
 const responses=await Promise.all(Array.from({length:30},()=>f.hold(f.body(offer))));
 const winners=responses.filter(x=>x.status===201);
 assert.equal(winners.length,1);
 assert.equal(responses.filter(x=>x.status===409&&x.data.code==='NOT_AVAILABLE').length,29);
 assert.equal((await f.list(60,62)).data.offers.length,0);
 assert.equal((await f.call('/interop/holds/'+winners[0].data.holdId+'/release',{method:'POST',idem:key()})).status,200);
 assert.equal((await f.list(60,62)).data.offers[0].remaining,1);
});

async function runCanonical(checker,base,tokenA,tokenB,eventToken,entity){
 const {spawn}=await import('node:child_process');
 const origin=new URL(base);
 assert.equal(origin.protocol,'http:');assert.equal(origin.hostname,'127.0.0.1');
 for(const readOnly of [true,false]){
  const args=[checker,'--base',origin.origin,'--fixture','--token',tokenA,'--token2',tokenB,'--event-token',eventToken,'--entity',entity,'--region','diy:kabupaten-sleman','--start',new Date(Date.now()+95*86400000).toISOString().slice(0,10),...(readOnly?['--read-only']:['--staging-ack',origin.origin,'--confirm'])];
  const out=await new Promise((resolve,reject)=>{
   const child=spawn(process.execPath,args,{stdio:['ignore','pipe','pipe']});let output='';
   child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
   child.on('error',reject);child.on('close',status=>resolve({status,output}));
  });
  console.log(out.output);assert.equal(out.status,0,out.output);
  if(!readOnly)assert.match(out.output,/\b0 failed, 0 skipped\b/);
 }
}

test('canonical external checker on disposable hotel fixture',{skip:!process.env.CANONICAL_CHECKER},async t=>{
 const {createServer}=await import('node:http');
 const f=fixture(t),eventToken=key();
 Object.assign(f.env,{LODGING_SIMULATED_PAYMENT_ENABLED:'true',INTEROP_CANCEL_ENABLED:'true',BOOKING_EVENT_CANONICAL_ENABLED:'true',BOOKING_EVENT_FEED_KEYS:'transport:'+eventToken});
 const server=createServer(async(req,res)=>{
  try{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const body=Buffer.concat(chunks);
   const response=await worker.fetch(new Request('http://127.0.0.1'+req.url,{method:req.method,headers:req.headers,...(body.length?{body}:{})}),f.env,{waitUntil(){}});
   res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch(e){res.writeHead(500);res.end(JSON.stringify({code:'FIXTURE_ERROR',message:String(e)}));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{await runCanonical(process.env.CANONICAL_CHECKER,'http://127.0.0.1:'+server.address().port,f.tokens[0],f.tokens[1],eventToken,'lodging');}
 finally{await new Promise(resolve=>server.close(resolve));}
});
