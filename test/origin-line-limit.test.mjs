import test from 'node:test';
import assert from 'node:assert/strict';
import {originCheckout, cancellationProof, stagingE6ResponseLoss} from '../src/origin-checkout.mjs';

const b={id:'HB-FIXTURE',check_in_date:'2099-01-01',check_out_date:'2099-01-04'};
const pick=(provider,n)=>({provider,offerId:provider+'-'+n,resourceId:provider+'-'+n,startDate:'2099-01-02',endDate:'2099-01-02',quantity:1,expectedTotalPrice:100});
const input=(transport,wisata)=>({consent:true,method:'transfer',addons:[...Array.from({length:transport},(_,i)=>pick('transport',i)),...Array.from({length:wisata},(_,i)=>pick('wisata',i))]});
const env={DB:{prepare(sql){assert.match(sql,/SELECT \* FROM hotel_origin_orders/);return {bind(){return {first:async()=>null};}};}}};
test('new origin baskets reject four rows of either provider before contacting peers',async()=>{
 for(const counts of [[4,0],[0,4],[4,2],[2,4]])await assert.rejects(originCheckout(env,b,input(...counts)),{code:'INVALID_BASKET',status:400});
});
test('three rows per provider reach the existing readiness guard',async()=>{
 for(const counts of [[3,0],[0,3],[3,3]])await assert.rejects(originCheckout(env,b,input(...counts)),{code:'ORIGIN_NOT_READY',status:409});
});

test('final contract refund proof accepts only safe IDR integers',()=>{
 const proof=(amount,total)=>cancellationProof({reservationState:'cancelled',paymentState:'refunded',refundAmount:amount},total);
 const limit=Number.MAX_SAFE_INTEGER;
 assert.deepEqual(proof(limit,limit),{amount:limit,state:'refunded'});
 assert.equal(proof(limit+1,limit+1),null);
 assert.equal(proof(true,1),null);
 assert.equal(proof(1.5,2),null);
});

test('E6 response-loss gate requires exact staging hostname, scope, flag, owned synthetic ID and first fixture line',()=>{
 const id='HB-0123456789ABCDEF',b={id,source:'website',guest_name:'PM030-STY-E6-123',guest_email:'pm030-sty-e6-123@example.test'};
 const item={provider:'wisata',resource_id:'66',item_id:'STY-'+id+'-L1'};
 const e={BOOKING_EVENT_SCOPE:'staging',hotelHostname:'jogjastay-interop-02.jogjawisata.workers.dev',HOTEL_ORIGIN_STAGING_E6_ENABLED:'true',HOTEL_ORIGIN_STAGING_E6_BOOKING_ID:id};
 assert.equal(stagingE6ResponseLoss(e,b,item),true);
 for(const patch of [{BOOKING_EVENT_SCOPE:'production'},{hotelHostname:'jogjastay-hotel-service.jogjawisata.workers.dev'},{HOTEL_ORIGIN_STAGING_E6_ENABLED:'false'},{HOTEL_ORIGIN_STAGING_E6_BOOKING_ID:'HB-0000000000000000'}])assert.equal(stagingE6ResponseLoss({...e,...patch},b,item),false);
 for(const patch of [{source:'partner'},{guest_name:'ordinary guest'},{guest_email:'other@example.test'}])assert.equal(stagingE6ResponseLoss(e,{...b,...patch},item),false);
 for(const patch of [{provider:'transport'},{resource_id:'67'},{item_id:'STY-'+id+'-L2'}])assert.equal(stagingE6ResponseLoss(e,b,{...item,...patch}),false);
});
