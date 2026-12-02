import {recordLog,operation} from './interop-log.mjs';
import {traceHeaders} from './trace-context.mjs';
// Server-only draft adapter. Compare wire shape with the master Contract 0.2 before merge.
import {supportsInteropContract,ApiError} from './logic.mjs';
const PROD = 'https://jogjatrans-service.jogjawisata.workers.dev';
const STAGE = 'https://jogjatrans-interop-02.jogjawisata.workers.dev';
const LOOPBACK = new Set(['localhost','127.0.0.1','[::1]']);

export function transportOrigin(env){
  const hotel = env.hotelHostname;
  const staging = hotel === 'jogjastay-interop-02.jogjawisata.workers.dev';
  const expected = staging ? STAGE : PROD;
  try {
    const url = new URL(env.TRANSPORT_ORIGIN ?? expected);
    const local = LOOPBACK.has(hotel) && LOOPBACK.has(url.hostname) &&
      ['http:','https:'].includes(url.protocol);
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
        (!local && url.origin !== expected)) throw Error('invalid origin');
    return url.origin;
  } catch {
    fail(503,'TRANSPORT_INTEROP_DISABLED','Alamat layanan rental belum dikonfigurasi dengan benar.');
  }
}
// User-facing wording for the Contract 0.2 error codes a provider may return.
const PROVIDER_MESSAGES={
  CONSENT_REQUIRED:'Persetujuan pengiriman data kontak diperlukan untuk reservasi kendaraan.',
  HOLD_EXPIRED:'Penahanan kendaraan sudah kedaluwarsa. Pilih penawaran baru.',
  HOLD_RELEASED:'Penahanan kendaraan sudah dilepas. Pilih penawaran baru.',
  INVALID_OFFER:'Penawaran kendaraan sudah tidak berlaku. Pilih penawaran baru.',
  NOT_AVAILABLE:'Kendaraan sudah tidak tersedia pada tanggal tersebut.'
};
const fail=(status,code,message)=>{throw new ApiError(status,code,message);};
const one=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const hash=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('');
const enabled=env=>env.TRANSPORT_INTEROP_ENABLED==='true';
const tokenReady=env=>typeof env.TRANSPORT_PARTNER_TOKEN==='string'&&env.TRANSPORT_PARTNER_TOKEN.length>=24;
const stateSet=new Set(['awaiting_payment','reserved','cancelled','expired']);
const idValid=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(s);
const codeSafe=s=>typeof s==='string'&&/^[A-Z0-9_]{1,60}$/.test(s)?s:'TRANSPORT_ERROR';
const providerRejections = new Map([
  [400,new Set(['CONSENT_REQUIRED','BAD_JSON','INVALID_CUSTOMER','INVALID_QUANTITY','INVALID_HOLD','IDEMPOTENCY_REQUIRED','INVALID_EXTERNAL_REF','INVALID_REQUEST','VALIDATION_ERROR','INVALID_PAYMENT'])],
  [401,new Set(['UNAUTHORIZED','INVALID_TOKEN'])],
  [409,new Set(['NOT_AVAILABLE','HOLD_EXPIRED','HOLD_RELEASED','HOLD_NOT_ACTIVE','IDEMPOTENCY_CONFLICT','ALREADY_CONFIRMED','CANCEL_NOT_ALLOWED'])],
  [415,new Set(['UNSUPPORTED_MEDIA_TYPE'])], [422,new Set(['INVALID_OFFER'])],
  [503,new Set(['INTEROP_NOT_CONFIGURED'])]
]);
const isDefinite=e=>e instanceof ApiError&&e.status>=400&&e.status<500&&![408,429].includes(e.status);
const now=()=>Date.now();
const asObject=x=>x&&typeof x==='object'&&!Array.isArray(x);
export function transportInterop(env){
  async function request(path,{method='GET',key,body,query}={}){
    if(!enabled(env)||!tokenReady(env))fail(503,'TRANSPORT_INTEROP_DISABLED','Reservasi rental langsung belum tersedia.');
    const url=new URL('/api/v1/interop/'+path,transportOrigin(env));
    if(query)url.search=new URLSearchParams(query).toString();
    let res,data;const started=Date.now();
    try{
      const req=new Request(url.href,{method,redirect:'manual',headers:{...traceHeaders(env.interopTrace),Accept:'application/json',Authorization:'Bearer '+env.TRANSPORT_PARTNER_TOKEN,...(key?{'Idempotency-Key':key}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(4500)});
      res=env.TRANSPORT_SERVICE?await env.TRANSPORT_SERVICE.fetch(req):await fetch(req);
      if(res.status>=300&&res.status<400)throw Error('Unexpected redirect');
      if(!res.headers.get('content-type')?.toLowerCase().includes('application/json'))throw Error('invalid type');
      const raw=await res.text();if(new TextEncoder().encode(raw).length>512000)throw Error('too large');
      data=JSON.parse(raw);if(!asObject(data))throw Error('invalid json');
    }catch{await recordLog(env,{peer:'transport',op:operation(path,method),status:res?.status??null,started,before:body,trace:env.interopTrace,correlation:env.interopTrace?.correlationId});fail(502,'TRANSPORT_UNKNOWN','Respons rental belum dapat dipastikan.');}
    await recordLog(env,{peer:'transport',op:operation(path,method),status:res.status,started,before:body,data,trace:env.interopTrace,correlation:env.interopTrace?.correlationId});
    if(!res.ok){
      const code=codeSafe(data.code);
      if (!providerRejections.get(res.status)?.has(code))
        fail(502,'TRANSPORT_UNKNOWN','Respons rental belum dapat dipastikan.');
      fail(res.status,code,PROVIDER_MESSAGES[code]||'Permintaan rental ditolak penyedia.');
    }
    return data;
  }
  function status(data){
    if(!idValid(data.holdId)||data.provider!=='transport'||!stateSet.has(data.reservationState)||typeof data.externalRef!=='string'||!Number.isFinite(Date.parse(data.expiresAt))||typeof data.offerId!=='string'||!idValid(data.resourceId)||!Number.isSafeInteger(data.totalPrice)||data.totalPrice<0||data.simulation!==true||data.currency!=='IDR'||typeof data.withDriver!=='boolean')fail(502,'TRANSPORT_BAD_RESPONSE','Status rental belum dapat dipastikan.');
    if(data.reservationState==='reserved'&&(!idValid(data.voucher?.bookingId)||data.voucher.vehicleId!==data.resourceId||data.voucher.totalPrice!==data.totalPrice))fail(502,'TRANSPORT_BAD_RESPONSE','Voucher rental belum dapat dipastikan.');
    return data;
  }
  return {
    async getCapabilities(){const d=await request('capabilities');if(!supportsInteropContract(d.contract)||d.provider!=='transport'||d.holds!==true||d.durableStorage!==true||d.holdTtlMinutes!==15||!d.entityTypes?.includes('vehicle_rental'))fail(503,'TRANSPORT_NOT_READY','Kontrak rental belum siap.');return d;},
    async getOffers(query){const d=await request('offers',{query});if(d.provider!=='transport'||!Array.isArray(d.offers))fail(502,'TRANSPORT_BAD_RESPONSE','Penawaran kendaraan tidak valid.');return d.offers.filter(v=>idValid(v.resourceId)&&typeof v.offerId==='string'&&v.offerId.length<=400&&typeof v.name==='string'&&v.provider==='transport'&&v.entityType==='vehicle_rental'&&v.startDate===query.startDate&&v.endDate===query.endDate&&v.type===query.type&&String(v.withDriver)===query.withDriver&&v.currency==='IDR'&&v.priceType==='SIMULATED'&&v.simulation===true&&Number.isSafeInteger(v.totalPrice)&&v.totalPrice>=0&&Number.isSafeInteger(v.unitsAvailable)&&v.unitsAvailable>0&&Date.parse(v.expiresAt)>now()).map(v=>({id:v.resourceId,offerId:v.offerId,name:v.name,type:v.type,withDriver:v.withDriver,startDate:v.startDate,endDate:v.endDate,totalPrice:v.totalPrice,unitsAvailable:v.unitsAvailable,seats:v.seats,currency:'IDR',priceType:'SIMULATED',simulation:true,expiresAt:v.expiresAt}));},
    async createHold(body,key){return status(await request('holds',{method:'POST',body,key}));},
    async confirmHold(id,key,payment){if(!idValid(id))fail(400,'INVALID_HOLD','ID hold tidak valid.');return status(await request('holds/'+id+'/confirm',{method:'POST',key,...(payment?{body:{payment}}:{})}));},
    async releaseHold(id,key){if(!idValid(id))fail(400,'INVALID_HOLD','ID hold tidak valid.');return status(await request('holds/'+id+'/release',{method:'POST',key}));},
    async cancelHold(id,key,body){if(!idValid(id))fail(400,'INVALID_HOLD','ID hold tidak valid.');return request('holds/'+id+'/cancel',{method:'POST',key,body});},
    async getHold(id){if(!idValid(id))fail(400,'INVALID_HOLD','ID hold tidak valid.');return status(await request('holds/'+id));}
  };
}
export async function rentalCapability(env){
  if(!enabled(env))return {enabled:false,bookingAvailable:false};
  try{const cap=await transportInterop(env).getCapabilities();await one(env.DB,'SELECT id FROM booking_interop_groups LIMIT 1');return {enabled:true,bookingAvailable:true,...(cap.paymentSupported===true&&cap.paymentMode==='simulated'&&env.TRANSPORT_SIMULATED_PAYMENT_ENABLED==='true'?{paymentAvailable:true}:{})};}
  catch{return {enabled:true,bookingAvailable:false};}
}
export async function rentalOffers(env,dates,type,withDriver){
  const client=transportInterop(env);await client.getCapabilities();
  return {...dates,vehicles:await client.getOffers({...dates,type,withDriver:String(withDriver),units:'1',entityType:'vehicle_rental'}),simulation:true,priceType:'SIMULATED'};
}
const load=(db,id)=>one(db,'SELECT * FROM booking_interop_groups WHERE id=?',id);
function voucher(d){
  if(!d?.voucher)return null;
  const v=d.voucher;
  return {bookingId:v.bookingId,vehicleId:v.vehicleId,startDate:v.startDate,endDate:v.endDate,withDriver:v.withDriver,totalPrice:v.totalPrice,currency:'IDR',priceType:'SIMULATED',simulation:true,paymentState:d.paymentState==='paid'?'paid':'unpaid',paymentChannel:v.paymentChannel==='partner_simulated'?'partner_simulated':'pickup',paymentInstruction:d.paymentState==='paid'?'Pembayaran tercatat pada JogjaTrans. Penugasan kendaraan dikonfirmasi staf.':'Pembayaran rental belum tercatat.'};
}
function result(row){
  return {provider:'transport',state:row.state,reservationState:row.provider_state||null,voucher:row.voucher_json?JSON.parse(row.voucher_json):null};
}
const matches=(d,row)=>d.externalRef===row.external_ref&&d.offerId===row.offer_id&&(!row.hold_id||d.holdId===row.hold_id);
function stateFrom(d){return d.reservationState==='reserved'?'RESERVED':(['cancelled','expired'].includes(d.reservationState)?'PARTIAL':'VEHICLE_CONFIRMATION_PENDING');}
async function persistStatus(db,row,d){
  if(!matches(d,row))return row;
  const newState=stateFrom(d);
  if(row.state==='RESERVED'&&newState==='VEHICLE_CONFIRMATION_PENDING')return row;
  await run(db,"UPDATE booking_interop_groups SET state=?,provider_state=?,voucher_json=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND state=?",newState,d.reservationState,voucher(d)?JSON.stringify(voucher(d)):null,row.id,row.state);
  return await load(db,row.id);
}
export async function rentalForHotel(env,bookingId,{reconcile=true}={}){
  let row=await one(env.DB,'SELECT * FROM booking_interop_groups WHERE hotel_booking_id=?',bookingId);
  if(!row)return null;
  if(reconcile&&row.hold_id&&['VEHICLE_CONFIRMATION_PENDING','RESERVED'].includes(row.state)){
    try{row=await persistStatus(env.DB,row,await transportInterop(env).getHold(row.hold_id));}catch{/* Keep durable last known state. */}
  }
  return result(row);
}
// Pay the existing rental, never create a new reservation. Amount and hold identity come from the provider.
export async function payExistingRental(env,b,input){
  if(b.status!=='confirmed')fail(409,'BOOKING_NOT_ACTIVE','Reservasi kamar tidak aktif.');
  if(input?.consent!==true||input?.method!=='simulated')fail(400,'CONSENT_REQUIRED','Konfirmasikan pembayaran simulasi rental.');
  if(env.TRANSPORT_SIMULATED_PAYMENT_ENABLED!=='true')fail(503,'TRANSPORT_PAYMENT_NOT_READY','Pembayaran rental belum tersedia.');
  const client=transportInterop(env),cap=await client.getCapabilities();
  if(cap.paymentSupported!==true||cap.paymentMode!=='simulated')fail(503,'TRANSPORT_PAYMENT_NOT_READY','Pembayaran rental belum tersedia.');
  const db=env.DB,row=await one(db,'SELECT * FROM booking_interop_groups WHERE hotel_booking_id=?',b.id);
  if(!row?.hold_id)fail(404,'NOT_FOUND','Reservasi rental tidak ditemukan.');
  const current=await client.getHold(row.hold_id);
  if(!matches(current,row)||current.reservationState!=='reserved')fail(409,'HOLD_NOT_ACTIVE','Reservasi rental belum aktif.');
  if(!Number.isSafeInteger(input.expectedTotalPrice)||input.expectedTotalPrice!==current.totalPrice)fail(409,'OFFER_CHANGED','Periksa kembali tarif rental.');
  if(current.paymentState==='paid')return result(await persistStatus(db,row,current));
  if(current.paymentState!=='unpaid')fail(409,'INVALID_PAYMENT','Status pembayaran rental tidak dapat diproses.');
  const key='pay-'+row.id,reference='PAY-'+row.id;
  let paid;
  try{paid=await client.confirmHold(row.hold_id,key,{method:'simulated',reference,amount:current.totalPrice});}
  catch(e){try{paid=await client.getHold(row.hold_id);}catch{throw e;}}
  if(!matches(paid,row)||paid.reservationState!=='reserved'||paid.totalPrice!==current.totalPrice||paid.paymentState!=='paid')fail(503,'TRANSPORT_UNKNOWN','Pembayaran belum dapat dipastikan. Periksa kembali reservasi yang sama.');
  return result(await persistStatus(db,row,paid));
}
// A single durable journal, stable operation keys and a short lease protect replays.
// On an ambiguous result no new hold/key or compensating cancellation is created.
export async function bookWithRental({env,key,hotel,rental,dates,createHotel,lookupHotel}){
  if(!enabled(env)||!tokenReady(env))fail(503,'TRANSPORT_INTEROP_DISABLED','Reservasi rental langsung belum tersedia.');
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{16,80}$/.test(key))fail(400,'IDEMPOTENCY_REQUIRED','Idempotency-Key wajib.');
  if(!asObject(hotel)||!asObject(rental)||rental.consent!==true||typeof rental.offerId!=='string'||!rental.offerId||rental.offerId.length>400)fail(400,'CONSENT_REQUIRED','Setujui pengiriman data kontak untuk reservasi kendaraan.');
  if(hotel.lookupMode!=='email'||!hotel.guestEmail||!hotel.guestName||!hotel.guestPhone)fail(400,'INVALID_CUSTOMER','Nama, email untuk akses reservasi kamar, dan nomor telepon rental wajib.');
  const db=env.DB,client=transportInterop(env);
  const id=await hash('hotel-transport-v1:'+key),fp=await hash(JSON.stringify({hotel,rental,dates}));
  const external='JS-'+id.slice(0,32),owner=crypto.randomUUID();
  const holdKey='hold-'+id,roomKey='room-'+id,confirmKey='confirm-'+id,releaseKey='release-'+id;
  let row=await load(db,id);
  if(!row){
    const cap=await client.getCapabilities();
    if(rental.payNow===true&&(env.TRANSPORT_SIMULATED_PAYMENT_ENABLED!=='true'||cap.paymentSupported!==true||cap.paymentMode!=='simulated'))fail(503,'TRANSPORT_PAYMENT_NOT_READY','Pembayaran simulasi rental langsung belum tersedia.');
    await run(db,"INSERT INTO booking_interop_groups(id,request_hash,external_ref,offer_id,state) VALUES(?,?,?,?,'HOLD_PENDING') ON CONFLICT(id) DO NOTHING",id,fp,external,rental.offerId);
    row=await load(db,id);
  }
  if(!row||row.request_hash!==fp)fail(409,'IDEMPOTENCY_CONFLICT','Kunci dipakai untuk pesanan berbeda.');
  const claim=await run(db,'UPDATE booking_interop_groups SET lease_owner=?,lease_until=? WHERE id=? AND lease_until<=?',owner,now()+120000,id,now());
  if(!claim.meta?.changes)fail(409,'INTEROP_IN_PROGRESS','Pesanan sedang diproses; gunakan permintaan yang sama.');
  const update=async(fields)=>{
    const entries=Object.entries(fields);
    const allowed=new Set(['state','hold_id','hold_expiry','hotel_booking_id','provider_state','voucher_json','error_code']);
    if(entries.some(([k])=>!allowed.has(k)))throw Error('Invalid journal update');
    const w=await run(db,"UPDATE booking_interop_groups SET "+entries.map(([k])=>k+'=?').join(',')+",updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND lease_owner=?",...entries.map(([,v])=>v),id,owner);
    if(!w.meta?.changes)fail(409,'INTEROP_IN_PROGRESS','Pesanan sedang diproses.');
    row=await load(db,id);
  };
  const response=async booking=>({booking,interop:result(row)});
  async function release(){
    await update({state:'RELEASE_PENDING'});
    try{
      await client.releaseHold(row.hold_id,releaseKey);
      const s=await client.getHold(row.hold_id);
      if(!matches(s,row)||!['cancelled','expired'].includes(s.reservationState))throw Error('Release uncertain');
      await update({state:'RELEASED',provider_state:s.reservationState});
    }catch{fail(503,'RELEASE_PENDING','Pelepasan kendaraan sedang diverifikasi. Ulangi permintaan yang sama.');}
  }
  try{
    row=await load(db,id);
    if(row.state==='RELEASE_PENDING'){await release();fail(409,row.error_code||'ROOM_UNAVAILABLE','Pesanan belum berhasil; kendaraan telah dilepas.');}
    if(['RELEASED','HOLD_FAILED'].includes(row.state))fail(409,row.error_code||'INTEROP_UNAVAILABLE',PROVIDER_MESSAGES[row.error_code]||'Pesanan belum berhasil. Pilih kembali penawaran atau pesan kamar saja.');
    let booking=await lookupHotel(roomKey);
    if(booking){
      if(!row.hotel_booking_id)await update({hotel_booking_id:booking.bookingId,state:'VEHICLE_CONFIRMATION_PENDING'});
      if(['RESERVED','PARTIAL'].includes(row.state))return response(booking);
      // A previous confirm could have succeeded despite a lost response.
      try{
        const current=await client.getHold(row.hold_id);
        if(!matches(current,row))throw Error('Unexpected hold');
        if(current.reservationState!=='awaiting_payment'){
          await update({state:stateFrom(current),provider_state:current.reservationState,voucher_json:voucher(current)?JSON.stringify(voucher(current)):null});
          return response(booking);
        }
      }catch{return response(booking);}
    }else{
      let held;
      if(!row.hold_id){
        try{held=await client.createHold({offerId:rental.offerId,externalRef:row.external_ref,consent:true,customer:{name:String(hotel.guestName).trim(),phone:String(hotel.guestPhone).trim()}},holdKey);}
        catch(e){
          if(providerRejections.get(e.status)?.has(e.code)||e.code==='TRANSPORT_INTEROP_DISABLED'){await update({state:'HOLD_FAILED',error_code:codeSafe(e.code)});throw e;}
          fail(503,'HOLD_PENDING','Status kendaraan belum pasti. Ulangi permintaan yang sama.');
        }
        if(!matches(held,row))fail(503,'HOLD_PENDING','Referensi hold belum dapat dipastikan.');
        await update({hold_id:held.holdId,hold_expiry:held.expiresAt,provider_state:held.reservationState,state:'HOLD_CREATED'});
      }else{
        try{held=await client.getHold(row.hold_id);}catch{fail(503,'HOLD_PENDING','Status kendaraan belum dapat dipastikan.');}
      }
      if(!matches(held,row))fail(503,'HOLD_PENDING','Referensi hold belum dapat dipastikan.');
      if(held.reservationState!=='awaiting_payment'||Date.parse(held.expiresAt)<=now()){
        if(['expired','cancelled'].includes(held.reservationState))await update({state:'HOLD_FAILED',provider_state:held.reservationState,error_code:'HOLD_NOT_ACTIVE'});
        fail(409,'HOLD_NOT_ACTIVE','Kendaraan tidak lagi ditahan. Pilih penawaran baru.');
      }
      if(held.startDate!==dates.startDate||held.endDate!==dates.endDate||held.totalPrice!==rental.expectedTotalPrice){
        await update({error_code:'OFFER_CHANGED'});await release();fail(409,'OFFER_CHANGED','Harga atau periode rental berubah. Periksa kembali penawaran.');
      }
      await update({state:'HOTEL_PENDING'});
      try{booking=await createHotel(hotel,roomKey);}
      catch(e){
        booking=await lookupHotel(roomKey);
        if(!booking){
          if(isDefinite(e)){await update({error_code:codeSafe(e.code)});await release();throw e;}
          fail(503,'HOTEL_PENDING','Status kamar belum dapat dipastikan. Ulangi permintaan yang sama.');
        }
      }
      if(!booking?.bookingId)fail(503,'HOTEL_PENDING','Status kamar belum dapat dipastikan.');
      await update({hotel_booking_id:booking.bookingId,state:'VEHICLE_CONFIRMATION_PENDING'});
    }
    try{
      const payment=rental.payNow===true?{method:'simulated',reference:'PAY-'+id,amount:rental.expectedTotalPrice}:undefined;
      const confirmed=await client.confirmHold(row.hold_id,confirmKey,payment);
      if(!matches(confirmed,row))throw Error('Unexpected confirm');
      await update({state:stateFrom(confirmed),provider_state:confirmed.reservationState,voucher_json:voucher(confirmed)?JSON.stringify(voucher(confirmed)):null});
    }catch(e){
      if(e instanceof ApiError && e.status===409 && ['HOLD_EXPIRED','HOLD_RELEASED'].includes(e.code)){
        await update({state:'PARTIAL',provider_state:e.code==='HOLD_EXPIRED'?'expired':'cancelled',error_code:e.code});
        return response(booking);
      }
      // GET first, never new idempotency key and never cancel the room.
      try{
        const s=await client.getHold(row.hold_id);
        if(matches(s,row))await update({state:stateFrom(s),provider_state:s.reservationState,voucher_json:voucher(s)?JSON.stringify(voucher(s)):null});
      }catch{/* pending remains durable */}
    }
    return response(booking);
  }finally{await run(db,'UPDATE booking_interop_groups SET lease_owner=NULL,lease_until=0 WHERE id=? AND lease_owner=?',id,owner);}
}
