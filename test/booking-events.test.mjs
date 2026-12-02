import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../src/worker.mjs';
test('hotel booking outbox is transactional, scoped, paginated and excludes PII',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../db/seed.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../db/migrations/005_booking_events.sql',import.meta.url),'utf8'));
 const room=db.prepare('SELECT id,hotel_id FROM rooms LIMIT 1').get();
 const key='local-hotel-event-test-credential-123456789';
 const env={BOOKING_EVENT_FEED_KEYS:'transport:'+key,DB:{prepare(sql){return {bind(...args){return {all:async()=>({results:db.prepare(sql).all(...args)})}}}}}};
 const feed=async(q='',token=key)=>{const r=await worker.fetch(new Request('https://hotel.example/api/v1/interop/booking-events'+q,{headers:token?{Authorization:'Bearer '+token}:{}}),env,{});return {status:r.status,data:await r.json()}};
 const insert=()=>db.prepare("INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_email,guest_phone,check_in_date,check_out_date,total_price) VALUES(?,?,?,?,?,?,?,?,?)").run('PRIVATE-BOOKING',room.hotel_id,room.id,'Private guest','private@example.test','081234567890','2027-01-01','2027-01-03',50000);
 db.exec('BEGIN');insert();db.exec('ROLLBACK');
 assert.deepEqual((await feed()).data.events,[]);
 insert();
 db.exec("UPDATE bookings SET payment_status='paid' WHERE id='PRIVATE-BOOKING'");
 db.exec("UPDATE bookings SET payment_status='paid' WHERE id='PRIVATE-BOOKING'");
 db.exec("UPDATE bookings SET status='cancelled' WHERE id='PRIVATE-BOOKING'");
 const {status,data}=await feed();assert.equal(status,200);assert.equal(data.events.length,3);
 assert.deepEqual(data.events.map(e=>e.status),['confirmed','confirmed','cancelled']);
 assert.equal(data.events[1].paymentState,'paid');
 assert.equal(data.events[0].quantity,1);assert.equal(data.events[0].endDate,'2027-01-03');
 for(const privateValue of ['PRIVATE-BOOKING','Private guest','private@example.test','081234567890'])assert.ok(!JSON.stringify(data).includes(privateValue));
 assert.deepEqual((await feed()).data,data);
 const page=(await feed('?limit=1')).data;assert.equal(page.hasMore,true);
 assert.equal((await feed('?after='+page.nextCursor)).data.events.length,2);
 assert.equal((await feed('','')).status,401);assert.equal((await feed('?after=-1')).status,400);
 assert.equal((await feed('?limit=101')).status,400);
 const trip='local-itinerary-event-test-key-123456789';
 env.BOOKING_EVENT_FEED_KEYS='transport:'+key+',itinerary:'+trip;
 assert.equal((await feed('',trip)).status,200);
 env.BOOKING_EVENT_FEED_KEYS='transport:'+key+',itinerary:'+key;
 assert.equal((await feed('',key)).status,401);
});

