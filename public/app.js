// JogjaStay — frontend tamu langsung.
// Semua data diambil dari REST API yang sama dengan yang dipakai sistem luar (Itinerary, Postman, curl).
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const rupiah = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PLACEHOLDER = 'img/room-placeholder.svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const fmtDate = (iso) => { const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS[+m - 1]} ${y}`; };
const isoOffset = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toLocaleDateString('en-CA'); };
// Public context only; never forward guest data or booking credentials.
const PARTNER_APPS = {
  wisata: 'https://jogjawisata-service.vercel.app',
  trans: location.hostname === 'jogjastay-interop-02.jogjawisata.workers.dev'
    ? 'https://jogjatrans-interop-02.jogjawisata.workers.dev'
    : 'https://jogjatrans-service.jogjawisata.workers.dev',
  itinerary: 'https://jogjatrip-itinerary.azzahraghania110.workers.dev/'
};
const REGION_LABELS = ['Kota Yogyakarta', 'Sleman', 'Bantul', 'Gunungkidul', 'Kulon Progo'];
const isRealDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v+'T00:00:00Z')) && new Date(v+'T00:00:00Z').toISOString().slice(0,10) === v;
function wisataHandoffUrl(destination, visitDate) {
  const id = String(destination?.wisataId ?? '');
  if (!/^[1-9]\d{0,14}$/.test(id)) return '';
  const q = new URLSearchParams({destinationId:id});
  if (isRealDay(visitDate) && visitDate >= isoOffset(0)) q.set('visitDate',visitDate);
  if (REGION_LABELS.includes(destination.city)) q.set('region',destination.city);
  return PARTNER_APPS.wisata+'/?'+q+'#/wisata/'+id;
}
function transHandoffUrl(checkIn,checkOut,vehicle=null) {
  if (!isRealDay(checkIn) || !isRealDay(checkOut) || checkIn < isoOffset(0)) return '';
  const nights=(Date.parse(checkOut+'T00:00:00Z')-Date.parse(checkIn+'T00:00:00Z'))/86400000;
  if (nights < 1 || nights > 30) return '';
  // Rental end date is inclusive; checkout day is included as a suggested return day.
  const endDate=nights===30?addDays(checkOut,-1):checkOut;
  const q=new URLSearchParams({startDate:checkIn,endDate});
  if(vehicle&&/^[A-Za-z0-9_-]{1,60}$/.test(vehicle.id)){
    q.set('vehicle',vehicle.id);q.set('withDriver',String(vehicle.withDriver===true&&vehicle.type==='mobil'));
    return PARTNER_APPS.trans+'/reservasi?'+q;
  }
  return PARTNER_APPS.trans+'/mobil?'+q;
}
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };

const ICON = {
  pin: '<svg viewBox="0 0 24 24"><path d="M12 21s-7-6.3-7-11.5A7 7 0 0 1 19 9.5C19 14.7 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  size: '<svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 15v5h-5M4 4l6 6M20 20l-6-6"/></svg>',
  bed: '<svg viewBox="0 0 24 24"><path d="M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7M3 15h18M7 9V6h10v3"/></svg>',
  user: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};
const PAY_LABEL = { unpaid: 'Belum dibayar', paid: 'Pembayaran tercatat', refunded: 'Pengembalian tercatat', partially_refunded: 'Pengembalian sebagian tercatat' };
const PAYMENT_METHOD_LABEL={tunai:'Tunai',transfer:'Transfer bank',qris:'QRIS',kartu:'Kartu', 'e-wallet':'Dompet digital'};

const state = { rooms: [], hotels: [], type: '', hotel: '', area: '', priceMin: 0, priceMax: 0, checkIn: '', checkOut: '', guests: 2 };

// ---------- Utilities ----------
async function api(path, opts = {}) {
  const res = await fetch('/api/v1' + path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  let data = null;
  try { data = await res.json(); } catch { /* respons kosong */ }
  if (!res.ok) { const e = new Error((data && data.message) || 'Terjadi kesalahan'); e.code = data && data.code; throw e; }
  return data;
}

function toast(msg, ok = true) {
  const t = $('#toast');
  t.textContent = msg; t.className = 'toast' + (ok ? '' : ' err'); t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 4200);
}

// Gambar gagal dimuat (mis. offline) → pakai ilustrasi lokal
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && !img.src.endsWith(PLACEHOLDER)) img.src = PLACEHOLDER;
}, true);

const store = {
  get() {
    try {
      const raw=JSON.parse(localStorage.getItem('jogjastay.bookings')||'[]');
      const list=(Array.isArray(raw)?raw:[]).filter(b=>typeof b?.id==='string').map(b=>({id:b.id}));
      // Remove old private tokens and guest names from recent-booking storage.
      localStorage.setItem('jogjastay.bookings',JSON.stringify(list));
      return list;
    } catch { return []; }
  },
  add(id) {
    try {
      const list=this.get().filter(b=>b.id!==id);list.unshift({id});
      localStorage.setItem('jogjastay.bookings',JSON.stringify(list.slice(0,5)));
    } catch {}
  },
};
const bookingHeaders = email => ({'X-Booking-Email':encodeURIComponent(email.trim())});

// ---------- Modal ----------
const modal = $('#modal'), panel = $('#modalPanel');
let modalReturnFocus=null;
function openModal(html, narrow = false) {
  if(modal.hidden)modalReturnFocus=document.activeElement;
  panel.className = 'modal-panel' + (narrow ? ' narrow' : '');
  panel.innerHTML = `<button class="modal-close" data-close aria-label="Tutup">${ICON.close}</button>` + html;
  modal.hidden = false; document.body.style.overflow = 'hidden';
  panel.scrollTop=0;
  const heading=panel.querySelector('h2')||panel.querySelector('h3');
  if(heading){heading.id=heading.id||'modalTitle';panel.setAttribute('aria-labelledby',heading.id);heading.tabIndex=-1;heading.focus({preventScroll:true});}
  else{panel.removeAttribute('aria-labelledby');panel.querySelector('.modal-close').focus({preventScroll:true});}
}
function closeModal() { modal.hidden = true; document.body.style.overflow = ''; panel.innerHTML = ''; if(modalReturnFocus?.isConnected)modalReturnFocus.focus({preventScroll:true});modalReturnFocus=null; }
modal.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', e=>{
  if(modal.hidden)return;
  if(e.key==='Escape'){closeModal();return;}
  if(e.key!=='Tab')return;
  const items=[...panel.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex="0"]')].filter(el=>!el.disabled&&el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden');
  if(!items.length)return;
  const first=items[0],last=items.at(-1),active=document.activeElement;
  if(e.shiftKey&&(active===first||!items.includes(active))){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&(active===last||!items.includes(active))){e.preventDefault();first.focus();}
});

// ---------- Nav ----------
window.addEventListener('scroll', () => $('#nav').classList.toggle('scrolled', scrollY > 10), { passive: true });
$('#navToggle').addEventListener('click', () => {
  const open=$('#navLinks').classList.toggle('open');
  $('#navToggle').setAttribute('aria-expanded',String(open));
});
$$('#navLinks a').forEach(a=>a.addEventListener('click',()=>{
  $('#navLinks').classList.remove('open');
  $('#navToggle').setAttribute('aria-expanded','false');
}));

// ---------- Hotels ----------
async function loadHotels() {
  state.hotels = await api('/hotels');
  buildAreaMap();
  renderHotels();
}

function renderHotels() {
  const hotels = state.hotels.filter((h) => !state.area || h.city === state.area);
  $('#hotelAreaCount').textContent = `${hotels.length} penginapan ditemukan`;
  $('#hotelGrid').innerHTML = hotels.map((h) => `
    <button class="hotel-card${h.hotelId === state.hotel ? ' active' : ''}" data-hotel="${esc(h.hotelId)}" aria-pressed="${h.hotelId === state.hotel}">
      <img src="${esc(h.imageUrl || PLACEHOLDER)}" alt="${esc(h.name)}" loading="lazy">
      <div class="hc-body">
        <span class="hc-area">${esc(h.area)}</span>
        <h3>${esc(h.name)}</h3>
        <div class="stars">${'★'.repeat(h.rating)}<span style="opacity:.35">${'★'.repeat(5 - h.rating)}</span></div>
        <p>${esc(h.description)}</p>
      </div>
    </button>`).join('') || '<p>Belum ada penginapan di daerah ini.</p>';
  $('#hotelFilter').innerHTML = '<option value="">Semua hotel</option>' +
    hotels.map((h) => `<option value="${esc(h.hotelId)}">${esc(h.name)}</option>`).join('');
  $('#hotelFilter').value = state.hotel;
}

$('#hotelGrid').addEventListener('click', (e) => {
  const card = e.target.closest('.hotel-card'); if (!card) return;
  setHotel(state.hotel === card.dataset.hotel ? '' : card.dataset.hotel);
  $('#rooms').scrollIntoView({ behavior: 'smooth' });
});
$('#hotelFilter').addEventListener('change', (e) => setHotel(e.target.value));
$('#hotelAreaChips').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-area]');
  if (chip) setAreaFilter(chip.dataset.area);
});
$('#showWisataBtn').addEventListener('click', () => $('#wisataRecommendations').scrollIntoView({ behavior: 'smooth' }));
let wisataRequestId = 0;
let wisataDestinations = [];
let wisataSelected = null;
let wisataQuote = null;
let wisataTicketIdempotencyKey = '';

// Rekomendasi bersumber dari API Wisata, tanpa berpindah halaman.
$('#wisataRecommendationList').addEventListener('click', (e) => {
  const button = e.target.closest('[data-wisata-detail]');
  if (!button) return;
  const i = Number(button.dataset.wisataDetail);
  const d = wisataDestinations[i];
  if (!Number.isInteger(i) || !d) return;
  wisataSelected = d;
  wisataQuote = null;
  openModal(`
    <div class="wisata-detail">
      ${d.imageUrl ? `<img class="wisata-detail-image" src="${esc(d.imageUrl)}" alt="${esc(d.name)}">` : ''}
      <div class="wisata-detail-content">
        <span class="kicker">Jelajahi ${esc(d.city || 'Yogyakarta')}</span>
        <h2>${esc(d.name)}</h2>
        <p>${esc(d.description || 'Informasi destinasi belum tersedia.')}</p>
        <div class="wisata-detail-price"><span>Harga tiket mulai dari</span>
          <strong>${d.price == null ? 'Harga belum tersedia' : rupiah(d.price)}</strong></div>
        <p class="wisata-detail-source">Informasi destinasi disediakan oleh Wisata Jogja.</p>
        <div class="wisata-detail-actions">
          ${wisataHandoffUrl(d,state.checkIn) ? `<a class="btn btn-primary" data-wisata-open href="${esc(wisataHandoffUrl(d,state.checkIn))}" target="_blank" rel="noopener noreferrer">Buka di Wisata Jogja ↗</a>` : ''}
          <button class="btn btn-light" type="button" data-wisata-tickets>Cek harga dan kuota</button>
          <button class="btn btn-light" type="button" data-close>Kembali</button>
        </div>
      </div>
    </div>`);
});

// Kuota/harga ditanyakan kepada server Wisata melalui backend JogjaStay.
// Form kontak tidak ditampilkan sampai partner Wisata mendukung reservasi PENDING yang persisten.
modal.addEventListener('click', async (e) => {
  const start = e.target.closest('[data-wisata-tickets]');
  if (start && wisataSelected) {
    wisataQuote = null;
    const d = wisataSelected;
    openModal(`<div class="wisata-ticket-panel">
      <span class="kicker">Pilihan tambahan untuk perjalanan</span>
      <h2>Periksa tiket ${esc(d.name)}</h2>
      <p>Pilih tanggal dan jumlah tiket. Harga serta sisa kuota dihitung oleh layanan Wisata Jogja.</p>
      <form id="wisataAvailabilityForm" class="wisata-ticket-form">
        <label>Tanggal kunjungan<input name="visitDate" type="date" min="${isoOffset(1)}" required></label>
        <label>Jumlah tiket<input name="qty" type="number" min="1" max="20" value="1" required></label>
        <button type="submit" class="btn btn-primary">Cek harga & kuota</button>
      </form>
      <div id="wisataAvailabilityResult" class="wisata-ticket-result" aria-live="polite"></div>
      <div id="wisataTicketBookingSlot"></div>
    </div>`, true);
    return;
  }
});
modal.addEventListener('input', (e) => {
  if (e.target.closest('#wisataAvailabilityForm')) {
    wisataQuote = null;
    const result = $('#wisataAvailabilityResult');
    const booking = $('#wisataTicketBookingSlot');
    if (result) result.textContent = '';
    if (booking) booking.innerHTML = '';
  }
});
modal.addEventListener('submit', async (e) => {
  const check = e.target.closest('#wisataAvailabilityForm');
  if (check) {
    e.preventDefault();
    const d = wisataSelected;
    const result = $('#wisataAvailabilityResult');
    const slot = $('#wisataTicketBookingSlot');
    if (!d || !result || !slot) return;
    wisataQuote = null;
    slot.innerHTML = '';
    const form = new FormData(check);
    const visitDate = String(form.get('visitDate') || '');
    const qty = Number(form.get('qty'));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(visitDate) || !Number.isSafeInteger(qty) || qty < 1 || qty > 20) {
      result.textContent = 'Tanggal atau jumlah tiket tidak valid.';
      return;
    }
    result.textContent = 'Memeriksa ketersediaan…';
    try {
      const query = new URLSearchParams({ date: visitDate, qty: String(qty) });
      const quote = await api(`/wisata/destinations/${encodeURIComponent(d.wisataId)}/availability?${query}`);
      // Abaikan respons jika modal atau nilai form sudah berubah.
      if (!$('#wisataAvailabilityForm') || $('#wisataAvailabilityForm') !== check ||
          check.elements.visitDate.value !== visitDate || Number(check.elements.qty.value) !== qty) return;
      wisataQuote = quote.available ? quote : null;
      result.innerHTML = `<div class="wisata-quote">
        <b>${quote.available ? 'Tiket tersedia' : 'Kuota tidak mencukupi'}</b>
        <span>${esc(quote.date)} · ${qty} tiket · sisa kuota ${Number(quote.remaining)}</span>
        <strong>${rupiah(quote.total)} total</strong>
      </div>`;
      if (!quote.available) return;
      const capability = await api('/wisata/tickets/capability');
      if (!$('#wisataAvailabilityForm') || $('#wisataAvailabilityForm') !== check || wisataQuote !== quote) return;
      if (!capability.bookingAvailable) {
        slot.innerHTML = '<p class="wisata-ticket-note">Pemesanan tiket dari JogjaStay belum tersedia. Saat ini Anda dapat mengecek harga dan kuota langsung dari Wisata Jogja.</p>';
        return;
      }
      wisataTicketIdempotencyKey = crypto.randomUUID();
      slot.innerHTML = `<h3>Pesan tiket wisata</h3>
        <p>Permintaan diteruskan ke Wisata Jogja. Pesanan berstatus menunggu konfirmasi, bukan bukti pembayaran.</p>
        <form id="wisataTicketBookingForm" class="wisata-ticket-form">
          <label>Nama pemesan<input name="name" maxlength="120" required autocomplete="name"></label>
          <label>Email<input name="email" type="email" maxlength="200" required autocomplete="email"></label>
          <label>Telepon (opsional)<input name="phone" type="tel" maxlength="40" autocomplete="tel"></label>
          <button class="btn btn-primary" type="submit">Kirim pemesanan tiket</button>
        </form><div id="wisataBookResult" aria-live="polite"></div>`;
    } catch (err) {
      wisataQuote = null;
      result.textContent = 'Gagal memeriksa tiket: ' + err.message;
    }
    return;
  }
  const form = e.target.closest('#wisataTicketBookingForm');
  if (!form) return;
  e.preventDefault();
  if (!wisataQuote || !wisataSelected) return;
  const button = form.querySelector('button[type=submit]');
  const feedback = $('#wisataBookResult');
  button.disabled = true;
  feedback.textContent = 'Mengirim permintaan pemesanan…';
  const data = new FormData(form);
  try {
    const booked = await api('/wisata/tickets/book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': wisataTicketIdempotencyKey },
      body: JSON.stringify({ destinationId: wisataSelected.wisataId, visitDate: wisataQuote.date,
        qty: wisataQuote.qty, name: String(data.get('name') || ''),
        email: String(data.get('email') || ''), phone: String(data.get('phone') || '') })
    });
    openModal(`<div class="wisata-ticket-panel"><span class="kicker">Permintaan tiket terkirim</span>
      <h2>Kode pemesanan: ${esc(booked.code)}</h2>
      <p>Status: menunggu proses selanjutnya di Wisata Jogja. Tiket belum dinyatakan dibayar atau terkonfirmasi.</p>
      <button class="btn btn-primary" type="button" data-close>Selesai</button></div>`, true);
  } catch (err) {
    feedback.textContent = 'Pemesanan tidak berhasil: ' + err.message;
    button.disabled = false;
  }
});

