import {recordLog} from './interop-log.mjs';
// Independent scoped, read-only event feed; not an inventory mutation endpoint.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
function readerKeys(env){
 const keys=new Map();
 for(const item of String(env.BOOKING_EVENT_FEED_KEYS||'').split(',')){
  if(!item.trim())continue;
  const [peer,...parts]=item.trim().split(':'),key=parts.join(':').trim();
  if(!['transport','wisata','itinerary'].includes(peer)||keys.has(peer)||key.length<32||key.length>256||/\s/.test(key))return null;
  keys.set(peer,key);
 }
 if(!keys.size||new Set(keys.values()).size!==keys.size)return null;
 const other=Object.entries(env).filter(([k,v])=>typeof v==='string'&&/(_TOKEN|_SECRET|_PASSWORD|_SIGNING_KEY)$/.test(k)).map(([,v])=>v);
 if([...keys.values()].some(k=>other.includes(k)))return null;
 return keys;
}
async function canonicalReaderKeys(env){
 const keys=readerKeys(env);
 if(!keys)return null;
 try{
  for(const key of keys.values()){
   const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key))),b=>b.toString(16).padStart(2,'0')).join('');
   if(await env.DB.prepare('SELECT id FROM api_clients WHERE token_hash=?').bind(digest).first())return null;
  }
  return keys;
 }catch{return null;}
}
export async function canonicalFeedReady(env){
 if(env.BOOKING_EVENT_CANONICAL_ENABLED!=='true'||!await canonicalReaderKeys(env))return false;
 try{
  const old=await env.DB.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM booking_event_outbox').bind().first();
  const current=await env.DB.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM canonical_booking_event_outbox').bind().first();
  return old.n<1000000000000&&Number.isSafeInteger(1000000000000+current.n);
 }catch{return false;}
}
// Separate inbound itinerary reader; never overwrite the existing peer map.
async function itineraryReader(req,env,token){
 const secret=env.BOOKING_EVENT_ITINERARY_READER_TOKEN;
 const url=new URL(req.url),start=String(env.BOOKING_EVENT_ITINERARY_READER_START_AT||''),end=String(env.BOOKING_EVENT_ITINERARY_READER_EXPIRES_AT||''),now=Math.floor(Date.now()/1000);
 if(env.BOOKING_EVENT_SCOPE!=='staging'||env.BOOKING_EVENT_CANONICAL_ENABLED!=='true'||url.origin!=='https://jogjastay-interop-02.jogjawisata.workers.dev'||req.method!=='GET'||url.pathname!=='/api/v1/interop/booking-events'||!/^\d{10}$/.test(start)||!/^\d{10}$/.test(end)||!(Number(start)<=now&&now<Number(end)&&Number(end)-Number(start)<=86400)||typeof secret!=='string'||!(/^[a-f0-9]{64}$/).test(secret))return false;
 const keys=await canonicalReaderKeys(env);
 if(!keys||keys.has('itinerary')||[...keys.values()].includes(secret)||!keys.has('transport')||!keys.has('wisata'))return false;
 if(Object.entries(env).some(([k,v])=>k!=='BOOKING_EVENT_ITINERARY_READER_TOKEN'&&typeof v==='string'&&/(_TOKEN|_SECRET|_PASSWORD|_SIGNING_KEY)$/.test(k)&&v===secret))return false;
 try{
  const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
  const expected=await digest(secret),actual=await digest(token);
  const hex=Array.from(expected,b=>b.toString(16).padStart(2,'0')).join('');
  if(await env.DB.prepare('SELECT id FROM api_clients WHERE token_hash=?').bind(hex).first())return false;
  let diff=0;for(let j=0;j<32;j++)diff|=expected[j]^actual[j];return diff===0;
 }catch{return false;}
}
async function authorized(req,env){
 const token=(req.headers.get('Authorization')||'').match(/^Bearer (.{32,256})$/)?.[1];
 if(!token)return false;
 if(await itineraryReader(req,env,token))return true;
 const keys=env.BOOKING_EVENT_CANONICAL_ENABLED==='true'?await canonicalReaderKeys(env):readerKeys(env);
 if(!keys)return false;
 const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
 const actual=await digest(token);
 let match=0;
 for(const key of keys.values()){const expected=await digest(key);let diff=0;for(let i=0;i<32;i++)diff|=expected[i]^actual[i];match|=Number(diff===0);}
 return match===1;
}
export async function bookingEventPeer(req,env){
 if(!await authorized(req,env))return null;
 const token=req.headers.get('Authorization')?.match(/^Bearer (.{32,256})$/)?.[1];
 if(token&&await itineraryReader(req,env,token))return 'itinerary';
 for(const item of String(env.BOOKING_EVENT_FEED_KEYS||'').split(',')){
  const [peer,...parts]=item.trim().split(':');
  if(parts.join(':').trim()===token)return peer;
 }
 return null;
}
export async function bookingEventFeed(req,env){
 if(!await authorized(req,env))return json({code:'UNAUTHORIZED',message:'Booking event credential required'},401);
 const q=new URL(req.url).searchParams,a=q.get('after')??'0',l=q.get('limit')??'50';
 const after=Number(a),limit=Number(l);
 if(!/^\d+$/.test(a)||!/^\d+$/.test(l)||!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>100)
  return json({code:'INVALID_CURSOR',message:'Invalid event cursor or page size'},400);
 // Reserve a distinct sequence band so a legacy cursor cannot skip new canonical events.
 const canonical=env.BOOKING_EVENT_CANONICAL_ENABLED==='true',base=1000000000000;
 if(canonical){
  try{
   const old=await env.DB.prepare('SELECT COALESCE(MAX(sequence),0) AS n FROM booking_event_outbox').bind().first();
   if(old.n>=base)return json({code:'INTEROP_NOT_CONFIGURED',message:'Legacy cursor band exhausted'},503);
   const rows=(await env.DB.prepare('SELECT * FROM canonical_booking_event_outbox WHERE sequence>? ORDER BY sequence LIMIT ?').bind(Math.max(0,after-base),limit+1).all()).results;
   if(rows.some(r=>!Number.isSafeInteger(base+r.sequence)))return json({code:'INTEROP_NOT_CONFIGURED',message:'Canonical cursor exhausted'},503);
   const events=rows.slice(0,limit).map(r=>({eventId:'hotel:'+(base+r.sequence),sequence:base+r.sequence,provider:'hotel',type:r.event_type,schemaVersion:'1',resourceId:r.resource_id,visitDate:r.visit_date,endDate:r.end_date,quantity:r.quantity,status:r.status,previousDate:r.previous_date,previousStatus:r.previous_status,paymentState:r.payment_state,occurredAt:r.occurred_at}));
   return json({events,nextCursor:events.at(-1)?.sequence??after,hasMore:rows.length>limit});
  }catch{return json({code:'INTEROP_NOT_CONFIGURED',message:'Canonical event journal unavailable'},503);}
 }
 if(after>=base)return json({code:'INTEROP_NOT_CONFIGURED',message:'Canonical feed is disabled'},503);
 const rows=(await env.DB.prepare('SELECT * FROM booking_event_outbox WHERE sequence>? ORDER BY sequence LIMIT ?').bind(after,limit+1).all()).results;
 const events=rows.slice(0,limit).map(r=>({eventId:'hotel:'+r.sequence,sequence:r.sequence,provider:'hotel',type:r.event_type,resourceId:r.resource_id,visitDate:r.visit_date,endDate:r.end_date,quantity:r.quantity,status:r.status,previousDate:r.previous_date,previousStatus:r.previous_status,paymentState:r.payment_state,occurredAt:r.occurred_at}));
 return json({events,nextCursor:events.at(-1)?.sequence??after,hasMore:rows.length>limit});
}