import {syncPeerEvents,listBookingEvents} from '../src/booking-events.mjs';
test('Hotel receives peer events with scoped cursor, replay safety and no inventory mutation',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const d1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:d1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_TRANSPORT_TOKEN:'local-event-fixture-only-transport-123456789'};
 const event={eventId:'transport:1',sequence:1,provider:'transport',type:'booking.created',resourceId:'MOTOR-QA',visitDate:'2027-01-01',endDate:'2027-01-02',quantity:1,status:'recorded',occurredAt:'2026-11-29T06:00:00.000Z',customerName:'Do not store'};
 const first=await syncPeerEvents(env,'transport',async(url,init)=>{assert.equal(new URL(url).origin,'https://jogjatrans-interop-02.jogjawisata.workers.dev');assert.equal(init.redirect,'error');return Response.json({events:[event],nextCursor:1,hasMore:false});});
 assert.equal(first.nextCursor,1);
 const repeat=await syncPeerEvents(env,'transport',async url=>{assert.equal(new URL(url).searchParams.get('after'),'1');return Response.json({events:[],nextCursor:1,hasMore:false});});
 assert.equal(repeat.received,0);
 await assert.rejects(syncPeerEvents(env,'transport',async()=>Response.json({events:[{...event,eventId:'wisata:2',sequence:2}],nextCursor:2,hasMore:false})));
 const inbox=await listBookingEvents(env);assert.equal(inbox.events.length,1);assert.ok(!JSON.stringify(inbox).includes('Do not store'));
 const canonical={...event,sequence:2,eventId:'transport:2',schemaVersion:'1',type:'booking.changed',status:'cancelled',previousStatus:'reserved',paymentState:'partially_refunded'};
 await syncPeerEvents(env,'transport',async()=>Response.json({events:[canonical],nextCursor:2,hasMore:false}));
 const stored=await listBookingEvents(env);
 assert.ok(stored.events.some(e=>e.schemaVersion==='1'&&e.paymentState==='partially_refunded'));
 for(const bad of [{schemaVersion:'2'},{status:'confirmed'},{paymentState:'reserved'}]){
  await assert.rejects(syncPeerEvents(env,'transport',async()=>Response.json({events:[{...canonical,sequence:3,eventId:'transport:3',...bad}],nextCursor:3,hasMore:false})));
 }
 await syncPeerEvents(env,'transport',async url=>{assert.equal(new URL(url).searchParams.get('after'),'2');return Response.json({events:[],nextCursor:2,hasMore:false});});
 // A concurrent sync commits sequence 4 after our cursor read. Sequence 3 must roll back on conflict.
 await assert.rejects(syncPeerEvents(env,'transport',async()=>{
  const concurrent={...canonical,sequence:4,eventId:'transport:4'};
  db.prepare('INSERT INTO booking_event_inbox(scope,provider,sequence,payload) VALUES(?,?,?,?)').run('staging','transport',4,JSON.stringify(concurrent));
  return Response.json({events:[{...canonical,sequence:3,eventId:'transport:3'},{...concurrent,paymentState:'refunded'}],nextCursor:4,hasMore:false});
 }));
 assert.equal(db.prepare("SELECT COUNT(*) n FROM booking_event_inbox WHERE sequence=3").get().n,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM bookings').get().n,0);
 assert.equal((await listBookingEvents({...env,BOOKING_EVENT_SCOPE:'production'})).events.length,0);
});

