import {parseTraceparent} from './trace-context.mjs';
export const FIELDS='log_id correlation_id trace_id event_id transaction_id request_id source target direction operation contract_version http_status business_status latency_ms retry_count error_code before_json after_json receiver_action created_at'.split(' ');
const peers=['transport','wisata','itinerary'],prefix={transport:'TRN',wisata:'WIS',itinerary:'TRP'};
const states={orderStatus:['draft','awaiting_payment','paid','partially_fulfilled','cancelled','pending_confirmation'],reservationState:['awaiting_payment','reserved','released','expired','cancelled'],paymentState:['unpaid','paid','failed','refunded','partially_refunded','not_applicable'],settlementState:['allocated','reversed'],cancellationState:['none','requested','done','rejected'],refundState:['none','pending','done'],syncState:['current','lagging','failed']};
const errors=new Set('NOT_AVAILABLE HOLD_EXPIRED HOLD_RELEASED INVALID_OFFER INVALID_PAYMENT PAYMENT_NOT_SUPPORTED IDEMPOTENCY_CONFLICT UNAUTHORIZED INTEROP_NOT_CONFIGURED OUTCOME_UNKNOWN NOT_READY CONSENT_REQUIRED VALIDATION_ERROR CANCEL_NOT_ALLOWED TRACE_REPLACED TRANSPORT_UNKNOWN WISATA_RESULT_UNKNOWN'.split(' '));
const validCorr=x=>typeof x==='string'&&/^(STY|TRN|WIS|TRP)-[A-Za-z0-9-]{4,52}$/.test(x);
const lineCorr=x=>typeof x==='string'&&/-L[1-9]$/.test(x)&&validCorr(x.slice(0,-3))?x.slice(0,-3):null;
const digest=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x))),b=>b.toString(16).padStart(2,'0')).join('');
const opaque=async x=>typeof x==='string'&&x.length>0&&x.length<=2048?(await digest(x)).slice(0,32):null;
const cutoff=()=>new Date(Date.now()-90*86400000).toISOString();
export function safeSummary(x){
 if(!x||typeof x!=='object'||Array.isArray(x))return null;
 const out={};
 for(const [k,allowed] of Object.entries(states))if(allowed.includes(x[k]))out[k]=x[k];
 for(const k of ['quantity','totalPrice','refundAmount','remaining'])if(Number.isSafeInteger(x[k])&&x[k]>=0)out[k]=x[k];
 return Object.keys(out).length?out:null;
}
export function operation(path,method){
 if(path==='capabilities')return 'CAPABILITIES';
 if(path==='offers')return 'OFFERS';
 if(path==='booking-events')return 'BOOKING_EVENTS';
 if(path==='holds'&&method==='POST')return 'HOLD';
 const m=/^holds\/[A-Za-z0-9_-]+(?:\/(confirm|release|cancel))?$/.exec(path);
 return m?({confirm:'CONFIRM',release:'RELEASE',cancel:'CANCEL'}[m[1]]||'GET_HOLD'):null;
}
export function peerName(name){
 const v=String(name||'').toLowerCase().replace(/[^a-z]/g,'');
 return ({transport:'transport',jogjatrans:'transport',jogjatransservice:'transport',wisata:'wisata',jogjawisata:'wisata',jogjawisataservice:'wisata',itinerary:'itinerary',jogjatrip:'itinerary',itineraryyogyakarta:'itinerary',jogjatripitinerary:'itinerary'})[v]||null;
}
export function incomingTrace(req){
 const raw=req.headers.get('traceparent'),parsed=parseTraceparent(raw);
 return {traceId:parsed?.traceId||crypto.randomUUID().replace(/-/g,''),replaced:!!raw&&!parsed};
}
export async function pruneLog(env){
 if(env.INTEROP_LOG_ENABLED!=='true')return;
 try{await env.DB.prepare('DELETE FROM interop_log WHERE created_at<?').bind(cutoff()).run();}catch{}
}
export async function recordLog(env,{peer,direction='outbound',op,status=null,started=Date.now(),before,data,trace,correlation,eventId,receiverAction}){
 if(env.INTEROP_LOG_ENABLED!=='true'||!peers.includes(peer)||!op)return;
 try{
  const a=safeSummary(data),b=safeSummary(before),from=lineCorr(data?.externalRef);
  const corr=direction==='outbound'&&validCorr(correlation)?correlation:direction==='inbound'&&status>=200&&status<300&&from?.startsWith(prefix[peer]+'-')?from:null;
  const tr=trace?.traceId;
  const version=['0.2.0','0.3.0'].includes(data?.contract)?data.contract:op==='CANCEL'||op==='EVENT_PROCESS'&&data?.schemaVersion==='1'?'0.3.0':'0.2.0';
  const err=errors.has(data?.code)?data.code:trace?.replaced?'TRACE_REPLACED':status===null&&op!=='EVENT_PROCESS'?'OUTCOME_UNKNOWN':null;
  const values=[corr,typeof tr==='string'&&/^[a-f0-9]{32}$/.test(tr)&&!/^0+$/.test(tr)?tr:null,typeof eventId==='string'&&new RegExp('^'+peer+':[0-9]{1,16}$').test(eventId)?eventId:null,await opaque(data?.holdId),crypto.randomUUID(),direction==='outbound'?'hotel':peer,direction==='outbound'?peer:'hotel',direction,op,version,Number.isInteger(status)&&status>=100&&status<=599?status:null,a?.reservationState||a?.paymentState||a?.syncState||null,Math.max(0,Math.floor(Date.now()-started)),0,err,b?JSON.stringify(b):null,a?JSON.stringify(a):null,receiverAction||null,new Date().toISOString()];
  await env.DB.batch([env.DB.prepare('INSERT INTO interop_log('+FIELDS.slice(1).join(',')+') VALUES('+FIELDS.slice(1).map(()=>'?').join(',')+')').bind(...values),env.DB.prepare('DELETE FROM interop_log WHERE created_at<?').bind(cutoff())]);
 }catch{console.warn('Interop log unavailable');}
}
export async function incomingLog(env,req,res,peer,started,trace,partnerId){
 const op=operation(new URL(req.url).pathname.replace(/^\/api\/v1\/interop\//,''),req.method);
 if(!op||!peer||env.INTEROP_LOG_ENABLED!=='true')return;
 let data;try{data=await res.clone().json();}catch{}
 if(op==='CANCEL'&&res.ok&&partnerId!=null){
  try{const holdId=new URL(req.url).pathname.split('/').at(-2);const row=await env.DB.prepare('SELECT external_ref FROM lodging_holds WHERE id=? AND partner_id=?').bind(holdId,partnerId).first();
   if(row)data={...data,holdId,externalRef:row.external_ref};
  }catch{}
 }
 await recordLog(env,{peer,direction:'inbound',op,status:res.status,started,data,trace});
}
export async function readerAuthorized(req,env){
 const secret=env.INTEROP_LOG_READ_TOKEN,token=req.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
 if(typeof secret!=='string'||secret.length<32||/\s/.test(secret)||!token)return false;
 const other=Object.entries(env).filter(([k,v])=>k.endsWith('_TOKEN')&&k!=='INTEROP_LOG_READ_TOKEN'&&typeof v==='string').map(([,v])=>v);
 for(const item of String(env.BOOKING_EVENT_FEED_KEYS||'').split(',')){const i=item.indexOf(':');if(i>=0)other.push(item.slice(i+1).trim());}
 if(other.includes(secret))return false;
 const a=await digest(token),b=await digest(secret);let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
 if(diff)return false;
 try{const partner=await env.DB.prepare('SELECT id FROM api_clients WHERE token_hash=?').bind(b).first();return !partner;}catch{return false;}
}
export async function logPage(db,query){
 const corr=query.get('correlationId'),after=query.get('after'),l=query.get('limit')??'1000';
 if(corr!==null&&!validCorr(corr)||after!==null&&!/^\d{20}$/.test(after)||!/^\d{1,4}$/.test(l)||+l<1||+l>1000||!Number.isSafeInteger(+(after||0)))throw new RangeError('INVALID_FILTER');
 const limit=+l,rows=(await db.prepare('SELECT * FROM interop_log WHERE seq>? AND created_at>=? AND (? IS NULL OR correlation_id=?) ORDER BY seq LIMIT ?').bind(+(after||0),cutoff(),corr,corr,limit+1).all()).results;
 const logs=rows.slice(0,limit).map(({seq,...r})=>({log_id:String(seq).padStart(20,'0'),...r,before_json:r.before_json?JSON.parse(r.before_json):null,after_json:r.after_json?JSON.parse(r.after_json):null}));
 return {logs,nextCursor:logs.at(-1)?.log_id||null,hasMore:rows.length>limit};
}
export function csvLog(rows){
 const cell=v=>{let s=v==null?'':typeof v==='object'?JSON.stringify(v):String(v);if(/^[=+@\-\t\r\n]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
 return [FIELDS.join(','),...rows.map(r=>FIELDS.map(k=>cell(r[k])).join(','))].join('\r\n')+'\r\n';
}
export async function logResponse(req,env,staff){
 if(!staff&&!await readerAuthorized(req,env))return Response.json({code:'UNAUTHORIZED'},{status:401,headers:{'Cache-Control':'no-store'}});
 try{
  const p=await logPage(env.DB,new URL(req.url).searchParams);
  if(req.headers.get('accept')?.includes('text/csv'))return new Response(csvLog(p.logs),{headers:{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store','X-Next-Cursor':p.nextCursor||'','X-Has-More':String(p.hasMore)}});
  return Response.json(p,{headers:{'Cache-Control':'no-store'}});
 }catch(e){return Response.json({code:e instanceof RangeError?'INVALID_FILTER':'INTEROP_NOT_CONFIGURED'},{status:e instanceof RangeError?400:503,headers:{'Cache-Control':'no-store'}});}
}
