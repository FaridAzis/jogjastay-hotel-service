// Origin-owned single simulated checkout on an existing unpaid website room.
import {ApiError,METHODS,cancellation} from './logic.mjs';
import {originTrace} from './trace-context.mjs';
import {transportInterop} from './interop.mjs';
import {wisataInterop} from './wisata-checkout.mjs';
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const stmt=(db,sql,...a)=>db.prepare(sql).bind(...a);
const one=(db,sql,...a)=>stmt(db,sql,...a).first();
const all=async(db,sql,...a)=>(await stmt(db,sql,...a).all()).results;
const run=(db,sql,...a)=>stmt(db,sql,...a).run();
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const load=(db,id)=>one(db,'SELECT * FROM hotel_origin_orders WHERE booking_id=?',id);
const lines=(db,id)=>all(db,'SELECT * FROM hotel_origin_items WHERE booking_id=? ORDER BY provider,item_id',id);
const ready=env=>env.HOTEL_ORIGIN_CHECKOUT_ENABLED==='true';
const reviewEnabled=env=>env.HOTEL_ORIGIN_REVIEW_RETRY_ENABLED==='true'&&env.INTEROP_CORRELATION_ENABLED==='true';
const safeReview=(r,items)=>r?.state==='REVIEW_REQUIRED'&&r.payment_state==='unpaid'&&!r.owner&&items.every(i=>['HOLD_FAILED','RELEASED'].includes(i.state));
async function reviewReady(db){try{await one(db,'SELECT prior_reference FROM hotel_origin_review_history LIMIT 1');await one(db,'SELECT observed_total FROM hotel_origin_review_prices LIMIT 1');return true;}catch{return false;}}
async function reviewPrices(db,id){try{return await all(db,'SELECT * FROM hotel_origin_review_prices WHERE booking_id=?',id);}catch{return [];}}
async function reviewReplay(db,id,from,r,fingerprint){
 try{const archived=await one(db,'SELECT new_reference FROM hotel_origin_review_history WHERE booking_id=? AND prior_reference=?',id,from);return archived?archived.new_reference===r.reference&&r.fingerprint===fingerprint:null;}catch{return null;}
}
const rejected=e=>e instanceof ApiError&&[400,409,422].includes(e.status)&&['INVALID_OFFER','NOT_AVAILABLE','INVALID_CUSTOMER','INVALID_QUANTITY','CONSENT_REQUIRED','HOLD_EXPIRED','HOLD_RELEASED','INVALID_PAYMENT'].includes(e.code);
const canonicalLineId=x=>typeof x==='string'&&/^STY-[A-Za-z0-9-]{4,52}-L[1-9]$/.test(x);
export function correlationId(id){const value='STY-'+id;if(!/^[A-Za-z0-9-]{8,56}$/.test(value))fail(400,'INVALID_CORRELATION_ID','Kode reservasi tidak memenuhi format interoperabilitas.');return value;}
const actions={hold:'HOLD',confirm:'CONF',release:'REL',cancel:'CANC'};
const ref=item=>canonicalLineId(item.item_id)?item.item_id:'JSB-'+item.item_id;
const key=(action,item)=>canonicalLineId(item.item_id)?item.item_id+'-'+actions[action]:action+'-'+item.item_id;
const blocked= "NOT EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=bookings.id)";
export {blocked as noOriginBasket};
// An owner may abandon a definitively compensated, unpaid review. Keep the
// order/items for replay and audit. The same SQL predicate guards the UPDATE,
// so a concurrent review retry or payment cannot race the primary cancellation.
export const safePrimaryCancel = `(${blocked} OR (
 bookings.payment_status='unpaid' AND bookings.paid_amount=0
 AND EXISTS(SELECT 1 FROM hotel_origin_orders o WHERE o.booking_id=bookings.id
   AND o.state='REVIEW_REQUIRED' AND o.payment_state='unpaid' AND o.owner IS NULL
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_items i WHERE i.booking_id=o.booking_id
     AND (i.state NOT IN ('RELEASED','HOLD_FAILED') OR i.voucher IS NOT NULL))
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_refunds f WHERE f.booking_id=o.booking_id)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_cancellations c WHERE c.booking_id=o.booking_id)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_primary_cancellations p WHERE p.booking_id=o.booking_id)
 )) )`;