test('hotel catalogue invalidation covers room price, stock, details and rollback independently',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../db/seed.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../db/migrations/008_catalog_events.sql',import.meta.url),'utf8'));
 const room=db.prepare('SELECT id,hotel_id,price_per_night,total_units FROM rooms LIMIT 1').get();
 const key='local-hotel-catalog-test-credential-123456789';
 const env={BOOKING_EVENT_FEED_KEYS:'transport:'+key,DB:{prepare(sql){return {bind(...args){return {all:async()=>({results:db.prepare(sql).all(...args)})}}}}}};
 const feed=async(path='catalog-events',q='',token=key)=>{
  const r=await worker.fetch(new Request('https://hotel.example/api/v1/interop/'+path+q,{headers:token?{Authorization:'Bearer '+token}:{}}),env,{});
  return {status:r.status,data:await r.json(),cache:r.headers.get('Cache-Control')};
 };
 let cursor=0;
 for(let page=0;page<100;page++){
  const initial=await feed('catalog-events','?after='+cursor+'&limit=50');
  assert.equal(initial.status,200);
  assert.ok(initial.data.nextCursor>=cursor);
  if(initial.data.hasMore)assert.ok(initial.data.nextCursor>cursor);
  cursor=initial.data.nextCursor;
  if(!initial.data.hasMore)break;
  assert.ok(page<99,'Seed catalogue exceeds test pagination bound');
 }
 const query='?after='+cursor;
 db.exec('BEGIN');db.prepare('UPDATE rooms SET price_per_night=price_per_night+1 WHERE id=?').run(room.id);db.exec('ROLLBACK');
 assert.deepEqual((await feed('catalog-events',query)).data.events,[]);
 db.prepare('UPDATE rooms SET price_per_night=price_per_night+1 WHERE id=?').run(room.id);
 db.prepare('UPDATE rooms SET total_units=total_units+1 WHERE id=?').run(room.id);
 db.prepare('UPDATE rooms SET description=description||? WHERE id=?').run(' QA-detail',room.id);
 db.prepare('UPDATE rooms SET total_units=total_units WHERE id=?').run(room.id);
 const result=await feed('catalog-events',query);
 assert.equal(result.status,200);assert.equal(result.cache,'no-store');
 assert.deepEqual(result.data.events.map(e=>[e.type,e.resourceId,e.priceChanged,e.capacityChanged]),[
  ['catalog.changed',room.id,true,false],['catalog.changed',room.id,false,true],['catalog.changed',room.id,false,false]
 ]);
 assert.ok(!JSON.stringify(result).includes('QA-detail'));
 assert.deepEqual((await feed('catalog-events',query)).data,result.data);
 assert.equal((await feed('catalog-events','?limit=101')).status,400);
 assert.equal((await feed('catalog-events','','')).status,401);
 assert.deepEqual((await feed('booking-events')).data.events,[]);
});

