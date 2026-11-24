// Production receiver test, real HTML/JS and GETs only. Never submit a booking.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const base=(process.env.BASE_URL||'https://jogjastay-hotel-service.jogjawisata.workers.dev').replace(/\/$/,'');
const get=async(path)=>{const res=await fetch(base+path,{headers:{'Cache-Control':'no-cache'}});assert.ok(res.ok,path+' '+res.status);return res.json()};
const d1=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
const d2=new Date(Date.now()+12*86400000).toISOString().slice(0,10);
const [hotels,rooms]=await Promise.all([get('/api/v1/hotels'),get('/api/v1/rooms?checkIn='+d1+'&checkOut='+d2)]);
const hotel=hotels.find(h=>h.name==='Prambanan Heritage Resort'&&rooms.some(r=>r.hotelId===h.hotelId))||hotels.find(h=>rooms.some(r=>r.hotelId===h.hotelId));
assert.ok(hotel,'Catalog must contain a hotel with rooms');
const u=new URL(base+'/');u.searchParams.set('hotelId',hotel.hotelId);u.searchParams.set('checkIn',d1);u.searchParams.set('checkOut',d2);u.searchParams.set('region',hotel.city);
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({timezoneId:'Asia/Jakarta',viewport:{width:1280,height:800}});
 let writes=0;
 await page.route('**/api/**',r=>{if(r.request().method()!=='GET'){writes++;return r.abort()}return r.continue()});
 await page.goto(u.href,{waitUntil:'domcontentloaded',timeout:45000});
 await page.waitForFunction(id=>document.querySelector('#hotelFilter')?.value===id,String(hotel.hotelId),{timeout:20000});
 assert.equal(await page.locator('#checkIn').inputValue(),d1);
 assert.equal(await page.locator('#checkOut').inputValue(),d2);
 await page.locator('#roomGrid .room-card').first().waitFor({timeout:20000});
 const ids=await page.locator('#roomGrid [data-book]').evaluateAll(xs=>xs.map(x=>x.dataset.book));
 const expected=new Set(rooms.filter(r=>r.hotelId===hotel.hotelId).map(r=>String(r.roomId)));
 assert.ok(ids.length&&ids.every(id=>expected.has(id)),'Displayed rooms must belong to selected hotel');
 assert.equal(writes,0);
 console.log('PASS live selected hotel, dates and matching room inventory; no writes');
}finally{await browser.close()}
