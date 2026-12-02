import test from 'node:test';
import assert from 'node:assert/strict';
import {transportInterop} from '../src/interop.mjs';
import {wisataInterop} from '../src/wisata-checkout.mjs';

for (const [provider, entityType] of [['transport', 'vehicle_rental'], ['wisata', 'tourist_attraction']]) {
  test(`JogjaStay accepts both contract versions from ${provider} and still verifies capabilities`, async () => {
    const caps = {provider, entityTypes: [entityType], holds: true, durableStorage: true,
      holdTtlMinutes: 15, requiredCustomerFields: ['name'], paymentSupported: true, paymentMode: 'simulated'};
    const service = {fetch(request) {
      assert.equal(request.method, 'GET');
      assert.equal(new URL(request.url).pathname, '/api/v1/interop/capabilities');
      return Response.json(caps);
    }};
    const env = {hotelHostname: 'localhost', TRANSPORT_INTEROP_ENABLED: 'true',
      TRANSPORT_ORIGIN: 'http://localhost:8791', TRANSPORT_SERVICE: service,
      TRANSPORT_PARTNER_TOKEN: crypto.randomUUID(), WISATA_INTEROP_CHECKOUT_ENABLED: 'true',
      WISATA_INTEROP_ORIGIN: 'https://wisata.example.test', WISATA_SERVICE: service,
      WISATA_PARTNER_TOKEN: crypto.randomUUID()};
    const get = provider === 'transport' ? transportInterop(env).getCapabilities : wisataInterop(env).capability;
    for (const version of ['0.2.0', '0.3.0']) {
      caps.contract = version;
      assert.equal((await get()).contract, version);
    }
    const code = provider === 'transport' ? 'TRANSPORT_NOT_READY' : 'WISATA_NOT_READY';
    for (const version of [undefined, '0.3', '0.4.0']) {
      caps.contract = version;
      await assert.rejects(get(), {code});
    }
    caps.contract = '0.3.0';
    caps.durableStorage = false;
    await assert.rejects(get(), {code});
  });
}