import {syncPeerCatalog,listCatalogEvents} from '../src/booking-events.mjs';
test('Hotel catalogue consumer uses independent scoped cursor and atomic replay validation',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return{bind(...args){return{first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 const env={DB:D1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_WISATA_TOKEN:'local-event-fixture-wisata-123456789',CATALOG_EVENT_SYNC_ENABLED:'true'};
 const e={eventId:'wisata:catalog:1',sequence:1,provider:'wisata',type:'catalog.changed',resourceId:'12',priceChanged:true,capacityChanged:false,occurredAt:'2026-11-29T06:00:00.000Z'};
 const page=(events,nextCursor)=>Response.json({events,nextCursor,hasMore:false});
 assert.equal((await syncPeerCatalog({...env,CATALOG_EVENT_SYNC_ENABLED:'false'},'wisata',()=>{throw Error('Unexpected fetch')})).status,'disabled');
 assert.equal((await syncPeerCatalog(env,'wisata',async url=>{assert.ok(url.endsWith('/catalog-events?limit=50&after=0'));return page([{...e,private:'discard'}],1);})).nextCursor,1);
 assert.equal((await syncPeerCatalog(env,'wisata',async url=>{assert.ok(url.endsWith('after=1'));return page([],1);})).received,0);
 const e2={...e,eventId:'wisata:catalog:2',sequence:2};
 await assert.rejects(syncPeerCatalog(env,'wisata',async()=>page([{...e2,priceChanged:1}],2)));
 await assert.rejects(syncPeerCatalog(env,'wisata',async()=>{db.prepare('INSERT INTO catalog_event_inbox(scope,provider,sequence,payload) VALUES(?,?,?,?)').run('staging','wisata',2,JSON.stringify(e2));return page([{...e2,priceChanged:false},{...e2,eventId:'wisata:catalog:3',sequence:3}],3);}));
 const stored=(await listCatalogEvents(env)).events;assert.equal(stored.length,2);assert.ok(!JSON.stringify(stored).includes('discard'));
 assert.equal((await listCatalogEvents({...env,BOOKING_EVENT_SCOPE:'production'})).events.length,0);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_event_inbox').get().n,0);
});

import {catalogueRevisions} from '../src/booking-events.mjs';
test('public catalogue revisions expose only current scope counters',async()=>{
 const db={prepare(sql){assert.ok(sql.includes('catalog_event_inbox'));return {bind(scope,peer){assert.equal(scope,'staging');return {first:async()=>({cursor:peer==='wisata'?9:3})}}}}};
 assert.deepEqual(await catalogueRevisions({DB:db,BOOKING_EVENT_SCOPE:'staging',CATALOG_EVENT_SYNC_ENABLED:'true'}),{enabled:true,revisions:{transport:3,wisata:9}});
 assert.deepEqual(await catalogueRevisions({DB:db,BOOKING_EVENT_SCOPE:'production'}),{enabled:false,revisions:{transport:0,wisata:0}});
});

import {scheduledBookingEvents,eventSyncDelay} from '../src/booking-events.mjs';
test('scheduled event sync is opt-in, persists backoff, and recovers without advancing a failed cursor',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 let now=1000000,calls=0,fail=true;
 const env={DB:D1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_TRANSPORT_TOKEN:'local-event-fixture-transport-123456789'};
 const fetcher=async url=>{calls++;assert.equal(new URL(url).searchParams.get('after'),'0');if(fail)throw Error('offline');return Response.json({events:[],nextCursor:0,hasMore:false});};
 const options={clock:()=>now,fetcher};
 assert.equal((await scheduledBookingEvents(env,options)).status,'disabled');assert.equal(calls,0);
 env.BOOKING_EVENT_SYNC_ENABLED='true';
 assert.equal((await scheduledBookingEvents(env,options)).peers.transport.syncState,'failed');
 assert.equal((await scheduledBookingEvents(env,options)).peers.transport.status,'deferred');
 assert.equal(calls,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_event_inbox').get().n,0);
 now+=eventSyncDelay(1);fail=false;
 assert.equal((await scheduledBookingEvents(env,options)).peers.transport.syncState,'current');
 const row=db.prepare('SELECT * FROM booking_event_sync_state').get();assert.equal(row.failures,0);assert.equal(row.last_success_ms,now);assert.equal(row.next_attempt_ms,(Math.floor(now/120000)+1)*120000);
 assert.equal(eventSyncDelay(10),900000);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM bookings').get().n,0);
});

test('canonical hold journal distinguishes release, expiry, confirm and partial refund atomically',()=>{
 const db=new DatabaseSync(':memory:');
 try{
 db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 db.exec(readFileSync(new URL('../db/seed.sql',import.meta.url),'utf8'));
 const room=db.prepare('SELECT id,hotel_id FROM rooms LIMIT 1').get();
 db.prepare("INSERT INTO api_clients(name,token_hash,token_prefix) VALUES('fixture','fixture-hash','fixture')").run();
 const partner=db.prepare("SELECT id FROM api_clients WHERE name='fixture'").get().id;
 const hold=(id)=>db.prepare("INSERT INTO lodging_holds(id,partner_id,idempotency_key,fingerprint,external_ref,offer_id,hotel_id,room_id,check_in_date,check_out_date,total_price,state,expires_at,booking_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,'awaiting_payment',?,?)").run(id,partner,id,'fp',id,'offer',room.hotel_id,room.id,'2027-01-01','2027-01-03',100,9999999999999,id+'-booking');
 const cancel=()=>db.prepare("INSERT INTO lodging_cancellations(partner_id,idem_key,hold_id,fingerprint,refund_amount,payment_state,created_at) VALUES(?,?,?,?,?,?,?)").run(partner,'cancel','confirm','fp',50,'partially_refunded','2026-11-30');
 const events=()=>db.prepare('SELECT status,previous_status,payment_state FROM canonical_booking_event_outbox ORDER BY sequence').all().map(x=>[x.status,x.previous_status,x.payment_state]);
 db.exec('BEGIN');hold('rolled-back');db.exec('ROLLBACK');assert.deepEqual(events(),[]);
 for(const id of ['release','expire','confirm'])hold(id);
 const update=db.prepare('UPDATE lodging_holds SET state=? WHERE id=?');
 update.run('cancelled','release');update.run('expired','expire');update.run('reserved','confirm');update.run('reserved','confirm');
 db.exec('BEGIN');cancel();db.exec('ROLLBACK');assert.equal(events().length,6);
 cancel();update.run('cancelled','confirm');
 assert.deepEqual(events(),[
 ['awaiting_payment',null,'unpaid'],['awaiting_payment',null,'unpaid'],['awaiting_payment',null,'unpaid'],
 ['released','awaiting_payment','unpaid'],['expired','awaiting_payment','unpaid'],['reserved','awaiting_payment','unpaid'],
 ['cancelled','reserved','partially_refunded']]);
 }finally{db.close();}
});

test('canonical feed preserves old cursor, emits version 1 and fails closed after disable',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 db.exec("INSERT INTO canonical_booking_event_outbox(event_type,resource_id,visit_date,quantity,status,payment_state,occurred_at) VALUES('booking.created','QA','2027-01-01',1,'awaiting_payment','unpaid','2026-11-30T00:00:00.000Z')");
 const token='local-canonical-event-test-credential-123456789';
 const env={BOOKING_EVENT_FEED_KEYS:'transport:'+token,DB:{prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)})}}}}}};
 const feed=async(after=0)=>worker.fetch(new Request('https://hotel.example/api/v1/interop/booking-events?after='+after,{headers:{Authorization:'Bearer '+token}}),env,{});
 assert.deepEqual((await (await feed()).json()).events,[]);
 env.BOOKING_EVENT_CANONICAL_ENABLED='true';
 const page=await (await feed(20)).json();assert.equal(page.events[0].schemaVersion,'1');assert.equal(page.events[0].status,'awaiting_payment');assert.equal(page.nextCursor,1000000000001);
 assert.deepEqual((await (await feed(page.nextCursor)).json()).events,[]);
 env.BOOKING_EVENT_CANONICAL_ENABLED='false';assert.equal((await feed(page.nextCursor)).status,503);
});

