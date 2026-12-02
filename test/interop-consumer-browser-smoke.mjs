// Local browser mock: no real provider request, no live booking.
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const assets=Object.fromEntries(['index.html','app.js','style.css'].map(x=>[x,readFileSync('public/'+x)]));
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10),d1=day(10),d2=day(12);
const hotel={hotelId:'H-TEST',name:'Jogja Test Hotel',city:'Sleman',area:'Seturan',rating:4,imageUrl:'',description:'Hotel kontrol'};
const room={roomId:'R-TEST',hotelId:'H-TEST',hotelName:hotel.name,hotelArea:'Seturan',roomType:'Standard',pricePerNight:275000,nights:2,totalPrice:550000,capacity:2,unitsAvailable:3,sizeM2:20,bedType:'Queen',description:'Ruang kontrol',facilities:['Wi-Fi'],imageUrl:''};
let originMode=false,originResult=null,catalogRevision=0;
let writes=[],ready=true,lose=true,roomPaid=false,losePay=true,rentalPayReady=false,ticketReady=false,ticketCheckout=null,latestRental=null;
const server=createServer(async(req,res)=>{
 const u=new URL(req.url,'http://localhost'),p=u.pathname;
 const reply=(body,type='application/json',status=200)=>{res.writeHead(status,{'Content-Type':type});res.end(body)};
 const json=(x,s=200)=>reply(JSON.stringify(x),'application/json',s);
 if(p==='/'||p==='/app.js'||p==='/style.css')return reply(assets[p==='/'?'index.html':p.slice(1)],p==='/'?'text/html':p.endsWith('.js')?'application/javascript':'text/css');
 if(p==='/api/v1/hotels')return json([hotel]);
 if(p==='/api/v1/rooms')return json([room]);
 if(p==='/api/v1/interop/wisata/capabilities')return json({bookingAvailable:ticketReady,...(originMode?{originCheckout:true}:{})});
 if(p==='/api/v1/interop/origin/catalog-revisions')return json({enabled:originMode,revisions:{transport:0,wisata:catalogRevision}});
 if(p==='/api/v1/interop/origin/wisata-offer'){const date=u.searchParams.get('date'),qty=Number(u.searchParams.get('qty'));return json({offer:{provider:'wisata',offerId:'ticket-'+date,resourceId:'1',startDate:date,endDate:date,quantity:qty,expectedTotalPrice:40000}});}
 if(p==='/api/v1/hotel-bookings/HB-TEST/origin-checkout'&&req.method==='GET')return json(originResult||{status:'NONE',order:null,addons:[]});
 if(p==='/api/v1/interop/rental/capabilities')return json({enabled:true,bookingAvailable:ready,...(rentalPayReady?{paymentAvailable:true}:{})});
 if(p==='/api/v1/interop/rental/offers')return json({vehicles:[{id:'BRIO',offerId:'OFFER-TEST',name:'Honda Brio',type:'mobil',withDriver:false,startDate:d1,endDate:d2,totalPrice:750000}]});
 if(p==='/api/v1/hotels/H-TEST/recommendations')return json({destinations:[{wisataId:1,name:'Taman Sari (Istana Air)',city:'Yogyakarta'}]});
 if(p==='/api/v1/wisata/destinations/1/availability')return json({available:true,total:40000});
 if(p==='/api/v1/hotel-bookings/HB-TEST/interests')return json({vehicle:null,wisata:[]});
 if(p==='/api/v1/hotel-bookings/HB-TEST/wisata-checkout'&&req.method==='GET')return json({bookingAvailable:ticketReady,checkout:ticketCheckout});
 if(p==='/api/v1/hotel-bookings/HB-TEST'&&req.method==='GET')return json({bookingId:'HB-TEST',status:'confirmed',totalPrice:550000,rentalInterop:latestRental,payment:{status:roomPaid?'paid':'unpaid',method:'transfer',paidAmount:roomPaid?550000:0}});
 if(req.method==='POST'){
  let raw='';for await(const chunk of req)raw+=chunk;
  writes.push({p,body:JSON.parse(raw),key:req.headers['idempotency-key']});
  if(p==='/api/v1/hotel-bookings/HB-TEST/origin-checkout'){
   const x=JSON.parse(raw);assert.equal(x.consent,true);assert.equal(x.method,'transfer');assert.equal(x.addons.length,3);assert.equal(x.addons.filter(i=>i.provider==='wisata').length,2);assert.equal(x.addons.filter(i=>i.provider==='transport').length,1);
   const total=550000+x.addons.reduce((n,i)=>n+i.expectedTotalPrice,0);
   originResult={status:'CONFIRMED',order:{paymentState:'paid',paymentReference:'PAY-ORIGIN-QA',roomTotal:550000,totalPrice:total,allocatedTotal:total,pendingAllocation:0},addons:x.addons.map((i,k)=>({provider:i.provider,state:'CONFIRMED',paymentState:'paid',totalPrice:i.expectedTotalPrice,voucher:{code:'V-QA-'+k}}))};return json(originResult);
  }
  if(p==='/api/v1/hotel-bookings/HB-TEST/pay'){
   assert.equal(decodeURIComponent(req.headers['x-booking-email']),'guest@example.test');
   assert.equal(JSON.parse(raw).method,'transfer');
   if(roomPaid)return json({code:'ALREADY_PAID',message:'Sudah dibayar'},409);
   roomPaid=true;
   if(losePay){losePay=false;return json({code:'UNKNOWN',message:'Respons hilang'},503);}
   return json({bookingId:'HB-TEST',payment:{status:'paid',method:'transfer',paidAmount:550000}});
  }
  if(p==='/api/v1/hotel-bookings/HB-TEST/rental-pay'){
   const input=JSON.parse(raw);assert.deepEqual(input,{method:'simulated',consent:true,expectedTotalPrice:750000});
   latestRental={state:'RESERVED',voucher:{bookingId:'RT-TEST',vehicleId:'BRIO',totalPrice:750000,paymentState:'paid',paymentChannel:'partner_simulated'}};
   return json(latestRental);
  }
  if(p==='/api/v1/hotel-bookings/HB-TEST/wisata-checkout'){
   const input=JSON.parse(raw);assert.equal(input.consent,true);assert.equal(input.destinationId,'1');assert.equal(input.expectedTotalPrice,40000);
   ticketCheckout={state:'PAID',selection:input,voucher:{code:'WT-TEST',destinationName:'Taman Sari',visitDate:input.visitDate,quantity:input.qty,totalPrice:40000,paymentState:'paid'}};
   return json(ticketCheckout);
  }
  if(p==='/api/v1/interop/rental/checkout'){
   if(lose){lose=false;return json({code:'HOLD_PENDING',message:'Status belum pasti'},503);}
   latestRental={provider:'transport',state:'RESERVED',voucher:{bookingId:'RT-TEST',vehicleId:'BRIO',totalPrice:750000,paymentState:'unpaid'}};
   return json({bookingId:'HB-TEST',status:'confirmed',paymentMethod:'transfer',totalPrice:550000,rentalInterop:latestRental},201);
  }
  if(p==='/api/v1/hotel-bookings')return json({bookingId:'HB-TEST',status:'confirmed',totalPrice:550000,paymentMethod:'transfer'},201);
 }
 return reply('','text/plain',404);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
async function open(){
 const page=await browser.newPage({locale:'id-ID',timezoneId:'Asia/Jakarta'});
 await page.route('**/*',r=>r.request().url().startsWith(base)?r.continue():r.abort());
 await page.goto(base+'/?hotelId=H-TEST&checkIn='+d1+'&checkOut='+d2);
 await page.locator('[data-book="R-TEST"]').click();
 await page.fill('#bookForm [name=guestName]','Dummy QA');
 await page.fill('#bookForm [name=guestEmail]','guest@example.test');
 await page.fill('#bookForm [name=guestPhone]','0000000000');
 await page.selectOption('#bookForm [name=paymentMethod]','transfer');
 return page;
}
try{
 let p=await open();
 await p.getByText('Lengkapi perjalananmu',{exact:false}).first().waitFor();
 await p.getByText('Mau sekalian sewa kendaraan?',{exact:true}).waitFor();
 await p.getByRole('heading',{name:'Mau tambah wisata?',exact:true}).waitFor();
 await p.getByText('Kamu tetap bisa menambahkan rencana wisata. Untuk saat ini, tiket belum bisa dibayar di JogjaStay.',{exact:true}).waitFor();
 assert.equal(await p.locator('#bookForm .checkout-optional').count(),0);
 await p.locator('#preBookingRental summary').click();
 await p.selectOption('#preBookingRental [data-rental-kind]','mobil');
 await p.selectOption('#preBookingRental [data-rental-model]','BRIO');
 assert.equal(await p.locator('[name=rentalConsent]').isChecked(),false);
 await p.click('#bookBtn');
 await p.getByText('Setujui pengiriman kontak',{exact:false}).waitFor();
 assert.equal(writes.length,0);
 await p.locator('[name=rentalConsent]').check();
 await p.click('#bookBtn');await p.getByText('Gunakan Coba lagi',{exact:false}).waitFor();
 assert.equal(await p.locator('[name=guestName]').isDisabled(),true);
 await p.click('#bookBtn');await p.getByText('Reservasi kendaraan tercatat',{exact:true}).waitFor();
 assert.equal(writes.length,2);
 assert.equal(writes[0].p,'/api/v1/interop/rental/checkout');assert.deepEqual(writes[0],writes[1]);
 assert.equal(writes[0].body.rental.consent,true);
 assert.equal(await p.locator('[data-trans-open]').count(),0);
 assert.match(await p.locator('.booking-added-plan').innerText(),/RT-TEST/);
 assert.equal(await p.locator('#payRoomNow').isVisible(),true);
 assert.equal(await p.locator('.checkout-progress [aria-current=step]').innerText(),'2. Pembayaran');
 assert.equal(await p.locator('#payRoomNow').evaluate(el=>!!(el.compareDocumentPosition(document.querySelector('.partner-interests'))&Node.DOCUMENT_POSITION_FOLLOWING)),true);
 await p.close();
 // Reported regression: wisata added, rental selected but collapsed, no consent/phone.
 p=await open();
 await p.locator('#preBookingRental summary').click();
 await p.selectOption('#preBookingRental [data-rental-kind]','mobil');
 await p.selectOption('#preBookingRental [data-rental-model]','BRIO');
 await p.locator('#preBookingRental summary').click();
 await p.fill('#bookForm [name=guestPhone]','');
 await p.selectOption('#addonDestination','1');
 await p.click('#addonCheck');await p.click('#addonApply');
 assert.equal(await p.locator('#rentalCheckoutSummary').isVisible(),true);
 assert.match(await p.locator('#checkoutCost').innerText(),/Rp1[.]340[.]000/);
 assert.match(await p.locator('.checkout-cost-due').innerText(),/Rp550[.]000/);
 const before=writes.length;
 await p.click('#bookBtn');
 await p.getByText('Setujui pengiriman kontak',{exact:false}).waitFor();
 assert.equal(await p.locator('#preBookingRental').evaluate(x=>x.open),true);
 assert.equal(writes.length,before);
 await p.click('#removeCheckoutRental');
 assert.equal(await p.locator('#rentalCheckoutSummary').isHidden(),true);
 assert.match(await p.locator('#checkoutCost').innerText(),/Rp590[.]000/);
 assert.equal(await p.locator('#bookErr').innerText(),'');
 await p.click('#bookBtn');
 await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 assert.equal(writes.length,before+1);
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings');
 assert.equal(Object.hasOwn(writes.at(-1).body,'rental'),false);
 await p.getByText('Rencana wisata (belum dipesan)',{exact:true}).waitFor();
 await p.close();
 // Wisata-only checkout never requires rental consent or phone.
 p=await open();
 await p.fill('#bookForm [name=guestPhone]','');
 await p.selectOption('#addonDestination','1');
 await p.click('#addonCheck');await p.click('#addonApply');
 assert.equal(await p.locator('#addonApply').isHidden(),true);
 assert.equal(await p.locator('#rentalCheckoutSummary').isHidden(),true);
 const beforeWisata=writes.length;
 await p.click('#bookBtn');await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 assert.equal(writes.length,beforeWisata+1);assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings');
 await p.getByText('Rencana wisata (belum dipesan)',{exact:true}).waitFor();
 await p.close();
 // An unfinished optional wisata input must not prevent a room-only booking.
 p=await open();
 await p.fill('#bookForm [name=guestPhone]','');
 await p.fill('#addonQty','99');
 const beforeInvalidAddon=writes.length;
 await p.click('#bookBtn');await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 assert.equal(writes.length,beforeInvalidAddon+1);
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings');
 await p.close();
 // Pay an already reserved unpaid vehicle without creating another reservation.
 p=await open();
 await p.locator('#preBookingRental summary').click();
 await p.selectOption('#preBookingRental [data-rental-kind]','mobil');
 await p.selectOption('#preBookingRental [data-rental-model]','BRIO');
 await p.locator('[name=rentalConsent]').check();
 await p.click('#bookBtn');
 await p.locator('[data-pay-existing-rental]').click();
 await p.locator('#rentalPaymentForm [name=consent]').check();
 await p.click('#rentalPaymentSubmit');
 await p.getByRole('heading',{name:'Pembayaran rental tercatat'}).waitFor();
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings/HB-TEST/rental-pay');
 assert.equal(new URL(p.url()).origin,base);await p.close();
 // One total and confirmation for all payable services.
 rentalPayReady=true;ticketReady=true;p=await open();
 await p.locator('#preBookingRental summary').click();
 await p.selectOption('#preBookingRental [data-rental-kind]','mobil');
 await p.selectOption('#preBookingRental [data-rental-model]','BRIO');
 await p.locator('[name=rentalConsent]').check();
 await p.selectOption('#addonDestination','1');await p.click('#addonCheck');await p.click('#addonApply');
 assert.match(await p.locator('.checkout-cost-due').innerText(),/Rp1[.]340[.]000/);
 await p.click('#bookBtn');await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 assert.match(await p.locator('#payRoomNow').innerText(),/Rp1[.]340[.]000/);
 assert.equal(writes.at(-1).body.rental.payNow,undefined);
 await p.click('#payRoomNow');await p.getByRole('heading',{name:'Bayar pesanan',exact:true}).waitFor();
 assert.match(await p.locator('#combinedCost').innerText(),/Rp1[.]340[.]000/);
 await p.locator('#combinedPaymentForm [name=consent]').check();
 await p.click('#combinedPaymentSubmit');
 await p.getByRole('heading',{name:'Pembayaran pesanan tercatat'}).waitFor();
 assert.equal(roomPaid,true);assert.equal(latestRental.voucher.paymentState,'paid');assert.equal(ticketCheckout.state,'PAID');
 assert.match(await p.locator('.checkout-cost-due').innerText(),/Rp1[.]340[.]000/);
 assert.equal(new URL(p.url()).origin,base);await p.close();
 console.log('PASS one checkout total includes room, rental and ticket with independent provider receipts.');
 roomPaid=false;losePay=true;ticketCheckout=null;
 rentalPayReady=false;ticketReady=true;p=await open();
 await p.selectOption('#addonDestination','1');
 await p.click('#addonCheck');await p.click('#addonApply');
 await p.click('#bookBtn');await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 await p.click('#paySelectedWisata');
 await p.locator('#ticketDirectQuote').click();
 await p.getByText('Total tiket:',{exact:false}).waitFor();
 await p.locator('#ticketDirectForm [name=consent]').check();
 await p.click('#ticketDirectSubmit');
 await p.getByText('Pembayaran simulasi tiket tercatat pada Wisata Jogja.',{exact:true}).waitFor();
 await p.getByText('Kode tiket: WT-TEST',{exact:true}).waitFor();
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings/HB-TEST/wisata-checkout');
 assert.equal(new URL(p.url()).origin,base);await p.close();
 console.log('PASS in-app partner payments with explicit consent and provider-confirmed voucher (mock providers).');
 p=await open();await p.setViewportSize({width:375,height:812});
 assert.equal(await p.locator('#modalPanel').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 assert.equal(await p.locator('#checkoutCost').evaluate(el=>el.scrollWidth<=el.clientWidth+1),true);
 await p.close();
 ready=false;p=await open();await p.getByText('Reservasi rental langsung belum tersedia.',{exact:false}).waitFor();
 assert.equal(await p.locator('#preBookingRental').isHidden(),true);
 await p.click('#bookBtn');await p.getByText('Reservasi kamar tercatat',{exact:true}).waitFor();
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings');
 await p.click('#payRoomNow');
 await p.getByRole('heading',{name:'Bayar kamar',exact:true}).waitFor();
 const beforePay=writes.length;
 await p.click('#roomPaymentSubmit');
 await p.getByRole('heading',{name:'Pembayaran kamar tercatat'}).waitFor();
 assert.equal(writes.length,beforePay+1);
 assert.equal(writes.at(-1).p,'/api/v1/hotel-bookings/HB-TEST/pay');
 assert.equal(roomPaid,true);
 assert.equal(new URL(p.url()).origin,base);
 await p.close();
 console.log('PASS in-app room payment including lost-response reconciliation; no external navigation.');
 console.log('PASS consent, provider-offer checkout, same-key UI retry, no duplicate deep link, capability unavailable room-only fallback.');
 originMode=true;ready=true;rentalPayReady=true;ticketReady=true;writes=[];p=await open();
 await p.locator('#originSelection').waitFor({state:'visible'});
 await p.locator('#preBookingRental summary').click();await p.selectOption('#preBookingRental [data-rental-kind]','mobil');await p.selectOption('#preBookingRental [data-rental-model]','BRIO');await p.click('#originAddRental');
 await p.selectOption('#addonDestination','1');await p.fill('#addonVisitDate',d1);await p.click('#addonCheck');await p.click('#addonApply');
 await p.fill('#addonVisitDate',day(11));await p.click('#addonCheck');await p.click('#addonApply');
 assert.equal(await p.locator('#originSelected [data-origin-remove]').count(),3);
 await p.screenshot({path:'hotel-origin-selection.png',fullPage:true});
 await p.click('#bookBtn');assert.equal(writes.length,0);
 await p.check('#originConsent');await p.click('#bookBtn');await p.locator('#originPayForm').waitFor();assert.equal(writes.length,1);assert.equal(writes[0].p,'/api/v1/hotel-bookings');
 await p.check('#originPayForm [name=consent]');await p.click('#originPayBtn');await p.getByRole('heading',{name:'Seluruh layanan terkonfirmasi'}).waitFor();
 assert.equal(writes.length,2);assert.equal(writes[1].p,'/api/v1/hotel-bookings/HB-TEST/origin-checkout');
 assert.match(await p.locator('#modalPanel').innerText(),/PAY-ORIGIN-QA/);assert.match(await p.locator('#modalPanel').innerText(),/V-QA-2/);await p.screenshot({path:'hotel-origin-receipt.png',fullPage:true});await p.close();
 console.log('PASS Hotel origin multi-add-on UI uses one origin payment mutation and displays verified vouchers (mock responses).');
 originResult=null;writes=[];catalogRevision=0;p=await open();
 await p.locator('#originSelection').waitFor({state:'visible'});
 await p.selectOption('#addonDestination','1');await p.fill('#addonVisitDate',d1);await p.click('#addonCheck');await p.click('#addonApply');
 await p.check('#originConsent');await p.click('#bookBtn');await p.locator('#originPayForm').waitFor();
 assert.equal(writes.length,1);catalogRevision=1;
 await p.check('#originPayForm [name=consent]');await p.click('#originPayBtn');
 await p.getByText('Katalog layanan berubah. Pembayaran belum dilakukan. Kelola reservasi untuk meninjau ulang pilihan.',{exact:true}).waitFor();
 assert.equal(await p.locator('#originPayBtn').isDisabled(),true);assert.equal(writes.length,1);await p.screenshot({path:'hotel-origin-review.png',fullPage:true});await p.close();
 console.log('PASS Hotel payment review invalidates stale catalogue before the first payment mutation.');
}finally{await browser.close();await new Promise(r=>server.close(r));}