async function loadWisataRecommendations(hotelId) {
  const panel = $('#wisataRecommendations');
  const list = $('#wisataRecommendationList');
  const context = $('#wisataRecommendationContext');
  const requestId = ++wisataRequestId;
  if (!hotelId) { panel.hidden = true; list.innerHTML = ''; wisataDestinations = []; return; }
  panel.hidden = false;
  const hotel = state.hotels.find((h) => h.hotelId === hotelId);
  context.textContent = `Destinasi di wilayah ${hotel?.city || 'DIY'} (berdasarkan wilayah, bukan jarak).`;
  list.innerHTML = '<p>Memuat rekomendasi wisata…</p>';
  try {
    const result = await api(`/hotels/${encodeURIComponent(hotelId)}/recommendations`);
    if (requestId !== wisataRequestId) return;
    wisataDestinations = Array.isArray(result.destinations) ? result.destinations : [];
    list.innerHTML = wisataDestinations.length ? wisataDestinations.map((d, i) => `
      <article class="hotel-card wisata-recommendation">
        ${d.imageUrl ? `<img src="${esc(d.imageUrl)}" alt="${esc(d.name)}" loading="lazy">` : ''}
        <div class="hc-body"><span class="hc-area">${esc(d.city)}</span><h3>${esc(d.name)}</h3>
          <p>${esc(d.description || 'Informasi destinasi belum tersedia.')}</p>
          <p>${d.price == null ? 'Harga tiket: belum tersedia' : `Harga tiket mulai ${rupiah(d.price)}`}</p>
          <button class="btn btn-light" type="button" data-wisata-detail="${i}">Lihat selengkapnya</button>
        </div>
      </article>`).join('') : '<p>Belum ada destinasi dengan kode wilayah yang cocok.</p>';
  } catch (e) {
    if (requestId !== wisataRequestId) return;
    wisataDestinations = [];
    list.innerHTML = `<p class="hint">Rekomendasi belum tersedia: ${esc(e.message)}. Katalog hotel tetap dapat digunakan.</p>`;
  }
}
function setHotel(id) {
  state.hotel = id; $('#hotelFilter').value = id;
  $$('#hotelGrid .hotel-card').forEach((c) => {
    const selected = !!id && c.dataset.hotel === id;
    c.classList.toggle('active', selected);
    c.setAttribute('aria-pressed', String(selected));
  });
  renderRooms();
  $('#showWisataBtn').hidden = !id;
  loadWisataRecommendations(id);
}

function setAreaFilter(area) {
  if (!['', 'Kota Yogyakarta', 'Sleman', 'Bantul', 'Gunungkidul', 'Kulon Progo'].includes(area)) return;
  state.area = area;
  state.hotel = '';
  $('#showWisataBtn').hidden = true;
  loadWisataRecommendations('');
  $$('#hotelAreaChips [data-area], #areaChips [data-area]').forEach((chip) => {
    const selected = chip.dataset.area === area;
    chip.classList.toggle('active', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });
  renderHotels();
  renderRooms();
}
function updateTypeChips() {
  $$('#typeChips .chip').forEach((chip) => {
    const selected = chip.dataset.type === state.type;
    chip.classList.toggle('active', selected);
    chip.setAttribute('aria-pressed', String(selected));
  });
}
$('#typeChips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip'); if (!chip) return;
  state.type = chip.dataset.type;
  updateTypeChips();
  renderRooms();
});

// ---- Filter panel toggle ----
$('#filterToggle').addEventListener('click', () => {
  const panel = $('#filterPanel');
  const btn = $('#filterToggle');
  const open = btn.getAttribute('aria-expanded') === 'true';
  btn.setAttribute('aria-expanded', open ? 'false' : 'true');
  panel.hidden = open;
});

// ---- Area chips ----
$('#areaChips').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-area]');
  if (chip) setAreaFilter(chip.dataset.area);
});

// ---- Price presets ----
$('#filterPanel').addEventListener('click', (e) => {
  const preset = e.target.closest('.chip-sm'); if (!preset) return;
  $$('.chip-sm').forEach((c) => c.classList.remove('active'));
  preset.classList.add('active');
  const min = parseInt(preset.dataset.min) || 0;
  const max = parseInt(preset.dataset.max) || 0;
  state.priceMin = min; state.priceMax = max;
  $('#priceMin').value = min || '';
  $('#priceMax').value = max || '';
  renderRooms();
});

// ---- Price inputs ----
function onPriceInput() {
  const min = parseInt($('#priceMin').value) || 0;
  const max = parseInt($('#priceMax').value) || 0;
  state.priceMin = min; state.priceMax = max;
  // Clear preset active if manual input
  $$('.chip-sm').forEach((c) => {
    const cMin = parseInt(c.dataset.min) || 0;
    const cMax = parseInt(c.dataset.max) || 0;
    c.classList.toggle('active', cMin === min && cMax === max);
  });
  renderRooms();
}
$('#priceMin').addEventListener('change', onPriceInput);
$('#priceMax').addEventListener('change', onPriceInput);

// ---- Reset filter ----
$('#filterReset').addEventListener('click', () => {
  state.area = ''; state.priceMin = 0; state.priceMax = 0; state.hotel = ''; state.type = '';
  loadWisataRecommendations(''); $('#showWisataBtn').hidden = true;
  $$('#areaChips .chip, #hotelAreaChips .chip').forEach((c) => {
    const selected = c.dataset.area === '';
    c.classList.toggle('active', selected);
    c.setAttribute('aria-pressed', String(selected));
  });
  updateTypeChips();
  $$('.chip-sm').forEach((c) => c.classList.remove('active'));
  $$('.hotel-card').forEach((c) => c.classList.remove('active'));
  $('#hotelFilter').value = '';
  $('#priceMin').value = ''; $('#priceMax').value = '';
  renderHotels();
  renderRooms();
});

// ---- Area filter lookup (map hotelId → city from hotel list) ----
const HOTEL_AREA = {};
function buildAreaMap() { state.hotels.forEach((h) => { HOTEL_AREA[h.hotelId] = h.city || ''; }); }

// Helper to update filter badge count
function updateFilterBadge() {
  let count = 0;
  if (state.area) count++;
  if (state.hotel) count++;
  if (state.priceMin || state.priceMax) count++;
  const badge = $('#filterBadge');
  badge.hidden = count === 0;
  badge.textContent = count;
}

// ---------- Rooms ----------
let roomsRequest = 0;
async function loadRooms() {
  const seq=++roomsRequest;
  const checkIn=state.checkIn, checkOut=state.checkOut;
  state.rooms=[];
  $('#roomGrid').innerHTML='<div class="empty" role="status">Memeriksa ketersediaan kamar…</div>';
  try {
    const rooms = await api(`/rooms?checkIn=${checkIn}&checkOut=${checkOut}`);
    if(seq!==roomsRequest) return;
    state.rooms=rooms;
    const n = state.rooms[0] ? state.rooms[0].nights : 0;
    $('#stayInfo').innerHTML = `<b>${fmtDate(state.checkIn)} – ${fmtDate(state.checkOut)}</b> · ${n} malam · ${state.guests} tamu`;
    renderRooms();
  } catch (e) {
    if(seq===roomsRequest) $('#roomGrid').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

function availBadge(r) {
  if (r.unitsAvailable === 0) return '<span class="badge badge-avail badge-bad">Penuh</span>';
  if (r.unitsAvailable <= 2) return `<span class="badge badge-avail badge-warn">Sisa ${r.unitsAvailable} kamar</span>`;
  return `<span class="badge badge-avail badge-ok">${r.unitsAvailable} kamar tersedia</span>`;
}

function renderRooms() {
  updateFilterBadge();
  const list = state.rooms.filter((r) => {
    if (state.type && r.roomType !== state.type) return false;
    if (state.hotel && r.hotelId !== state.hotel) return false;
    if (state.area) {
      const hotelCity = HOTEL_AREA[r.hotelId] || '';
      if (hotelCity !== state.area) return false;
    }
    if (state.priceMin && r.pricePerNight < state.priceMin) return false;
    if (state.priceMax && r.pricePerNight > state.priceMax) return false;
    return true;
  });
  // Update count text
  const countEl = $('#filterCount');
  if (countEl) countEl.textContent = `${list.length} kamar ditemukan`;
  if (!list.length) { $('#roomGrid').innerHTML = '<div class="empty">Tidak ada kamar yang cocok dengan filter ini.</div>'; return; }
  $('#roomGrid').innerHTML = list.map((r) => {
    const tooSmall = r.capacity < state.guests;
    const disabled = r.unitsAvailable === 0 || tooSmall;
    const extra = r.facilities.length - 4;
    return `
    <article class="room-card">
      <div class="room-media">
        <img src="${esc(r.imageUrl || PLACEHOLDER)}" alt="Kamar ${esc(r.roomType)} ${esc(r.hotelName)}" loading="lazy">
        <span class="badge badge-type ${esc(r.roomType)}">${esc(r.roomType)}</span>
        ${availBadge(r)}
      </div>
      <div class="room-body">
        <div class="room-hotel">${ICON.pin}${esc(r.hotelName)} · ${esc(r.hotelArea)}</div>
        <h3>${esc(r.roomType)} Room</h3>
        <p class="room-desc">${esc(r.description)}</p>
        <div class="specs">
          <span>${ICON.size}${r.sizeM2} m²</span><span>${ICON.bed}${esc(r.bedType)}</span><span>${ICON.user}Maks ${r.capacity}</span>
        </div>
        <div class="facilities">${r.facilities.slice(0, 4).map((f) => `<span>${esc(f)}</span>`).join('')}${extra > 0 ? `<span>+${extra} lainnya</span>` : ''}</div>
        <div class="room-foot">
          <div class="price">
            <b>${rupiah(r.pricePerNight)}</b> <small>/ malam</small>
            <span class="total">Total ${rupiah(r.totalPrice)} · ${r.nights} malam</span>
          </div>
          <button class="btn btn-primary" data-book="${esc(r.roomId)}" ${disabled ? 'disabled' : ''}>
            ${r.unitsAvailable === 0 ? 'Penuh' : tooSmall ? `Maks ${r.capacity} org` : 'Pilih'}
          </button>
        </div>
      </div>
    </article>`;
  }).join('');
}

$('#roomGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-book]'); if (b) openBooking(state.rooms.find((r) => r.roomId === b.dataset.book));
});

// ---------- Search ----------
function syncDates() {
  $('#checkIn').min = isoOffset(0);
  $('#checkOut').min = addDays($('#checkIn').value || isoOffset(0), 1);
  if ($('#checkOut').value <= $('#checkIn').value) $('#checkOut').value = addDays($('#checkIn').value, 1);
}
$('#checkIn').addEventListener('change', syncDates);
$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const checkIn=$('#checkIn').value, checkOut=$('#checkOut').value;
  const nights=isRealDay(checkIn)&&isRealDay(checkOut) ? (Date.parse(checkOut+'T00:00:00Z')-Date.parse(checkIn+'T00:00:00Z'))/86400000 : 0;
  if(nights<1||nights>30||checkIn<isoOffset(0)){toast('Pilih tanggal menginap antara 1 dan 30 malam.',false);return;}
  state.checkIn = checkIn; state.checkOut = checkOut; state.guests = +$('#guestCount').value;
  loadRooms().then(() => $('#rooms').scrollIntoView({ behavior: 'smooth' }));
});

// ---------- Booking ----------