export async function hasOriginBasket(db,id){return !!await load(db,id);}
async function api(env,peer){
 if(peer==='transport'){
  const c=transportInterop(env),cap=await c.getCapabilities();
  if(cap.paymentSupported!==true||cap.paymentMode!=='simulated'||env.TRANSPORT_SIMULATED_PAYMENT_ENABLED!=='true')fail(503,'PROVIDER_NOT_READY','Pembayaran rental belum siap.');
  return {hold:(x,k)=>c.createHold(x,k),confirm:(id,k,p)=>c.confirmHold(id,k,p),release:(id,k)=>c.releaseHold(id,k),get:id=>c.getHold(id)};
 }
 const c=wisataInterop(env);await c.capability();
 return {hold:(x,k)=>c.request('holds',{method:'POST',body:x,key:k}),confirm:(id,k,p)=>c.request('holds/'+id+'/confirm',{method:'POST',key:k,body:{payment:p}}),release:(id,k)=>c.request('holds/'+id+'/release',{method:'POST',key:k}),get:id=>c.request('holds/'+id)};
}
function normalize(b,input){
 if(input.consent!==true||!METHODS.includes(input.method)||!Array.isArray(input.addons)||input.addons.length<(input.retryFrom?0:1)||input.addons.length>6)fail(400,'INVALID_BASKET','Pilih 1–6 layanan, metode dan persetujuan simulasi.');
 const seen=new Set();
 const list=input.addons.map(x=>{
  if(!x||!['transport','wisata'].includes(x.provider)||typeof x.offerId!=='string'||!x.offerId||x.offerId.length>400||!validId(x.resourceId)||!day(x.startDate)||!day(x.endDate)||x.startDate<b.check_in_date||(x.provider==='wisata'?x.endDate>=b.check_out_date:x.endDate>b.check_out_date)||x.endDate<x.startDate||!Number.isSafeInteger(x.quantity)||x.quantity<1||x.quantity>(x.provider==='transport'?1:20)||x.provider==='wisata'&&x.startDate!==x.endDate||!Number.isSafeInteger(x.expectedTotalPrice)||x.expectedTotalPrice<0||x.expectedTotalPrice>1e9)fail(400,'INVALID_BASKET','Pilihan, tanggal, jumlah atau harga tidak valid.');
  const k=x.provider+':'+x.offerId;if(seen.has(k))fail(400,'INVALID_BASKET','Penawaran duplikat.');seen.add(k);
  return {provider:x.provider,offerId:x.offerId,resourceId:x.resourceId,startDate:x.startDate,endDate:x.endDate,quantity:x.quantity,expectedTotalPrice:x.expectedTotalPrice};
 }).sort((a,b)=>(a.provider+':'+a.offerId).localeCompare(b.provider+':'+b.offerId));
 return {method:input.method,addons:list};
}
function identity(d,i){
 return d&&validId(d.holdId)&&(!i.hold_id||d.holdId===i.hold_id)&&d.provider===i.provider&&d.externalRef===ref(i)&&d.offerId===i.offer_id&&d.resourceId===i.resource_id;
}
function exact(d,i){return identity(d,i)&&d.totalPrice===i.amount&&d.startDate===i.start_date&&d.endDate===i.end_date&&(d.quantity??1)===i.quantity&&d.currency==='IDR'&&d.simulation===true;}
function terminalUnpaid(d,i){return exact(d,i)&&['cancelled','expired'].includes(d.reservationState)&&d.paymentState==='unpaid'&&!d.payment;}
function releasedBeforePay(d,i){return identity(d,i)&&d.startDate===i.start_date&&d.endDate===i.end_date&&(d.quantity??1)===i.quantity&&d.currency==='IDR'&&d.simulation===true&&Number.isSafeInteger(d.totalPrice)&&d.totalPrice>=0&&['cancelled','expired'].includes(d.reservationState)&&d.paymentState==='unpaid'&&!d.payment;}
function proof(d,i,r){return exact(d,i)&&d.reservationState==='reserved'&&d.paymentState==='paid'&&d.payment?.method==='simulated'&&d.payment.reference===r.reference&&d.payment.amount===i.amount&&validId(d.voucher?.code);}
// Explicitly scoped staging-only response-loss fixture. Never intercept requests
// from production, ordinary guests, or any booking other than the approved ID.
// The real provider confirmation must already have been proven before dropping
// its response; reconciliation still uses the ordinary authenticated GET path.
export function stagingE6ResponseLoss(env,b,item){
 return env.BOOKING_EVENT_SCOPE==='staging'&&env.hotelHostname==='jogjastay-interop-02.jogjawisata.workers.dev'
  &&env.HOTEL_ORIGIN_STAGING_E6_ENABLED==='true'
  &&typeof b?.id==='string'&&/^HB-[A-F0-9]{16}$/.test(b.id)&&env.HOTEL_ORIGIN_STAGING_E6_BOOKING_ID===b.id
  &&b.source==='website'&&/^PM030-STY-E6-[0-9]+$/.test(b.guest_name??'')
  &&b.guest_email===b.guest_name.toLowerCase()+'@example.test'
  &&item.provider==='wisata'&&item.resource_id==='66'&&item.item_id==='STY-'+b.id+'-L1';
}
const safeVoucher=d=>Object.fromEntries(Object.entries(d.voucher).filter(([k,v])=>['code','bookingId','vehicleId','roomId','hotelId','destinationName','visitDate','startDate','endDate','quantity'].includes(k)&&(typeof v==='string'&&v.length<=200||Number.isSafeInteger(v))));
export async function originStatus(env,id){
 const r=await load(env.DB,id);if(!r)return {status:'NONE',orderStatus:'draft',order:null,addons:[]};
 const refunded=await all(env.DB,'SELECT item_id,amount,reference FROM hotel_origin_refunds WHERE booking_id=?',id);
 const refunds=new Map(refunded.map(v=>[v.item_id,v]));
 const rawItems=await lines(env.DB,id);
 const items=rawItems.map(i=>({itemId:i.item_id,provider:i.provider,state:i.state,totalPrice:i.amount,voucher:i.state==='CONFIRMED'&&i.voucher?JSON.parse(i.voucher):null,paymentState:refunds.has(i.item_id)?'refunded':i.state==='CONFIRMED'?'paid':i.state==='CONFIRM_FAILED'?'unpaid':r.payment_state==='paid'?'unknown':'unpaid',errorCode:i.error_code||null,refund:refunds.has(i.item_id)?{amount:refunds.get(i.item_id).amount,reference:refunds.get(i.item_id).reference}:null,refundEligible:r.payment_state==='paid'&&!r.owner&&['PARTIAL','UNKNOWN'].includes(r.state)&&i.state==='CONFIRM_FAILED'&&!!i.hold_id&&!refunds.has(i.item_id)}));
 const observed=new Map((await reviewPrices(env.DB,id)).map(v=>[v.item_id,v.observed_total]));
 for(const i of items)if(observed.has(i.itemId)&&observed.get(i.itemId)!==i.totalPrice)i.observedTotalPrice=observed.get(i.itemId);
 const canReview=reviewEnabled(env)&&safeReview(r,rawItems)&&await reviewReady(env.DB);
 if(canReview)for(const item of items){const raw=rawItems.find(x=>x.item_id===item.itemId);if(raw.state==='RELEASED')item.reviewSelection={provider:raw.provider,offerId:raw.offer_id,resourceId:raw.resource_id,startDate:raw.start_date,endDate:raw.end_date,quantity:raw.quantity,expectedTotalPrice:item.observedTotalPrice??raw.amount};}
 const cancelled=await all(env.DB,'SELECT * FROM hotel_origin_cancellations WHERE booking_id=?',id);
 const byItem=new Map(cancelled.map(x=>[x.item_id,x]));
 for(const i of items){
  const c=byItem.get(i.itemId);if(!c)continue;
  i.cancellationState=c.state;i.cancellationError=c.error_code;
  if(c.state==='done')Object.assign(i,{state:'CANCELLED',reservationState:'cancelled',paymentState:c.payment_state,refundState:c.refund_amount?'done':'none',refund:{amount:c.refund_amount,reference:c.reference},settlementState:c.refund_amount?'reversed':'allocated',settlementReversedAmount:c.refund_amount,voucher:null,refundEligible:false});
  else if(c.armed&&c.state!=='done')i.voucher=null;
 }
 const primary=await one(env.DB,'SELECT * FROM hotel_origin_primary_cancellations WHERE booking_id=?',id);
 const canCancel=env.HOTEL_ORIGIN_CANCEL_ENABLED==='true'&&primary?.state!=='done'&&await cancellationEligible(env.DB,r,rawItems);
 const local=canCancel?await one(env.DB,'SELECT * FROM bookings WHERE id=?',id):null;
 const primaryPolicy=local&&local.status==='confirmed'&&local.source==='website'&&local.payment_status==='paid'&&local.paid_amount===r.room_total&&local.total_price===r.room_total?cancellation(local):null;
 if(canCancel)for(const i of items)if(i.state==='CONFIRMED')i.cancelEligible=true;
 const primaryRefund=primary?.state==='done'?primary.refund_amount:0;
 const reversed=primaryRefund+cancelled.filter(c=>c.state==='done').reduce((n,c)=>n+c.refund_amount,0);
 const refundedTotal=refunded.reduce((n,i)=>n+i.amount,0)+reversed;
 const allocated=(r.payment_state==='paid'?r.room_total-primaryRefund:0)+items.filter(i=>['CONFIRMED','CANCELLED'].includes(i.state)).reduce((n,i)=>n+i.totalPrice-(i.settlementReversedAmount||0),0);
 for(const i of items)i.canonical=canonicalLine(i,byItem.get(i.itemId));
 const status=primary?.state==='done'?'CANCELLED':primary&&primary.state!=='done'?'CANCEL_PENDING':cancelled.some(c=>c.armed&&c.state!=='done')?'CANCEL_PENDING':cancelled.some(c=>c.state==='done')?'PARTIALLY_FULFILLED':r.state;
 const orderStatus=canonicalOrderStatus(status,items);
 const payment=r.payment_state==='paid'&&refundedTotal>0?(refundedTotal===r.total?'refunded':'partially_refunded'):r.payment_state;
 const canonical={orderStatus,paymentState:payment,settlementState:reversed>0?'reversed':r.payment_state==='paid'&&r.total===allocated+refundedTotal?'allocated':null,
 cancellationState:primary?.state==='done'?'done':primary||cancelled.some(c=>!['done','rejected'].includes(c.state))?'requested':cancelled.some(c=>c.state==='done')?'done':cancelled.length?'rejected':'none',
 refundState:status==='CANCEL_PENDING'?'pending':refundedTotal>0?'done':'none'};
 return {status,orderStatus,order:{id,simulation:true,...(r.reference.startsWith('PAY-STY-')?{correlationId:r.reference.slice(4)}:{}),canonical,roomTotal:r.room_total,totalPrice:r.total,paymentState:r.payment_state,paymentReference:r.payment_state==='paid'?r.reference:null,allocatedTotal:allocated,pendingAllocation:r.payment_state==='paid'?r.total-allocated-refundedTotal:0,refundedTotal,settlementReversedTotal:reversed,primaryCancellation:primary?{state:primary.state,refundAmount:primary.refund_amount,paymentState:primary.payment_state,reference:primary.reference,errorCode:primary.error_code}:null,netPaid:r.payment_state==='paid'?r.total-refundedTotal:0,processing:!!r.owner,recoveryAvailable:!r.owner||Date.now()-r.updated_ms>300000,...(canReview?{reviewToken:r.reference,reviewMethod:r.method}:{}),...(canCancel?{cancelAllEligible:!!primaryPolicy?.allowed,primaryRefundEstimate:primaryPolicy?.allowed?primaryPolicy.refundAmount:null}:{})},addons:items};
}
async function change(db,id,i,owner,fields){
 const a=Object.entries(fields);
 const out=await db.batch([
  stmt(db,'UPDATE hotel_origin_orders SET updated_ms=? WHERE booking_id=? AND owner=?',Date.now(),id,owner),
  stmt(db,'UPDATE hotel_origin_items SET '+a.map(([k])=>k+'=?').join(',')+" WHERE booking_id=? AND item_id=? AND state<>'CONFIRMED' AND EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?)",...a.map(([,v])=>v),id,i.item_id,id,owner)
 ]);
 if(!out[0].meta.changes||!out[1].meta.changes)fail(409,'CLAIM_LOST','Checkout sedang diperiksa.');
}
async function finish(db,id,owner,state){
 const r=await run(db,'UPDATE hotel_origin_orders SET state=?,owner=NULL,updated_ms=? WHERE booking_id=? AND owner=?',state,Date.now(),id,owner);
 if(!r.meta.changes)fail(409,'CLAIM_LOST','Checkout sedang diperiksa.');
}
async function abort(db,id,owner,clients,held){
 for(const i of held.reverse()){
  await change(db,id,i,owner,{state:'RELEASE_PENDING'});
  try{
   try{await clients[i.provider].release(i.hold_id,key('release',i));}catch{}
   const d=await clients[i.provider].get(i.hold_id);
   if(!releasedBeforePay(d,i))throw Error('unknown');
   await change(db,id,i,owner,{state:'RELEASED'});
  }catch(e){if(e.code==='CLAIM_LOST')throw e;await change(db,id,i,owner,{state:'RELEASE_UNKNOWN'});}
 }
 for(const i of await lines(db,id)){if(i.state==='NOT_STARTED')await change(db,id,i,owner,{state:'HOLD_FAILED',error_code:'NOT_DISPATCHED'});}
 const uncertain=(await lines(db,id)).some(i=>['HOLD_IN_FLIGHT','HOLD_UNKNOWN','HELD','RELEASE_PENDING','RELEASE_UNKNOWN'].includes(i.state));
 await finish(db,id,owner,uncertain?'UNKNOWN_BEFORE_PAYMENT':'REVIEW_REQUIRED');
}
export async function originCheckout(env,b,input){
 const db=env.DB,id=b.id,x=normalize(b,input),fingerprint=await hash(JSON.stringify(x)),owner=crypto.randomUUID();
 let r=await load(db,id),retry=false,reviewItems=[];
 const from=input.retryFrom;
 if(from!==undefined&&(typeof from!=='string'||!/^[A-Za-z0-9_-]{8,64}$/.test(from)||input.reviewConsent!==true))fail(400,'REVIEW_CONSENT_REQUIRED','Persetujuan perubahan keranjang wajib.');
 if(r){
  if(from===undefined){if(r.fingerprint!==fingerprint)fail(409,'IDEMPOTENCY_CONFLICT','Keranjang berbeda; periksa pesanan awal.');return originStatus(env,id);}
  const replay=await reviewReplay(db,id,from,r,fingerprint);
  if(replay===true)return originStatus(env,id);
  if(replay===false)fail(409,'IDEMPOTENCY_CONFLICT','Keranjang revisi berbeda.');
  reviewItems=await lines(db,id);
  if(!reviewEnabled(env)||!await reviewReady(db)||r.reference!==from||!safeReview(r,reviewItems))fail(409,'REVIEW_NOT_ELIGIBLE','Pesanan belum aman untuk dicoba ulang.');
  retry=true;
 }else if(from!==undefined)fail(409,'REVIEW_NOT_ELIGIBLE','Pesanan belum memiliki revisi.');
 if(reviewEnabled(env)&&!await reviewReady(db))fail(503,'INTEROP_NOT_CONFIGURED','Migrasi review belum siap.');
 // Apply the new limit only to new baskets; historical orders retain their replay semantics.
 if(['transport','wisata'].some(p=>x.addons.filter(i=>i.provider===p).length>3))fail(400,'INVALID_BASKET','Maksimal tiga layanan tambahan per jenis.');
 if(!ready(env)||b.source!=='website'||b.status!=='confirmed'||b.payment_status!=='unpaid'||!b.guest_name||!b.guest_email||!b.guest_phone)fail(409,'ORIGIN_NOT_READY','Reservasi kamar belum siap untuk checkout gabungan.');
 if(!await one(db,"SELECT name FROM sqlite_master WHERE type='trigger' AND name='hotel_origin_pay_v1'"))fail(503,'INTEROP_NOT_CONFIGURED','Migrasi pembayaran atomik belum siap.');
 const count=retry?(await one(db,'SELECT COUNT(*) n FROM hotel_origin_review_history WHERE booking_id=?',id)).n:0;
 const canonical=env.INTEROP_CORRELATION_ENABLED==='true'?correlationId(id+(retry?'-R'+(count+2):'')):null;
 env={...env,interopTrace:await originTrace(canonical)};
 const clients={};for(const p of new Set(x.addons.map(i=>i.provider)))clients[p]=await api(env,p);
 const reference=canonical?'PAY-'+canonical:'PAY-'+(await hash('hotel-origin:'+id)).slice(0,48);
 const total=b.total_price+x.addons.reduce((n,i)=>n+i.expectedTotalPrice,0);
 const prepared=await Promise.all(x.addons.map(async (i,index)=>({...i,item_id:canonical?canonical+'-L'+(index+1):(await hash(id+':'+i.provider+':'+i.offerId)).slice(0,40)})));
 const batch=retry?[
  stmt(db,`UPDATE hotel_origin_orders SET owner=?,updated_ms=? WHERE booking_id=? AND reference=? AND state='REVIEW_REQUIRED' AND payment_state='unpaid' AND owner IS NULL AND updated_ms=?
   AND EXISTS(SELECT 1 FROM bookings WHERE id=? AND source='website' AND status='confirmed' AND payment_status='unpaid' AND total_price=?)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_items WHERE booking_id=? AND state NOT IN ('RELEASED','HOLD_FAILED'))
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_refunds WHERE booking_id=?)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_cancellations WHERE booking_id=?)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_primary_cancellations WHERE booking_id=?)
   AND NOT EXISTS(SELECT 1 FROM hotel_origin_recovery WHERE booking_id=?)`,owner,Date.now(),id,from,r.updated_ms,id,b.total_price,id,id,id,id,id),
  stmt(db,`INSERT INTO hotel_origin_review_history(booking_id,prior_reference,new_reference,order_snapshot,item_snapshot,price_snapshot,created_ms)
   SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?)`,id,from,reference,JSON.stringify(r),JSON.stringify(reviewItems),JSON.stringify(await reviewPrices(db,id)),Date.now(),id,owner),
  stmt(db,"DELETE FROM hotel_origin_review_prices WHERE booking_id=? AND EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?)",id,id,owner),
  stmt(db,"DELETE FROM hotel_origin_items WHERE booking_id=? AND EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?)",id,id,owner),
  stmt(db,"UPDATE hotel_origin_orders SET fingerprint=?,reference=?,method=?,room_total=?,total=?,state='PREPARING' WHERE booking_id=? AND owner=?",fingerprint,reference,x.method,b.total_price,total,id,owner)
 ]:[stmt(db,`INSERT INTO hotel_origin_orders(booking_id,fingerprint,state,reference,method,room_total,total,owner,updated_ms)
 SELECT id,?,'PREPARING',?,?,?,?,?,? FROM bookings WHERE id=? AND source='website' AND status='confirmed' AND payment_status='unpaid' AND total_price=?
 AND NOT EXISTS(SELECT 1 FROM booking_interop_groups WHERE hotel_booking_id=bookings.id)
 AND NOT EXISTS(SELECT 1 FROM booking_wisata_checkout WHERE booking_id=bookings.id)
 ON CONFLICT(booking_id) DO NOTHING`,fingerprint,reference,x.method,b.total_price,total,owner,Date.now(),id,b.total_price)];
 for(const i of prepared)batch.push(stmt(db,`INSERT INTO hotel_origin_items(booking_id,item_id,provider,offer_id,resource_id,start_date,end_date,quantity,amount,state)
 SELECT ?,?,?,?,?,?,?,?,?,'NOT_STARTED' WHERE EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?)`,id,i.item_id,i.provider,i.offerId,i.resourceId,i.startDate,i.endDate,i.quantity,i.expectedTotalPrice,id,owner));
 const inserted=await db.batch(batch);
 if(!inserted[0].meta.changes){r=await load(db,id);if(r&&r.fingerprint===fingerprint&&(!retry||await reviewReplay(db,id,from,r,fingerprint)===true))return originStatus(env,id);fail(409,'BASKET_CONFLICT','Reservasi atau keranjang berubah.');}
 const held=[];
 for(const i of await lines(db,id)){
  await change(db,id,i,owner,{state:'HOLD_IN_FLIGHT'});
  try{
   const d=await clients[i.provider].hold({offerId:i.offer_id,quantity:i.quantity,externalRef:ref(i),consent:true,customer:{name:b.guest_name,email:b.guest_email,phone:b.guest_phone}},key('hold',i));
   if(!identity(d,i)||d.reservationState!=='awaiting_payment')throw Error('unknown hold');
   i.hold_id=d.holdId;i.expires_at=typeof d.expiresAt==='string'?d.expiresAt:null;
   await change(db,id,i,owner,{state:'HELD',hold_id:i.hold_id,expires_at:i.expires_at});held.push(i);
   if(!exact(d,i)||d.paymentState!=='unpaid'||d.payment||!(Date.parse(i.expires_at)>Date.now()+30000)){
    if(reviewEnabled(env)&&Number.isSafeInteger(d.totalPrice)&&d.totalPrice>=0&&d.totalPrice!==i.amount)await run(db,"INSERT INTO hotel_origin_review_prices(booking_id,item_id,observed_total) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=?) ON CONFLICT(booking_id,item_id) DO UPDATE SET observed_total=excluded.observed_total",id,i.item_id,d.totalPrice,id,owner);
    await change(db,id,i,owner,{error_code:d.totalPrice!==i.amount?'OFFER_CHANGED':!exact(d,i)||d.paymentState!=='unpaid'||d.payment?'INVALID_HOLD_PROOF':'HOLD_EXPIRED'});
    await abort(db,id,owner,clients,held);return originStatus(env,id);
   }
  }catch(e){
   if(e.code==='CLAIM_LOST')throw e;
   await change(db,id,i,owner,{state:rejected(e)?'HOLD_FAILED':'HOLD_UNKNOWN',error_code:rejected(e)?e.code:'OUTCOME_UNKNOWN'});
   await abort(db,id,owner,clients,held);return originStatus(env,id);
  }
 }
 if(held.some(i=>!(Date.parse(i.expires_at)>Date.now()+30000))){await abort(db,id,owner,clients,held);return originStatus(env,id);}
 // The DB trigger validates room, amount and all holds and writes the room receipt
 // in the same statement as the durable basket payment. No partial local commit.
 try{
  const paid=await run(db,"UPDATE hotel_origin_orders SET state='PAID_CONFIRMING',payment_state='paid',updated_ms=? WHERE booking_id=? AND owner=? AND payment_state='unpaid'",Date.now(),id,owner);
  if(!paid.meta.changes)throw Error('payment claim lost');
 }catch{
  const current=await load(db,id),room=await one(db,'SELECT payment_status FROM bookings WHERE id=?',id);
  if(current?.owner===owner&&current.payment_state==='unpaid'&&room?.payment_status==='unpaid'){
   await abort(db,id,owner,clients,held);return originStatus(env,id);
  }
  fail(503,'PAYMENT_UNKNOWN','Pembayaran perlu diperiksa; jangan bayar ulang.');
 }
 r=await load(db,id);
 for(const i of held){
  await change(db,id,i,owner,{state:'CONFIRM_PENDING'});
  let d;
  try{d=await clients[i.provider].confirm(i.hold_id,key('confirm',i),{method:'simulated',reference:r.reference,amount:i.amount});}catch{}
  // Controlled test: model a lost confirmation response and an unavailable
  // immediate GET on exactly one already-confirmed staging fixture line.
  const drop=proof(d,i,r)&&stagingE6ResponseLoss(env,b,i);
  if(drop){d=undefined;}
  else if(!proof(d,i,r)){try{d=await clients[i.provider].get(i.hold_id);}catch{}}
  if(proof(d,i,r)){await change(db,id,i,owner,{state:'CONFIRMED',voucher:JSON.stringify(safeVoucher(d))});continue;}
  const failed=terminalUnpaid(d,i);
  await change(db,id,i,owner,{state:failed?'CONFIRM_FAILED':'CONFIRM_UNKNOWN',error_code:'OUTCOME_UNKNOWN'});
  // Other paid lines already have their own holds; do not abandon them.
 }
 const outcomes=await lines(db,id);
 const finalState=outcomes.every(i=>i.state==='CONFIRMED')?'CONFIRMED':outcomes.some(i=>i.state==='CONFIRM_UNKNOWN')?'UNKNOWN':'PARTIAL';
 await finish(db,id,owner,finalState);return originStatus(env,id);
}
export async function reconcileOrigin(env,id){
 const db=env.DB,r=await load(db,id);if(!r||['CONFIRMED','REVIEW_REQUIRED'].includes(r.state)||r.owner&&Date.now()-r.updated_ms<=300000)return originStatus(env,id);
 env={...env,interopTrace:await originTrace(r.reference.startsWith('PAY-STY-')?r.reference.slice(4):null)};
 const owner=crypto.randomUUID(),c=await run(db,"UPDATE hotel_origin_orders SET owner=?,state='RECOVERING',updated_ms=? WHERE booking_id=? AND owner IS ? AND updated_ms=?",owner,Date.now(),id,r.owner,r.updated_ms);
 if(!c.meta.changes)return originStatus(env,id);
 const refunded=new Set((await all(db,'SELECT item_id FROM hotel_origin_refunds WHERE booking_id=?',id)).map(i=>i.item_id));
 for(const i of await lines(db,id)){
  if(refunded.has(i.item_id)||['CONFIRMED','HOLD_FAILED','RELEASED'].includes(i.state))continue;
  if(!i.hold_id){await change(db,id,i,owner,{state:i.state==='NOT_STARTED'&&r.payment_state==='unpaid'?'HOLD_FAILED':'HOLD_UNKNOWN'});continue;}
  let d;try{d=await (await api(env,i.provider)).get(i.hold_id);}catch{}
  if(r.payment_state==='paid'&&proof(d,i,r))await change(db,id,i,owner,{state:'CONFIRMED',voucher:JSON.stringify(safeVoucher(d)),error_code:null});
  else if(r.payment_state==='paid'?terminalUnpaid(d,i):releasedBeforePay(d,i))await change(db,id,i,owner,{state:r.payment_state==='paid'?'CONFIRM_FAILED':'RELEASED'});
  else await change(db,id,i,owner,{state:r.payment_state==='paid'?'CONFIRM_UNKNOWN':'HOLD_UNKNOWN'});
 }
 const items=await lines(db,id),state=r.payment_state==='paid'?(items.every(i=>i.state==='CONFIRMED')?'CONFIRMED':items.some(i=>i.state==='CONFIRM_UNKNOWN')?'UNKNOWN':items.some(i=>i.state==='CONFIRM_FAILED')?'PARTIAL':'UNKNOWN'):(items.every(i=>['HOLD_FAILED','RELEASED'].includes(i.state))?'REVIEW_REQUIRED':'UNKNOWN_BEFORE_PAYMENT');
 await finish(db,id,owner,state);return originStatus(env,id);
}

