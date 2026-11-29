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
  async function call(path,{method='GET',token=tokens[0],body,idem,raw,contentType='application/json'}={}){
    const headers={};if(token)headers.Authorization='Bearer '+token;
    if(idem)headers['Idempotency-Key']=idem;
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
  assert.equal(paid.status,200,JSON.stringify(paid.data));assert.equal(paid.data.paymentState,'paid');assert.deepEqual(paid.data.payment,pay.payment);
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
  assert.deepEqual((await f.call(path)).data.payment,pay.payment);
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
