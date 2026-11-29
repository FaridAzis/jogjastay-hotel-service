# JogjaStay

Layanan pencarian dan reservasi penginapan di Daerah Istimewa Yogyakarta, dikembangkan untuk proyek kelompok mata kuliah **Interoperabilitas Lanjut — Itinerary Yogyakarta**, Magister Teknologi Informasi, Universitas Gadjah Mada.

**Akses aplikasi:** [JogjaStay](https://jogjastay-hotel-service.jogjawisata.workers.dev) · [Health](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/v1/health) · [CRS](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/v1/semantic) · [OpenAPI](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/openapi.json)

## Fitur

- Katalog awal 50 penginapan dan 101 tipe kamar di lima wilayah DIY, dengan filter wilayah, tipe kamar, harga, tanggal menginap, dan jumlah tamu.
- Reservasi kamar berdasarkan periode menginap, kapasitas, dan stok kamar yang tersedia.
- Cek Reservasi dengan kode booking dan email pemesanan, termasuk pembatalan sesuai kebijakan.
- Pilihan tunai, transfer, atau QRIS saat reservasi. Pemilihan metode tidak otomatis melunasi pembayaran.
- Dashboard Staf untuk mengelola hotel, kamar, reservasi, check-in/check-out, pencatatan pembayaran, dan klien API.
- Pilihan satu kendaraan (mobil atau motor) dan maksimal tiga destinasi wisata melalui katalog mitra; rekomendasi wisata mengikuti wilayah hotel.
- Pengecekan harga serta kuota tiket wisata dan estimasi biaya serta stok kendaraan.
- Tautan langsung ke kendaraan atau destinasi yang dipilih, termasuk dari halaman Cek Reservasi.
- Penerimaan tautan JogjaTrans dengan ID hotel dan tanggal menginap.

## Arsitektur

| Lapisan | Teknologi |
| --- | --- |
| Antarmuka | HTML, CSS, JavaScript |
| Backend | JavaScript (ES modules), Cloudflare Workers |
| Penyimpanan | Cloudflare D1 (SQLite) |
| Hosting | Cloudflare Workers |
| CI/CD | GitHub Actions, Wrangler |
| Pertukaran data | REST/JSON, CRS v0.1.1, ontologi Hotel–Wisata v1.0.0 |

```mermaid
flowchart LR
    U[Pengguna] --> JS[JogjaStay]
    S[Staf] --> JS
    JS --> D[(D1 JogjaStay)]
    JS -->|GET katalog rental via Service Binding| T[JogjaTrans]
    JS -->|GET katalog dan kuota| W[Wisata Jogja]
    U -->|Pesan kendaraan| T
    U -->|Pesan tiket| W
    I[Itinerary] -->|API partner hotel| JS
    I --> T
    I --> W
```

JogjaStay, [JogjaTrans](https://jogjatrans-service.jogjawisata.workers.dev), dan [Wisata Jogja](https://jogjawisata-service.vercel.app) memiliki proses bisnis serta basis data masing-masing. Katalog mitra dibaca melalui API. Koneksi Hotel ke Transport menggunakan HTTP Service Binding `TRANSPORT_SERVICE` pada Cloudflare; koneksi sebaliknya menggunakan `HOTEL_SERVICE` pada JogjaTrans.

**Koreografi:** sebelum atau sesudah memesan kamar, pelanggan dapat memilih layanan tambahan. Setelah kamar tercatat, satu kendaraan dan maksimal tiga destinasi dapat disimpan serta dibuka kembali melalui Cek Reservasi. Tautan membawa ID layanan dan konteks tanggal ke penyedia. Pilihan tersebut tidak membuat reservasi atau pembayaran di aplikasi mitra.

**Orkestrasi:** Itinerary merupakan aplikasi tersendiri untuk koordinasi perjalanan lintas penyedia. JogjaStay menyediakan katalog publik serta API reservasi partner dengan autentikasi Bearer dan dukungan idempotensi. Menu Paket Bundling dan tautan pada pilihan tambahan membuka [JogjaTrip](https://jogjatrip-itinerary.azzahraghania110.workers.dev/); pengguna memilih menu Paket Bundling di aplikasi tujuan. Reservasi yang sudah tercatat tidak diimpor atau dibuat ulang secara otomatis.

**Semantik:** CRS v0.1.1 menyelaraskan konsep lintas layanan. Katalog hotel dan kamar mengembalikan identitas provider, tipe lodging, ID sumber daya, konsep wilayah, satuan per malam, serta mata uang IDR tanpa menghapus field lama. Ontologi Hotel–Wisata v1.0.0 tetap dipertahankan; misalnya, label `Sleman` dan slug `kabupaten-sleman` dipetakan ke konsep `diy:kabupaten-sleman`. Rekomendasi wilayah bukan perhitungan jarak geografis.

## API

| Metode | Endpoint | Kegunaan |
| --- | --- | --- |
| GET | `/api/v1/health` | Pemeriksaan layanan |
| GET | `/api/v1/semantic` | Kamus CRS v0.1.1 |
| GET | `/api/v1/semantic/regions` | Ontologi lokal Hotel–Wisata |
| GET | `/api/v1/regions` | Wilayah DIY |
| GET | `/api/v1/hotels` | Katalog hotel; filter `city` atau `region` |
| GET | `/api/v1/hotels/{id}` | Detail hotel dan kamar |
| GET | `/api/v1/rooms` | Katalog dan ketersediaan kamar |
| GET | `/api/v1/hotels/{id}/availability` | Ketersediaan berdasarkan tanggal |
| POST | `/api/v1/hotel-bookings` | Reservasi kamar |
| GET/DELETE | `/api/v1/hotel-bookings/{id}` | Detail dan pembatalan reservasi dengan autentikasi |
| POST | `/api/v1/hotel-bookings/{id}/pay` | Pencatatan pembayaran |
| GET/POST | `/api/v1/hotel-bookings/{id}/interests` | Baca/simpan pilihan rental dan wisata |
| GET | `/api/v1/integrations/rentals` | Katalog JogjaTrans sesuai tanggal dan jenis layanan |
| GET | `/api/v1/hotels/{id}/recommendations` | Rekomendasi Wisata Jogja |
| GET | `/api/v1/wisata/destinations/{id}/availability` | Harga dan kuota tiket |
| GET | `/api/v1/partner/me` | Identitas partner |
| GET | `/api/v1/partner/bookings` | Reservasi milik partner |
| GET/POST/PATCH/DELETE | `/api/v1/admin/*` | Operasional staf sesuai hak akses |

Spesifikasi endpoint: [OpenAPI JSON](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/openapi.json) · [Dokumentasi API](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/docs). Kontrak konsumen Itinerary: [RENCANA_INTEGRASI.md](RENCANA_INTEGRASI.md).

Pembatalan partner mendukung DELETE tanpa body atau reason opsional; idempotency key yang sama dengan payload berbeda ditolak 409. Harga rental integrasi ditandai simulasi dan waktu pengambilan katalog disertakan. Cek Reservasi website menggunakan kode booking dan header `X-Booking-Email`; akses partner tetap menggunakan Bearer token. Rincian autentikasi serta konfigurasi layanan ada pada [panduan deployment dan integrasi](DEPLOY_INTEGRASI_VERCEL.md).

## Struktur repository

```text
public/              Antarmuka, dashboard staf, dokumentasi API
src/                 Worker, logika bisnis, adapter semantik, email
db/                  Skema, seed lokal, migrasi D1
ontology/            Ontologi lokal, RDF/SKOS, kamus dan fixture CRS
test/                Tes API, logika, semantik, browser, smoke live
tools/               Utilitas pemeriksaan interoperabilitas
.github/workflows/   Pengujian dan deployment
wrangler.jsonc       Konfigurasi Worker dan binding
```

## Pengembangan dan deployment

Prasyarat: Node.js 22+.

```bash
npm ci
npm run check
npx wrangler d1 execute jogjastay-db --local --file=db/schema.sql
npx wrangler d1 execute jogjastay-db --local --file=db/seed.sql
npm run dev
```

Jalankan skema dan seed hanya ketika menyiapkan database lokal baru. Database produksi yang sudah ada tidak boleh di-reset atau diisi ulang.

Deployment production otomatis dikelola oleh [shared release runner JogjaTrans](https://github.com/FaridAzis/jogjatrans-service/blob/main/.github/workflows/deploy-jogjastay.yml). Runner memeriksa commit `main` dan bukti CI, mempertahankan binding Cloudflare yang ada, menerapkan migrasi aditif 001–004, kemudian menguji API live. [Eksekusi production berhasil pada 28 November 2026](https://github.com/FaridAzis/jogjatrans-service/actions/runs/46145780289). Workflow `hotel-deep-links.yml` tetap menguji setiap push; deployment langsung di workflow ini hanya fallback manual jika kredensial Cloudflare dikonfigurasi. Jangan menjalankan deployment manual bersamaan dengan shared runner. Untuk pembaruan kode manual pada database yang sudah dimigrasikan:

```bash
npx wrangler deploy --config wrangler.jsonc --keep-vars
```

Migrasi aditif 001–004 telah berhasil diterapkan oleh shared runner di produksi. Langkah untuk lingkungan lama yang belum memiliki tabel tersebut tersedia dalam [panduan deployment](DEPLOY_INTEGRASI_VERCEL.md). Perubahan dokumentasi saja tidak memerlukan deployment. Jangan menyimpan kredensial dalam repository.

## Validasi

```bash
npm run check
npm run check:interop
node tools/check-crs-catalog-live.mjs
node tools/check-partner-contract-live.mjs
npm install --no-save --no-audit --no-fund playwright
npx playwright install chromium
node test/deep-link-browser-smoke.mjs
node test/outbound-links-browser-smoke.mjs
node test/deep-link-live-smoke.mjs
node test/outbound-links-live-smoke.mjs
```

Tes browser lokal menggunakan server tiruan; tes live membaca katalog aktual dan membuka halaman penyedia. Operasi tulis dalam smoke test produksi dicegat agar tidak membuat pesanan maupun pembayaran sungguhan.

Validasi versi aplikasi `dc25d7f` mencatat **45/45 tes otomatis lulus**, pengujian browser lokal lulus, deployment manual berhasil, serta smoke test navigasi produksi lulus pada 24 November 2026. Rincian dan tautan bukti tersedia di [HASIL_QA.md](HASIL_QA.md).

## Batasan implementasi

- Data hotel, kamar, tarif, stok, dan reservasi merupakan data prototipe akademik, bukan inventaris penginapan komersial.
- Pembayaran dan refund merupakan pencatatan sistem; tidak ada payment gateway atau transfer uang yang diproses oleh aplikasi.
- Pilihan rental dan wisata bukan reservasi mitra. Harga akhir, stok, kuota, pemesanan, dan pembayaran ditangani masing-masing penyedia.
- Tanggal kunjungan dan sewa merupakan saran berdasarkan masa menginap. Rental mencakup hari checkout jika masih dalam batas 30 hari. Pengisian tanggal wisata bergantung pada aplikasi penerima.
- Cek Reservasi dengan kode booking dan email bukan verifikasi kepemilikan email atau OTP. Gunakan data uji dan jaga kerahasiaan kode booking.
- Email konfirmasi melalui Brevo tersedia dalam kode tetapi belum diaktifkan pada deployment saat ini. Kegagalan pengiriman tidak membatalkan reservasi.
- CRS v0.1.1 dipertahankan demi kompatibilitas. Konfirmasi token partner dan pengujian orkestrasi Itinerary tetap merupakan tanggung jawab integrasi tim.

## Dokumentasi

- [Kontrak API Itinerary](RENCANA_INTEGRASI.md)
- [Pemetaan semantik Hotel–Wisata dan CRS](SEMANTIK_HOTEL_WISATA.md)
- [Panduan deployment dan integrasi](DEPLOY_INTEGRASI_VERCEL.md)
- [Hasil pengujian dan checklist finalisasi](HASIL_QA.md)

Proyek akademik, 2026.