const ORIGINS={
 staging:{transport:'https://jogjatrans-interop-02.jogjawisata.workers.dev',wisata:'https://jogjawisata-interop-staging.vercel.app'},
 production:{transport:'https://jogjatrans-service.jogjawisata.workers.dev',wisata:'https://jogjawisata-service.vercel.app'}
};
const states=new Set(['recorded','contacted','confirmed','checked_in','checked_out','cancelled','unpaid','paid','refunded','pending','PENDING','PAID','CANCELLED','EXPIRED','REFUNDED','RESCHEDULE_PENDING','PENDING_RESCHEDULE','RESCHEDULED']);
const canonicalReservation=new Set(['awaiting_payment','reserved','released','expired','cancelled']);
const canonicalPayment=new Set(['unpaid','paid','failed','refunded','partially_refunded','not_applicable']);
function cleanEvent(e,peer,after){
 if(!e||!Number.isSafeInteger(e.sequence)||e.sequence<=after||e.provider!==peer||e.eventId!==peer+':'+e.sequence||!['booking.created','booking.changed'].includes(e.type))throw Error('Invalid event identity');
 const versioned=Object.hasOwn(e,'schemaVersion');
 if(versioned&&e.schemaVersion!=='1')throw Error('Unsupported event schema');
 if(typeof e.resourceId!=='string'||!(/^[A-Za-z0-9_.:-]{1,128}$/).test(e.resourceId)||!Number.isInteger(e.quantity)||e.quantity<1||e.quantity>(versioned?Number.MAX_SAFE_INTEGER:10000)||!Number.isSafeInteger(e.quantity))throw Error('Invalid resource');
 const clean={eventId:e.eventId,sequence:e.sequence,provider:peer,type:e.type,resourceId:e.resourceId,quantity:e.quantity};
 if(versioned)clean.schemaVersion='1';
 for(const key of ['visitDate','endDate','previousDate']){
  const value=e[key];if(value==null&&key!=='visitDate')continue;
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,10)!==value)throw Error('Invalid event date');
  clean[key]=value;
 }
 for(const key of ['status','previousStatus','paymentState']){
  const value=e[key];if(value==null&&key!=='status')continue;
  const allowed=versioned?(key==='paymentState'?canonicalPayment:canonicalReservation):states;
  if(!allowed.has(value))throw Error('Invalid event state');clean[key]=value;
 }
 if(typeof e.occurredAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(e.occurredAt)||!Number.isFinite(Date.parse(e.occurredAt)))throw Error('Invalid event timestamp');
 clean.occurredAt=e.occurredAt;return clean;
}
function cleanCatalogEvent(e,peer,after){
 if(!e||!Number.isSafeInteger(e.sequence)||e.sequence<=after||e.provider!==peer||e.eventId!==peer+':catalog:'+e.sequence||!['catalog.created','catalog.changed','catalog.deleted'].includes(e.type))throw Error('Invalid catalogue identity');
 if(typeof e.resourceId!=='string'||!(/^[A-Za-z0-9_.:-]{1,128}$/).test(e.resourceId)||typeof e.priceChanged!=='boolean'||typeof e.capacityChanged!=='boolean')throw Error('Invalid catalogue resource');
 if(typeof e.occurredAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(e.occurredAt)||!Number.isFinite(Date.parse(e.occurredAt))||new Date(e.occurredAt).toISOString()!==e.occurredAt)throw Error('Invalid timestamp');
 return {eventId:e.eventId,sequence:e.sequence,provider:peer,type:e.type,resourceId:e.resourceId,priceChanged:e.priceChanged,capacityChanged:e.capacityChanged,occurredAt:e.occurredAt};
}
// Use the reviewed transport service binding on isolated staging only; keep
// production behavior unchanged and never fall back to another origin on failure.
// Workers with compatibility dates before 2026-12-22 reject redirect:"error"
// unless explicitly opted in. Native requests use manual mode; syncStream
// rejects every non-200 response, so no redirect can forward a bearer token.
// Keep injected fixture transport behavior stable for existing integration tests.
const nativeInit=init=>({...init,redirect:'manual'});
const defaultFetcher=(url,init)=>fetch(url,nativeInit(init));
function peerFetcher(env,peer,fetcher){
 if(fetcher===defaultFetcher&&env.BOOKING_EVENT_SCOPE==='staging'&&peer==='transport'&&env.TRANSPORT_SERVICE)
  return (url,init)=>env.TRANSPORT_SERVICE.fetch(new Request(url,nativeInit(init)));
 return fetcher;
}
export async function syncPeerEvents(env,peer,fetcher=defaultFetcher){return syncStream(env,peer,peerFetcher(env,peer,fetcher),false);}
export async function syncPeerCatalog(env,peer,fetcher=defaultFetcher){
 if(env.CATALOG_EVENT_SYNC_ENABLED!=='true')return {status:'disabled'};
 return syncStream(env,peer,peerFetcher(env,peer,fetcher),true);
}
class EventSyncFailure extends Error{
 constructor(code){super(code);this.code=code;}
}
const failStage=code=>{throw new EventSyncFailure(code);};
const safeFailure=e=>e instanceof EventSyncFailure?e.code:({
 'Invalid event identity':'EVENT_IDENTITY','Unsupported event schema':'EVENT_SCHEMA','Invalid resource':'EVENT_RESOURCE','Invalid event date':'EVENT_DATE','Invalid event state':'EVENT_STATE','Invalid event timestamp':'EVENT_TIME','Invalid catalogue identity':'CATALOG_IDENTITY','Invalid catalogue resource':'CATALOG_RESOURCE','Invalid timestamp':'CATALOG_TIME'
})[e?.message]??'OTHER';
async function syncStream(env,peer,fetcher,catalog){
 const scope=env.BOOKING_EVENT_SCOPE,origin=ORIGINS[scope]?.[peer],token=env['BOOKING_EVENT_'+peer.toUpperCase()+'_TOKEN'];
 if(!origin||typeof token!=='string'||token.length<32||token.length>256||/\s/.test(token))return {status:'disabled'};
 const db=env.DB,table=catalog?'catalog_event_inbox':'booking_event_inbox',stream=catalog?'catalog-events':'booking-events';
 let result;try{result=await db.prepare('SELECT COALESCE(MAX(sequence),0) AS cursor FROM '+table+' WHERE scope=? AND provider=?').bind(scope,peer).first();}catch{failStage('CURSOR_QUERY');}
 const after=result.cursor;
 const started=Date.now();
 // Wrap native fetch to preserve its receiver; external Turso cold starts
 // may need more time than the in-account Worker service binding.
 const pageLimit=scope==='staging'&&!catalog?20:50;
 let response;
 try{response=await fetcher(origin+'/api/v1/interop/'+stream+'?limit='+pageLimit+'&after='+after,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(peer==='wisata'?30000:10000)});}
 catch(e){failStage(e?.name==='TimeoutError'||e?.name==='AbortError'?'FETCH_TIMEOUT':'FETCH_FAILURE');}
 if(!catalog)await recordLog(env,{peer,op:'BOOKING_EVENTS',status:response.status,started});
 if(response.status!==200)failStage('HTTP_'+response.status);
 const reader=response.body?.getReader();if(!reader)failStage('BODY_EMPTY');
 const decoder=new TextDecoder();let raw='',size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>128000)failStage('BODY_TOO_LARGE');raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}catch(e){if(e instanceof EventSyncFailure)throw e;failStage('BODY_READ');}finally{await reader.cancel().catch(()=>{});}
 let page;try{page=JSON.parse(raw);}catch{failStage('BODY_JSON');}
 if(!page||!Array.isArray(page.events)||page.events.length>pageLimit||typeof page.hasMore!=='boolean')failStage('PAGE_SHAPE');
 let cursor=after;const normalized=[];
 for(const e of page.events){const event=(catalog?cleanCatalogEvent:cleanEvent)(e,peer,cursor);normalized.push(event);cursor=event.sequence;}
 if(page.nextCursor!==cursor||(page.hasMore&&!normalized.length))failStage('PAGE_CURSOR');
 // A conflicting concurrent replay violates the NOT NULL constraint and rolls back the page.
 const statements=normalized.flatMap(event=>{
  const payload=JSON.stringify(event);
  return [db.prepare('INSERT INTO '+table+'(scope,provider,sequence,payload) VALUES(?,?,?,?) ON CONFLICT(scope,provider,sequence) DO NOTHING').bind(scope,peer,event.sequence,payload),
   db.prepare('UPDATE '+table+' SET payload=CASE WHEN payload=? THEN payload ELSE NULL END WHERE scope=? AND provider=? AND sequence=?').bind(payload,scope,peer,event.sequence)];
 });
 let results;try{results=statements.length?await db.batch(statements):[];}catch(e){const m=String(e?.message??'');failStage(/too many|limit|quota/i.test(m)?'D1_LIMIT':/NOT NULL|constraint/i.test(m)?'D1_CONFLICT':/no such table|no such column/i.test(m)?'D1_SCHEMA':'D1_BATCH');}
 if(!catalog)for(const [index,event] of normalized.entries()){
  const changes=results?.[index*2]?.meta?.changes;
  await recordLog(env,{peer,direction:'inbound',op:'EVENT_PROCESS',started,eventId:event.eventId,data:{reservationState:event.status,paymentState:event.paymentState,quantity:event.quantity,schemaVersion:event.schemaVersion},receiverAction:changes===1?'stored':changes===0?'duplicate_ignored':null});
 }
 return {status:'ok',received:normalized.length,nextCursor:cursor,hasMore:page.hasMore};
}
export async function syncBookingEvents(env){
 const peers={};
 for(const peer of ['transport','wisata']){try{peers[peer]=await syncPeerEvents(env,peer);}catch{peers[peer]={status:'unavailable'};}}
 return {peers};
}
export async function listBookingEvents(env){
 const rows=(await env.DB.prepare('SELECT payload FROM booking_event_inbox WHERE scope=? ORDER BY received_at DESC,provider,sequence DESC LIMIT 100').bind(env.BOOKING_EVENT_SCOPE||'').all()).results;
 return {events:rows.map(row=>JSON.parse(row.payload))};
}