export async function refundOriginUnfulfilled(env,id,input){
 if(input?.consent!==true||!Array.isArray(input.itemIds)||input.itemIds.length<1||input.itemIds.length>6||input.itemIds.some(x=>!validId(x))||new Set(input.itemIds).size!==input.itemIds.length)
  fail(400,'INVALID_REFUND','Pilih layanan dan setujui refund simulasi.');
 const db=env.DB,r=await load(db,id);
 if(!r||r.payment_state!=='paid'||!['PARTIAL','UNKNOWN'].includes(r.state)||r.owner)fail(409,'REFUND_NOT_READY','Pesanan belum dapat direfund.');
 env={...env,interopTrace:await originTrace(r.reference.startsWith('PAY-STY-')?r.reference.slice(4):null)};
 const existing=new Set((await all(db,'SELECT item_id FROM hotel_origin_refunds WHERE booking_id=?',id)).map(i=>i.item_id));
 const items=await lines(db,id),selected=input.itemIds.map(x=>items.find(i=>i.item_id===x));
 if(selected.some(i=>!i||!existing.has(i.item_id)&&(i.state!=='CONFIRM_FAILED'||!i.hold_id)))fail(409,'REFUND_NOT_ELIGIBLE','Layanan belum terbukti gagal dan tidak teralokasi.');
 const fresh=selected.filter(i=>!existing.has(i.item_id));
 if(!fresh.length)return originStatus(env,id);
 const owner=crypto.randomUUID(),claim=await run(db,"UPDATE hotel_origin_orders SET owner=?,state='REFUND_VERIFYING',updated_ms=? WHERE booking_id=? AND owner IS NULL AND state=? AND payment_state='paid' AND updated_ms=?",owner,Date.now(),id,r.state,r.updated_ms);
 if(!claim.meta.changes)fail(409,'REFUND_NOT_READY','Pesanan sedang diperiksa.');
 try{
  for(const i of fresh){
   const d=await (await api(env,i.provider)).get(i.hold_id);
   if(!terminalUnpaid(d,i))fail(409,'REFUND_NOT_ELIGIBLE','Bukti provider tidak cocok; tidak ada refund dicatat.');
  }
  const ops=[];
  for(const i of fresh)ops.push(stmt(db,'INSERT INTO hotel_origin_refunds(booking_id,item_id,amount,reference) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND owner=? AND state=\'REFUND_VERIFYING\')',id,i.item_id,i.amount,'REF-'+(await hash(id+':'+i.item_id)).slice(0,48),id,owner));
  ops.push(stmt(db,'UPDATE hotel_origin_orders SET owner=NULL,state=?,updated_ms=? WHERE booking_id=? AND owner=?',r.state,Date.now(),id,owner));
  const result=await db.batch(ops);if(result.some(x=>!x.meta.changes))fail(409,'CLAIM_LOST','Periksa status pesanan yang sama.');
 }catch(e){await run(db,'UPDATE hotel_origin_orders SET owner=NULL,state=?,updated_ms=? WHERE booking_id=? AND owner=?',r.state,Date.now(),id,owner);throw e;}
 return originStatus(env,id);
}


