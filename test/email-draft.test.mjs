import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const js=readFileSync('public/staff/dashboard.js','utf8');
const start=js.indexOf('function guestEmailDraft(b)');
const end=js.indexOf('\nasync function openBooking(id)',start);
assert.ok(start>=0&&end>start);
const draft=runInNewContext(js.slice(start,end)+'\nguestEmailDraft',{
  rupiah:n=>'Rp'+n,STATUS:{confirmed:'Tercatat'},PAY:{unpaid:'Belum bayar',paid:'Lunas'}
});
const b={bookingId:'HB-TEST',guestName:'Tamu Uji',guestEmail:'uji+hotel@example.com',hotelName:'Hotel Uji',roomType:'Standard',checkIn:'2026-12-10',checkOut:'2026-12-12',totalPrice:500000,status:'confirmed',payment:{status:'unpaid'},accessToken:'SECRET-DO-NOT-INCLUDE',guestPhone:'081234567890'};
test('staff email creates an encoded draft without private credentials or payment instructions',()=>{
  const url=draft(b);
  assert.match(url,/^mailto:uji%2Bhotel@example\.com\?/);
  const query=new URLSearchParams(url.split('?')[1]);
  assert.deepEqual([...query.keys()],['subject','body']);
  assert.match(query.get('subject'),/HB-TEST/);
  assert.match(query.get('body'),/Belum bayar/);
  assert.match(query.get('body'),/Hotel Uji/);
  assert.doesNotMatch(url,/SECRET-DO-NOT-INCLUDE|081234567890/);
  assert.equal(draft({...b,guestEmail:'bad@example.com?bcc=other@example.com'}),'');
  assert.equal(draft({...b,guestEmail:'bad@example.com\r\nbcc:other@example.com'}),'');
  assert.equal(draft({...b,guestEmail:''}),'');
  assert.match(js,/data-email-guest href="\$\{esc\(mail\)\}"/);
});