function rentalPickerMarkup(){
  return '<div class="rental-picker"><div class="row2"><label class="field"><span>Jenis kendaraan</span><select data-rental-kind><option value="">Tanpa kendaraan</option><option value="mobil">Mobil</option><option value="motor">Motor</option></select></label><label class="field" data-driver-field hidden><span>Layanan</span><select data-rental-driver><option value="false">Lepas kunci</option><option value="true">Dengan sopir</option></select></label></div><label class="field"><span>Pilih kendaraan</span><select data-rental-model disabled><option value="">Pilih jenis kendaraan dulu</option></select></label><p class="hint" data-rental-info role="status">Harga dan ketersediaan kendaraan akan kami cek lagi saat kamu memesan.</p></div>';
}
function mountRentalPicker(root,stay,initial=null,onChange=()=>{},getInteropMode=()=>false){
  const kind=root.querySelector('[data-rental-kind]'),driver=root.querySelector('[data-rental-driver]'),driverField=root.querySelector('[data-driver-field]'),model=root.querySelector('[data-rental-model]'),info=root.querySelector('[data-rental-info]');
  let vehicles=[],selected=initial,seq=0,loading=false,valid=true;
  function display(){
    if(selected)info.textContent=selected.name+' · '+(selected.withDriver?'Dengan sopir':'Lepas kunci')+' · Estimasi simulasi '+rupiah(selected.totalPrice)+' ('+selected.startDate+' – '+selected.endDate+'). Harga akan dikonfirmasi saat pemesanan.';
    else info.textContent=kind.value?'Pilih kendaraan yang cocok untuk perjalananmu.':getInteropMode()?'Pilih kendaraan jika kamu membutuhkannya.':'Kamu bisa melanjutkan tanpa memilih kendaraan.';
    onChange(selected);
  }
  async function load(keep=false){
    const current=++seq;
    driverField.hidden=kind.value!=='mobil';if(kind.value!=='mobil')driver.value='false';
    if(!keep)selected=null;
    vehicles=[];model.disabled=true;loading=false;valid=true;
    if(!kind.value){model.innerHTML='<option value="">Tidak ada kendaraan dipilih</option>';display();return;}
    loading=true;display();info.textContent='Mencari kendaraan yang tersedia…';model.innerHTML='<option value="">Memuat kendaraan…</option>';
    try{
      const q=new URLSearchParams({...stay,type:kind.value,withDriver:driver.value});
      const data=await api((getInteropMode()?'/interop/rental/offers?':'/integrations/rentals?')+q);
      if(current!==seq||!root.isConnected)return;
      vehicles=Array.isArray(data.vehicles)?data.vehicles:[];
      model.innerHTML='<option value="">Pilih kendaraan</option>'+vehicles.map(v=>'<option value="'+esc(v.id)+'">'+esc(v.name)+' — '+rupiah(v.totalPrice)+'</option>').join('');
      model.disabled=false;
      if(selected){
        const fresh=vehicles.find(v=>v.id===selected.id);
        if(fresh){selected=fresh;model.value=fresh.id;}
        else{model.add(new Option(selected.name+' (pilihan lama)',selected.id));model.value=selected.id;valid=false;}
      }
      display();
      if(!valid)info.textContent='Kendaraan tersimpan tidak tersedia saat ini. Pilih model lain atau hapus pilihan.';
      else if(!vehicles.length)info.textContent='Belum ada kendaraan tersedia untuk periode ini.';
    }catch{
      if(current!==seq||!root.isConnected)return;
      valid=!selected;model.innerHTML='<option value="">Katalog belum tersedia</option>';
      info.textContent='JogjaTrans belum dapat dihubungi. Reservasi hotel tetap dapat dilanjutkan.';
    }finally{if(current===seq)loading=false;}
  }
  kind.addEventListener('change',()=>load());
  driver.addEventListener('change',()=>load());
  model.addEventListener('change',()=>{selected=vehicles.find(v=>v.id===model.value)||null;valid=true;display();});
  if(initial){kind.value=initial.type;driver.value=String(initial.withDriver);load(true);}
  return {get:()=>selected,ready:()=>!loading&&valid,clear:()=>{kind.value='';load();}};
}
function partnerPanelMarkup(lockRental=false){
  return '<section class="partner-interests" aria-label="Layanan tambahan"><h3>Lengkapi perjalananmu</h3><p>Tambahkan kendaraan atau tempat wisata yang ingin kamu kunjungi. Kamu bisa melihat status setiap layanan di reservasi ini.</p>'+(lockRental?'<p>Reservasi kendaraan terhubung dengan pesanan ini. Statusnya ditampilkan terpisah.</p>':'<h4>Mau sekalian sewa kendaraan?</h4>'+rentalPickerMarkup()+'<div data-rental-link></div>')+'<h4>Mau menjelajahi sekitar hotel?</h4><div data-wisata-choices class="booking-wisata-list" aria-live="polite">Memuat rekomendasi…</div><button type="button" class="btn btn-primary" data-save-interests>Simpan pilihan</button><p class="hint" data-interests-status role="status">Pilihan tidak mengubah biaya kamar.</p><h4>Ingin paket perjalanan terpadu?</h4><p>Buka JogjaTrip untuk menyusun paket baru dengan konteks hotel dan tanggal. Periksa kembali pilihan di JogjaTrip. Reservasi ini tidak dipindahkan atau dipesan ulang otomatis.</p><a class="btn btn-light" data-bundling-link href="'+PARTNER_APPS.itinerary+'" target="_blank" rel="noopener noreferrer">Paket Bundling di JogjaTrip ↗</a></section>';
}
async function mountPartnerInterests(root,stay,hotelId,bookingId,email,initial=null,lockRental=false){
  if(!root)return;
  const bundling=root.querySelector('[data-bundling-link]');
  const target=new URL(PARTNER_APPS.itinerary);
  if(hotelId&&stay.checkIn&&stay.checkOut&&stay.checkIn<stay.checkOut){
    for(const [key,value] of Object.entries({from:'jogjastay',hotelId,checkIn:stay.checkIn,checkOut:stay.checkOut}))target.searchParams.set(key,value);
  }
  if(bundling)bundling.href=target.href;
  const endpoint='/hotel-bookings/'+encodeURIComponent(bookingId)+'/interests',headers={'Content-Type':'application/json',...bookingHeaders(email)};
  const note=root.querySelector('[data-interests-status]'),save=root.querySelector('[data-save-interests]'),list=root.querySelector('[data-wisata-choices]'),links=root.querySelector('[data-rental-link]');
  save.disabled=true;
  let saved={vehicle:null,wisata:[]};
  try{saved=await api(endpoint,{headers});}
  catch{if(root.isConnected)note.textContent='Pilihan tersimpan belum dapat dimuat. Coba buka kembali reservasi.';return;}
  if(!root.isConnected)return;
  const choices=initial&&(initial.vehicle||initial.wisata?.length)?initial:saved;
  let selectedWisata=new Map((choices.wisata||[]).map(d=>[String(d.id),d]));
  function rentalLink(v){
    if(lockRental||!links)return;
    const href=transHandoffUrl(stay.checkIn,stay.checkOut,v);
    links.innerHTML=href?'<a class="btn btn-light" data-trans-open href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">'+(v?'Lanjut ke '+esc(v.name):'Cari kendaraan di JogjaTrans')+' ↗</a>':'';
  }
  const rental=lockRental?{get:()=>null,ready:()=>true}:mountRentalPicker(root,stay,choices.vehicle,rentalLink);
  rentalLink(choices.vehicle);
  let available=[];
  try{
    const rec=await api('/hotels/'+encodeURIComponent(hotelId)+'/recommendations');
    if(!root.isConnected)return;
    available=(rec.destinations||[]).filter(d=>/^[1-9]\d{0,14}$/.test(String(d.wisataId)));
    const known=new Set(available.map(d=>String(d.wisataId)));
    const old=[...selectedWisata.values()].filter(d=>!known.has(String(d.id)));
    const merged=[...available,...old.map(d=>({...d,wisataId:d.id}))];
    list.innerHTML=merged.map(d=>{
      const id=String(d.wisataId),checked=selectedWisata.has(id),chosen=selectedWisata.get(id),url=wisataHandoffUrl({...d,wisataId:id},chosen?.visitDate||stay.checkIn);
      return '<article class="booking-wisata-item"><label class="interest-check"><input type="checkbox" data-wisata-id="'+esc(id)+'" '+(checked?'checked':'')+'><span>'+esc(d.name)+(known.has(id)?'':' (pilihan lama)')+'</span></label>'+(url?'<a class="partner-link" data-post-wisata-open href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">Lihat destinasi ↗</a>':'')+'</article>';
    }).join('')||'<p>Belum ada rekomendasi di wilayah hotel.</p>';
    list.addEventListener('change',e=>{
      const el=e.target.closest('[data-wisata-id]');if(!el)return;
      const id=el.dataset.wisataId;
      if(!el.checked){selectedWisata.delete(id);return;}
      if(selectedWisata.size>=3){el.checked=false;note.textContent='Maksimal tiga destinasi wisata.';return;}
      const d=available.find(x=>String(x.wisataId)===id);
      if(!d){el.checked=false;return;}
      selectedWisata.set(id,{id,name:d.name,city:d.city,visitDate:stay.checkIn});
    });
  }catch{
    if(!root.isConnected)return;
    list.innerHTML='<p>Rekomendasi Wisata belum dapat dimuat.</p>'+[...selectedWisata.values()].map(d=>'<label class="interest-check"><input type="checkbox" data-old-id="'+esc(d.id)+'" checked>'+esc(d.name)+'</label>').join('');
    list.addEventListener('change',e=>{const el=e.target.closest('[data-old-id]');if(el&&!el.checked){selectedWisata.delete(el.dataset.oldId);el.disabled=true;}});
  }
  if(!root.isConnected)return;
  save.disabled=false;
  save.addEventListener('click',async()=>{
    if(!rental.ready()){note.textContent='Tunggu katalog selesai atau pilih kendaraan yang tersedia.';return;}
    const v=rental.get();
    save.disabled=true;
    try{
      const result=await api(endpoint,{method:'POST',headers,body:JSON.stringify({vehicle:v?{id:v.id,type:v.type,withDriver:v.withDriver}:null,wisata:[...selectedWisata.values()].map(d=>({id:String(d.id),visitDate:d.visitDate||stay.checkIn}))})});
      if(!root.isConnected)return;
      rentalLink(result.vehicle);
      note.textContent='Pilihan tersimpan. Reservasi dan pembayaran mitra tetap terpisah.';
    }catch(e){if(root.isConnected)note.textContent=e.message+' Reservasi kamar tetap tercatat.';}
    finally{if(root.isConnected)save.disabled=false;}
  });
  if(initial&&(initial.vehicle||initial.wisata?.length)){
    note.textContent='Pilihan dari formulir sudah terisi. Klik Simpan pilihan agar dapat dibuka kembali.';
  }else if(saved.vehicle||saved.wisata?.length)note.textContent='Pilihan tersimpan. Kamu dapat mengubahnya di sini.';
}