async function cancellationClient(env,peer){
 if(peer==='transport'){
  const c=transportInterop(env),cap=await c.getCapabilities();
  return {cap,get:id=>c.getHold(id),cancel:(id,k,body)=>c.cancelHold(id,k,body)};
 }
 const c=wisataInterop(env),cap=await c.capability();
 return {cap,get:id=>c.request('holds/'+id),cancel:(id,k,body)=>c.request('holds/'+id+'/cancel',{method:'POST',key:k,body})};
}
export function cancellationProof(d,total){
 if(!d||d.reservationState!=='cancelled'||!Number.isSafeInteger(d.refundAmount)||d.refundAmount<0||d.refundAmount>total)return null;
 const amount=d.refundAmount,expected=amount===total?'refunded':amount>0?'partially_refunded':'paid';
 return d.paymentState===expected?{amount,state:expected}:null;
}
async function cancellationEligible(db,r,items){
 if(!r||r.payment_state!=='paid'||!['CONFIRMED','PARTIAL'].includes(r.state)||r.owner)return false;
 const refunds=await all(db,'SELECT item_id,amount FROM hotel_origin_refunds WHERE booking_id=?',r.booking_id);
 return items.every(i=>i.state==='CONFIRMED'&&i.hold_id||i.state==='CONFIRM_FAILED'&&refunds.some(f=>f.item_id===i.item_id&&f.amount===i.amount));
}
export async function cancelOriginAddons(env,id,input,{client=cancellationClient}={}){
 if(env.HOTEL_ORIGIN_CANCEL_ENABLED!=='true')fail(503,'CANCEL_DISABLED','Pembatalan layanan tambahan belum aktif.');
 if(input?.consent!==true||!Array.isArray(input.itemIds)||input.itemIds.length<1||input.itemIds.length>6||input.itemIds.some(x=>!validId(x))||new Set(input.itemIds).size!==input.itemIds.length)fail(400,'INVALID_CANCEL','Pilih layanan dan setujui pembatalan simulasi.');
 const db=env.DB,r=await load(db,id),selected=input.itemIds.map(x=>x);
 const byId=new Map((await lines(db,id)).map(i=>[i.item_id,i]));
 if(!await cancellationEligible(db,r,[...byId.values()])||selected.some(x=>byId.get(x)?.state!=='CONFIRMED'||!byId.get(x)?.hold_id))fail(409,'CANCEL_NOT_READY','Pesanan belum siap untuk pembatalan layanan.');
 env={...env,interopTrace:await originTrace(r.reference.startsWith('PAY-STY-')?r.reference.slice(4):null)};
 for(const iid of selected){
  const i=byId.get(iid),owner=crypto.randomUUID(),at=Date.now(),cancelKey=key('cancel',i),reference='REF-'+(await hash(id+':cancel:'+iid)).slice(0,48);
  const claimed=await db.batch([
   stmt(db,`INSERT INTO hotel_origin_cancellations(booking_id,item_id,cancel_key,reference,state)
      SELECT ?,?,?,?,'requested' WHERE EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND state IN ('CONFIRMED','PARTIAL') AND payment_state='paid' AND owner IS NULL)
      ON CONFLICT(booking_id,item_id) DO NOTHING`,id,iid,cancelKey,reference,id),
   stmt(db,`UPDATE hotel_origin_cancellations SET owner=?,lease_until=? WHERE booking_id=? AND item_id=?
      AND state IN ('requested','pending_confirmation','manual_required','rejected') AND (owner IS NULL OR lease_until<=?)
      AND EXISTS(SELECT 1 FROM hotel_origin_orders WHERE booking_id=? AND state IN ('CONFIRMED','PARTIAL') AND payment_state='paid' AND owner IS NULL)`,owner,at+120000,id,iid,at,id)
  ]);
  if(!claimed[1].meta.changes)continue;
  const journal=await one(db,'SELECT * FROM hotel_origin_cancellations WHERE booking_id=? AND item_id=? AND owner=?',id,iid,owner);
  if(!journal)continue;
  let armed=!!journal.armed;
  async function save(state,error=null,p=null,arm=false){
   const out=await run(db,`UPDATE hotel_origin_cancellations SET state=?,error_code=?,refund_amount=?,payment_state=?,
     armed=CASE WHEN ? THEN 1 ELSE armed END,owner=?,lease_until=? WHERE booking_id=? AND item_id=? AND owner=?`,
     state,error,p?.amount??null,p?.state??null,arm?1:0,arm?owner:null,arm?Date.now()+120000:0,id,iid,owner);
   if(!out.meta.changes)fail(409,'CLAIM_LOST','Periksa pembatalan yang sama.');
   if(arm)armed=true;
  }
  try{
   const c=await client(env,i.provider);
   if(c.cap.cancelSupported!==true&&!armed){await save('manual_required','CANCEL_NOT_SUPPORTED');continue;}
   const d=await c.get(i.hold_id);
   if(!exact(d,i))throw Error('unknown identity');
   if(!armed&&!proof(d,i,r)){await save('manual_required','PAYMENT_PROOF_REQUIRED');continue;}
   await save('pending_confirmation',null,null,true);
   const reply=await c.cancel(i.hold_id,journal.cancel_key,{reason:'customer_request',refund:{method:'simulated',reference:journal.reference}});
   const p=cancellationProof(reply,i.amount),observed=await c.get(i.hold_id),verified=exact(observed,i)&&observed.payment?.method==='simulated'&&observed.payment.reference===r.reference&&observed.payment.amount===i.amount&&cancellationProof(observed,i.amount);
   if(!p||!verified||p.amount!==verified.amount||p.state!==verified.state)throw Error('unknown cancellation proof');
   await save('done',null,p);
  }catch(e){
   if(e.code==='CLAIM_LOST')throw e;
   await save(armed?'pending_confirmation':e.code==='CANCEL_NOT_ALLOWED'?'rejected':'pending_confirmation',e.code==='CANCEL_NOT_ALLOWED'?'CANCEL_NOT_ALLOWED':'OUTCOME_UNKNOWN');
  }
 }
 return originStatus(env,id);
}


