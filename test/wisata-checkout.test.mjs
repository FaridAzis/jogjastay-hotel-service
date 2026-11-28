import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {bookWisataSimulated,wisataCheckoutStatus} from '../src/wisata-checkout.mjs';
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec("CREATE TABLE bookings(id TEXT PRIMARY KEY,status TEXT); INSERT INTO bookings VALUES('HB-TEST','confirmed');");
 db.exec(readFileSync(new URL('../db/migrations/004_wisata_checkout.sql',import.meta.url),'utf8'));
 const D1={prepare(sql){return{bind(...args){const q=db.prepare(sql);return{first:async()=>q.get(...args)||null,run:async()=>({meta:{changes:Number(q.run(...args).changes)}})};}};}};
 const b={id:'HB-TEST',status:'confirmed',check_in_date:'2030-01-01',check_out_date:'2030-01-04',guest_name:'Demo',guest_email:'demo@example.test',guest_phone:'0000000000'};
 const x={destinationId:'1',visitDate:'2030-01-02',qty:2,expectedTotalPrice:40000,consent:true};
 let hold=null,holdCalls=0,confirmCalls=0,ready=true,lost=true;const json=(v,status=200)=>Response.json(v,{status});
 const env={DB:D1,WISATA_INTEROP_CHECKOUT_ENABLED:'true',WISATA_INTEROP_ORIGIN:'https://wisata.example.test',WISATA_PARTNER_TOKEN:'fixture-wisata-token-12345678',WISATA_SERVICE:{async fetch(req){
  assert.equal(req.headers.get('Authorization'),'Bearer '+env.WISATA_PARTNER_TOKEN);
  const u=new URL(req.url),p=u.pathname.split('/api/v1/interop/')[1];
  if(p==='capabilities')return json({contract:'0.2.0',provider:'wisata',holds:true,durableStorage:ready,holdTtlMinutes:15,paymentSupported:true,paymentMode:'simulated',entityTypes:['tourist_attraction'],requiredCustomerFields:['name','email'],maxQuantity:20});
  if(p==='offers')return json({provider:'wisata',offers:[{provider:'wisata',entityType:'tourist_attraction',resourceId:'1',period:{startDate:x.visitDate},quantity:2,totalPrice:40000,available:true,remaining:4,currency:'IDR',priceType:'SIMULATED',simulation:true,offerId:'offer-test',expiresAt:new Date(Date.now()+300000).toISOString()}]});
  if(p==='holds'){holdCalls++;const body=await req.json();assert.equal(body.consent,true);assert.equal(body.customer.email,b.guest_email);hold={provider:'wisata',entityType:'tourist_attraction',resourceId:'1',externalRef:body.externalRef,offerId:body.offerId,holdId:'W-TEST',startDate:x.visitDate,quantity:2,totalPrice:40000,currency:'IDR',priceType:'SIMULATED',simulation:true,reservationState:'awaiting_payment',paymentState:'unpaid'};return json(hold,201);}
  if(p==='holds/W-TEST/confirm'){confirmCalls++;const {payment}=await req.json();assert.equal(payment.amount,40000);if(!/^[A-Za-z0-9_-]{1,64}$/.test(payment.reference))return json({code:'INVALID_PAYMENT'},400);hold={...hold,reservationState:'reserved',paymentState:'paid',payment:{method:'simulated',reference:payment.reference},voucher:{code:'W-TEST',destinationName:'Taman Sari'}};if(lost){lost=false;throw Error('lost response');}return json(hold);}
  if(p==='holds/W-TEST')return json(hold);
  throw Error('unexpected path');
 }}};
 return {db,b,x,env,stats:()=>({holdCalls,confirmCalls}),notReady:()=>{ready=false;}};
}
test('Wisata fail closed before write: missing consent, non-durable provider, wrong price',async()=>{
 const f=fixture();await assert.rejects(bookWisataSimulated(f.env,f.b,{...f.x,consent:false}),{code:'CONSENT_REQUIRED'});
 await assert.rejects(bookWisataSimulated(f.env,f.b,{...f.x,expectedTotalPrice:1}),{code:'OFFER_CHANGED'});
 f.notReady();assert.equal((await wisataCheckoutStatus(f.env,f.b.id)).bookingAvailable,false);
 await assert.rejects(bookWisataSimulated(f.env,f.b,f.x),{code:'WISATA_NOT_READY'});
 assert.deepEqual(f.stats(),{holdCalls:0,confirmCalls:0});f.db.close();
});
test('Wisata confirmed simulated payment reconciles lost response and replays without duplicates',async()=>{
 const f=fixture(),r=await bookWisataSimulated(f.env,f.b,f.x);
 assert.equal(r.state,'PAID');assert.equal(r.voucher.totalPrice,40000);assert.equal(r.voucher.code,'W-TEST');
 assert.deepEqual(await bookWisataSimulated(f.env,f.b,f.x),r);
 assert.deepEqual(f.stats(),{holdCalls:1,confirmCalls:1});
 await assert.rejects(bookWisataSimulated(f.env,f.b,{...f.x,qty:3}),{code:'IDEMPOTENCY_CONFLICT'});
 assert.equal((await wisataCheckoutStatus(f.env,f.b.id)).checkout.state,'PAID');f.db.close();
});
