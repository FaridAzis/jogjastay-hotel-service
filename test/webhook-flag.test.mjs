import test from 'node:test';
import assert from 'node:assert/strict';
import {emitWebhook} from '../src/worker.mjs';

test('webhook disabled values never touch database or schedule dispatch',async()=>{
  for(const value of [undefined,null,false,true,0,1,'','false','0','TRUE',' true ','yes']){
    const env={WEBHOOKS_ENABLED:value, get DB(){assert.fail('disabled webhook accessed DB');}};
    const ctx={waitUntil(){assert.fail('disabled webhook scheduled delivery');}};
    await emitWebhook(env,ctx,'booking.confirmed',{bookingId:'TEST'});
  }
});

test('only exact true schedules webhook work, with no outbound call for empty endpoints',async()=>{
  let reads=0;
  const pending=[];
  const env={WEBHOOKS_ENABLED:'true',DB:{prepare(sql){
    assert.equal(sql,'SELECT * FROM webhook_endpoints WHERE active=1');
    reads++;
    return {bind(){return {all:async()=>({results:[]})};}};
  }}};
  await emitWebhook(env,{waitUntil(p){pending.push(p);}},'booking.confirmed',{bookingId:'TEST'});
  assert.equal(pending.length,1);
  await Promise.all(pending);
  assert.equal(reads,1);
});