test('staging transport event pull uses exact service binding, keeps injected fetch and never falls back',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 const token='local-event-fixture-transport-123456789';let calls=0,fail=false;
 const env={DB:D1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_TRANSPORT_TOKEN:token,TRANSPORT_SERVICE:{async fetch(req){
  calls++;assert.ok(req instanceof Request);assert.equal(new URL(req.url).origin,'https://jogjatrans-interop-02.jogjawisata.workers.dev');assert.equal(new URL(req.url).pathname,'/api/v1/interop/booking-events');assert.equal(req.headers.get('Authorization'),'Bearer '+token);assert.equal(req.redirect,'manual');
  if(fail)return new Response(null,{status:503});
  return Response.json({events:[],nextCursor:0,hasMore:false});
 }}};
 assert.equal((await syncPeerEvents(env,'transport')).status,'ok');assert.equal(calls,1);
 assert.equal((await syncPeerEvents(env,'transport',async()=>Response.json({events:[],nextCursor:0,hasMore:false}))).status,'ok');assert.equal(calls,1);
 fail=true;await assert.rejects(syncPeerEvents(env,'transport'),/HTTP_503/);assert.equal(calls,2);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_event_inbox').get().n,0);
});

test('bounded staging event page and durable redacted scheduler failure diagnostic',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));db.exec(readFileSync(new URL('../db/migrations/021_staging_event_diagnostics.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const s of stmts)await s.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 let now=1000000,healthy=false;
 const env={DB:D1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_SYNC_ENABLED:'true',BOOKING_EVENT_STAGING_DIAGNOSTICS:'true',BOOKING_EVENT_TRANSPORT_TOKEN:'local-event-fixture-transport-123456789'};
 const fetcher=async url=>{assert.equal(new URL(url).searchParams.get('limit'),'20');assert.equal(new URL(url).searchParams.get('after'),'0');return healthy?Response.json({events:[],nextCursor:0,hasMore:false}):Response.json({events:[{eventId:'private-malformed-identifier'}],nextCursor:1,hasMore:false});};
 const options={clock:()=>now,fetcher};
 assert.equal((await scheduledBookingEvents(env,options)).peers.transport.syncState,'failed');
 assert.equal(db.prepare('SELECT code FROM booking_event_staging_diagnostics').get().code,'EVENT_IDENTITY');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_event_inbox').get().n,0);
 now+=eventSyncDelay(1);healthy=true;
 assert.equal((await scheduledBookingEvents(env,options)).peers.transport.syncState,'current');
 assert.equal(db.prepare('SELECT code FROM booking_event_staging_diagnostics').get().code,'OK');
});

test('native external event pull uses Workers-compatible manual redirect and rejects redirect without advancing cursor',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),run:async()=>db.prepare(sql).run(...args)}}}},async batch(stmts){db.exec('BEGIN');try{for(const st of stmts)await st.run();db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}};
 const token='local-event-fixture-wisata-123456789',original=globalThis.fetch;let calls=0;
 t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async(url,init)=>{
  calls++;assert.equal(new URL(url).origin,'https://jogjawisata-interop-staging.vercel.app');assert.equal(init.redirect,'manual');assert.equal(init.headers.Authorization,'Bearer '+token);
  return new Response(null,{status:302,headers:{Location:'https://untrusted.invalid/'}});
 };
 const env={DB:D1,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_WISATA_TOKEN:token};
 await assert.rejects(syncPeerEvents(env,'wisata'),/HTTP_302/);assert.equal(calls,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM booking_event_inbox').get().n,0);
});


