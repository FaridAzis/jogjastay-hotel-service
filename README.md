# JogjaStay

Layanan pencarian dan reservasi penginapan di Daerah Istimewa Yogyakarta. Dikembangkan oleh tim Hotel Service untuk mata kuliah **Interoperabilitas Lanjut — Itinerary Yogyakarta**, Magister Teknologi Informasi, Universitas Gadjah Mada.

**Aplikasi:** [JogjaStay](https://jogjastay-hotel-service.jogjawisata.workers.dev) · [Health](https://jogjastay-hotel-service.jogjawisata.workers.dev/health) · [Dokumentasi API](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/docs)

[![Verify JogjaStay](https://github.com/FaridAzis/jogjastay-hotel-service/actions/workflows/hotel-deep-links.yml/badge.svg)](https://github.com/FaridAzis/jogjastay-hotel-service/actions/workflows/hotel-deep-links.yml)

## Fitur

- Katalog 50 penginapan di lima wilayah DIY dan 101 tipe kamar berdasarkan data awal proyek.
- Pencarian berdasarkan tanggal menginap, jumlah tamu, wilayah, tipe kamar, dan harga.
- Reservasi kamar dengan pengecekan kapasitas dan stok; pengelolaan reservasi menggunakan kode booking dan kode akses privat.
- Rekomendasi wisata berdasarkan wilayah hotel dan pengecekan harga serta kuota tiket melalui API Wisata Jogja.
- Tautan langsung ke destinasi wisata pilihan, serta pencarian kendaraan JogjaTrans dengan saran tanggal sewa.
- Penerimaan tautan dari JogjaTrans untuk memilih hotel dan mengisi tanggal menginap.
- Dashboard staf untuk katalog, reservasi, check-in/check-out, pencatatan pembayaran, dan akses partner.
- Pilihan metode pembayaran tunai, transfer, atau QRIS saat reservasi; metode pilihan disimpan tanpa mengubah status pembayaran menjadi lunas.
- Staf dapat membuka draf email kepada tamu dari detail reservasi. Email dikirim manual melalui aplikasi email staf; tidak ada pengiriman otomatis atau penyertaan kode akses privat.
- REST API untuk konsumen Itinerary dengan autentikasi Bearer dan dukungan idempotensi.

## Arsitektur

| Lapisan | Teknologi |
| --- | --- |
| Antarmuka | HTML, CSS, JavaScript |
| Backend | JavaScript (ES modules), Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) |
| Pertukaran data | REST/JSON, ontologi Hotel–Wisata v1.0.0, CRS v0.1.1 |
| Dokumentasi | OpenAPI dan Swagger UI |
| Pengujian | Node.js test runner dan Playwright Chromium |
| Deployment | Wrangler dan GitHub Actions |

```mermaid
flowchart LR
    U[Pengunjung] --> H[JogjaStay]
    S[Staf] --> H
    H --> D[(D1 Hotel)]
    H -->|GET katalog dan kuota| W[Wisata Jogja]
    H -.->|Tautan konteks| W
    H -.->|Tautan tanggal| T[JogjaTrans]
    T -.->|ID hotel dan tanggal| H
    I[Itinerary] -->|API partner| H
```

**Koreografi:** layanan hotel, wisata, dan rental tetap mandiri. JogjaStay mengambil rekomendasi melalui API Wisata dan meneruskan konteks publik ke aplikasi mitra. Membuka tautan tidak membuat reservasi di aplikasi tujuan. Pilihan wisata dari formulir kamar hanya rencana, bukan pembelian tiket.

**Orkestrasi:** Itinerary mengelola alur perjalanan lintas layanan sebagai aplikasi tersendiri. JogjaStay menyediakan kontrak reservasi partner, tetapi tidak menjalankan transaksi gabungan milik Itinerary.

**Semantik:** label Hotel `Sleman` sepadan dengan kode Wisata `kabupaten-sleman` melalui konsep `diy:kabupaten-sleman`. Kelima wilayah dipetakan tanpa mengubah database sumber. Ontologi Hotel–Wisata v1.0.0 tetap dipertahankan; fixture CRS v0.1.1 digunakan untuk menguji kesesuaian wilayah dan status. Rekomendasi berdasarkan wilayah administratif, bukan jarak geografis.

## API

| Metode | Endpoint | Kegunaan |
| --- | --- | --- |
| GET | `/health` | Status layanan |
| GET | `/api/v1/regions` | Wilayah DIY |
| GET | `/api/v1/hotels` | Katalog hotel |
| GET | `/api/v1/hotels/{id}` | Hotel dan kamar |
| GET | `/api/v1/rooms` | Katalog dan ketersediaan kamar |
| GET | `/api/v1/hotels/{id}/availability` | Ketersediaan berdasarkan tanggal |
| GET | `/api/v1/hotels/{id}/recommendations` | Rekomendasi Wisata Jogja |
| GET | `/api/v1/wisata/destinations/{id}/availability` | Harga dan kuota tiket |
| GET | `/api/v1/semantic/regions` | Pemetaan semantik wilayah |
| POST | `/api/v1/hotel-bookings` | Buat reservasi |
| GET/DELETE | `/api/v1/hotel-bookings/{id}` | Detail atau pembatalan dengan autentikasi |
| POST | `/api/v1/hotel-bookings/{id}/pay` | Pencatatan pembayaran internal |
| GET | `/api/v1/partner/me` | Validasi identitas partner |
| GET | `/api/v1/partner/bookings` | Reservasi milik partner |
| GET/POST | `/api/v1/admin/*` | Operasional staf sesuai hak akses |

Spesifikasi: [OpenAPI](https://jogjastay-hotel-service.jogjawisata.workers.dev/api/openapi.json).

### Akses Itinerary

Backend menyediakan klien awal bernama `Itinerary Yogyakarta`. Administrator perlu memeriksa status klien melalui Dashboard Staf → Klien API. Gunakan token yang sudah diterbitkan selama masih valid. Jika token hilang, rotasi hanya setelah berkoordinasi dengan tim karena token lama berhenti berlaku. Simpan token sebagai secret Worker `HOTEL_PARTNER_TOKEN` pada Itinerary, bukan dalam frontend, repository, atau laporan. Uji `GET /api/v1/partner/me` dengan header `Authorization: Bearer ...` sebelum pengujian reservasi. Jangan mengirimkan token lewat chat.

## Struktur repository

```text
public/    Antarmuka pengunjung, dashboard, dan dokumentasi API
src/       Worker, logika bisnis, serta adapter semantik
db/        Skema dan data awal D1
ontology/  Kosakata lokal, RDF/SKOS, fixture CRS
test/      Tes API, logika, semantik, dan browser
tools/     Pemeriksaan interoperabilitas
.github/   Workflow pengujian dan deployment
```

## Pengembangan dan deployment

Prasyarat: Node.js 22+.

```bash
npm ci
npm run check
npm run dev
```

Worker lokal memakai D1 lokal yang terpisah. Untuk menyiapkan data lokal pertama kali:

```bash
npx wrangler d1 execute jogjastay-db --local --file=db/schema.sql
npx wrangler d1 execute jogjastay-db --local --file=db/seed.sql
```

Jangan menerapkan seed ke database produksi saat memperbarui aplikasi.

Deployment kode produksi:

```bash
npx wrangler deploy --config wrangler.jsonc --keep-vars
```

GitHub Actions dapat melakukan deploy otomatis pada `main` jika repository memiliki `CLOUDFLARE_API_TOKEN` dan `CLOUDFLARE_ACCOUNT_ID`. Jika belum tersedia, deploy manual dengan akun Cloudflare pemilik Worker. Database dan konfigurasi yang sudah digunakan tetap dipertahankan.

## Validasi

```bash
npm run check
npm install --no-save --no-audit --no-fund playwright
npx playwright install chromium
node test/deep-link-browser-smoke.mjs
node test/outbound-links-browser-smoke.mjs
node test/deep-link-live-smoke.mjs
node test/outbound-links-live-smoke.mjs
```

Tes browser lokal menggunakan server tiruan. Tes live membaca katalog aktual, membuka tautan mitra, dan mencegat operasi tulis: **tidak menciptakan reservasi atau pembayaran produksi**. Hasil Actions dan tangkapan layar dapat digunakan untuk bukti laporan; pengujian langsung di browser pengguna dan verifikasi token Itinerary tetap dicatat terpisah.

## Batasan

- Katalog, harga, dan reservasi merupakan data proyek akademik, bukan inventaris resmi penginapan. Pembayaran dan refund hanya pencatatan sistem; jangan transfer uang atau memasukkan data pembayaran sungguhan.
- Rekomendasi wisata berdasarkan kabupaten/kota, bukan jarak.
- Pemesanan tiket melalui backend Hotel tetap dikunci sampai kontrak partner Wisata memenuhi persyaratan. Gunakan tautan ke aplikasi Wisata untuk melanjutkan.
- Tanggal kunjungan dan rental merupakan saran berdasarkan periode menginap; pengguna memeriksa kembali di aplikasi tujuan. Tanggal otomatis di Wisata bergantung pada implementasi penerima.
- Komunikasi email menggunakan draf manual (mailto), bukan SMTP atau pengiriman otomatis. Sinkronisasi semua repositori dan validasi transaksi gabungan merupakan tugas integrasi tim.

## Dokumentasi pendukung

- [Pemetaan semantik Hotel–Wisata dan CRS](SEMANTIK_HOTEL_WISATA.md)
- [Fixture CRS v0.1.1](ontology/crs-v0.1.1-fixture.json)
- [Bukti dan checklist pengumpulan](HASIL_QA.md)

Proyek akademik, 2026.
