# Kontrak API Hotel untuk Tim Itinerary

Dokumen ini dipakai tim Itinerary untuk menghubungkan backend mereka dengan JogjaStay. URL API tetap sama walaupun source Hotel diperbaiki dan di-deploy ulang.

**Base URL Hotel:** https://jogjastay-hotel-service.jogjawisata.workers.dev  
**Prefix API:** `/api/v1`  
**Dokumentasi API:** https://jogjastay-hotel-service.jogjawisata.workers.dev/api/docs

## Katalog dan pengecekan kamar

Endpoint publik yang dapat dipanggil tanpa token partner:

- `GET /api/v1/regions` — daftar lima wilayah DIY.
- `GET /api/v1/hotels` — daftar hotel. Filter wilayah dapat memakai `city=Sleman` atau slug `city=kabupaten-sleman`.
- `GET /api/v1/hotels/{id}` — detail hotel dan tipe kamar.
- `GET /api/v1/rooms?city=Bantul&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD` — daftar kamar dengan ketersediaan dan harga untuk periode yang dipilih.
- `GET /api/v1/hotels/{id}/availability?checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD` — ketersediaan kamar hotel tertentu.

Contoh permintaan:

```text
GET https://jogjastay-hotel-service.jogjawisata.workers.dev/api/v1/hotels?city=Sleman
```

## Reservasi melalui backend Itinerary

Operasi partner dilakukan dari **server Itinerary**, bukan JavaScript browser.

- `POST /api/v1/hotel-bookings` — membuat reservasi. Data yang diperlukan: `hotelId`, `roomId`, `guestName`, `guests`, `checkIn`, dan `checkOut`; kontak tamu mengikuti validasi API.
- `GET /api/v1/partner/me` — memverifikasi identitas klien aktif.
- `GET /api/v1/partner/bookings` — membaca reservasi milik partner yang sedang terautentikasi.
- `GET /api/v1/hotel-bookings/{id}` — membaca reservasi sesuai izin akses.
- `POST /api/v1/hotel-bookings/{id}/pay` — mencatat status pembayaran pada data tugas kuliah.
- `DELETE /api/v1/hotel-bookings/{id}` — pembatalan sesuai aturan yang berlaku.

Contoh header operasi partner:

```http
Authorization: Bearer TOKEN_PARTNER_HOTEL
Idempotency-Key: KEY_UNIK_PER_PERMINTAAN_RESERVASI
Content-Type: application/json
```

Token partner Hotel sudah disampaikan kepada tim Itinerary secara privat. **Jangan menaruh token asli di GitHub, halaman browser, atau dokumentasi.** Pengiriman token saja belum membuktikan bahwa reservasi dari Itinerary telah berhasil; tetap perlu tes end-to-end.

## Integrasi langsung Hotel dan Wisata

Hotel memanggil API Wisata di:

```text
https://wisata-jogja-ten.vercel.app/api/v1/destinations?region=kabupaten-sleman
```

Contoh respons yang sudah dipetakan ke format JogjaStay dapat dilihat melalui:

```text
GET https://jogjastay-hotel-service.jogjawisata.workers.dev/api/v1/hotels/H11/recommendations
```

Pemetaan `Sleman` ↔ `kabupaten-sleman` juga berlaku untuk empat wilayah DIY lainnya. Integrasi **Hotel → Wisata** sudah lolos pengecekan API lima wilayah.

Arah **Wisata → Hotel** merupakan pekerjaan tim Wisata. Mereka perlu memanggil API Hotel dari backend Wisata dan menampilkan hasilnya pada aplikasi mereka.

## Kontrak transaksi dan pemulihan

Partner memakai Bearer atau Token pada server. `GET /api/v1/partner/me` tanpa kredensial menghasilkan 401 TOKEN_REQUIRED; token invalid/revoked menghasilkan 401 INVALID_TOKEN. POST publik tanpa Authorization tetap merupakan booking website, bukan booking partner. JogjaTrip wajib menolak checkout partner jika secret tidak tersedia.

Pada POST booking partner, gunakan Idempotency-Key yang unik dan payload identik untuk replay. Respons pertama 201, replay identik 200 dengan booking ID yang sama, dan konflik payload 409 IDEMPOTENCY_CONFLICT. Respons baru memuat source, status confirmed, totalPrice dan paymentState unpaid; status confirmed tidak berarti pelunasan. Replay booking historis dapat mengembalikan bentuk respons lama. GET status mengembalikan data aktual. Stok dihitung ulang secara atomik; HTTP 409 ROOM_UNAVAILABLE berarti kamar tidak tersedia. Harga dibaca ulang dari provider pada quote dan sebelum checkout; harga yang diterima bukan harga yang dikirim pengguna.

DELETE /api/v1/hotel-bookings/{id} dengan Bearer milik pembuat menerima body kosong (sesuai adapter JogjaTrip) atau objek JSON dengan reason opsional. Body JSON rusak ditolak 400. Akses lintas partner atau partner ke booking website ditolak 404; akses website tanpa bukti ditolak 403. Status yang tidak dapat dibatalkan, termasuk pembatalan ulang, ditolak 409 CANNOT_CANCEL; baca GET status sebelum rekonsiliasi ulang. Pembatalan sesuai kebijakan refund yang ada, bukan rollback atomik lintas provider.

Rental memakai tanggal awal/akhir inklusif. Masa menginap 1–29 malam menyarankan rental sampai checkout; 30 malam menyarankan sampai sehari sebelum checkout. Katalog rental dari JogjaStay menyatakan priceUnit day, currency IDR, priceType SIMULATED, simulation true dan retrievedAt (waktu respons katalog diterima/diproses, bukan jaminan stok). Penyedia tujuan memvalidasi ulang.

Handoff ke JogjaTrip saat ini hanya navigasi Paket Bundling. Usulan parameter publik I5: from=jogjastay, hotelId, checkIn, checkOut, guests jika disepakati. Jangan mengirim konteks ini sebagai prefill aktif sebelum penerima I5 di JogjaTrip teruji; jangan mengirim token, identitas tamu, harga, kode booking atau mengimpor reservasi lama.

**Itinerary tidak menjadi perantara komunikasi Hotel ↔ Wisata.** Itinerary menggunakan API kedua layanan untuk menyusun bundling perjalanan.

## Bukti yang masih dibutuhkan untuk laporan

1. Pengujian dari aplikasi Itinerary yang berhasil membaca data Hotel dan membuat reservasi menggunakan token partner.
2. Bukti reservasi tersebut muncul pada dashboard Hotel dengan sumber partner yang benar.
3. Hasil tampilan aplikasi Wisata yang sudah mengambil rekomendasi Hotel secara langsung.
4. Pengujian kondisi gagal, seperti token tidak valid, stok kamar habis, atau layanan mitra tidak tersedia.

Status tersebut belum boleh ditulis sebagai sudah selesai sebelum dibuktikan dari deployment masing-masing.

## Catatan penggunaan

- Harga dan pembayaran reservasi Hotel digunakan untuk demonstrasi akademik, bukan transaksi uang asli.
- `GET` katalog publik tidak membutuhkan token. `POST` reservasi partner membutuhkannya.
- Format respons rinci dan kode kesalahan mengikuti API yang berjalan. Jangan menyimpulkan keberhasilan hanya dari status HTTP bila respons menunjukkan kegagalan.
