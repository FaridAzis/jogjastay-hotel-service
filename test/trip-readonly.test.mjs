import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {tripReadonly} from '../src/trip-readonly.mjs';
test('Trip staging token is digest-only, exact GET endpoints, expires, never production',async()=>{
 const token='jtr_ro_'+'a'.repeat(48),now=1796184000,host='https://jogjastay-interop-02.jogjawisata.workers.dev',env={BOOKING_EVENT_SCOPE:'staging',TRIP_STAGING_READONLY_SHA256:createHash('sha256').update(token).digest('hex'),TRIP_STAGING_READONLY_EXPIRES_AT:String(now+3600)};
 for(const p of ['capabilities','offers'])assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/'+p),env,token,now),true);
 for(const p of ['holds','holds/test','booking-events','catalog-events','offers/'])assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/'+p),env,token,now),false);
 assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/capabilities',{method:'POST'}),env,token,now),false);
 assert.equal(await tripReadonly(new Request(host.replace('interop-02','service')+'/api/v1/interop/offers'),env,token,now),false);
 assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/offers'),{...env,BOOKING_EVENT_SCOPE:'production'},token,now),false);
 assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/offers'),env,token,now+3600),false);
 assert.equal(await tripReadonly(new Request(host+'/api/v1/interop/offers'),env,'jtr_ro_'+'b'.repeat(48),now),false);
});
