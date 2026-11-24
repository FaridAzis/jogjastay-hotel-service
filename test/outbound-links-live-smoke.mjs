// Production browser smoke: use actual deployed HTML/JS, catalog GETs and partner navigation.
// The single hotel-booking POST is intercepted in the browser; no production reservation/payment is made.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const base=(process.env.BASE_URL||'https://jogjastay-hotel-service.jogjawisata.workers.dev').replace(/\/$/,'');
const d1=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const d2=new Date(Date.now()+12*86400000).toISOString().slice(0,10);
const get=async path=>{
  const r=await fetch(base+path,{signal:AbortSignal.timeout(20000)});
  assert.ok(r.ok,path+' '+r.status);
  return r.json();
};
const [hotels,rooms]=await Promise.all([get('/api/v1/hotels'),get('/api/v1/rooms?checkIn='+d1+'&checkOut='+d2)]);
let hotel,room,destination;
for(const candidate of hotels){
  const available=rooms.find(r=>r.hotelId===candidate.hotelId&&r.unitsAvailable>0&&r.capacity>=2);
  if(!available)continue;
  try{
    const rec=await get('/api/v1/hotels/'+encodeURIComponent(candidate.hotelId)+'/recommendations');
    const first=rec.destinations?.[0];
    if(first&&/^[1-9]\d{0,14}$/.test(String(first.wisataId))){hotel=candidate;room=available;destination=first;break;}
  }catch{}
}
assert.ok(hotel&&room&&destination,'No available hotel and mapped destination found');
const browser=await chromium.launch({headless:true});
const context=await browser.newContext({viewport:{width:1280,height:900},locale:'id-ID',timezoneId:'Asia/Jakarta'});
let bookingPosts=0,unexpectedWrites=0,interestPosts=0,saved={vehicle:null,wisata:[]};
const page=await context.newPage();
try{
  await context.route('**/api/**',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(base).origin&&u.pathname==='/api/v1/hotel-bookings/HB-SMOKE/interests'){
      assert.equal(req.headers()['x-booking-email'],encodeURIComponent('test@example.com'));
      if(req.method()==='POST'){
        interestPosts++;
        const payload=req.postDataJSON();
        saved={vehicle:payload.vehicle?{...payload.vehicle,name:'Smoke vehicle'}:null,wisata:payload.wisata};
      }
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(saved)});
    }
    if(req.method()==='GET'||req.method()==='OPTIONS')return route.continue();
    if(u.origin===new URL(base).origin&&u.pathname==='/api/v1/hotel-bookings'&&req.method()==='POST'){
      bookingPosts++;
      assert.equal(req.postDataJSON().lookupMode,'email');
      return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify({bookingId:'HB-SMOKE',status:'confirmed',totalPrice:room.totalPrice})});
    }
    unexpectedWrites++;
    return route.abort();
  });
  const params=new URLSearchParams({hotelId:hotel.hotelId,checkIn:d1,checkOut:d2,region:hotel.city});
  await page.goto(base+'/?'+params,{waitUntil:'domcontentloaded',timeout:45000});
  await page.waitForFunction(id=>document.querySelector('#hotelFilter')?.value===id,hotel.hotelId);
  await page.locator('[data-wisata-detail="0"]').click();
  const w=page.locator('a[data-wisata-open]');
  await w.waitFor();
  const link=new URL(await w.getAttribute('href'));
  assert.equal(link.hostname,'wisata-jogja-ten.vercel.app');
  assert.equal(link.hash,'#/wisata/'+destination.wisataId);
  assert.equal(link.searchParams.get('visitDate'),d1);
  const [wisata]=await Promise.all([context.waitForEvent('page'),w.click()]);
  await wisata.waitForLoadState('domcontentloaded');
  assert.equal(new URL(wisata.url()).hash,'#/wisata/'+destination.wisataId);
  await wisata.getByText(destination.name,{exact:true}).first().waitFor({timeout:30000});
  await wisata.screenshot({path:'hotel-live-wisata.png'}).catch(()=>{});
  await wisata.close();
  await page.keyboard.press('Escape');
  await page.locator('#roomGrid [data-book="'+room.roomId+'"]').click();
  await page.locator('#bookForm [name=guestName]').fill('Tamu Uji');
  await page.locator('#bookForm [name=guests]').selectOption('1');
  await page.locator('#bookForm [name=guestEmail]').fill('test@example.com');
  await page.locator('#bookForm [name=paymentMethod]').selectOption('transfer');
  const catalog=await get('/api/v1/integrations/rentals?checkIn='+d1+'&checkOut='+d2+'&type=mobil&withDriver=true');
  const vehicle=catalog.vehicles[0];
  assert.ok(vehicle,'Expected a vehicle available in live catalog');
  await page.locator('#preBookingRental summary').click();
  await page.locator('#preBookingRental [data-rental-kind]').selectOption('mobil');
  await page.locator('#preBookingRental [data-rental-driver]').selectOption('true');
  await page.locator('#preBookingRental [data-rental-model]').selectOption(vehicle.id);
  await page.locator('#bookBtn').click();
  assert.equal(await page.locator('#copyAccessCode').count(),0);
  const t=page.locator('a[data-trans-open]');
  await page.locator('.partner-interests [data-rental-model]').locator('option[value="'+vehicle.id+'"]').waitFor({state:'attached'});
  await page.locator('[data-save-interests]').click();
  await page.getByText('Pilihan tersimpan. Reservasi dan pembayaran mitra tetap terpisah.').waitFor();
  assert.equal(interestPosts,1);assert.equal(saved.vehicle.id,vehicle.id);
  const [transport]=await Promise.all([context.waitForEvent('page'),t.click()]);
  await transport.waitForLoadState('domcontentloaded');
  assert.equal(new URL(transport.url()).hostname,'jogjatrans-service.jogjawisata.workers.dev');
  assert.equal(new URL(transport.url()).pathname,'/reservasi');
  assert.equal(new URL(transport.url()).searchParams.get('vehicle'),vehicle.id);
  const from=transport.locator('#bookingForm [name=startDate]'),to=transport.locator('#bookingForm [name=endDate]');
  await from.waitFor({timeout:30000});
  assert.equal(await from.inputValue(),d1);
  assert.equal(await to.inputValue(),d2);
  assert.equal(await transport.locator('#bookingForm [name=withDriver]').inputValue(),'true');
  assert.equal((await transport.locator('.summary-panel h2').innerText()).trim(),vehicle.name);
  await transport.screenshot({path:'hotel-live-transport.png'}).catch(()=>{});
  assert.equal(bookingPosts,1);
  assert.equal(unexpectedWrites,0);
  console.log('PASS live outbound destinations and rental date prefill. Hotel booking and interest save mocked; no production writes.');
}finally{await browser.close()}