export async function catalogEventFeed(req,env){
 if(!await authorized(req,env))return json({code:'UNAUTHORIZED',message:'Booking event credential required'},401);
 const q=new URL(req.url).searchParams,a=q.get('after')??'0',l=q.get('limit')??'50';
 const after=Number(a),limit=Number(l);
 if(!/^[0-9]{1,16}$/.test(a)||!/^[0-9]{1,3}$/.test(l)||!Number.isSafeInteger(after)||after<0||limit<1||limit>100)
  return json({code:'INVALID_CURSOR',message:'Invalid event cursor or page size'},400);
 const rows=(await env.DB.prepare('SELECT * FROM catalog_event_outbox WHERE sequence>? ORDER BY sequence LIMIT ?').bind(after,limit+1).all()).results;
 const events=rows.slice(0,limit).map(r=>({eventId:'hotel:catalog:'+r.sequence,sequence:r.sequence,provider:'hotel',type:r.event_type,resourceId:r.resource_id,priceChanged:!!r.price_changed,capacityChanged:!!r.capacity_changed,occurredAt:r.occurred_at}));
 return json({events,nextCursor:events.at(-1)?.sequence??after,hasMore:rows.length>limit});
}

export async function syncCatalogEvents(env){
 const peers={};
 for(const peer of ['transport','wisata']){try{peers[peer]=await syncPeerCatalog(env,peer);}catch{peers[peer]={status:'unavailable'};}}
 return {peers};
}
export async function listCatalogEvents(env){
 const rows=(await env.DB.prepare('SELECT payload FROM catalog_event_inbox WHERE scope=? ORDER BY received_at DESC,provider,sequence DESC LIMIT 100').bind(env.BOOKING_EVENT_SCOPE||'').all()).results;
 return {events:rows.map(row=>JSON.parse(row.payload))};
}

