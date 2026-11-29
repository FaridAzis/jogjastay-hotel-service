// Independent scoped, read-only event feed; not an inventory mutation endpoint.
const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
async function authorized(req,env){
 const token=(req.headers.get('Authorization')||'').match(/^Bearer (.{32,256})$/)?.[1];
 if(!token)return false;
 const keys=new Map();
 for(const item of String(env.BOOKING_EVENT_FEED_KEYS||'').split(',')){
  if(!item.trim())continue;
  const [peer,...parts]=item.trim().split(':'),key=parts.join(':').trim();
  if(!['transport','wisata'].includes(peer)||keys.has(peer)||key.length<32||key.length>256)return false;
  keys.set(peer,key);
 }
 if(new Set(keys.values()).size!==keys.size)return false;
 const digest=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
 const actual=await digest(token);
 let match=0;
 for(const key of keys.values()){const expected=await digest(key);let diff=0;for(let i=0;i<32;i++)diff|=expected[i]^actual[i];match|=Number(diff===0);}
 return match===1;
}
export async function bookingEventFeed(req,env){
 if(!await authorized(req,env))return json({code:'UNAUTHORIZED',message:'Booking event credential required'},401);
 const q=new URL(req.url).searchParams,a=q.get('after')??'0',l=q.get('limit')??'50';
 const after=Number(a),limit=Number(l);
 if(!/^\d+$/.test(a)||!/^\d+$/.test(l)||!Number.isSafeInteger(after)||after<0||!Number.isInteger(limit)||limit<1||limit>100)
  return json({code:'INVALID_CURSOR',message:'Invalid event cursor or page size'},400);
 const rows=(await env.DB.prepare('SELECT * FROM booking_event_outbox WHERE sequence>? ORDER BY sequence LIMIT ?').bind(after,limit+1).all()).results;
 const events=rows.slice(0,limit).map(r=>({eventId:'hotel:'+r.sequence,sequence:r.sequence,provider:'hotel',type:r.event_type,resourceId:r.resource_id,visitDate:r.visit_date,endDate:r.end_date,quantity:r.quantity,status:r.status,previousDate:r.previous_date,previousStatus:r.previous_status,paymentState:r.payment_state,occurredAt:r.occurred_at}));
 return json({events,nextCursor:events.at(-1)?.sequence??after,hasMore:rows.length>limit});
}
