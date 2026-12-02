// Dedicated GET-only JogjaTrip staging identity. No persisted booking principal.
export async function tripReadonly(req,env,token,now=Math.floor(Date.now()/1000)){
 const u=new URL(req.url);
 if(env.BOOKING_EVENT_SCOPE!=='staging'||u.protocol!=='https:'||u.host!=='jogjastay-interop-02.jogjawisata.workers.dev'||req.method!=='GET'||!['/api/v1/interop/capabilities','/api/v1/interop/offers'].includes(u.pathname))return false;
 const digest=env.TRIP_STAGING_READONLY_SHA256||'',expiry=env.TRIP_STAGING_READONLY_EXPIRES_AT||'';
 if(!/^jtr_ro_[A-Za-z0-9_-]{48}$/.test(token)||!/^[a-f0-9]{64}$/.test(digest)||!/^\d{10}$/.test(expiry)||!(Number(expiry)-now>0&&Number(expiry)-now<=86400))return false;
 const got=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');
 let diff=0;for(let i=0;i<64;i++)diff|=got.charCodeAt(i)^digest.charCodeAt(i);
 return diff===0;
}