function openBooking(r) {
  openModal(`
    <div class="bm checkout-layout">
      <aside class="bm-side">
        <img src="${esc(r.imageUrl || PLACEHOLDER)}" alt="">
        <div class="bm-side-body">
          <span class="badge badge-brand" style="align-self:flex-start">${esc(r.roomType)}</span>
          <h3>${esc(r.hotelName)}</h3>
          <div class="specs"><span>${ICON.size}${r.sizeM2} m²</span><span>${ICON.bed}${esc(r.bedType)}</span><span>${ICON.user}Maks ${r.capacity}</span></div>
          <div class="facilities">${r.facilities.map((f) => `<span>${esc(f)}</span>`).join('')}</div>
          <div class="summary">
            <div><span>Check-in</span><b>${fmtDate(state.checkIn)}</b></div>
            <div><span>Check-out</span><b>${fmtDate(state.checkOut)}</b></div>
            <div><span>${rupiah(r.pricePerNight)} × ${r.nights} malam</span><span>${rupiah(r.totalPrice)}</span></div>
            <div class="tot"><span>Biaya kamar</span><span>${rupiah(r.totalPrice)}</span></div>
          </div>
          <p class="checkout-side-note">Harga kamar untuk periode yang dipilih. Layanan tambahan memiliki biaya dan status tersendiri.</p>
        </div>
      </aside>
      <div class="bm-form">
        <div class="checkout-progress" aria-label="Tahapan reservasi"><span aria-current="step">1. Pesanan</span><span>2. Pembayaran</span><span>3. Bukti</span></div>
        <h2 id="checkoutTitle">Lengkapi pesanan</h2>
        <p>Pesan kamar, pilih layanan tambahan jika perlu, lalu bayar dari JogjaStay.</p>
        <form class="form" id="bookForm" novalidate>
          <section class="checkout-section" aria-labelledby="guestSectionTitle"><h3 id="guestSectionTitle">Data tamu</h3><p class="checkout-section-note">Email digunakan untuk membuka kembali reservasi.</p>
          <label class="field"><span>Nama lengkap tamu *</span><input name="guestName" required placeholder="Budi Santoso" autocomplete="name"></label>
          <div class="row2">
            <label class="field"><span>Email tamu *</span><input name="guestEmail" type="email" required maxlength="255" placeholder="nama@email.com" autocomplete="email"></label>
            <label class="field"><span>No. HP</span><input name="guestPhone" type="tel" placeholder="opsional" autocomplete="tel"></label>
          </div>
          <label class="field"><span>Jumlah tamu</span>
            <select name="guests">${Array.from({ length: r.capacity }, (_, i) => i + 1).map((n) =>
              `<option value="${n}" ${n === Math.min(state.guests, r.capacity) ? 'selected' : ''}>${n} orang</option>`).join('')}</select>
          </label>
          </section>
          <h3 class="checkout-group-title">Lengkapi perjalananmu <small>Opsional</small></h3>
          <details class="booking-addon" id="preBookingRental" hidden><summary>Mau sekalian sewa kendaraan?</summary><p>Jelajahi Jogja lebih leluasa dengan mobil atau motor pilihanmu.</p><p class="hint" data-rental-flow>Harga dan ketersediaan akan kami cek saat kamu memesan.</p>${rentalPickerMarkup()}<label class="interest-check" data-rental-consent-wrap hidden><input type="checkbox" name="rentalConsent"><span>Saya setuju nama dan nomor telepon dikirim ke JogjaTrans untuk reservasi kendaraan. Status pembayaran kendaraan ditampilkan terpisah.</span></label></details><p class="hint" id="rentalCapabilityNote" hidden></p>
          <section class="booking-addon" aria-label="Rencana wisata tambahan">
            <h3>Mau tambah wisata?</h3>
            <p>Temukan tempat seru untuk dikunjungi selama menginap di Jogja.</p><p class="hint" id="wisataCheckoutNote">Kami sedang memeriksa apakah tiket bisa langsung kamu bayar di sini.</p>
            <label class="field"><span>Destinasi wisata</span>
              <select id="addonDestination" disabled><option value="">Memuat destinasi wisata…</option></select>
            </label>
            <div class="row2">
              <label class="field"><span>Tanggal kunjungan</span><input type="date" id="addonVisitDate" min="${esc(state.checkIn)}" max="${esc(addDays(state.checkOut, -1))}" value="${esc(state.checkIn)}"></label>
              <label class="field"><span>Jumlah tiket</span><input type="number" id="addonQty" min="1" max="20" value="${Math.min(state.guests,20)}"></label>
            </div>
            <div class="booking-addon-actions">
              <button type="button" class="btn btn-light" id="addonCheck" disabled>Cek harga &amp; ketersediaan</button>
              <button type="button" class="btn btn-primary" id="addonApply" hidden>Tambahkan wisata</button>
            </div>
            <div id="addonFeedback" class="booking-addon-feedback" role="status" aria-live="polite">Memuat pilihan wisata…</div>
            <div id="addonCostSummary" class="booking-addon-summary"></div>
          </section>
          <section class="booking-addon-summary" id="rentalCheckoutSummary" aria-label="Pilihan rental" hidden>
            <div><span>Kendaraan pilihanmu</span><b data-rental-summary-name></b></div>
            <small data-rental-summary-status></small>
            <p class="hint" id="rentalPayNowWrap" hidden>Biaya kendaraan ikut masuk ke total pembayaranmu.</p>
            <div class="booking-addon-actions">
              <button type="button" class="btn btn-light btn-sm" id="editCheckoutRental">Lengkapi pilihan</button>
              <button type="button" class="btn btn-light btn-sm" id="removeCheckoutRental">Hapus rental — pesan kamar saja</button>
            </div>
          </section>
          <section class="checkout-section checkout-review" aria-labelledby="checkoutReviewTitle">
            <h3 id="checkoutReviewTitle">Ringkasan &amp; pembayaran</h3>
          <label class="field checkout-method"><span>Metode pembayaran simulasi</span><select name="paymentMethod" required><option value="">Pilih metode</option><option value="tunai">Tunai</option><option value="transfer">Transfer bank</option><option value="qris">QRIS</option></select></label>
          <p class="hint">Setelah reservasi tercatat, bayar layanan yang siap dibayar dari JogjaStay.</p>
            <div class="checkout-cost" id="checkoutCost" aria-live="polite" aria-atomic="true"></div>
            <div class="checkout-demo-note">Simulasi akademik · Tidak ada transfer uang atau pemesanan hotel nyata.</div>
            <div class="form-error" id="bookErr" role="alert"></div>
            <button class="btn btn-primary btn-lg btn-block" type="submit" id="bookBtn">Pesan kamar &amp; lanjut bayar</button>
            <p class="checkout-section-note checkout-next-note">Periksa bukti reservasi sebelum mengonfirmasi pembayaran.</p>
          </section>
        </form>
      </div>
    </div>`);

  const form = $('#bookForm');
  panel.setAttribute('aria-labelledby','checkoutTitle');
  let checkoutVehicle=null,checkoutWisata=null,originMode=false,originReady=false,originItems=[];
  const originSection=document.createElement('section');originSection.className='booking-addon';originSection.hidden=true;originSection.id='originSelection';
  originSection.innerHTML='<h3>Layanan tambahan dalam satu pesanan</h3><p>Pilih sampai enam penawaran berbeda. Semua layanan divalidasi sebelum pembayaran simulasi.</p><div id="originSelected" aria-live="polite"></div><label class="interest-check"><input type="checkbox" id="originConsent"><span>Saya setuju data kontak dikirim ke provider layanan yang saya pilih.</span></label>';
  form.querySelector('.checkout-review').before(originSection);
  let catalogBaseline=null,catalogPending=false,catalogBlocked=false;
  const sameCatalog=(a,b)=>['transport','wisata'].every(p=>a?.[p]===b?.[p]);
  async function checkCatalog(){
    if(!originMode||!form.isConnected||catalogPending||frozen)return;
    catalogPending=true;
    try{
      const data=await api('/interop/origin/catalog-revisions');
      if(!form.isConnected||frozen||data.enabled!==true)return;
      const next=data.revisions;
      if(catalogBaseline&&!sameCatalog(catalogBaseline,next)){
        const hadSelection=originItems.length||rentalPicker.get()||addonState.quote;
        originItems=[];rentalPicker.clear();clearAddonQuote();
        form.querySelector('#originConsent').checked=false;renderOriginSelection();
        if(hadSelection){catalogBlocked=true;form.querySelector('#bookErr').textContent='Katalog mitra berubah. Cari ulang layanan, atau tinjau ulang pesanan kamar sebelum melanjutkan.';}
      }
      catalogBaseline=next;
    }catch{/* Live holds remain authoritative when the signal is unavailable. */}
    finally{catalogPending=false;}
  }
  function addOriginItem(item,label){
    if(originItems.some(x=>x.offerId===item.offerId&&x.provider===item.provider)){toast('Penawaran sudah dipilih.',false);return;}
    if(originItems.filter(x=>x.provider===item.provider).length>=3){toast('Maksimal tiga layanan tambahan per jenis.',false);return;}
    if(originItems.length>=6){toast('Maksimal enam layanan tambahan.',false);return;}
    originItems.push({...item,label});catalogBlocked=false;form.querySelector('#bookErr').textContent='';renderOriginSelection();
  }
  function renderOriginSelection(){
    const el=form.querySelector('#originSelected');
    el.innerHTML=originItems.map((x,i)=>'<div class="checkout-cost-line"><span>'+esc(x.label)+'<small>'+esc(x.startDate)+' – '+esc(x.endDate)+'</small></span><b>'+rupiah(x.expectedTotalPrice)+'</b><button type="button" class="btn btn-light btn-sm" data-origin-remove="'+i+'">Hapus</button></div>').join('')||'<p class="hint">Belum ada layanan tambahan.</p>';
    el.querySelectorAll('[data-origin-remove]').forEach(btn=>btn.onclick=()=>{originItems.splice(Number(btn.dataset.originRemove),1);renderOriginSelection();});
    renderCheckoutCost();
  }
  const cost=form.querySelector('#checkoutCost');
  function renderCheckoutCost(){
    const vehicle=checkoutVehicle,wisata=checkoutWisata,roomTotal=Number(r.totalPrice);
    if(originMode){const total=roomTotal+originItems.reduce((n,i)=>n+i.expectedTotalPrice,0);cost.innerHTML='<div class="checkout-cost-line"><span>Kamar</span><b>'+rupiah(roomTotal)+'</b></div>'+originItems.map(i=>'<div class="checkout-cost-line"><span>'+esc(i.label)+'</span><b>'+rupiah(i.expectedTotalPrice)+'</b></div>').join('')+'<div class="checkout-cost-due"><span>Total simulasi</span><strong>'+rupiah(total)+'</strong></div>';form.querySelector('#bookBtn').textContent='Review pesanan · '+rupiah(total);return;}
    const rentalTotal=vehicle&&Number.isFinite(Number(vehicle.totalPrice))?Number(vehicle.totalPrice):0;
    const wisataTotal=wisata&&Number.isFinite(Number(wisata.total))?Number(wisata.total):0;
    const line=(name,value,detail='')=>'<div class="checkout-cost-line"><span>'+esc(name)+(detail?'<small>'+esc(detail)+'</small>':'')+'</span><b>'+rupiah(value)+'</b></div>';
    cost.innerHTML=line('Kamar · '+r.nights+' malam',roomTotal,'Tagihan kamar')+
      (vehicle?line(vehicle.name,rentalTotal,interopMode?(rentalPaymentAvailable?'Termasuk pembayaran berikutnya':'Pembayaran rental belum tersedia'):'Rencana rental · belum dipesan'):'')+
      (wisata?line(wisata.name+' · '+wisata.qty+' tiket',wisataTotal,wisataPaymentAvailable?'Termasuk pembayaran berikutnya':'Rencana wisata · belum dapat dibayar'):'')+
      (vehicle||wisata?'<div class="checkout-cost-estimate"><span>Total perkiraan perjalanan</span><b>'+rupiah(roomTotal+rentalTotal+wisataTotal)+'</b></div>':'')+
      '<div class="checkout-cost-due"><span>Total pembayaran<small>Dibayar di langkah berikutnya (simulasi)</small></span><strong>'+rupiah(roomTotal+(interopMode&&rentalPaymentAvailable?rentalTotal:0)+(wisataPaymentAvailable?wisataTotal:0))+'</strong></div>'+
      ((vehicle&&!(interopMode&&rentalPaymentAvailable))||(wisata&&!wisataPaymentAvailable)?'<p class="checkout-section-note">Layanan yang belum siap dibayar tidak masuk tagihan.</p>':'');
    form.querySelector('#bookBtn').textContent='Pesan & lanjut bayar · '+rupiah(roomTotal+(interopMode&&rentalPaymentAvailable?rentalTotal:0)+(wisataPaymentAvailable?wisataTotal:0));
  }
  const rentalRoot=form.querySelector('#preBookingRental'),consentWrap=rentalRoot.querySelector('[data-rental-consent-wrap]'),consent=form.elements.rentalConsent;
  let interopMode=false,rentalPaymentAvailable=false,wisataPaymentAvailable=false;
  const payRentalWrap=form.querySelector('#rentalPayNowWrap');
  const rentalSummary=form.querySelector('#rentalCheckoutSummary'),phone=form.elements.guestPhone;
  const validRentalPhone=()=>/^[-+ 0-9]{9,20}$/.test(phone.value.trim())&&phone.value.replace(/\D/g,'').length>=9;
  const rentalError=()=>form.querySelector('#bookErr');
  const clearRentalError=()=>{if(rentalError().dataset.rentalValidation==='true'){rentalError().textContent='';delete rentalError().dataset.rentalValidation;}};
  function syncRentalSummary(v){
    checkoutVehicle=v;
    if(originMode){consentWrap.hidden=true;payRentalWrap.hidden=true;rentalSummary.hidden=true;return;}
    consentWrap.hidden=!(interopMode&&v);
    payRentalWrap.hidden=!(interopMode&&v&&rentalPaymentAvailable);
 
    renderCheckoutCost();
    const hasKind=!!rentalRoot.querySelector('[data-rental-kind]').value;
    rentalSummary.hidden=!v&&!hasKind;
    if(!v){
      consent.checked=false;clearRentalError();
      rentalSummary.querySelector('[data-rental-summary-name]').textContent='Belum memilih model';
      rentalSummary.querySelector('[data-rental-summary-status]').textContent='Pilih model kendaraan atau hapus rental untuk langsung memesan kamar.';
      return;
    }
    rentalSummary.querySelector('[data-rental-summary-name]').textContent=v.name;
    rentalSummary.querySelector('[data-rental-summary-status]').textContent=interopMode
      ? (consent.checked&&validRentalPhone()?(rentalPaymentAvailable?'Kontak dan persetujuan lengkap. Rental masuk total pembayaran.':'Kontak dan persetujuan lengkap. Pembayaran rental belum tersedia.'):'Rental dipilih. Lengkapi persetujuan dan nomor HP, atau hapus rental untuk memesan kamar saja.')
      : 'Rental hanya masuk rencana; pemesanan dilanjutkan di JogjaTrans.';
    if(consent.checked&&validRentalPhone())clearRentalError();
  }
  const rentalPicker=mountRentalPicker(rentalRoot,{checkIn:state.checkIn,checkOut:state.checkOut},null,v=>{
    syncRentalSummary(v);
  },()=>interopMode);
  function openRental(){rentalRoot.open=true;}
  form.querySelector('#editCheckoutRental').addEventListener('click',()=>{
    openRental();
    (interopMode&&!consent.checked?consent:interopMode&&!validRentalPhone()?phone:rentalRoot.querySelector('[data-rental-kind]')).focus();
  });
  form.querySelector('#removeCheckoutRental').addEventListener('click',()=>{
    rentalPicker.clear();clearRentalError();form.querySelector('#bookBtn').focus();
  });
  consent.addEventListener('change',()=>syncRentalSummary(rentalPicker.get()));
  const addRental=document.createElement('button');addRental.type='button';addRental.id='originAddRental';addRental.className='btn btn-light btn-sm';addRental.textContent='Tambahkan kendaraan';addRental.hidden=true;rentalRoot.appendChild(addRental);
  addRental.onclick=()=>{const v=rentalPicker.get();if(!rentalPaymentAvailable||!v?.offerId||!rentalPicker.ready()){toast('Pilih penawaran rental yang tersedia.',false);return;}addOriginItem({provider:'transport',offerId:v.offerId,resourceId:v.id,startDate:v.startDate,endDate:v.endDate,quantity:1,expectedTotalPrice:v.totalPrice},v.name);rentalPicker.clear();};
  form.querySelector('#bookBtn').disabled=true;
  api('/interop/wisata/capabilities').then(cap=>{
    if(!form.isConnected)return;
    originMode=cap.originCheckout===true;originReady=true;form.querySelector('#bookBtn').disabled=false;
    wisataPaymentAvailable=cap.bookingAvailable===true;
    if(originMode){originSection.hidden=false;addRental.hidden=false;consentWrap.hidden=true;payRentalWrap.hidden=true;rentalSummary.hidden=true;form.querySelector('#addonApply').textContent='Tambahkan tiket ke pesanan';renderOriginSelection();}
    form.querySelector('#wisataCheckoutNote').textContent=wisataPaymentAvailable?'Biaya tiket pilihanmu akan ikut masuk ke total pembayaran di sini.':'Kamu tetap bisa menambahkan rencana wisata. Untuk saat ini, tiket belum bisa dibayar di JogjaStay.';
    renderAddonSummary();
  }).catch(()=>{if(form.isConnected){originReady=true;form.querySelector('#bookBtn').disabled=false;form.querySelector('#wisataCheckoutNote').textContent='Untuk saat ini, tiket belum bisa dibayar di JogjaStay. Kamu tetap bisa merencanakan kunjungan.';}});
  phone.addEventListener('input',()=>syncRentalSummary(rentalPicker.get()));
  api('/interop/rental/capabilities').then(cap=>{
    if(!form.isConnected)return;
    interopMode=cap.enabled===true&&cap.bookingAvailable===true;
    rentalPaymentAvailable=interopMode&&cap.paymentAvailable===true;
    syncRentalSummary(rentalPicker.get());
    if(cap.enabled===true&&!interopMode){
      const note=form.querySelector('#rentalCapabilityNote');note.hidden=false;note.textContent='Reservasi rental langsung belum tersedia. Anda tetap dapat memesan kamar.';
      return;
    }
    rentalRoot.hidden=false;
    if(interopMode)rentalRoot.querySelector('[data-rental-flow]').textContent=rentalPaymentAvailable?'Biaya kendaraan pilihanmu akan ikut masuk ke total pembayaran di sini.':'Kamu bisa memesan kendaraan di sini, tetapi pembayarannya belum tersedia.';
  }).catch(()=>{if(form.isConnected)rentalRoot.hidden=false;});

  const addonState = { destinations: [], quote: null, chosen: null, request: 0 };
  const addonSelect = form.querySelector('#addonDestination');
  const addonDate = form.querySelector('#addonVisitDate');
  const addonQty = form.querySelector('#addonQty');
  const addonCheck = form.querySelector('#addonCheck');
  const addonApply = form.querySelector('#addonApply');
  const addonFeedback = form.querySelector('#addonFeedback');
  const addonSummary = form.querySelector('#addonCostSummary');
  function renderAddonSummary() {
    const choice = addonState.chosen;
    checkoutWisata=choice;renderCheckoutCost();
    addonSummary.innerHTML = choice
      ? `<div><span>Tiket ${esc(choice.name)} (${choice.qty})</span><b>${rupiah(choice.total)}</b></div>
         <small>${wisataPaymentAvailable?'Biaya tiket masuk total pembayaran. Harga dan ketersediaan akan kami cek lagi.':'Sudah masuk rencana perjalananmu. Tiket belum dipesan atau dibayar.'}</small>
         <button type='button' class='btn btn-light btn-sm' id='addonRemove'>Hapus wisata</button>`
      : `<small>Belum ada destinasi yang dipilih.</small>`;
    const remove = addonSummary.querySelector('#addonRemove');
    if (remove) remove.onclick = () => {
      addonState.chosen = null;
      addonState.quote = null;
      addonApply.hidden = true;
      renderAddonSummary();
      addonFeedback.textContent = 'Wisata dihapus dari rencana perjalananmu.';
    };
  }
  function clearAddonQuote() {
    addonState.request += 1;
    addonState.quote = null;
    addonState.chosen = null;
    addonApply.hidden = true;
    addonCheck.disabled = addonState.destinations.length===0;
    addonFeedback.textContent = 'Cek harga dan ketersediaan sebelum menambahkan wisata.';
    renderAddonSummary();
  }
  [addonSelect, addonDate, addonQty].forEach((el) => el.addEventListener('input', clearAddonQuote));
  renderAddonSummary();
  (async () => {
    try {
      const info = await api(`/hotels/${encodeURIComponent(r.hotelId)}/recommendations`);
      if (!form.isConnected) return;
      addonState.destinations = (Array.isArray(info.destinations) ? info.destinations : [])
        .filter((d) => d && /^[1-9]\d{0,8}$/.test(String(d.wisataId)) && d.name);
      addonSelect.innerHTML = '<option value="">Pilih destinasi wisata</option>' +
        addonState.destinations.map((d) => `<option value='${esc(d.wisataId)}'>${esc(d.name)}</option>`).join('');
      if (!addonState.destinations.length) {
        addonFeedback.textContent = 'Belum ada pilihan wisata di wilayah hotel ini. Pemesanan kamar tetap bisa dilanjutkan.';
        return;
      }
      addonSelect.disabled = false;
      addonCheck.disabled = false;
      addonFeedback.textContent = 'Pilih destinasi dan tanggal yang kamu inginkan, lalu cek harga tiket.';
    } catch {
      if (form.isConnected) addonFeedback.textContent = 'Layanan Wisata belum tersedia. Pemesanan kamar tetap bisa dilanjutkan.';
    }
  })();
  addonCheck.addEventListener('click', async () => {
    const dest = addonState.destinations.find((d) => String(d.wisataId) === addonSelect.value);
    const date = addonDate.value;
    const qty = Number(addonQty.value);
    const request = ++addonState.request;
    addonState.quote = null;
    addonState.chosen = null;
    addonApply.hidden = true;
    renderAddonSummary();
    if (!dest || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < state.checkIn || date >= state.checkOut ||
        !Number.isSafeInteger(qty) || qty < 1 || qty > 20) {
      addonFeedback.textContent = 'Pilih wisata, tanggal dalam masa menginap, dan jumlah tiket 1–20.';
      return;
    }
    addonCheck.disabled = true;
    addonFeedback.textContent = 'Sedang mengecek harga dan ketersediaan tiket…';
    try {
      const params = new URLSearchParams({ date, qty: String(qty) });
      const quote = originMode ? await api('/interop/origin/wisata-offer?'+new URLSearchParams({destinationId:String(dest.wisataId),date,qty:String(qty)})).then(d=>({available:!!d.offer,total:d.offer?.expectedTotalPrice,offer:d.offer})) : await api(`/wisata/destinations/${encodeURIComponent(dest.wisataId)}/availability?${params}`);
      if (!form.isConnected || request !== addonState.request) return;
      if (!quote.available || !Number.isFinite(Number(quote.total)) || Number(quote.total) < 0) {
        addonFeedback.textContent = 'Kuota tiket tidak mencukupi untuk tanggal ini.';
        return;
      }
      addonState.quote = { destinationId: String(dest.wisataId), name: dest.name, visitDate: date, qty, total: Number(quote.total),...(quote.offer?{originOffer:quote.offer}:{}) };
      addonFeedback.innerHTML = `Tiket tersedia · <b>${rupiah(quote.total)}</b> untuk ${qty} tiket. Belum dipesan.`;
      addonApply.hidden = false;
    } catch (err) {
      if (form.isConnected && request === addonState.request) addonFeedback.textContent = 'Tidak bisa cek tiket: ' + err.message;
    } finally {
      if (form.isConnected && request === addonState.request) addonCheck.disabled = false;
    }
  });
  addonApply.addEventListener('click', () => {
    if (!addonState.quote) return;
    if(originMode){if(!addonState.quote.originOffer){toast('Penawaran wisata belum tersedia.',false);return;}addOriginItem(addonState.quote.originOffer,addonState.quote.name+' · '+addonState.quote.qty+' tiket');addonState.quote=null;addonApply.hidden=true;addonFeedback.textContent='Pilihan wisata ditambahkan ke pesanan.';return;}
    addonState.chosen = { ...addonState.quote };
    addonApply.hidden = true;
    addonFeedback.textContent = wisataPaymentAvailable?'Wisata berhasil ditambahkan. Biaya tiket ikut masuk ke total pembayaranmu.':'Wisata berhasil ditambahkan ke perjalananmu. Tiket belum dipesan atau dibayar.';
    renderAddonSummary();
  });

  let lastBookingBody='', bookingKey='', frozen=null;
  const catalogTimer=setInterval(()=>{if(!form.isConnected){clearInterval(catalogTimer);return;}void checkCatalog();},15000);
  void checkCatalog();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn=$('#bookBtn'),errBox=$('#bookErr');
    if(btn.disabled||!originReady||catalogPending)return;
    if(!frozen&&originMode){
      btn.disabled=true;await checkCatalog();if(!form.isConnected)return;btn.disabled=false;
      if(catalogBlocked){catalogBlocked=false;return;}
    }
    if(!frozen){
      const name=form.guestName.value.trim();
      if(!name){errBox.textContent='Nama tamu wajib diisi.';form.guestName.focus();return;}
      // Only validate the room's own fields; unfinished optional wisata inputs must not block the room.
      for(const field of [form.elements.guestName,form.elements.guestEmail,form.elements.guestPhone,form.elements.guests,form.elements.paymentMethod])if(!field.reportValidity())return;
      if(!rentalPicker.ready()){
        errBox.dataset.rentalValidation='true';
        errBox.textContent='Tunggu penawaran kendaraan selesai dimuat, atau pilih Hapus rental — pesan kamar saja.';
        openRental();return;
      }
      const stay={checkIn:state.checkIn,checkOut:state.checkOut},selectedAddon=addonState.chosen?{...addonState.chosen}:null,selectedVehicle=rentalPicker.get();
      const hotel={hotelId:r.hotelId,roomId:r.roomId,guestName:name,guestEmail:form.guestEmail.value.trim(),guestPhone:form.guestPhone.value,guests:+form.guests.value,checkIn:stay.checkIn,checkOut:stay.checkOut,paymentMethod:form.paymentMethod.value,lookupMode:'email'};
      if(originMode&&originItems.length&&(!form.querySelector('#originConsent').checked||!validRentalPhone())){errBox.textContent='Persetujuan pengiriman kontak dan nomor HP diperlukan untuk add-on.';return;}
      if(originMode&&(selectedVehicle||addonState.quote)){errBox.textContent='Tambahkan penawaran yang dipilih ke keranjang atau hapus pilihan sebelum melanjutkan.';return;}
      const direct=!originMode&&interopMode&&!!selectedVehicle;
      if(direct&&(!consent.checked||!validRentalPhone())){
        errBox.dataset.rentalValidation='true';
        errBox.textContent='Setujui pengiriman kontak dan masukkan nomor telepon untuk reservasi rental, atau pilih Hapus rental — pesan kamar saja.';
        syncRentalSummary(selectedVehicle);openRental();
        (!consent.checked?consent:phone).focus();
        return;
      }
      const body=JSON.stringify(direct?{hotel,rental:{offerId:selectedVehicle.offerId,expectedTotalPrice:selectedVehicle.totalPrice,consent:true}}:hotel);
      if(body!==lastBookingBody){lastBookingBody=body;bookingKey=crypto.randomUUID();}
      frozen={body,direct,name,stay,selectedAddon,selectedVehicle,email:hotel.guestEmail,paymentMethod:hotel.paymentMethod,key:bookingKey,payRental:rentalPaymentAvailable&&direct,payWisata:wisataPaymentAvailable&&!!selectedAddon,origin:originMode,originItems:originItems.map(i=>({...i})),catalogBaseline:catalogBaseline?{...catalogBaseline}:null};
    }
    btn.disabled=true;btn.textContent='Memproses…';errBox.textContent='';
    try{
      const x=frozen;
      const res=await api(x.direct?'/interop/rental/checkout':'/hotel-bookings',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':x.key},body:x.body});
      if(!res.bookingId)throw Error('Status reservasi belum dapat dipastikan.');
      store.add(res.bookingId);
      if(x.origin&&x.originItems.length)openOriginPayment({...res,paymentMethod:x.paymentMethod},x.email,x.originItems,x.catalogBaseline);
      else showSuccess({...res,paymentMethod:res.paymentMethod||x.paymentMethod},r,x.name,x.selectedAddon,x.stay,x.direct?null:x.selectedVehicle,x.email,{rental:x.payRental,wisata:x.payWisata,origin:x.origin});
      frozen=null;loadRooms();renderRecent();
    }catch(err){
      const safeToChange=['ROOM_UNAVAILABLE','NOT_AVAILABLE','INVALID_OFFER','OFFER_CHANGED','HOLD_NOT_ACTIVE','HOLD_EXPIRED','HOLD_RELEASED','INTEROP_NOT_CONFIGURED','UNAUTHORIZED','INVALID_TOKEN','BAD_JSON','INVALID_QUANTITY','INVALID_HOLD','IDEMPOTENCY_REQUIRED','UNSUPPORTED_MEDIA_TYPE','INVALID_EXTERNAL_REF','INVALID_REQUEST','INVALID_CUSTOMER','VALIDATION_ERROR','CONSENT_REQUIRED','TRANSPORT_INTEROP_DISABLED','TRANSPORT_NOT_READY','TRANSPORT_PAYMENT_NOT_READY','INVALID_PAYMENT'].includes(err.code);
      if((frozen?.direct||frozen?.origin)&&!safeToChange){
        for(const input of form.querySelectorAll('input,select,textarea,button:not(#bookBtn)'))input.disabled=true;
        errBox.textContent=err.message+' Gunakan Coba lagi untuk memeriksa pesanan yang sama; jangan membuat pesanan baru.';
      }else{
        frozen=null;
        for(const input of form.querySelectorAll('input,select,textarea,button:not(#bookBtn)')){if(input.matches('[data-rental-model]')&&!rentalPicker.get())continue;input.disabled=false;}
        if(safeToChange&&interopMode)rentalPicker.clear();
        errBox.textContent=err.message;
      }
      btn.disabled=false;btn.textContent='Coba lagi';
      if(err.code==='ROOM_UNAVAILABLE')loadRooms();
    }
  });
}