export async function cancelWholeOrigin(env,id,input,{client=cancellationClient}={}){
 if(env.HOTEL_ORIGIN_CANCEL_ENABLED!=='true')fail(503,'CANCEL_DISABLED','Pembatalan keranjang belum aktif.');
 if(input?.consent!==true||input.cancelAll!==true)fail(400,'INVALID_CANCEL','Konfirmasi pembatalan seluruh keranjang wajib.');
 const db=env.DB,r=await load(db,id),existing=await one(db,'SELECT * FROM hotel_origin_primary_cancellations WHERE booking_id=?',id);
 if(existing?.state==='done')return originStatus(env,id);
 const eligible=b=>b&&b.source==='website'&&b.status==='confirmed'&&b.payment_status==='paid'&&b.total_price===r.room_total&&b.paid_amount===r.room_total&&cancellation(b).allowed;
 const booking=await one(db,'SELECT * FROM bookings WHERE id=?',id),items=await lines(db,id);
 if(!await cancellationEligible(db,r,items)||!eligible(booking))fail(409,'PRIMARY_CANCEL_NOT_ALLOWED','Reservasi utama belum dapat dibatalkan.');
 const reference='REF-'+(await hash(id+':primary-cancel')).slice(0,48);
 await run(db,`INSERT INTO hotel_origin_primary_cancellations(booking_id,reference,state) VALUES(?,?,'requested')
 ON CONFLICT(booking_id) DO UPDATE SET state='requested',error_code=NULL WHERE state<>'done'`,id,reference);
 const confirmed=items.filter(i=>i.state==='CONFIRMED');
 if(confirmed.length)await cancelOriginAddons(env,id,{consent:true,itemIds:confirmed.map(i=>i.item_id)},{client});
 const journal=await all(db,'SELECT item_id,state FROM hotel_origin_cancellations WHERE booking_id=?',id);
 if(confirmed.some(i=>!journal.some(j=>j.item_id===i.item_id&&j.state==='done')))return originStatus(env,id);
 const current=await one(db,'SELECT * FROM bookings WHERE id=?',id);
 if(!eligible(current)){
  if((await one(db,'SELECT state FROM hotel_origin_primary_cancellations WHERE booking_id=?',id))?.state==='done')return originStatus(env,id);
  await run(db,"UPDATE hotel_origin_primary_cancellations SET state='manual_required',error_code='PRIMARY_POLICY_CHANGED' WHERE booking_id=? AND state<>'done'",id);
  return originStatus(env,id);
 }
 const amount=cancellation(current).refundAmount,payment=amount===r.room_total?'refunded':amount>0?'partially_refunded':'paid';
 // Trigger guards all live evidence and atomically updates the booking.
 await run(db,"UPDATE hotel_origin_primary_cancellations SET state='done',refund_amount=?,payment_state=?,error_code=NULL WHERE booking_id=? AND state='requested'",amount,payment,id);
 return originStatus(env,id);
}

