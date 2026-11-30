import {ApiError, validRange, toRoom, cancellation, localToday} from './logic.mjs';
import {peakUsage} from './room-inventory.mjs';
import {canonicalFeedReady} from './booking-events.mjs';
import {semanticRegion, REGION_CONCEPTS} from './semantic.mjs';

export const lodgingRoute = /^\/interop\/(capabilities|offers|holds(?:\/[\w-]+(?:\/(?:confirm|release|cancel))?)?)$/;
const fail = (status, code, message) => { throw new ApiError(status, code, message); };
const encoder = new TextEncoder();
const json = (body, status=200) => Response.json(body, {status, headers:{'Cache-Control':'no-store'}});
const iso = ms => new Date(ms).toISOString();
const clock = "CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
const base64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const decode = text => Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')), c=>c.charCodeAt(0));
const hmac = secret => crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);

async function signOffer(key, fields) {
  const payload = base64(encoder.encode(JSON.stringify(fields)));
  return payload+'.'+base64(await crypto.subtle.sign('HMAC',key,encoder.encode(payload)));
}
async function verifyOffer(key,id,partner) {
  try {
    const [payload,signature,extra] = id.split('.');
    if(extra===undefined && await crypto.subtle.verify('HMAC',key,decode(signature),encoder.encode(payload))) {
      const [owner,room,hotel,start,end,nightly,expiry] = JSON.parse(new TextDecoder().decode(decode(payload)));
      if(owner===partner && expiry>Date.now()) return {room,hotel,start,end,nightly,expiry,nights:validRange(start,end)};
    }
  } catch {}
  fail(422,'INVALID_OFFER','Penawaran kamar tidak berlaku. Muat ulang penawaran.');
}
function positive(value,fallback) {
  if(value===null)return fallback;
  if(!/^[1-9]\d*$/.test(value)||!Number.isSafeInteger(Number(value)))fail(400,'INVALID_FILTER','Filter jumlah tidak valid.');
  return Number(value);
}

async function offers(req,db,partner,key) {
  const q=new URL(req.url).searchParams;
  const start=q.get('startDate'),end=q.get('endDate'),nights=validRange(start,end);
  const quantity=positive(q.get('quantity')??q.get('units'),1),limit=positive(q.get('limit'),250);
  const region=q.get('regionId'),city=region?(REGION_CONCEPTS.find(r=>r.conceptId===region)??semanticRegion(region))?.hotelLabel:null;
  if((region&&!city)||(q.has('entityType')&&q.get('entityType')!=='lodging'))fail(400,'INVALID_FILTER','Jenis sumber atau wilayah tidak sesuai.');
  const now=Date.now(), expiry=now+300000, result=[];
  if(quantity===1){
    const rows=await db.prepare(`SELECT * FROM (SELECT r.*,h.name AS hotel_name,h.city AS hotel_city,
      r.total_units-${peakUsage} AS remaining FROM rooms r JOIN hotels h ON h.id=r.hotel_id
      WHERE (? IS NULL OR h.city=?) AND (? IS NULL OR r.id=?)) WHERE remaining>0 ORDER BY id LIMIT ?`)
      .bind(start,end,city,city,q.get('resourceId'),q.get('resourceId'),limit).all();
    for(const r of rows.results){
      const room=toRoom(r),total=r.price_per_night*nights;
      result.push({provider:'hotel',entityType:'lodging',resourceId:r.id,regionId:room.regionId,name:r.hotel_name+' — '+r.room_type,
        description:String(r.description||'').slice(0,500),imageUrl:httpsUrlOrNull(r.image_url),
        offerId:await signOffer(key,[partner,r.id,r.hotel_id,start,end,r.price_per_night,expiry]),
        startDate:start,endDate:end,period:{startDate:start,endDate:end},expiresAt:iso(expiry),
        price:r.price_per_night,priceUnit:'night',totalPrice:total,currency:'IDR',priceType:'SIMULATED',simulation:true,
        units:1,quantity:1,available:true,remaining:r.remaining,unitsAvailable:r.remaining,location:{lat:null,lng:null},
        attributes:{hotelId:r.hotel_id,roomId:r.id,capacity:r.capacity}});
    }
  }
  return json({provider:'hotel',generatedAt:iso(now),offers:result});
}

