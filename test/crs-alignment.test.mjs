import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
const local=read('ontology/semantic-vocabulary.json');
const crs=read('ontology/crs-v0.1.1-fixture.json');
test('local ontology v1.0.0 aligns with pinned shared CRS v0.1.1 in all five regions',()=>{
  assert.equal(local.version,'1.0.0');
  assert.equal(crs.version,'0.1.1');
  assert.equal(local.regions.length,5);
  assert.equal(crs.regions.length,5);
  assert.equal(new Set(local.regions.map(r=>r.conceptId)).size,5);
  for(const r of local.regions){
    const shared=crs.regions.find(x=>x.conceptId===r.conceptId);
    assert.ok(shared,r.conceptId);
    assert.equal(shared.providerRepresentation.hotel,r.hotelLabel);
    assert.equal(shared.providerRepresentation.wisata,r.wisataSlug);
    assert.equal(shared.administrativeType,r.administrativeType);
  }
});
test('shared CRS keeps reservation state and hotel payment state separate',()=>{
  for(const x of ['unpaid','paid','refunded','partially_refunded'])assert.equal(crs.statusMappings.paymentState.hotel[x],x);
  assert.equal(crs.statusMappings.paymentState.transportTrip['*'],'not_applicable');
  assert.equal(crs.statusMappings.paymentState.vehicleRental.paid,'paid');
});
