# Panduan Deployment dan Integrasi JogjaStay

**Pembaruan:** 24 November 2026

JogjaStay berjalan pada Cloudflare Workers dengan D1. Panduan ini digunakan untuk memelihara deployment yang sudah ada, bukan membuat ulang Worker atau database.

## Konfigurasi layanan

| Komponen | Nilai |
| --- | --- |
| Worker | `jogjastay-hotel-service` |
| Database binding | `DB` → `jogjastay-db` |
| Service Binding | `TRANSPORT_SERVICE` → `jogjatrans-service` |
| `WISATA_API_BASE_URL` | `https://wisata-jogja-ten.vercel.app` |
| `WISATA_DESTINATIONS_PATH` | `/api/v1/destinations` |

Website: [JogjaStay](https://jogjastay-hotel-service.jogjawisata.workers.dev) · [Dokumentasi API](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/docs).

Konfigurasi tersedia pada `wrangler.jsonc`. Jangan memasukkan kredensial ke dalam kode atau repository.

## Pembaruan kode

```bash
git pull --ff-only origin main
npm ci
npm run check
npx wrangler deploy --config wrangler.jsonc --keep-vars
```

Untuk database lama yang belum memiliki tabel `booking_partner_interests`, terapkan migrasi aditif berikut sebelum deployment kode. Migrasi ini sudah diterapkan di database produksi JogjaStay.

```bash
npx wrangler d1 execute jogjastay-db --remote --file=db/migrations/001_partner_interests.sql
```

Jangan menjalankan skema bootstrap atau seed pada database remote yang sedang digunakan. GitHub Actions memerlukan secret `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID` untuk deployment otomatis. Jika belum tersedia, deploy melalui Wrangler dengan akun pemilik Worker. Perubahan README atau dokumen saja tidak membutuhkan deployment.

## Integrasi JogjaStay → JogjaTrans

Katalog kendaraan dibaca melalui HTTP Service Binding `TRANSPORT_SERVICE` agar komunikasi antar-Worker pada akun Cloudflare yang sama tidak bergantung pada fetch URL publik. Endpoint Hotel `GET /api/v1/integrations/rentals` menerima parameter `checkIn`, `checkOut`, `type` dan `withDriver`, lalu meminta katalog rental ke JogjaTrans. Kesalahan dari layanan mitra ditangani tanpa membatalkan reservasi kamar.

Tautan menuju `/reservasi` JogjaTrans dapat membawa ID kendaraan (`vehicle`), tanggal sewa, dan opsi sopir. Tautan tidak membawa data tamu atau token. Harga dan ketersediaan diperiksa ulang oleh JogjaTrans.

## Integrasi JogjaStay → Wisata

JogjaStay mengambil destinasi dari API Wisata berdasarkan padanan wilayah. Contoh endpoint publik:

```text
GET https://jogjastay-hotel-service.jogjawisata.workers.dev/api/v1/hotels/H11/recommendations
```

`npm run check:interop` memeriksa katalog Wisata dan rekomendasi Hotel pada lima wilayah tanpa operasi tulis. Cek harga/kuota tiket bukan pemesanan tiket. Pemesanan tiket langsung dari Hotel tetap dinonaktifkan tanpa kontrak partner yang telah divalidasi.

## Integrasi Wisata → JogjaStay

Tim Wisata perlu memastikan konfigurasi pada deployment mereka sendiri:

```text
HOTEL_API_URL=https://jogjastay-hotel-service.jogjawisata.workers.dev
HOTEL_SEARCH_PATH=/api/v1/hotels
```

Katalog publik tidak membutuhkan token; `HOTEL_API_KEY` boleh kosong. Filter `city=Sleman` dan `region=kabupaten-sleman` merupakan padanan yang diterima. Konfirmasi hasil live dari aplikasi Wisata dilakukan oleh tim pemilik layanan tersebut.

## Akses reservasi

**Website:** frontend mengirim `lookupMode: "email"` saat membuat reservasi dengan email wajib. Respons booking baru tidak mengandung accessToken. Detail, pembatalan, dan pilihan layanan tambahan menggunakan kode booking serta header `X-Booking-Email` yang diisi dengan `encodeURIComponent(email)`. Email tidak ditaruh di query string. Percobaan akses email yang salah dibatasi; mekanisme ini bukan OTP atau verifikasi kepemilikan email. Reservasi lama yang memiliki email tetap dapat diakses. Reservasi lama tanpa email perlu bantuan staf. Token lama tetap kompatibel pada API.

**Itinerary:** klien awal bernama `Itinerary Yogyakarta`. Gunakan token yang masih valid sebagai secret `HOTEL_PARTNER_TOKEN` pada backend Itinerary. Uji identitas melalui `GET /api/v1/partner/me` dengan header Authorization Bearer. Jika token perlu diganti, koordinasikan terlebih dahulu karena token lama tidak lagi berlaku. Token tidak boleh dikirim lewat chat publik atau ditampilkan dalam laporan. Lihat [kontrak API Itinerary](RENCANA_INTEGRASI.md).

## Email konfirmasi opsional

Fitur email transaksional Brevo tersedia dalam kode, tetapi belum diaktifkan pada deployment saat ini. Apabila tim mengaktifkannya, gunakan pengirim terverifikasi serta konfigurasi secret `BREVO_API_KEY` dan `BOOKING_EMAIL_FROM` di Worker. Referensi: [API email transaksional Brevo](https://developers.brevo.com/docs/send-a-transactional-email).

Jangan menggunakan kredensial atau data pelanggan nyata untuk pengujian akademik. Status `accepted` hanya berarti penyedia menerima permintaan, bukan bukti email masuk kotak masuk. Kegagalan email tidak membatalkan reservasi. Pengiriman diuji dengan mock; pengujian pengiriman nyata masih diperlukan bila fitur diaktifkan.

## Validasi dan dokumentasi

- [Hasil pengujian](HASIL_QA.md)
- [Kontrak API Itinerary](RENCANA_INTEGRASI.md)
- [Pemetaan semantik](SEMANTIK_HOTEL_WISATA.md)

Setiap penyedia memiliki basis data serta proses bisnis sendiri. Itinerary bukan perantara wajib komunikasi katalog langsung antarlayanan.