const snapshotQuery = `SELECT h.*,b.payment_status,b.payment_method,b.paid_amount,b.status AS booking_status FROM lodging_holds h
 LEFT JOIN bookings b ON b.id=h.booking_id`;
// Contract 0.2: imageUrl is an absolute https URL or null, never a relative path.
function httpsUrlOrNull(v) {
  try{const u=new URL(String(v||''));return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
async function snapshot(db,h) {
  const reserved=h.state==='reserved';
  const state=h.booking_status==='cancelled'?'cancelled':h.state;
  const out={provider:'hotel',entityType:'lodging',holdId:h.id,externalRef:h.external_ref,offerId:h.offer_id,
    resourceId:h.room_id,startDate:h.check_in_date,endDate:h.check_out_date,quantity:1,
    reservationState:state,paymentState:h.payment_status||'unpaid',fulfillmentState:reserved?h.booking_status:'not_assigned',
    expiresAt:iso(h.expires_at),totalPrice:h.total_price,currency:'IDR',priceType:'SIMULATED',simulation:true};
  // Contract 0.2: `voucher` exists only on a reserved hold. A null value breaks consumers that parse it when present.
  if(state==='reserved')out.voucher={code:h.booking_id,bookingId:h.booking_id,roomId:h.room_id,hotelId:h.hotel_id,
    note:h.payment_method==='partner_simulated'?'Pembayaran simulasi tercatat dari aplikasi asal.':'Pembayaran kamar mengikuti prosedur JogjaStay.',startDate:h.check_in_date,endDate:h.check_out_date,
    totalPrice:h.total_price,currency:'IDR'};
  let journal=null;
  if(state==='cancelled'&&await cancellationReady({DB:db})){
    journal=await db.prepare('SELECT * FROM lodging_cancellations WHERE hold_id=?').bind(h.id).first();
    if(journal){out.paymentState=await cancelWireState(db,journal);out.refundAmount=journal.refund_amount;}
  }
  if((state==='reserved'&&h.payment_status==='paid'||journal&&['paid','refunded','partially_refunded'].includes(journal.payment_state))&&h.payment_method==='partner_simulated'){
    const receipt=await db.prepare('SELECT reference,amount,created_at FROM lodging_simulated_payments WHERE hold_id=?').bind(h.id).first();
    if(!receipt||receipt.amount!==h.total_price||h.paid_amount!==h.total_price||!Number.isFinite(Date.parse(receipt.created_at)))fail(503,'PAYMENT_PROOF_UNAVAILABLE','Bukti pembayaran tidak konsisten.');
    out.payment={method:'simulated',reference:receipt.reference,amount:receipt.amount,paidAt:new Date(receipt.created_at).toISOString()};
  }
  return out;
}
function textField(v,max) {return typeof v==='string'&&v.length<=max&&v.trim().length>0;}
function holdInput(body) {
  if(body.consent!==true)fail(400,'CONSENT_REQUIRED','Persetujuan tamu diperlukan.');
  if((body.quantity??1)!==1)fail(400,'INVALID_QUANTITY','Satu kamar per hold.');
  const {customer,externalRef,offerId,notes}=body;
  if(typeof externalRef!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(externalRef)||!textField(offerId,2048)||!textField(customer?.name,120)||!textField(customer?.phone,50)
    ||(customer.email!=null&&!textField(customer.email,255))||(notes!=null&&typeof notes!=='string')||(notes?.length??0)>500
    ||Object.keys(body).some(k=>!['offerId','quantity','externalRef','consent','customer','notes'].includes(k))
    ||Object.keys(customer).some(k=>!['name','phone','email'].includes(k)))fail(400,'INVALID_HOLD','Data hold atau tamu tidak valid.');
  return [offerId,externalRef,1,customer.name,customer.phone,customer.email??null,notes??null];
}
function requireIdempotency(req) {
  const idem=req.headers.get('Idempotency-Key')||'';
  if(!/^[A-Za-z0-9_-]{16,100}$/.test(idem))fail(400,'IDEMPOTENCY_REQUIRED','Gunakan Idempotency-Key yang valid.');
  return idem;
}
async function createHold(req,db,partner,key,readBody) {
  const idem=requireIdempotency(req);
  if((req.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()!=='application/json')
    fail(415,'UNSUPPORTED_MEDIA_TYPE','Gunakan Content-Type application/json.');
  let body;
  try{body=await readBody(req);}catch(e){if(e instanceof ApiError && e.status===400)fail(400,'BAD_JSON','Format JSON hold tidak valid.');throw e;}
  const normalized=holdInput(body);
  const fingerprint=base64(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(normalized))));
  const lookup=()=>db.prepare(snapshotQuery+' WHERE h.partner_id=? AND (h.idempotency_key=? OR h.external_ref=?)')
    .bind(partner,idem,body.externalRef).first();
  async function replay(h){
    if(h.fingerprint!==fingerprint||h.idempotency_key!==idem)fail(409,'IDEMPOTENCY_CONFLICT','Kunci atau referensi telah dipakai.');
    return json(await snapshot(db,h));
  }
  const old=await lookup();
  if(old)return replay(old);
  const o=await verifyOffer(key,body.offerId,partner),id='LH-'+crypto.randomUUID();
  const insert=await db.prepare(`INSERT INTO lodging_holds
    (id,partner_id,idempotency_key,fingerprint,external_ref,offer_id,hotel_id,room_id,check_in_date,check_out_date,total_price,state,expires_at,booking_id,customer_name,customer_phone)
    SELECT ?,?,?,?,?,?,r.hotel_id,r.id,?,?,?,'awaiting_payment',${clock}+900000,?,?,? FROM rooms r
    WHERE r.id=? AND r.hotel_id=? AND r.price_per_night=? AND ${clock}<? AND r.total_units>${peakUsage}
    ON CONFLICT DO NOTHING`).bind(id,partner,idem,fingerprint,body.externalRef,body.offerId,o.start,o.end,o.nightly*o.nights,
      'HB-'+Array.from(crypto.getRandomValues(new Uint8Array(8)),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase(),body.customer.name,body.customer.phone,
      o.room,o.hotel,o.nightly,o.expiry,o.start,o.end).run();
  const h=await lookup();
  if(insert.meta.changes&&h)return json(await snapshot(db,h),201);
  if(h)return replay(h);
  const current=await db.prepare('SELECT price_per_night,hotel_id FROM rooms WHERE id=?').bind(o.room).first();
  if(!current||current.price_per_night!==o.nightly||current.hotel_id!==o.hotel||o.expiry<=Date.now())fail(422,'INVALID_OFFER','Harga atau penawaran telah berubah.');
  fail(409,'NOT_AVAILABLE','Kamar tidak tersedia pada tanggal tersebut.');
}

async function paymentEnabled(env){
  if(env.LODGING_SIMULATED_PAYMENT_ENABLED!=='true')return false;
  try{await env.DB.prepare('SELECT hold_id FROM lodging_simulated_payments LIMIT 1').bind().first();return true;}
  catch{return false;}
}
function parsePayment(body){
  if(Object.keys(body).length===0)return null;
  const p=body.payment;
  if(Object.keys(body).length!==1||!p||typeof p!=='object'||Array.isArray(p)
    ||Object.keys(p).length!==3||p.method!=='simulated'||typeof p.reference!=='string'
    ||!/^[A-Za-z0-9_-]{1,100}$/.test(p.reference)||!Number.isSafeInteger(p.amount)||p.amount<0)
      fail(400,'INVALID_PAYMENT','Pembayaran simulasi tidak valid.');
  return p;
}
async function cancellationReady(env){
  try{await env.DB.prepare('SELECT hold_id FROM lodging_cancellations LIMIT 1').bind().first();return true;}
  catch{return false;}
}
async function cancelWireReady(db){try{await db.prepare('SELECT hold_id FROM lodging_cancel_wire LIMIT 1').bind().first();return true;}catch{return false;}}
async function cancelWireState(db,row){
 if(row.payment_state!=='not_applicable')return row.payment_state;
 try{return (await db.prepare('SELECT payment_state FROM lodging_cancel_wire WHERE hold_id=?').bind(row.hold_id).first())?.payment_state||row.payment_state;}catch{return row.payment_state;}
}
async function cancelHold(env,partner,id,req,readBody,old){
  const db=env.DB,idem=requireIdempotency(req);
  if((req.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()!=='application/json')
    fail(415,'UNSUPPORTED_MEDIA_TYPE','Gunakan Content-Type application/json.');
  const body=await readBody(req),refund=body.refund;
  if(Object.keys(body).length!==2||body.reason!=='customer_request'||!refund||
     typeof refund!=='object'||Array.isArray(refund)||Object.keys(refund).length!==2||
     refund.method!=='simulated'||typeof refund.reference!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(refund.reference))
    fail(400,'BAD_JSON','Data pembatalan tidak valid.');
  if(!await cancellationReady(env))fail(503,'INTEROP_NOT_CONFIGURED','Jurnal pembatalan belum tersedia.');
  const fingerprint=base64(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify([body.reason,refund.method,refund.reference]))));
  const lookup=()=>db.prepare('SELECT * FROM lodging_cancellations WHERE partner_id=? AND idem_key=?').bind(partner.id,idem).first();
  const replay=async row=>{
    if(row.hold_id!==id||row.fingerprint!==fingerprint)fail(409,'IDEMPOTENCY_CONFLICT','Kunci pembatalan telah digunakan.');
    return json({reservationState:'cancelled',paymentState:await cancelWireState(db,row),refundAmount:row.refund_amount});
  };
  const prior=await lookup();if(prior)return replay(prior);
  if(!await cancelWireReady(db))fail(503,'INTEROP_NOT_CONFIGURED','Migrasi wire pembatalan belum tersedia.');
  if(env.INTEROP_CANCEL_ENABLED!=='true')fail(503,'INTEROP_NOT_CONFIGURED','Pembatalan mitra belum diaktifkan.');
  const policy=cancellation({...old,status:old.booking_status});
  if(old.state!=='reserved'||!policy.allowed)fail(409,'CANCEL_NOT_ALLOWED','Reservasi tidak dapat dibatalkan.');
  const receipt=await db.prepare('SELECT reference,amount FROM lodging_simulated_payments WHERE hold_id=?').bind(id).first();
  const paid=old.payment_status==='paid'&&old.payment_method==='partner_simulated'&&receipt&&receipt.amount===old.total_price&&old.paid_amount===old.total_price;
  const legacy=old.payment_status==='unpaid'&&old.paid_amount===0&&!receipt;
  if(!paid&&!legacy)fail(409,'CANCEL_NOT_ALLOWED','Bukti pembayaran perlu direkonsiliasi.');
  const amount=paid?policy.refundAmount:0;
  const state=paid?(amount===old.paid_amount?'refunded':amount>0?'partially_refunded':'paid'):'not_applicable';
  // A single D1 batch commits the journal, booking and hold together. The insert
  // rechecks ownership, live status and receipt; subsequent writes require this exact journal.
  const receiptGuard=paid?
    "b.payment_method='partner_simulated' AND b.payment_status='paid' AND b.paid_amount=h.total_price AND EXISTS(SELECT 1 FROM lodging_simulated_payments p WHERE p.hold_id=h.id AND p.amount=h.total_price)":
    "b.payment_status='unpaid' AND b.paid_amount=0 AND NOT EXISTS(SELECT 1 FROM lodging_simulated_payments p WHERE p.hold_id=h.id)";
  const journalGuard='EXISTS(SELECT 1 FROM lodging_cancellations c WHERE c.partner_id=? AND c.idem_key=? AND c.hold_id=? AND c.fingerprint=?)';
  const params=[partner.id,idem,id,fingerprint];
  await db.batch([
    db.prepare(`INSERT INTO lodging_cancellations(partner_id,idem_key,hold_id,fingerprint,refund_amount,payment_state,created_at)
       SELECT h.partner_id,?,h.id,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')
       FROM lodging_holds h JOIN bookings b ON b.id=h.booking_id
       WHERE h.id=? AND h.partner_id=? AND h.state='reserved' AND b.status='confirmed'
       AND b.check_in_date=? AND b.check_out_date=? AND b.check_out_date>? AND h.total_price=? AND ${receiptGuard}
       ON CONFLICT DO NOTHING`).bind(idem,fingerprint,amount,state,id,partner.id,old.check_in_date,old.check_out_date,localToday(),old.total_price),
    db.prepare(`UPDATE bookings SET status='cancelled',cancelled_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),cancel_reason='customer_request',
       refund_amount=?,payment_status=? WHERE id=? AND status='confirmed' AND ${journalGuard}`)
       .bind(amount,state,old.booking_id,...params),
    db.prepare(`UPDATE lodging_holds SET state='cancelled',customer_name=NULL,customer_phone=NULL
       WHERE id=? AND partner_id=? AND state='reserved' AND ${journalGuard}
       AND EXISTS(SELECT 1 FROM bookings b WHERE b.id=lodging_holds.booking_id AND b.status='cancelled')`)
       .bind(id,partner.id,...params)
  ]);
  const saved=await lookup();
  if(!saved)fail(409,'CANCEL_NOT_ALLOWED','Reservasi telah berubah.');
  return replay(saved);
}
async function manage(env,partner,id,action,req,readBody) {
  const db=env.DB,where=' WHERE id=? AND partner_id=?';
  const lookup=()=>db.prepare(snapshotQuery+' WHERE h.id=? AND h.partner_id=?').bind(id,partner.id).first();
  const old=await lookup();
  if(!old)fail(404,'NOT_FOUND','Hold tidak ditemukan.');
  if(action==='cancel')return cancelHold(env,partner,id,req,readBody,old);
  if(action==='confirm'){
    const pay=parsePayment(await readBody(req,{allowEmpty:true}));
    const idem=requireIdempotency(req);
    if(pay){
      if(!await paymentEnabled(env))fail(503,'INTEROP_NOT_CONFIGURED','Pembayaran simulasi mitra belum diaktifkan.');
      if(pay.amount!==old.total_price)fail(400,'INVALID_PAYMENT','Nominal harus sama dengan harga hold.');
      const previous=await db.prepare('SELECT reference,amount,confirm_key FROM lodging_simulated_payments WHERE hold_id=?').bind(id).first();
      if(previous&&(previous.reference!==pay.reference||previous.amount!==pay.amount||previous.confirm_key!==idem))
        fail(409,'IDEMPOTENCY_CONFLICT','Pembayaran sudah tercatat dengan identitas berbeda.');
      if(old.booking_status==='cancelled'||(old.state==='reserved'&&!previous&&(old.booking_status!=='confirmed'||old.payment_status!=='unpaid')))
        fail(409,'HOLD_NOT_ACTIVE','Reservasi tidak dapat menerima pembayaran ini.');
    }
    const batch=[
      db.prepare(`UPDATE lodging_holds SET state='reserved' ${where} AND state='awaiting_payment' AND expires_at>${clock}`).bind(id,partner.id),
      db.prepare(`INSERT INTO bookings(id,hotel_id,room_id,guest_name,guest_phone,check_in_date,check_out_date,total_price,source)
        SELECT booking_id,hotel_id,room_id,customer_name,customer_phone,check_in_date,check_out_date,total_price,?
        FROM lodging_holds ${where} AND state='reserved' AND customer_name IS NOT NULL`).bind(partner.name,id,partner.id)
    ];
    if(pay){
      batch.push(db.prepare(`INSERT INTO lodging_simulated_payments(hold_id,reference,amount,confirm_key,created_at)
        SELECT h.id,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now')
        FROM lodging_holds h JOIN bookings b ON b.id=h.booking_id
        WHERE h.id=? AND h.partner_id=? AND h.state='reserved' AND b.status='confirmed' AND b.payment_status='unpaid' AND h.total_price=?
        ON CONFLICT(hold_id) DO NOTHING`).bind(pay.reference,pay.amount,idem,id,partner.id,pay.amount));
      batch.push(db.prepare(`UPDATE bookings SET payment_status='paid',payment_method='partner_simulated',paid_amount=total_price,paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE status='confirmed' AND payment_status='unpaid' AND id IN (
          SELECT h.booking_id FROM lodging_holds h JOIN lodging_simulated_payments p ON p.hold_id=h.id
          WHERE h.id=? AND h.partner_id=? AND h.state='reserved' AND p.reference=? AND p.amount=? AND p.confirm_key=?)`)
        .bind(id,partner.id,pay.reference,pay.amount,idem));
    }
    batch.push(db.prepare("UPDATE lodging_holds SET customer_name=NULL,customer_phone=NULL"+where+" AND state='reserved'").bind(id,partner.id));
    await db.batch(batch);
    if(pay){
      const h=await lookup();
      if(h.state==='reserved'){
        const receipt=await db.prepare('SELECT reference,amount,confirm_key FROM lodging_simulated_payments WHERE hold_id=?').bind(id).first();
        if(!receipt||receipt.reference!==pay.reference||receipt.amount!==pay.amount||receipt.confirm_key!==idem)
          fail(409,'IDEMPOTENCY_CONFLICT','Konfirmasi pembayaran tidak cocok dengan jurnal.');
        if(h.booking_status==='cancelled'||h.payment_status!=='paid'||h.payment_method!=='partner_simulated')
          fail(409,'HOLD_NOT_ACTIVE','Pembayaran tidak aktif.');
      }
    }
  }
  if(action==='release')await db.prepare(`UPDATE lodging_holds SET state='cancelled',customer_name=NULL,customer_phone=NULL
    ${where} AND state='awaiting_payment' AND expires_at>${clock}`).bind(id,partner.id).run();
  await expire(db);
  const h=await lookup();
  if(!h)fail(404,'NOT_FOUND','Hold tidak ditemukan.');
  if(action==='confirm'&&h.state==='expired')fail(409,'HOLD_EXPIRED','Hold kamar kedaluwarsa.');
  if(action==='confirm'&&h.state==='cancelled')fail(409,'HOLD_RELEASED','Hold kamar telah dilepas.');
  if(action==='release'&&h.state==='reserved')fail(409,'ALREADY_CONFIRMED','Reservasi telah dikonfirmasi.');
  return json(await snapshot(db,h));
}
function expire(db){
  return db.prepare(`UPDATE lodging_holds SET state='expired', customer_name=NULL, customer_phone=NULL
    WHERE state='awaiting_payment' AND expires_at<=${clock}`).bind().run();
}
export async function handleLodging(req,env,partner,path,readBody) {
  if(!partner||!/^Bearer\s+\S+$/i.test(req.headers.get('Authorization')||''))fail(401,'UNAUTHORIZED','Token mitra diperlukan.');
  if(env.LODGING_INTEROP_ENABLED!=='true'||(env.LODGING_OFFER_SIGNING_KEY||'').length<32)
    fail(503,'INTEROP_NOT_CONFIGURED','Penyedia kamar belum diaktifkan.');
  const [, ,route,id,action]=path.split('/');
  if(route==='capabilities'&&req.method==='GET'){
    await env.DB.prepare('SELECT id FROM lodging_holds LIMIT 1').bind().first();
    const pay=await paymentEnabled(env);
    return json({contract:'0.2.0',provider:'hotel',entityTypes:['lodging'],holds:true,durableStorage:true,holdTtlMinutes:15,
      endDateExclusive:true,location:'region',requiredCustomerFields:['name','phone'],optionalCustomerFields:['email'],maxQuantity:1,paymentSupported:pay,paymentMode:pay?'simulated':'none',
      ...(env.INTEROP_CANCEL_ENABLED==='true'&&await cancellationReady(env)&&await cancelWireReady(env.DB)?{cancelSupported:true}:{}),
      ...(await canonicalFeedReady(env)?{bookingEvents:true}:{})});
  }
  if(route==='offers'&&req.method==='GET')return offers(req,env.DB,partner.id,await hmac(env.LODGING_OFFER_SIGNING_KEY));
  if(route==='holds'&&!id&&req.method==='POST'){
    await expire(env.DB);
    return createHold(req,env.DB,partner.id,await hmac(env.LODGING_OFFER_SIGNING_KEY),readBody);
  }
  if(route==='holds'&&id&&req.method===(action?'POST':'GET')){
    if(action)requireIdempotency(req);
    return manage(env,partner,id,action,req,readBody);
  }
  fail(405,'METHOD_NOT_ALLOWED','Metode tidak tersedia untuk rute ini.');
}
