// Local browser contract for inbound JogjaTrans hotel links. No production API or booking writes.
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const html=readFileSync('public/index.html');
const js=readFileSync('public/app.js');
const css=readFileSync('public/style.css');
const hotel={hotelId:'H-TEST',name:'Jogja Test Hotel',city:'Sleman',area:'Seturan',
  rating:4,imageUrl:'',description:'Hotel kontrol untuk pengujian'};
const room={roomId:'R-TEST',hotelId:'H-TEST',hotelName:'Jogja Test Hotel',
  hotelArea:'Seturan',roomType:'Standard',pricePerNight:275000,nights:2,
  totalPrice:550000,capacity:2,unitsAvailable:3,sizeM2:20,bedType:'Queen',
  description:'Ruang kontrol',facilities:['Wi-Fi'],imageUrl:''};
let writes=0;
const server=createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');
  const reply=(body,type='application/json',status=200)=>{res.writeHead(status,{'Content-Type':type});res.end(body)};
  if(req.method!=='GET'){writes++;return reply(JSON.stringify({error:'unexpected write'}),'application/json',500);}
  if(u.pathname==='/')return reply(html,'text/html; charset=utf-8');
  if(u.pathname==='/app.js')return reply(js,'application/javascript; charset=utf-8');
  if(u.pathname==='/style.css')return reply(css,'text/css; charset=utf-8');
  if(u.pathname==='/api/v1/hotels')return reply(JSON.stringify([hotel]));
  if(u.pathname==='/api/v1/rooms')return reply(JSON.stringify([room]));
  if(u.pathname==='/api/v1/hotels/H-TEST/recommendations')return reply(JSON.stringify({destinations:[]}));
  return reply('', 'text/plain',404);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
const page=await browser.newPage({viewport:{width:1280,height:800},locale:'id-ID',timezoneId:'Asia/Jakarta'});
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
const d1=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const d2=new Date(Date.now()+12*86400000).toISOString().slice(0,10);
try{
  await page.goto(base+'/?hotelId=H-TEST&checkIn='+d1+'&checkOut='+d2+'&region=Sleman',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.querySelector('#hotelFilter')?.value==='H-TEST',{timeout:12000});
  assert.equal(await page.locator('#checkIn').inputValue(),d1);
  assert.equal(await page.locator('#checkOut').inputValue(),d2);
  assert.equal(await page.locator('#hotelFilter').inputValue(),'H-TEST');
  assert.equal(await page.locator('#hotelGrid [data-hotel="H-TEST"]').getAttribute('aria-pressed'),'true');
  await page.getByText('Jogja Test Hotel').first().waitFor();
  await page.locator('#roomGrid [data-book="R-TEST"]').waitFor();
  assert.equal(await page.locator('#roomGrid [data-book="R-TEST"]').count(),1);
  await page.screenshot({path:'hotel-inbound-valid.png'});
  const badDates=[
    ['2026-02-30',d2],
    ['2020-01-01','2020-01-03'],
    [d2,d1],
    [d1,new Date(Date.now()+45*86400000).toISOString().slice(0,10)]
  ];
  for(const [from,to] of badDates){
    await page.goto(base+'/?hotelId=H-TEST&checkIn='+from+'&checkOut='+to,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.querySelector('#hotelFilter')?.value==='H-TEST');
    assert.match(await page.locator('#toast').textContent(),/Tanggal dari aplikasi mitra tidak berlaku/);
    const actualIn=await page.locator('#checkIn').inputValue(),actualOut=await page.locator('#checkOut').inputValue();
    assert.equal((Date.parse(actualOut)-Date.parse(actualIn))/86400000,2);
  }
  await page.goto(base+'/?hotelId=XXX&checkIn='+d1+'&checkOut='+d2,{waitUntil:'domcontentloaded'});
  await page.locator('#hotelGrid [data-hotel="H-TEST"]').waitFor();
  assert.equal(await page.locator('#hotelFilter').inputValue(),'');
  assert.match(await page.locator('#toast').textContent(),/Hotel pilihan mitra tidak tersedia/);
  assert.equal(writes,0,'Must never create bookings on link arrival');
  assert.deepEqual(errors,[],'Must not throw JS errors');
  console.log('LULUS: inbound hotelId and date range preselect hotel, show correct room, no booking writes.');
}catch(error){
  console.error('GAGAL Hotel deep link:',error.stack||error.message,'runtime errors:',errors);
  await page.screenshot({path:'hotel-deep-link-failure.png',fullPage:true}).catch(()=>{});
  process.exitCode=1;
}finally{await browser.close();await new Promise(resolve=>server.close(resolve))}
