// Transactional confirmation, invoked only after a new website reservation is committed.
// No provider credentials or private booking tokens are exposed to the browser or email.
const EMAIL_PATTERN=/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const METHOD={tunai:'Tunai',transfer:'Transfer bank',qris:'QRIS',kartu:'Kartu','e-wallet':'Dompet digital'};
const money=n=>'Rp'+Number(n).toLocaleString('id-ID');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function message(b) {
  const rows=[
    ['Kode booking',b.bookingId],['Hotel',b.hotelName],['Kamar',b.roomType],
    ['Check-in',b.checkIn],['Check-out',b.checkOut],['Jumlah tamu',b.guests],
    ['Perkiraan biaya',money(b.totalPrice)],['Metode pembayaran',METHOD[b.paymentMethod]||'Belum dipilih'],
    ['Status pembayaran','Belum dibayar']
  ];
  const subject='Konfirmasi reservasi JogjaStay — '+b.bookingId;
  const textContent=['Halo '+(b.guestName||'Tamu')+',','','Terima kasih telah melakukan reservasi melalui JogjaStay. Reservasi kamar Anda berhasil tercatat. Berikut detail pemesanan Anda.','',...rows.map(([k,v])=>k+': '+v),'','Gunakan kode booking dan email pemesanan untuk membuka reservasi. Jaga kerahasiaan kode booking Anda.','Catatan: reservasi akademik; tidak ada tagihan atau pemesanan resmi ke hotel.','Cek reservasi: https://jogjastay-hotel-service.jogjawisata.workers.dev/#manage','', 'JogjaStay'].join('\n');
  const htmlContent='<div style="font-family:Arial,sans-serif;color:#13231f;max-width:580px;margin:auto"><div style="background:#0f4c43;color:white;padding:20px 24px;font-size:22px;font-weight:bold">JogjaStay</div><div style="padding:24px;border:1px solid #e3e3dc"><h1 style="font-size:24px;margin:0 0 12px">Terima kasih atas reservasi Anda</h1><p>Halo '+esc(b.guestName||'Tamu')+',</p><p>Reservasi kamar Anda berhasil tercatat di JogjaStay. Berikut detail pemesanan Anda.</p><table style="width:100%;border-collapse:collapse;font-size:14px">'+rows.map(([k,v])=>'<tr><td style="padding:10px 8px;border-bottom:1px solid #e3e3dc;color:#495b54">'+esc(k)+'</td><td style="padding:10px 8px;border-bottom:1px solid #e3e3dc;font-weight:bold">'+esc(v)+'</td></tr>').join('')+'</table><p>Gunakan kode booking dan email pemesanan untuk membuka reservasi. Jaga kerahasiaan kode booking Anda.</p><p><a style="color:#0f4c43;font-weight:bold" href="https://jogjastay-hotel-service.jogjawisata.workers.dev/#manage">Cek reservasi di JogjaStay</a></p><p style="font-size:12px;color:#53635e">Catatan: reservasi akademik; tidak ada tagihan atau pemesanan resmi ke hotel.</p></div></div>';
  return {subject,textContent,htmlContent};
}
export async function sendBookingConfirmation(env,b,send=fetch){
  const key=String(env.BREVO_API_KEY||'').trim();
  const from=String(env.BOOKING_EMAIL_FROM||'').trim();
  const to=String(b.guestEmail||'').trim();
  if(!to)return 'no_recipient';
  if(!key||!EMAIL_PATTERN.test(from))return 'not_configured';
  if(!EMAIL_PATTERN.test(to))return 'failed';
  try{
    const response=await send('https://api.brevo.com/v3/smtp/email',{
      method:'POST',
      headers:{'api-key':key,'Content-Type':'application/json','Accept':'application/json'},
      body:JSON.stringify({sender:{name:'JogjaStay',email:from},to:[{email:to}],...message(b)}),
      signal:AbortSignal.timeout(6000)
    });
    // An accepted API response is not a guarantee of inbox delivery.
    if(!response.ok)return 'failed';
    const data=await response.json();
    return typeof data.messageId==='string'&&data.messageId?'accepted':'failed';
  }catch{return 'failed';}
}
