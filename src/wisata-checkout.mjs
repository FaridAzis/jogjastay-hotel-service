import {recordLog,operation} from './interop-log.mjs';
import {traceHeaders} from './trace-context.mjs';
// JogjaStay-owned consumer for the existing six-operation Wisata Contract 0.2.
import {supportsInteropContract,ApiError,safePublicUrl} from './logic.mjs';
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const production='https://jogjawisata-service.vercel.app';
const retiredProduction='https://wisata-jogja-ten.vercel.app';
const idOk=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(s);
const dayOk=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
function origin(env){
 const raw=env.WISATA_INTEROP_ORIGIN||'';
 if(!safePublicUrl(raw))fail(503,'WISATA_NOT_READY','Origin integrasi wisata belum disetujui.');
 const u=new URL(raw);
 if(u.pathname!=='/'||u.search||u.hash||u.username||u.password)fail(503,'WISATA_NOT_READY','Origin integrasi wisata tidak valid.');
 const stage=env.hotelHostname==='jogjastay-interop-02.jogjawisata.workers.dev';
 if(stage&&[production,retiredProduction].includes(u.origin))fail(503,'WISATA_NOT_READY','Staging wisata harus terpisah dari produksi.');
 if(env.hotelHostname==='jogjastay-hotel-service.jogjawisata.workers.dev'&&u.origin!==production)fail(503,'WISATA_NOT_READY','Origin wisata produksi tidak cocok.');
 return u.origin;
}
export function wisataInterop(env){
 if(env.WISATA_INTEROP_CHECKOUT_ENABLED!=='true'||typeof env.WISATA_PARTNER_TOKEN!=='string'||env.WISATA_PARTNER_TOKEN.length<24)fail(503,'WISATA_NOT_READY','Pembayaran langsung wisata belum diaktifkan.');
 const base=origin(env);
 async function request(path,{method='GET',query,key,body}={}){
  const u=new URL('/api/v1/interop/'+path,base);
  if(query)u.search=new URLSearchParams(query);
  let res,data;const started=Date.now();
  try{
   const req=new Request(u,{method,redirect:'manual',headers:{...traceHeaders(env.interopTrace),Accept:'application/json',Authorization:'Bearer '+env.WISATA_PARTNER_TOKEN,...(key?{'Idempotency-Key':key}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(6000)});
   res=env.WISATA_SERVICE?await env.WISATA_SERVICE.fetch(req):await fetch(req);
   if(res.status>=300&&res.status<400||!res.headers.get('content-type')?.includes('application/json'))throw Error('unexpected response');
   const raw=await res.text();if(new TextEncoder().encode(raw).length>512000)throw Error('large response');
   data=JSON.parse(raw);if(!data||typeof data!=='object'||Array.isArray(data))throw Error('invalid response');
  }catch{await recordLog(env,{peer:'wisata',op:operation(path,method),status:res?.status??null,started,before:body,trace:env.interopTrace,correlation:env.interopTrace?.correlationId});fail(503,'WISATA_RESULT_UNKNOWN','Status wisata belum dapat dipastikan. Gunakan pilihan yang sama untuk mencoba lagi.');}
  await recordLog(env,{peer:'wisata',op:operation(path,method),status:res.status,started,before:body,data,trace:env.interopTrace,correlation:env.interopTrace?.correlationId});
  if(!res.ok){
   const code=typeof data.code==='string'&&/^[A-Z0-9_]{1,60}$/.test(data.code)?data.code:'WISATA_RESULT_UNKNOWN';
   if([400,401,403,404,409,415,422].includes(res.status)&&['INVALID_OFFER','NOT_AVAILABLE','CONSENT_REQUIRED','INVALID_PAYMENT','HOLD_EXPIRED','HOLD_RELEASED','ALREADY_CONFIRMED','NOT_FOUND','UNAUTHORIZED','INVALID_CUSTOMER','INVALID_QUANTITY','IDEMPOTENCY_CONFLICT','CANCEL_NOT_ALLOWED','BAD_JSON'].includes(code))fail(res.status,code,'Permintaan wisata ditolak: '+code);
   fail(503,'WISATA_RESULT_UNKNOWN','Status wisata belum dapat dipastikan. Gunakan pilihan yang sama untuk mencoba lagi.');
  }
  return data;
 }
 async function capability(){
  const cap=await request('capabilities');
  if(!supportsInteropContract(cap.contract)||cap.provider!=='wisata'||cap.holds!==true||cap.durableStorage!==true||cap.holdTtlMinutes!==15||cap.paymentSupported!==true||cap.paymentMode!=='simulated'||!cap.entityTypes?.includes('tourist_attraction'))fail(503,'WISATA_NOT_READY','Provider wisata belum mendukung reservasi dan pembayaran persisten.');
  if(!Array.isArray(cap.requiredCustomerFields)||cap.requiredCustomerFields.some(f=>!['name','email','phone'].includes(f)))fail(503,'WISATA_NOT_READY','Kebutuhan data wisata belum sesuai.');
  return cap;
 }
 return {request,capability};
}
const load=(db,id)=>one(db,'SELECT * FROM booking_wisata_checkout WHERE booking_id=?',id);
function result(row){
 if(!row)return null;
 return {state:row.state,selection:JSON.parse(row.selection_json),voucher:row.voucher_json?JSON.parse(row.voucher_json):null,simulation:true};
}
export async function wisataCheckoutStatus(env,bookingId){
 let row=null;
 try{row=await load(env.DB,bookingId);}catch{return {bookingAvailable:false,checkout:null};}
 let available=false;
 try{await wisataInterop(env).capability();available=true;}catch{}
 return {bookingAvailable:available,checkout:result(row)};
}
function selection(input,b){
 const x={destinationId:String(input.destinationId??''),visitDate:input.visitDate,qty:input.qty,expectedTotalPrice:input.expectedTotalPrice};
 if(input.consent!==true)fail(400,'CONSENT_REQUIRED','Setujui pengiriman kontak kepada Wisata Jogja.');
 if(!/^[1-9]\d{0,8}$/.test(x.destinationId)||!dayOk(x.visitDate)||x.visitDate<b.check_in_date||x.visitDate>=b.check_out_date||!Number.isSafeInteger(x.qty)||x.qty<1||x.qty>20||!Number.isSafeInteger(x.expectedTotalPrice)||x.expectedTotalPrice<0)fail(400,'VALIDATION_ERROR','Periksa destinasi, tanggal, jumlah dan harga tiket.');
 return x;
}
function match(d,row,x){
 return idOk(d.holdId)&&d.provider==='wisata'&&d.entityType==='tourist_attraction'&&d.externalRef===row.external_ref&&d.offerId===row.offer_id&&(!row.hold_id||d.holdId===row.hold_id)&&d.resourceId===x.destinationId&&d.startDate===x.visitDate&&d.quantity===x.qty&&d.totalPrice===x.expectedTotalPrice&&d.currency==='IDR'&&d.simulation===true&&d.priceType==='SIMULATED';
}
export async function bookWisataSimulated(env,b,input){
 if(b.status!=='confirmed')fail(409,'BOOKING_NOT_ACTIVE','Reservasi kamar tidak aktif.');
 const x=selection(input,b),db=env.DB,api=wisataInterop(env);
 const fp=await hash(JSON.stringify(x)),id=await hash('jogjastay-wisata-v1:'+b.id),ref='JSW-'+id.slice(0,48),owner=crypto.randomUUID(),payRef='PAY-'+id.slice(0,60);
 let row=await load(db,b.id);
 if(!row){
  const cap=await api.capability();
  if(x.qty>cap.maxQuantity)fail(400,'INVALID_QUANTITY','Jumlah tiket melebihi batas provider.');
  const customer={name:b.guest_name,email:b.guest_email,...(b.guest_phone?{phone:b.guest_phone}:{})};
  if(cap.requiredCustomerFields.some(f=>!customer[f]))fail(400,'INVALID_CUSTOMER','Data kontak reservasi belum lengkap untuk wisata.');
  const data=await api.request('offers',{query:{startDate:x.visitDate,endDate:x.visitDate,entityType:'tourist_attraction',quantity:String(x.qty),limit:'100'}});
  const offer=data.provider==='wisata'&&Array.isArray(data.offers)?data.offers.find(o=>o.resourceId===x.destinationId&&o.provider==='wisata'&&o.entityType==='tourist_attraction'&&o.period?.startDate===x.visitDate&&o.quantity===x.qty&&o.totalPrice===x.expectedTotalPrice&&o.available===true&&o.remaining>=x.qty&&o.currency==='IDR'&&o.priceType==='SIMULATED'&&o.simulation===true&&typeof o.offerId==='string'&&o.offerId.length<=400&&Date.parse(o.expiresAt)>Date.now()):null;
  if(!offer)fail(409,'OFFER_CHANGED','Harga atau kuota wisata berubah. Cek ulang penawaran.');
  await run(db,"INSERT INTO booking_wisata_checkout(booking_id,request_hash,selection_json,offer_id,external_ref,state) VALUES(?,?,?,?,?,'HOLD_PENDING') ON CONFLICT(booking_id) DO NOTHING",b.id,fp,JSON.stringify(x),offer.offerId,ref);
  row=await load(db,b.id);
 }
 if(row.request_hash!==fp)fail(409,'IDEMPOTENCY_CONFLICT','Selesaikan pilihan tiket yang sudah tercatat sebelum membuat pilihan lain.');
 if(['PAID','FAILED'].includes(row.state))return result(row);
 const claim=await run(db,'UPDATE booking_wisata_checkout SET lease_owner=?,lease_until=? WHERE booking_id=? AND lease_until<=?',owner,Date.now()+120000,b.id,Date.now());
 if(!claim.meta?.changes)fail(409,'WISATA_IN_PROGRESS','Pesanan wisata sedang diproses. Gunakan pilihan yang sama.');
 const update=async(fields)=>{
  const entries=Object.entries(fields);
  if(entries.some(([k])=>!['state','hold_id','voucher_json','provider_state'].includes(k)))throw Error('Invalid journal field');
  const res=await run(db,'UPDATE booking_wisata_checkout SET '+entries.map(([k])=>k+'=?').join(',')+' WHERE booking_id=? AND lease_owner=?',...entries.map(([,v])=>v),b.id,owner);
  if(!res.meta?.changes)fail(409,'WISATA_IN_PROGRESS','Pesanan sedang diproses.');
  row=await load(db,b.id);
 };
 const path=()=> 'holds/'+row.hold_id;
 async function release(){
  const d=await api.request(path()+'/release',{method:'POST',key:'release-'+id});
  if(d.holdId!==row.hold_id||d.externalRef!==row.external_ref||!['cancelled','expired'].includes(d.reservationState))fail(503,'WISATA_RESULT_UNKNOWN','Pelepasan tiket belum pasti.');
  await update({state:'FAILED',provider_state:d.reservationState});
 }
 async function settle(d){
  if(!match(d,row,x))fail(503,'WISATA_RESULT_UNKNOWN','Referensi atau harga reservasi wisata belum sesuai.');
  if(d.reservationState==='reserved'){
   if(d.paymentState!=='paid'||!idOk(d.voucher?.code)||d.payment?.reference!==payRef||d.payment?.method!=='simulated')fail(503,'WISATA_RESULT_UNKNOWN','Pembayaran wisata belum dapat dipastikan.');
   await update({state:'PAID',provider_state:'reserved',voucher_json:JSON.stringify({code:d.voucher.code,destinationName:String(d.voucher.destinationName||'Wisata Jogja').slice(0,200),visitDate:x.visitDate,quantity:x.qty,totalPrice:x.expectedTotalPrice,currency:'IDR',paymentState:'paid'})});
   return true;
  }
  if(['expired','cancelled'].includes(d.reservationState)){await update({state:'FAILED',provider_state:d.reservationState});return true;}
  if(d.reservationState!=='awaiting_payment')fail(503,'WISATA_RESULT_UNKNOWN','Status hold tidak dikenali.');
  return false;
 }
 try{
  row=await load(db,b.id);
  if(['PAID','FAILED'].includes(row.state))return result(row);
  if(row.state==='RELEASE_PENDING'){await release();return result(row);}
  let d;
  if(!row.hold_id){
   const cap=await api.capability();
   const customer={name:b.guest_name,email:b.guest_email,...(b.guest_phone?{phone:b.guest_phone}:{})};
   if(cap.requiredCustomerFields.some(f=>!customer[f]))fail(400,'INVALID_CUSTOMER','Data kontak belum lengkap.');
   try{d=await api.request('holds',{method:'POST',key:'hold-'+id,body:{offerId:row.offer_id,quantity:x.qty,externalRef:row.external_ref,consent:true,customer}});}
   catch(e){if(['INVALID_OFFER','NOT_AVAILABLE','CONSENT_REQUIRED','INVALID_CUSTOMER','INVALID_QUANTITY'].includes(e.code)){await update({state:'FAILED'});throw e;}throw e;}
   // Only release a hold with a proven owner/reference. Do not confirm a mismatching price or quantity.
   if(!idOk(d.holdId)||d.externalRef!==row.external_ref||d.offerId!==row.offer_id||d.provider!=='wisata')fail(503,'WISATA_RESULT_UNKNOWN','Referensi hold belum pasti.');
   await update({hold_id:d.holdId,state:'HELD'});
  }else d=await api.request(path());
  if(!match(d,row,x)){
   if(d.holdId===row.hold_id&&d.externalRef===row.external_ref&&d.reservationState==='awaiting_payment'){await update({state:'RELEASE_PENDING'});await release();}
   fail(409,'OFFER_CHANGED','Harga atau detail tiket tidak cocok.');
  }
  if(await settle(d))return result(row);
  // Re-check capability before a monetary state transition and re-check the room's current status.
  await api.capability();
  const current=await one(db,'SELECT status FROM bookings WHERE id=?',b.id);
  if(current?.status!=='confirmed'){await update({state:'RELEASE_PENDING'});await release();return result(row);}
  await update({state:'CONFIRM_PENDING'});
  try{d=await api.request(path()+'/confirm',{method:'POST',key:'confirm-'+id,body:{payment:{method:'simulated',reference:payRef,amount:x.expectedTotalPrice}}});}
  catch(e){
   // An ambiguous response is resolved against the existing hold, never by creating a new order.
   try{d=await api.request(path());}catch{throw e;}
  }
  await settle(d);
  return result(row);
 }finally{await run(db,'UPDATE booking_wisata_checkout SET lease_owner=NULL,lease_until=0 WHERE booking_id=? AND lease_owner=?',b.id,owner);}
}
