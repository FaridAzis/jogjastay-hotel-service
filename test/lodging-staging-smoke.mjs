// Synthetic writes are pinned to the dedicated lodging staging Worker.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
export async function checkStagingLodging(first,second) {
  const base='https://jogjastay-interop-02.jogjawisata.workers.dev/api/v1';
  async function call(path,token=first,body,idem){
    const headers={};if(token)headers.Authorization='Bearer '+token;
    if(body)headers['Idempotency-Key']=idem||randomUUID();
    if(body)headers['Content-Type']='application/json';
    const r=await fetch(base+path,{redirect:'error',headers,method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)});
    return {status:r.status,data:await r.json()};
  }
  const day=n=>new Date(Date.now()+86400000*n).toISOString().slice(0,10);
  assert.equal((await call('/interop/capabilities',null)).status,401);
  const caps=await call('/interop/capabilities');
  assert.equal(caps.status,200);assert.equal(caps.data.endDateExclusive,true);
  const query='?startDate='+day(45)+'&endDate='+day(47);
  const o=(await call('/interop/offers'+query+'&limit=1')).data.offers[0];
  assert.equal(o.totalPrice,2*o.price);
  const input={externalRef:'QA-'+randomUUID(),offerId:o.offerId,quantity:1,consent:true,customer:{name:'Staging QA',phone:'0000000000'}};
  const idem=randomUUID();
  assert.equal((await call('/interop/holds',first,{...input,consent:false},idem)).data.code,'CONSENT_REQUIRED');
  const a=await call('/interop/holds',first,input,idem);
  assert.equal(a.status,201,a.data.code);
  const p='/interop/holds/'+a.data.holdId;
  assert.equal((await call(p,second)).status,404);
  assert.equal((await call('/interop/holds',first,input,idem)).data.holdId,a.data.holdId);
  const remaining=async()=>((await call('/interop/offers'+query+'&resourceId='+encodeURIComponent(o.resourceId))).data.offers[0]?.remaining||0);
  assert.equal(await remaining(),o.remaining-1);
  assert.equal((await call(p+'/release',first,{})).data.reservationState,'cancelled');
  assert.equal((await call(p+'/confirm',first,{})).data.code,'HOLD_RELEASED');
  assert.equal(await remaining(),o.remaining);
  const b=await call('/interop/holds',first,{...input,externalRef:'QA-'+randomUUID()},randomUUID());
  assert.equal(b.status,201);
  const path='/interop/holds/'+b.data.holdId+'/confirm';
  const v=(await call(path,first,{})).data;
  assert.equal(v.reservationState,'reserved');assert.equal(v.paymentState,'unpaid');
  assert.equal((await call(path,first,{})).data.voucher.code,v.voucher.code);
  assert.equal(await remaining(),o.remaining-1);
  console.log('PASS staging lodging: six routes, exclusive price, two partner identities, consent, real stock, release, confirm and replay.');
  return v.voucher.bookingId;
}