export function canonicalOrderStatus(state,items){
 if(state==='CANCELLED')return 'cancelled';
 if(state==='CANCEL_PENDING'||items.some(i=>['HOLD_UNKNOWN','HOLD_IN_FLIGHT','CONFIRM_UNKNOWN','CONFIRM_PENDING','RELEASE_UNKNOWN','RELEASE_PENDING','HELD'].includes(i.state))&&state!=='PREPARING')return 'pending_confirmation';
 if(['PARTIAL','PARTIALLY_FULFILLED'].includes(state))return 'partially_fulfilled';
 if(state==='CONFIRMED')return 'paid';
 if(['NONE','REVIEW_REQUIRED'].includes(state))return 'draft';
 if(state==='PREPARING')return 'awaiting_payment';
 return 'pending_confirmation';
}
function canonicalLine(i,c){
 const requested=!!c&&!['done','rejected'].includes(c.state);
 const unresolved=!!(requested&&c.armed);
 const payment=['unpaid','paid','failed','refunded','partially_refunded','not_applicable'].includes(i.paymentState)?i.paymentState:null;
 return {reservationState:unresolved?null:i.state==='CANCELLED'?'cancelled':i.state==='CONFIRMED'?'reserved':i.state==='HELD'?'awaiting_payment':null,
 paymentState:payment,settlementState:i.settlementState||(!unresolved&&i.state==='CONFIRMED'?'allocated':null),
 cancellationState:c?.state==='done'?'done':c?.state==='rejected'?'rejected':requested?'requested':'none',
 refundState:i.refund?.amount>0?'done':unresolved?'pending':'none'};
}


