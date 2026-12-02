// Trace context is diagnostic only, never authorization.
const hex=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),v=>v.toString(16).padStart(2,'0')).join('');
const nonzero=n=>{let x;do{x=hex(n);}while(/^0+$/.test(x));return x;};
export function parseTraceparent(value){
 const m=typeof value==='string'&&/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(value);
 return m&&!/^0+$/.test(m[1])&&!/^0+$/.test(m[2])?{traceId:m[1],flags:m[3]}:null;
}
export async function originTrace(correlation){
 if(typeof correlation!=='string'||!/^STY-[A-Za-z0-9-]{4,52}$/.test(correlation))return null;
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('interop-trace-v1:'+correlation))),v=>v.toString(16).padStart(2,'0')).join('').slice(0,32);
 return {correlationId:correlation,traceId:/^0+$/.test(hash)?'00000000000000000000000000000001':hash,flags:'01'};
}
export function traceHeaders(context){
 if(!context)return {};
 return {'X-Correlation-ID':context.correlationId,traceparent:'00-'+context.traceId+'-'+nonzero(8)+'-'+context.flags};
}
