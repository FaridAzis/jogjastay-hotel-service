import test from 'node:test';
import assert from 'node:assert/strict';
import {originCheckout, cancellationProof} from '../src/origin-checkout.mjs';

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