test('isolated itinerary reader preserves peer map and is scoped to canonical GET and window',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
 const original='transport:local-transport-reader-fixture-123456789,wisata:local-wisata-reader-fixture-123456789';
 const token='a'.repeat(64),now=Math.floor(Date.now()/1000);
 const env={BOOKING_EVENT_FEED_KEYS:original,BOOKING_EVENT_SCOPE:'staging',BOOKING_EVENT_CANONICAL_ENABLED:'true',BOOKING_EVENT_ITINERARY_READER_TOKEN:token,BOOKING_EVENT_ITINERARY_READER_START_AT:String(now-60),BOOKING_EVENT_ITINERARY_READER_EXPIRES_AT:String(now+60),DB:{prepare(sql){return {bind(...args){return {first:async()=>db.prepare(sql).get(...args),all:async()=>({results:db.prepare(sql).all(...args)})}}}}}};
 const {bookingEventFeed,bookingEventPeer}=await import('../src/booking-events.mjs');
 const req=(key=token,origin='https://jogjastay-interop-02.jogjawisata.workers.dev',path='/api/v1/interop/booking-events',method='GET')=>new Request(origin+path,{method,headers:{Authorization:'Bearer '+key}});
 assert.equal((await bookingEventFeed(req(),env)).status,200);assert.equal(await bookingEventPeer(req(),env),'itinerary');
 for(const bad of [req('b'.repeat(64)),req(token,'https://example.com'),req(token,undefined,'/api/v1/interop/catalog-events'),req(token,undefined,undefined,'POST')])assert.equal((await bookingEventFeed(bad,env)).status,401);
 assert.equal((await bookingEventFeed(req('local-transport-reader-fixture-123456789'),env)).status,200);
 for(const patch of [{BOOKING_EVENT_SCOPE:'production'},{BOOKING_EVENT_CANONICAL_ENABLED:'false'},{BOOKING_EVENT_ITINERARY_READER_EXPIRES_AT:String(now)},{BOOKING_EVENT_ITINERARY_READER_START_AT:String(now+1)},{INTEROP_LOG_READ_TOKEN:token},{BOOKING_EVENT_FEED_KEYS:original+',itinerary:'+'b'.repeat(64)}])assert.equal((await bookingEventFeed(req(),{...env,...patch})).status,401);
 assert.equal(env.BOOKING_EVENT_FEED_KEYS,original);
});