// PM recovery: no new HOLD, CONFIRM or payment; verified local simulated refund only.
// New paid orders have a durable deadline. Historical orders are not backfilled.
export async function scheduledOriginRecovery(env,{clock=Date.now,reconcile=reconcileOrigin,refund=refundOriginUnfulfilled}={}){
 if(env.HOTEL_ORIGIN_RECOVERY_ENABLED!=='true'||!['staging','production'].includes(env.BOOKING_EVENT_SCOPE))return {status:'disabled'};
 const db=env.DB,at=clock();
 // Observe completed checkouts without calling partners.
 await run(db,"UPDATE hotel_origin_recovery SET state='done',lease_id=NULL WHERE state='pending' AND lease_until_ms<=? AND EXISTS(SELECT 1 FROM hotel_origin_orders o WHERE o.booking_id=hotel_origin_recovery.booking_id AND o.state='CONFIRMED' AND o.owner IS NULL)",at);
 await run(db,"UPDATE hotel_origin_recovery SET state='manual_required',lease_id=NULL WHERE state='pending' AND deadline_ms<=? AND lease_until_ms<=?",at,at);
 const due=await all(db,"SELECT booking_id FROM hotel_origin_recovery WHERE state='pending' AND next_attempt_ms<=? AND deadline_ms>? AND lease_until_ms<=? ORDER BY next_attempt_ms LIMIT 3",at,at,at);
 let processed=0;
 for(const {booking_id:id} of due){
  const lease=crypto.randomUUID(),now=clock();
  const claim=await one(db,"UPDATE hotel_origin_recovery SET lease_id=?,lease_until_ms=?,attempts=attempts+1 WHERE booking_id=? AND state='pending' AND next_attempt_ms<=? AND deadline_ms>? AND lease_until_ms<=? RETURNING *",lease,now+120000,id,now,now,now);
  if(!claim)continue;
  processed++;
  let done=false;
  try{
   let view=await reconcile(env,id);
   // Use the already-guarded per-line refund operation under PM's automatic
   // compensation rule; user-facing refund endpoint retains consent validation.
   for(const line of view.addons||[]){
    if(clock()>=claim.deadline_ms)break;
    if(line.refundEligible){try{view=await refund(env,id,{consent:true,itemIds:[line.itemId]});}catch{}}
   }
   done=!!view.order&&!view.order.processing&&view.addons.every(i=>i.state==='CONFIRMED'||i.state==='CONFIRM_FAILED'&&i.refund);
  }catch{}
  const end=clock();
  await run(db,"UPDATE hotel_origin_recovery SET state=?,next_attempt_ms=?,lease_id=NULL,lease_until_ms=0 WHERE booking_id=? AND lease_id=?",done?'done':end>=claim.deadline_ms?'manual_required':'pending',(Math.floor(now/120000)+1)*120000,id,lease);
 }
 return {status:'ok',processed};
}
