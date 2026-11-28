// Browser regression against a local mock server. No production reservations or partner calls.
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const assets=Object.fromEntries(['index.html','app.js','style.css'].map(x=>[x,readFileSync('public/'+x)]));
const hotel={hotelId:'H-TEST',name:'Jogja Test Hotel',city:'Sleman',area:'Seturan',rating:4,imageUrl:'',description:'Hotel kontrol'};
const room={roomId:'R-TEST',hotelId:'H-TEST',hotelName:hotel.name,hotelArea:'Seturan',roomType:'Standard',pricePerNight:275000,nights:2,totalPrice:550000,capacity:2,unitsAvailable:3,sizeM2:20,bedType:'Queen',description:'Ruang kontrol',facilities:['Wi-Fi'],imageUrl:''};
const dest=(wisataId,city)=>({wisataId,name:'Destinasi '+wisataId,city,description:'Uji',price:15000,imageUrl:null,url:null});
let destinations=[dest('101','Sleman')],bookingPosts=0,unexpectedWrites=0,interestPosts=0,saved={vehicle:null,wisata:[]};
const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  const reply=(body,type='application/json',status=200)=>{res.writeHead(status,{'Content-Type':type});res.end(body)};
  if(req.method==='POST'&&u.pathname==='/api/v1/hotel-bookings'){
    bookingPosts++;
    return reply(JSON.stringify({paymentMethod:'transfer',paymentState:'unpaid',emailStatus:'accepted',bookingId:'HB-TEST1',totalPrice:550000,status:'confirmed'}),'application/json',201);
  }
  if(u.pathname==='/api/v1/hotel-bookings/HB-TEST1/interests'){
    if(req.headers['x-booking-email']!==encodeURIComponent('test@example.com'))return reply('{}','application/json',403);
    if(req.method==='GET')return reply(JSON.stringify(saved));
    if(req.method==='POST'){
      interestPosts++;let raw='';for await(const chunk of req)raw+=chunk;
      const v=JSON.parse(raw);saved={vehicle:v.vehicle?{...v.vehicle,name:'Honda Brio',startDate:d1,endDate:d2,totalPrice:750000}:null,wisata:v.wisata.map(d=>({...d,name:'Destinasi '+d.id,city:'Sleman'}))};
      return reply(JSON.stringify(saved));
    }
  }
  if(req.method!=='GET'){unexpectedWrites++;return reply('{}','application/json',500)}
  if(u.pathname==='/api/v1/integrations/rentals')return reply(JSON.stringify({vehicles:[{id:'BRIO',name:'Honda Brio',type:u.searchParams.get('type'),withDriver:u.searchParams.get('withDriver')==='true',startDate:d1,endDate:d2,totalPrice:750000}]}));
  if(u.pathname==='/api/v1/hotel-bookings/HB-TEST1'&&req.headers['x-booking-email']===encodeURIComponent('test@example.com'))return reply(JSON.stringify({bookingId:'HB-TEST1',hotelId:'H-TEST',hotelName:hotel.name,roomType:'Standard',guestName:'Tamu Uji',checkIn:d1,checkOut:d2,nights:2,guests:2,totalPrice:550000,status:'confirmed',createdAt:d1+'T00:00:00Z',payment:{status:'unpaid',paidAmount:0,refundAmount:0,method:'transfer'},cancellation:{allowed:true,daysBeforeCheckIn:10}}));
  if(u.pathname==='/')return reply(assets['index.html'],'text/html; charset=utf-8');
  if(u.pathname==='/app.js')return reply(assets['app.js'],'application/javascript; charset=utf-8');
  if(u.pathname==='/style.css')return reply(assets['style.css'],'text/css; charset=utf-8');
  if(u.pathname==='/api/v1/hotels')return reply(JSON.stringify([hotel]));
  if(u.pathname==='/api/v1/rooms')return reply(JSON.stringify([room]));
  if(u.pathname==='/api/v1/hotels/H-TEST/recommendations')return reply(JSON.stringify({destinations}));
  return reply('','text/plain',404);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const errors=[];
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const d1=day(10),d2=day(12);
let page;
async function open(query,viewport={width:1280,height:900}){
  const p=await browser.newPage({viewport,locale:'id-ID',timezoneId:'Asia/Jakarta'});
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
  await p.goto(base+'/'+query,{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>document.querySelector('#hotelFilter')?.value==='H-TEST',null,{timeout:15000});
  return p;
}
async function verifyLink(link,expected){
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),expected);
  assert.equal(await link.getAttribute('target'),'_blank');
  assert.match(await link.getAttribute('rel'),/noopener/);
  assert.match(await link.getAttribute('rel'),/noreferrer/);
  const href=new URL(expected);
  for(const key of href.searchParams.keys())assert.ok(['destinationId','visitDate','region','startDate','endDate','vehicle','withDriver'].includes(key),'Unexpected URL field: '+key);
}
const wisataUrl='https://jogjawisata-service.vercel.app/?destinationId=101&visitDate='+d1+'&region=Sleman#/wisata/101';
try{
  page=await open('?hotelId=H-TEST&checkIn='+d1+'&checkOut='+d2);
  await page.locator('[data-wisata-detail="0"]').click();
  await verifyLink(page.locator('a[data-wisata-open]'),wisataUrl);
  assert.equal(bookingPosts,0);
  await page.screenshot({path:'hotel-outbound-wisata.png'});
  await page.keyboard.press('Escape');
  await page.locator('[data-book="R-TEST"]').click();
  await page.fill('#bookForm [name=guestName]','Tamu Uji');
  await page.fill('#bookForm [name=guestEmail]','test@example.com');
  await page.fill('#bookForm [name=guestPhone]','081234567890');
  await page.selectOption('#bookForm [name=paymentMethod]','transfer');
  await page.locator('#preBookingRental summary').click();
  await page.locator('#preBookingRental [data-rental-kind]').selectOption('mobil');
  await page.locator('#preBookingRental [data-rental-driver]').selectOption('true');
  await page.locator('#preBookingRental [data-rental-model]').selectOption('BRIO');
  await page.click('#bookBtn');
  const vehicleUrl='https://jogjatrans-service.jogjawisata.workers.dev/reservasi?startDate='+d1+'&endDate='+d2+'&vehicle=BRIO&withDriver=true';
  await verifyLink(page.locator('a[data-trans-open]'),vehicleUrl);
  await page.locator('[data-wisata-id="101"]').check();
  await page.locator('.partner-interests [data-rental-model]').locator('option[value="BRIO"]').waitFor({state:'attached'});
  for(const selector of ['[data-bundling-nav]','[data-bundling-link]']){
    const link=page.locator(selector);
    const target=new URL(await link.getAttribute('href'));
    assert.equal(target.origin,'https://jogjatrip-itinerary.azzahraghania110.workers.dev');
    if(selector==='[data-bundling-link]'){
      assert.equal(target.searchParams.get('from'),'jogjastay');
      assert.equal(target.searchParams.get('hotelId'),'H-TEST');
      assert.equal(target.searchParams.get('checkIn'),d1);
      assert.equal(target.searchParams.get('checkOut'),d2);
      assert.deepEqual([...target.searchParams.keys()].sort(),['checkIn','checkOut','from','hotelId']);
    }else assert.equal(target.href,'https://jogjatrip-itinerary.azzahraghania110.workers.dev/');
    assert.equal(await link.getAttribute('target'),'_blank');
    assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  }
  await page.locator('[data-save-interests]').click();
  await page.getByText('Pilihan tersimpan. Reservasi dan pembayaran mitra tetap terpisah.').waitFor();
  assert.equal(interestPosts,1);
  assert.equal(saved.vehicle.id,'BRIO');
  assert.equal(saved.wisata[0].id,'101');
  await verifyLink(page.locator('a[data-post-wisata-open]').first(),wisataUrl);
  assert.equal(bookingPosts,1,'Only one mocked booking');
  assert.match(await page.locator('.success .summary').innerText(),/Transfer bank/);
  assert.match(await page.locator('.success .summary').innerText(),/Belum dibayar/);
  assert.match(await page.locator('#bookingEmailStatus').innerText(),/diterima layanan pengiriman/);
  await page.locator('a[data-trans-open]').scrollIntoViewIfNeeded();
  await page.screenshot({path:'hotel-outbound-transport.png'});
  assert.equal(await page.locator('#copyAccessCode').count(),0);
  assert.equal(await page.locator('#lookupToken').count(),0);
  await page.locator('#goManage').click();
  assert.equal(await page.locator('#lookupEmail').inputValue(),'test@example.com');
  await verifyLink(page.locator('#lookupResult a[data-trans-open]'),vehicleUrl);
  await page.locator('#lookupResult [data-wisata-id="101"]').waitFor();
  assert.equal(await page.locator('#lookupResult [data-wisata-id="101"]').isChecked(),true);
  await page.close();
  // Negative IDs and dates, small viewport.
  destinations=[dest('101','Jogja'),dest('0101','Sleman'),dest('abc','Sleman')];
  page=await open('?hotelId=H-TEST',{width:390,height:844});
  await page.evaluate(()=>{state.checkIn='2026-02-30'});
  await page.locator('[data-wisata-detail="0"]').click();
  await verifyLink(page.locator('a[data-wisata-open]'),'https://jogjawisata-service.vercel.app/?destinationId=101#/wisata/101');
  await page.keyboard.press('Escape');
  for(const i of [1,2]){
    await page.locator('[data-wisata-detail="'+i+'"]').click();
    assert.equal(await page.locator('a[data-wisata-open]').count(),0);
    await page.keyboard.press('Escape');
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'No horizontal overflow');
  assert.equal(bookingPosts,1);
  assert.equal(unexpectedWrites,0);
  assert.deepEqual(errors,[]);
  console.log('PASS outbound links, selected destination, booking dates, privacy, invalid IDs and mobile viewport; one mock booking only.');
}catch(e){
  console.error(e.stack||e.message,errors);
  if(page)await page.screenshot({path:'hotel-outbound-failure.png',fullPage:true}).catch(()=>{});
  process.exitCode=1;
}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