export async function catalogueRevisions(env){
 const revisions={transport:0,wisata:0};
 if(env.CATALOG_EVENT_SYNC_ENABLED!=='true')return {enabled:false,revisions};
 const scope=env.BOOKING_EVENT_SCOPE;
 if(!['staging','production'].includes(scope))return {enabled:false,revisions};
 for(const peer of Object.keys(revisions)){
  const row=await env.DB.prepare('SELECT COALESCE(MAX(sequence),0) AS cursor FROM catalog_event_inbox WHERE scope=? AND provider=?').bind(scope,peer).first();
  revisions[peer]=row.cursor;
 }
 const sync=await bookingSyncView(env);
 return {enabled:true,revisions,...(Object.keys(sync).length?{sync}:{})};
}

export function eventSyncDelay(failures){return Math.min(900000,120000*2**Math.min(failures,3));}
// A scheduler never mutates inventory or creates orders. Manual staff sync stays independent.
export async function scheduledBookingEvents(env,{clock=Date.now,fetcher=defaultFetcher}={}){
 const scope=env.BOOKING_EVENT_SCOPE;
 if(env.BOOKING_EVENT_SYNC_ENABLED!=='true'||!ORIGINS[scope])return {status:'disabled'};
 const db=env.DB,peers={};
 for(const peer of ['transport','wisata']){
  const token=env['BOOKING_EVENT_'+peer.toUpperCase()+'_TOKEN'];
  if(typeof token!=='string'||token.length<32||token.length>256||/\s/.test(token)){peers[peer]={status:'disabled'};continue;}
  const at=clock(),lease=crypto.randomUUID();
  const claimed=await db.prepare(`INSERT INTO booking_event_sync_state(scope,provider,lease_id,last_attempt_ms,next_attempt_ms)
   VALUES(?,?,?,?,?) ON CONFLICT(scope,provider) DO UPDATE SET lease_id=excluded.lease_id,last_attempt_ms=excluded.last_attempt_ms,next_attempt_ms=excluded.next_attempt_ms
   WHERE booking_event_sync_state.next_attempt_ms<=? RETURNING failures`).bind(scope,peer,lease,at,at+120000,at).first();
  if(!claimed){peers[peer]={status:'deferred'};continue;}
  let result,diagnostic='OK';
  try{result=await syncPeerEvents(env,peer,fetcher);}catch(e){diagnostic=safeFailure(e);result={status:'unavailable'};}
  const ok=result.status==='ok',finished=clock(),failures=ok?0:Math.min(30,claimed.failures+1);
  const state=ok?(result.hasMore?'lagging':'current'):'failed';
  await db.prepare(`UPDATE booking_event_sync_state SET failures=?,next_attempt_ms=?,lease_id=NULL,
   last_success_ms=CASE WHEN ? THEN ? ELSE last_success_ms END,sync_state=?
   WHERE scope=? AND provider=? AND lease_id=?`).bind(failures,ok?(Math.floor(at/120000)+1)*120000:finished+eventSyncDelay(failures),ok?1:0,finished,state,scope,peer,lease).run();
  if(scope==='staging'&&env.BOOKING_EVENT_STAGING_DIAGNOSTICS==='true'){
   try{await db.prepare('INSERT INTO booking_event_staging_diagnostics(provider,attempt_ms,code) VALUES(?,?,?) ON CONFLICT(provider) DO UPDATE SET attempt_ms=excluded.attempt_ms,code=excluded.code').bind(peer,at,diagnostic).run();}catch{console.warn('PM030_EVENT_DIAGNOSTIC_WRITE_FAILED');}
  }
  peers[peer]={...result,syncState:state};
 }
 return {status:'ok',peers};
}

export async function bookingSyncView(env,{clock=Date.now}={}){
 const scope=env.BOOKING_EVENT_SCOPE;
 if(!['staging','production'].includes(scope)||env.BOOKING_EVENT_SYNC_ENABLED!=='true')return {};
 try{
  const rows=(await env.DB.prepare('SELECT provider,sync_state,last_attempt_ms,last_success_ms,next_attempt_ms FROM booking_event_sync_state WHERE scope=?').bind(scope).all()).results;
  return Object.fromEntries(rows.map(r=>[r.provider,{syncState:r.sync_state==='current'&&clock()-(r.last_success_ms||0)>240000?'lagging':r.sync_state,lastAttemptMs:r.last_attempt_ms,lastSuccessMs:r.last_success_ms,nextAttemptMs:r.next_attempt_ms}]));
 }catch{return {};}
}