function rentalInteropMarkup(data,allowPay=true){
  if(!data)return '';
  const labels={RESERVED:'Reservasi kendaraan tercatat',VEHICLE_CONFIRMATION_PENDING:'Kendaraan sedang diverifikasi',PARTIAL:'Kendaraan belum berhasil; kamar tetap tercatat'};
  const v=data.voucher;
  return '<div class="booking-added-plan" role="status"><b>'+esc(labels[data.state]||'Status kendaraan sedang diverifikasi')+'</b>'+(v?'<p>Kode rental: '+esc(v.bookingId)+' · '+esc(v.vehicleId)+'</p><p>Tarif rental '+rupiah(v.totalPrice)+' (simulasi, terpisah dari tagihan kamar).</p><small>'+esc(v.paymentState==='paid'?(v.paymentChannel==='partner_simulated'?'Pembayaran simulasi tercatat pada JogjaTrans. Penugasan kendaraan tetap oleh staf.':'Pembayaran tercatat pada JogjaTrans. Penugasan kendaraan tetap oleh staf.'):'Pembayaran belum tercatat pada JogjaTrans. Penugasan kendaraan tetap oleh staf.')+'</small>'+(allowPay&&data.state==='RESERVED'&&v.paymentState!=='paid'?'<button type="button" class="btn btn-primary btn-block" data-pay-existing-rental>Bayar rental · '+rupiah(v.totalPrice)+'</button>':''):'<p>Jangan membuat reservasi rental baru sebelum status dipastikan.</p>')+'</div>';
}
function showSuccess(res, r, name, selectedAddon = null, stay = {checkIn:state.checkIn,checkOut:state.checkOut}, selectedVehicle=null, email='',paymentOptions={}) {
  const rental=res.rentalInterop?.voucher;
  const includeRental=paymentOptions.rental&&res.rentalInterop?.state==='RESERVED'&&rental?.paymentState!=='paid'&&!!rental;
  const includeWisata=paymentOptions.wisata&&!!selectedAddon;
  const totalDue=res.totalPrice+(includeRental?rental.totalPrice:0)+(includeWisata?selectedAddon.total:0);
  const combined=includeRental||includeWisata;
  const payBtnHtml = `<button class="btn btn-primary btn-block" id="payRoomNow">${combined?'Bayar pesanan':'Bayar kamar'} · ${rupiah(totalDue)}</button><button class="btn btn-light btn-block" id="goManage">Kelola reservasi</button>`;
  openModal(`
    <div class="success checkout-success">
      <div class="checkout-progress" aria-label="Tahapan reservasi"><span>1. Pesanan ✓</span><span aria-current="step">2. Pembayaran</span><span>3. Bukti</span></div>
      <div class="check">${ICON.check}</div>
      <h2>Reservasi kamar tercatat</h2>
      <p>Simpan kode booking. Gunakan kode ini dan email pemesanan untuk membuka reservasi.</p>
      <p class="hint" role="status" id="bookingEmailStatus">${res.emailStatus==='accepted'?'Email konfirmasi telah diterima layanan pengiriman. Periksa kotak masuk atau spam.':res.emailStatus==='failed'?'Reservasi tetap berhasil, tetapi email belum dapat dikirim. Simpan kode di bawah.':res.emailStatus==='not_configured'?'Pengiriman email belum aktif. Simpan kode di bawah.':'Status email belum dapat dikonfirmasi. Simpan kode di bawah.'}</p>
      <div class="code-box"><b>${esc(res.bookingId)}</b><button class="copy" id="copyCode">Salin</button></div>
      <p class="hint">Jaga kerahasiaan kode booking Anda.</p>
      <div class="summary">
        <div><span>Tamu</span><b>${esc(name)}</b></div>
        <div><span>Email</span><b style="overflow-wrap:anywhere">${esc(email)}</b></div>
        <div><span>Kamar</span><b>${esc(r.roomType)} · ${esc(r.hotelName)}</b></div>
        <div><span>Menginap</span><b>${fmtDate(stay.checkIn)} – ${fmtDate(stay.checkOut)}</b></div>
        <div><span>Rencana pembayaran</span><b>${esc(PAYMENT_METHOD_LABEL[res.paymentMethod] || "Belum ditentukan")}</b></div>
        <div><span>Status pembayaran</span><b>Belum dibayar</b></div>
        <div class="tot"><span>Tagihan kamar</span><span>${rupiah(res.totalPrice)}</span></div>
      </div>
      <div class="checkout-pay-next"><h3>Lanjutkan pembayaran</h3>
        <div class="checkout-cost"><div class="checkout-cost-line"><span>Kamar</span><b>${rupiah(res.totalPrice)}</b></div>
        ${includeRental?`<div class="checkout-cost-line"><span>Rental</span><b>${rupiah(rental.totalPrice)}</b></div>`:''}
        ${includeWisata?`<div class="checkout-cost-line"><span>Tiket wisata</span><b>${rupiah(selectedAddon.total)}</b></div>`:''}
        <div class="checkout-cost-due"><span>Total pembayaran</span><strong>${rupiah(totalDue)}</strong></div></div>
        <p>Pembayaran simulasi; status tiap layanan dikonfirmasi oleh provider masing-masing.</p>
        ${paymentOptions.rental&&!includeRental&&rental?.paymentState!=='paid'?'<p>Rental belum terkonfirmasi, sehingga belum masuk tagihan. Periksa status reservasi sebelum membayar.</p>':''}
        <div class="btns">${payBtnHtml}</div></div>
      ${selectedAddon ? `<div class="booking-added-plan">
        <b>Rencana wisata (belum dipesan)</b>
        <p>${esc(selectedAddon.name)} · ${esc(selectedAddon.visitDate)} · ${selectedAddon.qty} tiket</p>
        <div><span>Perkiraan tiket</span><b>${rupiah(selectedAddon.total)}</b></div>
        <small>${includeWisata?'Tiket masuk total pembayaran setelah kuota dan harga dikonfirmasi.':'Tiket belum dipesan/dibayar dan tidak masuk total pembayaran saat ini.'}</small>
        <button type="button" class="btn btn-light btn-block" id="paySelectedWisata">Pesan &amp; bayar tiket (simulasi)</button>
      </div>` : ''}
      ${rentalInteropMarkup(res.rentalInterop)}
      ${paymentOptions.origin?'':partnerPanelMarkup(!!res.rentalInterop)}
      <button class="btn btn-light btn-block" data-close>Tutup</button>
    </div>`, true);
  $('#copyCode').onclick = () => navigator.clipboard?.writeText(res.bookingId).then(() => toast('Kode booking disalin'));
  $('#goManage').onclick = () => { closeModal(); lookup(res.bookingId, email, true); };
  $('#payRoomNow').onclick = () => {
    const b={...res,payment:{method:res.paymentMethod,status:'unpaid'},hotelId:r.hotelId,checkIn:stay.checkIn,checkOut:stay.checkOut};
    if(combined)openCombinedPayment(b,email,{rental:includeRental,wisata:includeWisata?selectedAddon:null});
    else openRoomPayment(b,email);
  };
  bindRentalPay(panel,res,email);
  const ticket=$('#paySelectedWisata');if(ticket)ticket.onclick=()=>openWisataCheckout({bookingId:res.bookingId,hotelId:r.hotelId,checkIn:stay.checkIn,checkOut:stay.checkOut},email,selectedAddon);
  if(!paymentOptions.origin)mountPartnerInterests(panel.querySelector('.partner-interests'),stay,r.hotelId,res.bookingId,email,{vehicle:selectedVehicle,wisata:selectedAddon?[{id:String(selectedAddon.destinationId),name:selectedAddon.name,visitDate:selectedAddon.visitDate}]:[]},!!res.rentalInterop);
}

// ---------- Manage booking ----------
function renderRecent() {
  const list=store.get();
  $('#recentBookings').innerHTML=list.length
    ? 'Booking Anda di perangkat ini: '+list.map(b=>`<button data-id="${esc(b.id)}">${esc(b.id)}</button>`).join('')
    : '';
}
$('#recentBookings').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  $('#lookupId').value=b.dataset.id;$('#lookupResult').replaceChildren();$('#lookupEmail').focus();
});
$('#lookupForm').addEventListener('submit',e=>{
  e.preventDefault();lookup($('#lookupId').value.trim().toUpperCase(),$('#lookupEmail').value.trim(),false);
});
let lookupSequence=0;
async function lookup(id,email,scroll) {
  const sequence=++lookupSequence;
  $('#lookupId').value=id;$('#lookupEmail').value=email;
  const out=$('#lookupResult');out.textContent='Memeriksa reservasi…';
  try {
    const b=await api('/hotel-bookings/'+encodeURIComponent(id),{headers:bookingHeaders(email)});
    if(sequence!==lookupSequence)return;
    out.innerHTML=bookingCard(b);
    bindBookingActions(b,email);
  } catch(e) {
    if(sequence!==lookupSequence)return;
    out.innerHTML='<div class="err-box">'+esc(e.code==='RATE_LIMIT'?e.message:'Kode booking atau email tidak sesuai. Jika reservasi lama belum memiliki email, hubungi staf.')+'</div>';
  }
  if(scroll)$('#manage').scrollIntoView({behavior:'smooth'});
}

function statusBadges(b) {
  const ST = { confirmed: ['badge-ok', 'Tercatat'], checked_in: ['badge-brand', 'Sedang menginap'], checked_out: ['badge-muted', 'Selesai'], cancelled: ['badge-bad', 'Dibatalkan'] };
  const [cls0, lab] = ST[b.status] || ['badge-muted', b.status];
  const st = `<span class="badge ${cls0}">${lab}</span>`;
  const p = b.payment.status;
  const cls = p === 'paid' ? 'badge-ok' : p === 'unpaid' ? 'badge-warn' : 'badge-brand';
  return st + ` <span class="badge ${cls}">${PAY_LABEL[p] || p}</span>`;
}

function bookingCard(b) {
  const c = b.cancellation;
  let notice = '';
  if (b.status === 'cancelled') {
    notice = b.payment.refundAmount > 0
      ? `<div class="notice notice-ok">${ICON.check}<div>Pencatatan dibatalkan. Nilai pengembalian <b>${rupiah(b.payment.refundAmount)}</b> hanyalah catatan sistem; tidak ada transfer uang.</div></div>`
      : `<div class="notice notice-bad">${ICON.info}<div>Booking dibatalkan${b.payment.paidAmount > 0 ? ' tanpa refund sesuai kebijakan pembatalan' : ''}.</div></div>`;
  } else if (c.allowed) {
    const tone = c.refundPercent === 100 ? 'info' : c.refundPercent === 50 ? 'warn' : 'bad';
    notice = `<div class="notice notice-${tone}">${ICON.info}<div>${b.payment.paidAmount > 0
      ? `Jika dibatalkan hari ini, refund <b>${c.refundPercent}%</b> (${rupiah(c.refundAmount)}).`
      : 'Booking belum dibayar, pembatalan tidak dikenai biaya.'} ${c.daysBeforeCheckIn > 0 ? `Check-in ${c.daysBeforeCheckIn} hari lagi.` : ''}</div></div>`;
  }
  const payLine = b.status === 'cancelled'
    ? `<div><small>Catatan pengembalian</small><div class="amount">${rupiah(b.payment.refundAmount)}</div></div>`
    : b.payment.status === 'paid'
      ? `<div><small>Catatan pembayaran (bukan transaksi)</small><div class="amount">${rupiah(b.payment.paidAmount)}</div></div>`
      : `<div><small>Perkiraan biaya</small><div class="amount">${rupiah(b.totalPrice)}</div><small>${esc(PAYMENT_METHOD_LABEL[b.payment.method] || "Metode belum dipilih")} · Belum dibayar</small></div>`;
  const actions = b.originBasket ? '<button class="btn btn-primary" id="actOriginStatus">Lihat invoice dan bukti pemesanan</button>' : b.originCheckout ? (b.status==='confirmed'? (b.payment.status==='unpaid'?'<button class="btn btn-light" id="actPayRoom">Bayar kamar saja (simulasi)</button>':'')+(c.allowed?'<button class="btn btn-ghost" id="actCancel">Batalkan kamar</button>':''):'') : b.status === 'confirmed' ? `
      ${b.payment.status==='unpaid'&&b.rentalInterop?.state==='RESERVED'&&b.rentalInterop.voucher?.paymentState!=='paid'&&b.rentalInterop.voucher?'<button class="btn btn-primary" id="actPayAll">Bayar kamar &amp; rental · '+rupiah(b.totalPrice+b.rentalInterop.voucher.totalPrice)+'</button>':''}
      ${b.payment.status==='unpaid'?'<button class="btn btn-light" id="actPayRoom">Bayar kamar saja (simulasi)</button>':''}
      <button class="btn btn-light" id="actPayWisata">Pesan &amp; bayar tiket wisata</button>
      ${c.allowed ? '<button class="btn btn-ghost" id="actCancel" style="color:var(--bad);border-color:var(--bad)">Batalkan booking</button>' : ''}` : '';
  return `
    <div class="bk">
      <div class="bk-top">
        <img src="${esc(b.roomImageUrl || PLACEHOLDER)}" alt="">
        <div class="bk-main">
          <div class="bk-code"><b>${esc(b.bookingId)}</b>${statusBadges(b)}</div>
          <h3>${esc(b.roomType)} Room · ${esc(b.hotelName)}</h3>
          <div class="sub">Dipesan ${fmtDate(b.createdAt.slice(0, 10))}</div>
        </div>
      </div>
      <div class="bk-grid">
        <div><small>Tamu</small><b>${esc(b.guestName)}</b></div>
        <div><small>Menginap</small><b>${fmtDate(b.checkIn)} – ${fmtDate(b.checkOut)}</b></div>
        <div><small>Lama inap</small><b>${b.nights} malam</b></div>
        <div><small>Jumlah tamu</small><b>${b.guests} orang</b></div>
      </div>
      <div class="bk-pay">${payLine}<div class="bk-actions">${actions}</div></div>
      ${b.originBasket?'<p class="hint">Status kamar tidak mewakili seluruh pesanan. Periksa rincian dan bukti pemesanan tiap layanan.</p>':notice}
      ${b.originBasket?'':rentalInteropMarkup(b.rentalInterop,b.status==='confirmed'&&!b.originCheckout)}
      ${!b.originBasket&&!b.originCheckout&&b.status==='confirmed'&&b.checkIn>=isoOffset(0)?partnerPanelMarkup(!!b.rentalInterop):''}
    </div>`;
}

function bindBookingActions(b,email) {
  const origin=$('#actOriginStatus');if(origin)origin.onclick=()=>showOriginReceipt(b.bookingId,email,b.originBasket);
  const all=$('#actPayAll');if(all)all.onclick=()=>openCombinedPayment(b,email,{rental:true,wisata:null});
  const pay=$('#actPayRoom');if(pay)pay.onclick=()=>openRoomPayment(b,email);
  bindRentalPay($('#lookupResult'),b,email);
  const ticket=$('#actPayWisata');if(ticket)ticket.onclick=()=>openWisataCheckout(b,email);
  const cancel = $('#actCancel');
  if (cancel) cancel.onclick = () => openCancel(b,email);
  const root=$('#lookupResult .partner-interests');
  if(root)mountPartnerInterests(root,{checkIn:b.checkIn,checkOut:b.checkOut},b.hotelId,b.bookingId,email,null,!!b.rentalInterop);
}

function bindRentalPay(root,b,email){
  const button=root?.querySelector('[data-pay-existing-rental]');
  if(!button)return;
  button.onclick=()=>openRentalPayment(b,email);
}
function openRentalPayment(b,email){
  const v=b.rentalInterop?.voucher;if(!v)return;
  const path='/hotel-bookings/'+encodeURIComponent(b.bookingId)+'/rental-pay';
  openModal(`<div class="dialog checkout-payment"><h2>Bayar rental</h2><p>Kode rental: <b>${esc(v.bookingId)}</b></p><div class="refund-box"><small>Tagihan rental · IDR</small><div class="big">${rupiah(v.totalPrice)}</div></div><p>Pembayaran simulasi akan dicatat langsung di JogjaTrans. Tidak ada transfer uang. Tidak membuat reservasi rental baru.</p><form class="form" id="rentalPaymentForm"><label class="interest-check"><input name="consent" type="checkbox" required style="width:18px;height:18px;flex:none"><span>Saya mengonfirmasi pembayaran simulasi rental ini.</span></label><p class="form-error" role="alert" id="rentalPaymentError"></p><button class="btn btn-primary btn-block" type="submit" id="rentalPaymentSubmit">Konfirmasi pembayaran rental</button><button type="button" class="btn btn-light btn-block" id="rentalPaymentBack">Kembali ke reservasi</button></form></div>`,true);
  const form=$('#rentalPaymentForm'),btn=$('#rentalPaymentSubmit'),err=$('#rentalPaymentError');
  const back=()=>{closeModal();lookup(b.bookingId,email,true);};
  $('#rentalPaymentBack').onclick=back;
  form.onsubmit=async e=>{
    e.preventDefault();if(btn.disabled||!form.elements.consent.checked)return;
    btn.disabled=true;err.textContent='';
    try{
      const result=await api(path,{method:'POST',headers:{'Content-Type':'application/json',...bookingHeaders(email)},body:JSON.stringify({method:'simulated',consent:true,expectedTotalPrice:v.totalPrice})});
      if(!form.isConnected)return;
      if(result.state!=='RESERVED'||result.voucher?.paymentState!=='paid'||result.voucher.bookingId!==v.bookingId)throw Error('Status pembayaran belum dapat dipastikan.');
      openModal(`<div class="dialog checkout-payment"><h2>Pembayaran rental tercatat</h2><p>Kode rental: ${esc(v.bookingId)}</p><div class="refund-box"><small>Total rental</small><div class="big">${rupiah(result.voucher.totalPrice)}</div></div><p>Status terverifikasi dari JogjaTrans. Tidak ada transfer uang melalui JogjaStay.</p><button class="btn btn-primary btn-block" id="rentalReceiptBack">Kembali ke reservasi</button></div>`,true);
      $('#rentalReceiptBack').onclick=back;
    }catch(e){if(form.isConnected){err.textContent=e.message;btn.disabled=false;btn.textContent='Periksa dan coba lagi';}}
  };
}

async function openWisataCheckout(b,email,initial=null){
  const path='/hotel-bookings/'+encodeURIComponent(b.bookingId)+'/wisata-checkout',headers=bookingHeaders(email);
  openModal(`<div class="dialog"><h2>Pesan dan bayar tiket wisata</h2><p id="ticketCheckoutMessage" role="status">Memeriksa kesiapan provider Wisata Jogja…</p><div id="ticketCheckoutBody"></div><button class="btn btn-light btn-block" id="ticketCheckoutBack">Kembali ke reservasi</button></div>`,true);
  const msg=$('#ticketCheckoutMessage'),body=$('#ticketCheckoutBody');
  $('#ticketCheckoutBack').onclick=()=>{closeModal();lookup(b.bookingId,email,true);};
  function renderState(checkout){
    if(!checkout||!body.isConnected)return false;
    const v=checkout.voucher;
    if(checkout.state==='PAID'&&v){
      msg.textContent='Pembayaran simulasi tiket tercatat pada Wisata Jogja.';
      body.innerHTML='<div class="refund-box"><b>Kode tiket: '+esc(v.code)+'</b><p>'+esc(v.destinationName)+' · '+esc(v.visitDate)+' · '+esc(v.quantity)+' tiket</p><div class="big">'+rupiah(v.totalPrice)+'</div><small>Tidak ada uang yang berpindah. Reservasi kamar dan tiket tetap independen.</small></div>';
      return true;
    }
    if(checkout.state==='FAILED'){msg.textContent='Pemesanan tiket tidak berhasil. Tidak ada pembayaran baru yang boleh diklaim. Hubungi staf untuk memeriksa sebelum membuat pesanan lain.';body.replaceChildren();return true;}
    return false;
  }
  try{
    const status=await api(path,{headers});
    if(!body.isConnected||renderState(status.checkout))return;
    if(!status.bookingAvailable){msg.textContent='Pemesanan dan pembayaran wisata langsung belum siap di provider. Reservasi kamar tidak terpengaruh. Tidak ada tiket atau pembayaran yang dibuat.';return;}
    const saved=status.checkout?.selection;
    const rec=saved?null:await api('/hotels/'+encodeURIComponent(b.hotelId)+'/recommendations');
    if(!body.isConnected)return;
    const items=Array.isArray(rec?.destinations)?rec.destinations:[];
    const options=items.map(d=>'<option value="'+esc(d.wisataId)+'">'+esc(d.name)+'</option>').join('');
    msg.textContent=saved?'Lanjutkan pemeriksaan pesanan yang sama.':'Pilih tiket dan cek harga dari Wisata Jogja. Pembayaran dilakukan di sini secara simulasi.';
    body.innerHTML=`<form class="form" id="ticketDirectForm">
      ${saved?`<p>Destinasi #${esc(saved.destinationId)} · ${esc(saved.visitDate)} · ${esc(saved.qty)} tiket</p>`:`<label class="field"><span>Destinasi</span><select name="destination" required><option value="">Pilih wisata</option>${options}</select></label>
      <label class="field"><span>Tanggal kunjungan</span><input name="visit" type="date" required min="${esc(b.checkIn)}" max="${esc(addDays(b.checkOut,-1))}" value="${esc(initial?.visitDate||b.checkIn)}"></label>
      <label class="field"><span>Jumlah tiket</span><input type="number" name="qty" min="1" max="20" required value="${esc(initial?.qty||1)}"></label><button class="btn btn-light" type="button" id="ticketDirectQuote">Cek harga &amp; ketersediaan</button>`}
      <div id="ticketDirectAmount"></div>
      <label class="interest-check"><input type="checkbox" name="consent" required style="width:18px;height:18px;flex:none"><span>Saya setuju data kontak reservasi dikirim ke Wisata Jogja untuk reservasi tiket dan konfirmasi pembayaran simulasi.</span></label>
      <div class="form-error" role="alert" id="ticketDirectError"></div>
      <button type="submit" class="btn btn-primary" id="ticketDirectSubmit" disabled>Konfirmasi tiket &amp; pembayaran simulasi</button></form>`;
    const form=$('#ticketDirectForm'),btn=$('#ticketDirectSubmit'),err=$('#ticketDirectError'),amount=$('#ticketDirectAmount');
    let quote=saved||null,sequence=0,submitted=false;
    const update=()=>{amount.textContent=quote?'Total tiket: '+rupiah(quote.expectedTotalPrice)+' (simulasi)':'Cek harga terlebih dahulu.';btn.disabled=!quote;};
    if(!saved){
      if(initial?.destinationId)form.elements.destination.value=String(initial.destinationId);
      const check=$('#ticketDirectQuote');
      for(const field of [form.elements.destination,form.elements.visit,form.elements.qty])field.addEventListener('input',()=>{sequence++;quote=null;check.disabled=false;update();});
      check.onclick=async()=>{
        if(!form.elements.destination.reportValidity()||!form.elements.visit.reportValidity()||!form.elements.qty.reportValidity())return;
        const n=++sequence,destinationId=form.elements.destination.value,visitDate=form.elements.visit.value,qty=Number(form.elements.qty.value);
        quote=null;update();check.disabled=true;err.textContent='';
        try{
          const q=await api('/wisata/destinations/'+encodeURIComponent(destinationId)+'/availability?'+new URLSearchParams({date:visitDate,qty:String(qty)}));
          if(n!==sequence||!form.isConnected)return;
          if(!q.available||!Number.isSafeInteger(q.total))throw Error('Kuota atau harga tidak tersedia.');
          quote={destinationId,visitDate,qty,expectedTotalPrice:q.total};update();
        }catch(e){if(n===sequence&&form.isConnected)err.textContent=e.message;}
        finally{if(n===sequence&&form.isConnected)check.disabled=false;}
      };
    }
    update();
    form.onsubmit=async e=>{
      e.preventDefault();if(!quote||btn.disabled||!form.elements.consent.checked)return;
      btn.disabled=true;err.textContent='';const payload={...quote,consent:true};
      // After any attempt, the selected destination/date/quantity must stay fixed until reconciled.
      submitted=true;
      for(const control of form.querySelectorAll('input:not([name=consent]),select,#ticketDirectQuote'))control.disabled=true;
      try{
        const out=await api(path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
        if(!form.isConnected||renderState(out))return;
        err.textContent='Status tiket belum pasti. Periksa pesanan yang sama, jangan membuat pesanan baru.';
      }catch(e){
        if(!form.isConnected)return;
        err.textContent=e.message;
        if(e.code==='OFFER_CHANGED'&&!saved){
          const current=await api(path,{headers}).catch(()=>null);
          if(current&&!current.checkout){submitted=false;quote=null;for(const control of form.querySelectorAll('input:not([name=consent]),select,#ticketDirectQuote'))control.disabled=false;update();return;}
        }
      }
      if(form.isConnected){btn.disabled=false;btn.textContent=submitted?'Periksa dan coba pesanan yang sama':'Konfirmasi tiket';}
    };
  }catch(e){if(msg.isConnected)msg.textContent=e.message;}
}

// One confirmation, independent provider results; do not claim atomic payment.
function openOriginPayment(b,email,items,catalogBaseline=null,review=null){
  const base='/hotel-bookings/'+encodeURIComponent(b.bookingId),headers=bookingHeaders(email);
  const total=b.totalPrice+items.reduce((n,i)=>n+i.expectedTotalPrice,0);
  openModal('<div class="dialog checkout-payment"><h2>Review dan bayar pesanan</h2><p>Kode kamar: '+esc(b.bookingId)+'</p><div class="checkout-cost"><div class="checkout-cost-line"><span>Kamar</span><b>'+rupiah(b.totalPrice)+'</b></div>'+items.map(i=>'<div class="checkout-cost-line"><span>'+esc(i.label)+'</span><b>'+rupiah(i.expectedTotalPrice)+'</b></div>').join('')+'<div class="checkout-cost-due"><span>Total simulasi</span><strong>'+rupiah(total)+'</strong></div></div><form id="originPayForm" class="form"><p>Semua hold harus berhasil sebelum pembayaran. Tidak ada uang nyata.</p>'+(review?'<p class="hint">Total sebelumnya: '+rupiah(review.totalPrice)+'. Total baru: '+rupiah(total)+'. Anda meninjau ulang keranjang yang belum dibayar; '+(items.length?'layanan tidak terpilih tidak ditagih.':'lanjut hanya dengan kamar.')+'</p>':'')+'<label class="interest-check"><input name="consent" type="checkbox" required><span>Saya menyetujui satu pembayaran simulasi dan pengiriman data kontak untuk layanan ini.</span></label><p class="form-error" id="originPayError" role="alert"></p><button id="originPayBtn" class="btn btn-primary btn-block" type="submit">Konfirmasi pembayaran</button><button id="originPayBack" class="btn btn-light btn-block" type="button">Kelola reservasi</button></form></div>',true);
  const form=$('#originPayForm'),btn=$('#originPayBtn'),err=$('#originPayError');
  $('#originPayBack').onclick=()=>{closeModal();lookup(b.bookingId,email,true);};
  const payload={method:b.paymentMethod,consent:true,addons:items.map(({label,...i})=>i),...(review?{retryFrom:review.reviewToken,reviewConsent:true}:{})};
  let attempted=false,invalidated=false;
  form.onsubmit=async e=>{e.preventDefault();if(btn.disabled||invalidated||!form.elements.consent.checked)return;btn.disabled=true;err.textContent='';
    if(!attempted&&catalogBaseline){
      try{
        const latest=await api('/interop/origin/catalog-revisions');
        if(!form.isConnected)return;
        if(latest.enabled===true&&items.some(i=>latest.revisions?.[i.provider]!==catalogBaseline[i.provider])){
          invalidated=true;form.elements.consent.checked=false;form.elements.consent.disabled=true;
          err.textContent='Katalog layanan berubah. Pembayaran belum dilakukan. Kelola reservasi untuk meninjau ulang pilihan.';
          return;
        }
      }catch{/* Provider holds still validate authoritative price and stock. */}
    }
    if(!form.isConnected)return;
    attempted=true;
    try{const result=await api(base+'/origin-checkout',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});if(form.isConnected)showOriginReceipt(b.bookingId,email,result);}
    catch(e){try{const result=await api(base+'/origin-checkout',{headers});if(result.order){if(form.isConnected)showOriginReceipt(b.bookingId,email,result);return;}}catch{}if(form.isConnected){err.textContent=e.message+' Periksa status pesanan yang sama sebelum membayar lagi.';btn.disabled=false;}}
  };
}
function showOriginReceipt(id,email,result){
  const order=result?.order;if(!order){toast('Status keranjang belum tersedia.',false);return;}
  const complete=result.status==='CONFIRMED'&&order.paymentState==='paid'&&result.addons.every(i=>i.state==='CONFIRMED'&&i.paymentState==='paid'&&i.voucher?.code);
  const rows=result.addons.map(i=>'<div class="checkout-cost-line"><span>'+esc(i.provider)+'<small>'+esc(i.state)+' · '+esc(i.paymentState)+'</small>'+(i.state==='CONFIRMED'&&i.paymentState==='paid'&&i.voucher?.code?'<small>Kode bukti pemesanan: '+esc(i.voucher.code)+'</small>':'')+'</span><b>'+rupiah(i.totalPrice)+'</b></div>').join('');
  openModal('<div class="dialog checkout-payment"><h2>'+(complete?'Seluruh layanan terkonfirmasi':order.paymentState==='paid'?'Pembayaran tercatat · layanan belum lengkap':'Pesanan belum dibayar')+'</h2><p>Kode kamar: '+esc(id)+'</p><p>Status: '+esc(result.status)+'</p><div class="checkout-cost"><div class="checkout-cost-line"><span>Kamar</span><b>'+rupiah(order.roomTotal)+'</b></div>'+rows+'<div class="checkout-cost-due"><span>Total keranjang</span><strong>'+rupiah(order.totalPrice)+'</strong></div><p>Alokasi terverifikasi: '+rupiah(order.allocatedTotal)+' · Menunggu: '+rupiah(order.pendingAllocation)+'</p></div>'+(order.paymentReference?'<p>Referensi pembayaran: '+esc(order.paymentReference)+'</p>':'')+(!complete?'<p>Jangan buat pembayaran baru jika status belum pasti.</p>':'')+(!complete&&order.recoveryAvailable&&!['REVIEW_REQUIRED','CANCELLED','CANCEL_PENDING'].includes(result.status)?'<button id="originReconcile" class="btn btn-light btn-block">Periksa status provider</button>':'')+'<button id="originReceiptBack" class="btn btn-primary btn-block">Kelola reservasi</button></div>',true);
  const refundable=result.addons.filter(i=>i.refundEligible===true);
  const back=$('#originReceiptBack');
  if(result.status==='REVIEW_REQUIRED'&&order.paymentState==='unpaid'&&order.reviewToken){
    const review=document.createElement('section');review.className='checkout-cost';
    const heading=document.createElement('h3');heading.textContent='Tinjau ulang pesanan yang belum dibayar';review.append(heading);
    const note=document.createElement('p');note.textContent='Hold lama telah dilepas atau ditolak. Pilih layanan yang ingin ditahan kembali; jika harga atau stok berubah lagi, pembayaran tetap dihentikan. Layanan yang tidak dipilih tidak ditagih.';review.append(note);
    const choices=[];
    for(const item of result.addons){
      const row=document.createElement('label');row.className='interest-check';
      const label=document.createElement('span');label.textContent=item.provider+' · '+rupiah(item.totalPrice)+(Number.isSafeInteger(item.observedTotalPrice)?' → '+rupiah(item.observedTotalPrice):'')+' · '+(item.errorCode==='NOT_AVAILABLE'?'Tidak tersedia':item.errorCode==='OFFER_CHANGED'?'Harga berubah':item.errorCode||item.state);
      if(item.reviewSelection){const cb=document.createElement('input');cb.type='checkbox';cb.checked=item.errorCode!=='OFFER_CHANGED'&&item.errorCode!=='HOLD_EXPIRED';row.append(cb);choices.push({cb,item});}
      row.append(label);review.append(row);
    }
    const total=document.createElement('p');const update=()=>{total.textContent='Total revisi: '+rupiah(order.roomTotal+choices.filter(x=>x.cb.checked).reduce((n,x)=>n+x.item.reviewSelection.expectedTotalPrice,0));};choices.forEach(x=>x.cb.onchange=update);update();review.append(total);
    const next=document.createElement('button');next.type='button';next.className='btn btn-light btn-block';next.textContent='Review perubahan / lanjut tanpa add-on';
    next.onclick=()=>{const selected=choices.filter(x=>x.cb.checked).map(({item})=>({...item.reviewSelection,label:item.provider}));openOriginPayment({bookingId:id,totalPrice:order.roomTotal,paymentMethod:order.reviewMethod},email,selected,null,order);};
    review.append(next);back.before(review);
  }
  if(order.refundedTotal>0){const note=document.createElement('p');note.textContent='Refund simulasi: '+rupiah(order.refundedTotal)+' · Neto dibayar: '+rupiah(order.netPaid);back.before(note);}
  for(const item of result.addons.filter(i=>i.refund)){const note=document.createElement('p');note.textContent='Refund '+item.provider+': '+rupiah(item.refund.amount)+' · '+item.refund.reference;back.before(note);}
  if(refundable.length){const btn=document.createElement('button');btn.className='btn btn-light btn-block';btn.textContent='Refund simulasi layanan gagal';back.before(btn);btn.onclick=async()=>{if(!confirm('Catat refund simulasi untuk layanan gagal yang tidak teralokasi? Kamar dan layanan terkonfirmasi tetap berlaku.'))return;btn.disabled=true;try{const out=await api('/hotel-bookings/'+encodeURIComponent(id)+'/origin-refund',{method:'POST',headers:{'Content-Type':'application/json',...bookingHeaders(email)},body:JSON.stringify({consent:true,itemIds:refundable.map(i=>i.itemId)})});showOriginReceipt(id,email,out);}catch(e){toast(e.message,false);btn.disabled=false;}};}
  const cancellable=result.addons.filter(i=>i.cancelEligible===true);
  if(cancellable.length||order.cancelAllEligible){
    const pane=document.createElement('section');pane.className='checkout-cost';
    const heading=document.createElement('h3');heading.textContent='Pembatalan dan refund simulasi';pane.append(heading);
    const note=document.createElement('p');note.textContent='Nominal refund add-on mengikuti kebijakan penyedia dan hanya dicatat setelah ada bukti. Pembatalan tidak dapat dibatalkan kembali.';pane.append(note);
    const selected=[];
    for(const line of cancellable){
      const label=document.createElement('label');label.className='interest-check';
      const cb=document.createElement('input');cb.type='checkbox';const name=document.createElement('span');
      name.textContent=line.provider+' · '+rupiah(line.totalPrice)+(line.cancellationState?' · '+line.cancellationState:'');
      label.append(cb,name);pane.append(label);selected.push({cb,line});
    }
    const action=async(btn,path,body)=>{btn.disabled=true;try{const out=await api('/hotel-bookings/'+encodeURIComponent(id)+path,{method:'POST',headers:{'Content-Type':'application/json',...bookingHeaders(email)},body:JSON.stringify(body)});showOriginReceipt(id,email,out);}catch(e){toast(e.message,false);btn.disabled=false;}};
    if(selected.length){const btn=document.createElement('button');btn.type='button';btn.className='btn btn-light btn-block';btn.textContent='Batalkan layanan terpilih';
      btn.onclick=()=>{const itemIds=selected.filter(x=>x.cb.checked).map(x=>x.line.itemId);if(!itemIds.length){toast('Pilih layanan terlebih dahulu.',false);return;}if(confirm('Batalkan layanan terpilih? Refund mengikuti kebijakan masing-masing provider.'))void action(btn,'/origin-cancel',{consent:true,itemIds});};pane.append(btn);}
    if(order.cancelAllEligible){const btn=document.createElement('button');btn.type='button';btn.className='btn btn-light btn-block';btn.textContent='Batalkan seluruh pesanan';
      const estimate=document.createElement('p');estimate.textContent='Estimasi refund kamar: '+rupiah(order.primaryRefundEstimate)+'. Refund add-on mengikuti kebijakan provider.';pane.append(estimate);
      btn.onclick=()=>{if(confirm('Batalkan kamar dan semua layanan tersisa? Estimasi refund kamar '+rupiah(order.primaryRefundEstimate)+'. Refund add-on mengikuti kebijakan provider.'))void action(btn,'/origin-cancel-all',{consent:true,cancelAll:true});};pane.append(btn);}
    back.before(pane);
  }
  $('#originReceiptBack').onclick=()=>{closeModal();lookup(id,email,true);};
  const retry=$('#originReconcile');if(retry)retry.onclick=async()=>{retry.disabled=true;try{const d=await api('/hotel-bookings/'+encodeURIComponent(id)+'/origin-reconcile',{method:'POST',headers:bookingHeaders(email)});showOriginReceipt(id,email,d);}catch(e){toast(e.message,false);retry.disabled=false;}};
}
function openCombinedPayment(b,email,{rental=false,wisata=null}={}){
  const v=b.rentalInterop?.voucher,base='/hotel-bookings/'+encodeURIComponent(b.bookingId),headers=bookingHeaders(email);
  const rows=[{id:'room',label:'Kamar',amount:b.totalPrice,paid:b.payment?.status==='paid'}];
  if(rental&&v)rows.push({id:'rental',label:'Rental · '+v.vehicleId,amount:v.totalPrice,paid:v.paymentState==='paid'});
  if(wisata)rows.push({id:'wisata',label:'Tiket '+wisata.name,amount:wisata.total,paid:false});
  const methods=Object.entries(PAYMENT_METHOD_LABEL).map(([key,label])=>'<option value="'+esc(key)+'" '+(key===b.payment?.method?'selected':'')+'>'+esc(label)+'</option>').join('');
  openModal(`<div class="dialog checkout-payment"><div class="checkout-progress"><span>1. Pesanan ✓</span><span aria-current="step">2. Pembayaran</span><span>3. Bukti</span></div>
    <h2>Bayar pesanan</h2><p>Kode reservasi: <b>${esc(b.bookingId)}</b></p><div id="combinedCost" class="checkout-cost" aria-live="polite"></div>
    <form class="form" id="combinedPaymentForm"><label class="field"><span>Metode pembayaran simulasi kamar</span><select name="method" required>${methods}</select></label>
    <p class="hint">Rental dan tiket dicatat sebagai pembayaran simulasi pada provider masing-masing. Tidak ada uang yang berpindah.</p>
    <label class="interest-check"><input name="consent" type="checkbox" required><span>Saya mengonfirmasi pembayaran simulasi semua layanan dalam tagihan ini.${wisata?' Saya juga setuju data kontak pemesanan dikirim ke Wisata Jogja untuk reservasi tiket.':''}</span></label>
    <p id="combinedPaymentError" class="form-error" role="alert"></p><button type="submit" id="combinedPaymentSubmit" class="btn btn-primary btn-block">Konfirmasi pembayaran</button>
    <button type="button" id="combinedPaymentBack" class="btn btn-light btn-block">Kembali ke reservasi</button></form></div>`,true);
  const form=$('#combinedPaymentForm'),btn=$('#combinedPaymentSubmit'),err=$('#combinedPaymentError'),back=$('#combinedPaymentBack'),cost=$('#combinedCost');
  back.onclick=()=>{closeModal();lookup(b.bookingId,email,true);};
  const post=(path,body)=>api(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  function render(){
    const due=rows.filter(x=>!x.paid).reduce((s,x)=>s+x.amount,0);
    cost.innerHTML=rows.map(x=>'<div class="checkout-cost-line"><span>'+esc(x.label)+'<small>'+(x.paid?'Pembayaran tercatat':'Belum dibayar')+'</small></span><b>'+rupiah(x.amount)+'</b></div>').join('')+'<div class="checkout-cost-due"><span>Total belum dibayar</span><strong>'+rupiah(due)+'</strong></div>';
    btn.textContent=due?'Konfirmasi pembayaran · '+rupiah(due):'Lihat bukti pembayaran';
  }
  render();
  form.onsubmit=async e=>{
    e.preventDefault();if(btn.disabled||!form.elements.consent.checked)return;
    btn.disabled=true;back.disabled=true;err.textContent='';const method=form.elements.method.value;form.elements.method.disabled=true;
    try{
      const current=await api(base,{headers});
      if(current.bookingId!==b.bookingId||current.totalPrice!==b.totalPrice||current.status!=='confirmed')throw Error('Reservasi atau harga kamar berubah. Buka ulang reservasi.');
      const room=rows[0];room.paid=current.payment?.status==='paid';if(!room.paid&&current.payment?.status!=='unpaid')throw Error('Status pembayaran kamar tidak dapat diproses.');
      const rr=rows.find(x=>x.id==='rental'),wr=rows.find(x=>x.id==='wisata');
      if(rr){
        const latest=current.rentalInterop?.voucher;
        if(current.rentalInterop?.state!=='RESERVED'||latest?.bookingId!==v.bookingId||latest.totalPrice!==rr.amount)throw Error('Reservasi atau harga rental berubah.');
        rr.paid=latest.paymentState==='paid';
        if(!rr.paid){const cap=await api('/interop/rental/capabilities');if(!cap.paymentAvailable)throw Error('Pembayaran rental belum tersedia. Belum ada pembayaran baru dilakukan.');}
      }
      if(wr){
        const status=await api(base+'/wisata-checkout',{headers}),selection=status.checkout?.selection;
        if(selection&&(String(selection.destinationId)!==String(wisata.destinationId)||selection.visitDate!==wisata.visitDate||selection.qty!==wisata.qty||selection.expectedTotalPrice!==wr.amount))throw Error('Pilihan tiket tersimpan berbeda.');
        if(status.checkout?.state==='FAILED')throw Error('Reservasi tiket gagal. Periksa sebelum membayar.');
        wr.paid=status.checkout?.state==='PAID'&&status.checkout?.voucher?.totalPrice===wr.amount;
        if(!wr.paid&&!status.bookingAvailable)throw Error('Pembayaran wisata belum tersedia. Belum ada pembayaran baru dilakukan.');
      }
      render();
      if(wr&&!wr.paid){
        const out=await post('/wisata-checkout',{destinationId:String(wisata.destinationId),visitDate:wisata.visitDate,qty:wisata.qty,expectedTotalPrice:wr.amount,consent:true});
        if(out.state!=='PAID'||out.voucher?.paymentState!=='paid'||out.voucher.totalPrice!==wr.amount)throw Error('Pembayaran wisata belum dapat dipastikan.');
        wr.paid=true;render();
      }
      if(rr&&!rr.paid){
        const out=await post('/rental-pay',{method:'simulated',consent:true,expectedTotalPrice:rr.amount});
        if(out.state!=='RESERVED'||out.voucher?.paymentState!=='paid'||out.voucher.bookingId!==v.bookingId||out.voucher.totalPrice!==rr.amount)throw Error('Pembayaran rental belum dapat dipastikan.');
        rr.paid=true;render();
      }
      if(!room.paid){
        let paid;try{paid=await post('/pay',{method});}catch(e){paid=await api(base,{headers});if(paid.payment?.status!=='paid')throw e;}
        if(paid.bookingId!==b.bookingId||paid.payment?.status!=='paid'||paid.payment.paidAmount!==room.amount)throw Error('Pembayaran kamar belum dapat dipastikan.');
        room.paid=true;render();
      }
      if(!form.isConnected)return;
      const receipt=rows.map(x=>'<div class="checkout-cost-line"><span>'+esc(x.label)+' · tercatat</span><b>'+rupiah(x.amount)+'</b></div>').join('');
      openModal(`<div class="dialog checkout-payment"><div class="checkout-progress"><span>1. Pesanan ✓</span><span>2. Pembayaran ✓</span><span aria-current="step">3. Bukti</span></div><h2>Pembayaran pesanan tercatat</h2><p>Kode reservasi: ${esc(b.bookingId)}</p><div class="checkout-cost">${receipt}<div class="checkout-cost-due"><span>Total tercatat (simulasi)</span><strong>${rupiah(rows.reduce((s,x)=>s+x.amount,0))}</strong></div></div><p>Semua layanan dalam tagihan ini telah dikonfirmasi. Tidak ada uang yang berpindah.</p><button id="combinedReceiptBack" class="btn btn-primary btn-block">Kelola reservasi</button></div>`,true);
      $('#combinedReceiptBack').onclick=()=>{closeModal();lookup(b.bookingId,email,true);};
    }catch(e){if(form.isConnected){render();err.textContent=e.message+' Status layanan yang sudah tercatat tetap berlaku. Gunakan tombol yang sama untuk memeriksa dan melanjutkan sisa pembayaran.';btn.disabled=false;back.disabled=false;form.elements.method.disabled=false;}}
  };
}

function openRoomPayment(b,email) {
  const methods=Object.entries(PAYMENT_METHOD_LABEL).map(([key,label])=>'<option value="'+esc(key)+'" '+(key===b.payment?.method?'selected':'')+'>'+esc(label)+'</option>').join('');
  openModal(`<div class="dialog checkout-payment"><div class="checkout-progress" aria-label="Tahapan reservasi"><span>1. Pesanan ✓</span><span aria-current="step">2. Pembayaran</span><span>3. Bukti</span></div><h2>Bayar kamar</h2>
    <p>Kode reservasi: <b>${esc(b.bookingId)}</b></p>
    <div class="refund-box"><small>Tagihan kamar (IDR)</small><div class="big">${rupiah(b.totalPrice)}</div></div>
    <p>Ini pembayaran simulasi akademik. Tidak ada transfer uang, QR pembayaran nyata, atau data kartu. Rental dan tiket wisata memiliki status pembayaran masing-masing.</p>
    <form class="form" id="roomPaymentForm">
      <label class="field"><span>Metode pembayaran simulasi</span><select name="method" required>${methods}</select></label>
      <div class="form-error" id="roomPaymentError" role="alert"></div>
      <div class="btns"><button type="button" class="btn btn-light" id="paymentBack">Kembali ke reservasi</button><button type="submit" class="btn btn-primary" id="roomPaymentSubmit">Konfirmasi pembayaran simulasi</button></div>
    </form></div>`,true);
  const goBack=()=>{closeModal();lookup(b.bookingId,email,true);};
  $('#paymentBack').onclick=goBack;
  const form=$('#roomPaymentForm');
  form.onsubmit=async e=>{
    e.preventDefault();
    const btn=$('#roomPaymentSubmit'),err=$('#roomPaymentError'),back=$('#paymentBack');
    if(btn.disabled)return;
    btn.disabled=true;back.disabled=true;form.elements.method.disabled=true;err.textContent='';btn.textContent='Memproses…';
    const path='/hotel-bookings/'+encodeURIComponent(b.bookingId);
    try{
      let paid;
      try{paid=await api(path+'/pay',{method:'POST',headers:{'Content-Type':'application/json',...bookingHeaders(email)},body:JSON.stringify({method:form.elements.method.value})});}
      catch(error){
        // A lost response must not trigger another payment before checking the persisted state.
        try{paid=await api(path,{headers:bookingHeaders(email)});}catch{throw error;}
        if(paid?.payment?.status!=='paid')throw error;
      }
      if(paid?.bookingId!==b.bookingId||paid?.payment?.status!=='paid')throw Error('Pembayaran belum dapat dipastikan. Periksa kembali reservasi.');
      if(!form.isConnected)return;
      openModal(`<div class="dialog checkout-payment"><div class="checkout-progress" aria-label="Tahapan reservasi"><span>1. Pesanan ✓</span><span>2. Pembayaran ✓</span><span aria-current="step">3. Bukti</span></div><div class="check">${ICON.check}</div><h2>Pembayaran kamar tercatat</h2>
        <p>Kode reservasi: <b>${esc(paid.bookingId)}</b></p>
        <div class="refund-box"><small>Jumlah pembayaran simulasi</small><div class="big">${rupiah(paid.payment.paidAmount)}</div></div>
        <p>Metode: ${esc(PAYMENT_METHOD_LABEL[paid.payment.method]||paid.payment.method)}. Tidak ada uang yang berpindah.</p>
        <button class="btn btn-primary btn-block" id="paymentReceiptBack">Kelola reservasi</button></div>`,true);
      $('#paymentReceiptBack').onclick=goBack;
    }catch(error){if(form.isConnected){err.textContent=error.message;btn.disabled=false;back.disabled=false;form.elements.method.disabled=false;btn.textContent='Periksa dan coba lagi';}}
  };
}

function openCancel(b,email) {
  const c = b.cancellation, paid = b.payment.paidAmount > 0;
  openModal(`
    <div class="dialog">
      <h2>Batalkan booking?</h2>
      <p>${esc(b.bookingId)} · ${fmtDate(b.checkIn)} – ${fmtDate(b.checkOut)}</p>
      <div class="refund-box">
        ${paid ? `<small>Estimasi refund (${c.refundPercent}%)</small><div class="big">${rupiah(c.refundAmount)}</div>
          <div class="meter"><i style="width:${c.refundPercent}%;${c.refundPercent < 100 ? 'background:var(--warn)' : ''}"></i></div>
          <small>dari ${rupiah(b.payment.paidAmount)} yang sudah dibayar</small>`
        : '<b>Booking belum dibayar</b><br><small>Tidak ada biaya pembatalan.</small>'}
      </div>
      <label class="field form"><span>Alasan (opsional)</span>
        <select id="cancelReason"><option>Rencana perjalanan berubah</option><option>Menemukan akomodasi lain</option><option>Salah pilih tanggal/kamar</option><option>Lainnya</option></select>
      </label>
      <p class="hint" style="font-size:.8rem;color:var(--muted)">${esc(c.policy)}</p>
      <div class="form-error" id="cancelErr"></div>
      <div class="btns"><button class="btn btn-light" data-close>Kembali</button><button class="btn btn-danger" id="cancelGo">Ya, batalkan</button></div>
    </div>`, true);
  $('#cancelGo').onclick = async () => {
    const btn = $('#cancelGo'); btn.disabled = true; btn.textContent = 'Memproses…';
    try {
      const res = await api(`/hotel-bookings/${b.bookingId}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', ...bookingHeaders(email) }, body: JSON.stringify({ reason: $('#cancelReason').value }) });
      closeModal();
      toast('Pencatatan reservasi dibatalkan');
      lookup(b.bookingId, email, false); loadRooms();
    } catch (e) { $('#cancelErr').textContent = e.message; btn.disabled = false; btn.textContent = 'Coba lagi'; }
  };
}

// ---------- Inbound offer from JogjaTrans ----------
// Only accept public hotel ID and date context. Never import booking tokens, names or phone.
function inboundHotelOffer() {
  const params = new URLSearchParams(location.search);
  const hotelId = params.get('hotelId') || '';
  const checkIn = params.get('checkIn') || '';
  const checkOut = params.get('checkOut') || '';
  const validDay = isRealDay;
  if (checkIn || checkOut) {
    const nights = validDay(checkIn) && validDay(checkOut)
      ? (Date.parse(checkOut + 'T00:00:00Z') - Date.parse(checkIn + 'T00:00:00Z')) / 86400000
      : 0;
    if (nights >= 1 && nights <= 30 && checkIn >= isoOffset(0)) {
      $('#checkIn').value = checkIn;
      $('#checkOut').value = checkOut;
    } else {
      toast('Tanggal dari aplikasi mitra tidak berlaku. Silakan pilih kembali.', false);
    }
  }
  syncDates();
  state.checkIn = $('#checkIn').value;
  state.checkOut = $('#checkOut').value;
  state.guests = +$('#guestCount').value;
  if(hotelId && !/^[A-Za-z0-9_-]{1,40}$/.test(hotelId)) toast('Hotel pilihan mitra tidak tersedia. Pilih hotel lain.', false);
  return /^[A-Za-z0-9_-]{1,40}$/.test(hotelId) ? hotelId : '';
}

// ---------- Init ----------
(async function init() {
  $('#checkIn').value = isoOffset(1); $('#checkOut').value = isoOffset(3);
  const requestedHotelId = inboundHotelOffer();
  renderRecent();
  try {
    await loadHotels();
    if (requestedHotelId) {
      const hotel = state.hotels.find(h => h.hotelId === requestedHotelId);
      if (hotel) {
        setAreaFilter(hotel.city);
        setHotel(hotel.hotelId);
        $('#rooms').scrollIntoView({ behavior: 'smooth' });
      } else {
        toast('Hotel pilihan mitra tidak tersedia. Pilih hotel lain.', false);
      }
    }
  } catch (e) { $('#hotelGrid').innerHTML = `<div class="empty">Gagal memuat hotel: ${esc(e.message)}</div>`; }
  loadRooms();
})();
