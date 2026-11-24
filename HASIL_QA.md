# Hasil Pengujian JogjaStay

**Pembaruan:** 24 November 2026  
**Versi aplikasi yang diuji:** [`dc25d7f`](https://github.com/FaridAzis/jogjastay-hotel-service/commit/dc25d7f7e84da69e3249ae55079178baac3292d2)  
**Deployment produksi:** `7c54e57e-e573-46b6-b1f2-0ca7c4e43efb`

## Ringkasan hasil

| Pemeriksaan | Hasil | Bukti |
| --- | --- | --- |
| Tes API, logika, dan semantik | 45 lulus, 0 gagal | [GitHub Actions PR #7](https://github.com/FaridAzis/jogjastay-hotel-service/actions/runs/45345158352) |
| Browser lokal: tautan masuk dan keluar | Lulus | Job `verify` pada run yang sama |
| Deployment Cloudflare | Berhasil | Log Wrangler 24 November 2026, Version ID di atas |
| Browser produksi: tautan masuk | Lulus pada versi sebelumnya | Log `test/deep-link-live-smoke.mjs` |
| Browser produksi: Wisata dan rental kendaraan pilihan | Lulus pada `dc25d7f` | Log `test/outbound-links-live-smoke.mjs` |
| Pengambilan CRS | v0.1.1 terverifikasi pada deployment sebelumnya | GET `/api/v1/semantic` |
| Email konfirmasi | Tes dengan mock lulus; pengiriman nyata belum aktif | Tes backend |
| Akses partner Itinerary | Kontrak dan autentikasi lulus dengan data uji; penggunaan token live perlu konfirmasi tim | Tes backend |

Pengujian otomatis menggunakan emulator D1 berbasis SQLite di Node.js. Smoke test produksi membaca katalog aktual dan membuka halaman penyedia; POST reservasi Hotel serta penyimpanan pilihan dicegat dengan respons tiruan. Tidak ada reservasi atau pembayaran produksi yang dibuat oleh smoke test tersebut.

GitHub Actions pada branch `main` dapat gagal pada job `deploy` apabila kredensial Cloudflare belum dikonfigurasi. Pada versi ini deployment manual berhasil; status workflow otomatis tidak diubah menjadi sukses. Pembaruan dokumentasi setelah versi aplikasi di atas tidak memerlukan deployment ulang.

## Bukti tambahan 24 November 2026 — CRS katalog

PR #9 ([CI](https://github.com/FaridAzis/jogjastay-hotel-service/actions/runs/45409186786)) lulus; versi `1da33bf` berhasil di-deploy dengan Version ID `ca7134c3-e05d-4bf9-9b18-1e55797ce9b5`. Log `node tools/check-crs-catalog-live.mjs` menunjukkan 50 hotel dan 101 tipe kamar pada kelima wilayah memenuhi CRS v0.1.1 (S5); GET saja, tanpa transaksi.

## Bukti deployment final kontrak partner — 24 November 2026

| Bukti | Hasil |
| --- | --- |
| Commit aplikasi | [`223426d`](https://github.com/FaridAzis/jogjastay-hotel-service/commit/223426d15c5c84a1a16ba15a930b23e3429b45d6) |
| Verifikasi PR #10 | [48/48 tes lulus; browser lulus](https://github.com/FaridAzis/jogjastay-hotel-service/actions/runs/45417113697) |
| Workflow main | [Verify sukses; deploy CI gagal pada konfigurasi kredensial](https://github.com/FaridAzis/jogjastay-hotel-service/actions/runs/45417445809) |
| Deployment manual Wrangler | Berhasil, berdasarkan log terminal yang disampaikan pemilik aplikasi |
| Cloudflare Version ID | `f651a63e-15b0-4499-bae0-6e7573df1448` |
| CRS live | PASS 50 hotel dan 101 tipe kamar di lima wilayah |
| Health / autentikasi negatif (GET) | PASS |
| Availability / kontrak harga | PASS |
| Metadata dan pemetaan tanggal rental | PASS |
| Autentikasi partner valid dan booking/cancel lintas aplikasi | SKIP: memerlukan JogjaTrip dan demo terisolasi |
| JogjaTrans commit `dd9fb21` | [CI, deployment, browser dan CRS live sukses](https://github.com/FaridAzis/jogjatrans-service/actions/runs/45419207312) |

Cuplikan log deployment manual dan verifikasi yang dilaporkan pengembang:

```text
Deployed jogjastay-hotel-service triggers (2.49 sec)
Current Version ID: f651a63e-15b0-4499-bae0-6e7573df1448
PASS S5: 50 hotel dan 101 tipe kamar memenuhi CRS v0.1.1. GET saja; tidak ada transaksi.
PASS public health and negative partner auth (GET only)
PASS hotel availability and price contract
PASS rental quote metadata and date mapping
SKIP live partner identity and booking/cancel: execute from authorized JogjaTrip server / approved isolated demo.
PASS read-only provider checks; no production transactions.
```

Deployment manual menggunakan akun pemilik Worker merupakan jalur alternatif terhadap deployment CI yang belum terkonfigurasi. Kegagalan workflow otomatis tetap dicatat; tidak diubah menjadi PASS. Bukti browser live pada versi final `223426d` masih perlu dikumpulkan melalui `node test/deep-link-live-smoke.mjs` dan `node test/outbound-links-live-smoke.mjs`; tes browser lokal telah lulus. Tidak ada bukti transaksi Saga tiga provider dalam log ini.

## Penerimaan kontrak PR-S

| ID | Cara pembuktian |
| --- | --- |
| S-GET-01 / S-GET-03 | Verifikasi katalog CRS di atas; uji ulang setelah pembaruan. |
| S-GET-02 | `node tools/check-partner-contract-live.mjs` dan smoke outbound. |
| S-AUTH-01 | GET partner/me dari backend JogjaTrip dengan secret yang valid; koordinasi tim. |
| S-AUTH-02 | GET partner/me tanpa/salah token, pengujian lokal dan read-only live. POST publik tanpa token tetap merupakan booking website. |
| S-BOOK-01–03 | Tes kontrak backend lokal: sumber, kepemilikan, replay, konflik, stok, status, pembatalan bodyless, audit tanpa nama tamu. Booking partner live dan Saga memerlukan lingkungan demo terisolasi serta persetujuan tim. |
| S-UX-01 | Smoke browser tautan produk; navigasi Paket Bundling tersedia, prefill I5 masih menunggu JogjaTrip. |
| S-FAIL-01 | Tes kegagalan provider dan stok/kapasitas. |

Skrip `node tools/check-partner-contract-live.mjs` melakukan GET saja. Status token valid hanya dapat dibuktikan oleh pemegang secret yang diotorisasi; tidak diperlukan token dalam repository.

## Cakupan pengujian

- Katalog awal lima wilayah, filter wilayah, tipe kamar, kapasitas, validasi tanggal, dan pencegahan pemesanan melebihi stok.
- Cek Reservasi berdasarkan email dan kode booking, penolakan kredensial salah, pembatasan percobaan gagal, pembatalan, serta kompatibilitas akses token lama.
- Login staf, sesi, dashboard, pengelolaan katalog, pencatatan pembayaran, autentikasi partner, kepemilikan reservasi, dan idempotensi.
- Rekomendasi wisata, harga/kuota tiket, katalog rental, pilihan sopir, batas periode, dan penanganan kegagalan API mitra.
- Penyimpanan serta pembacaan ulang pilihan tambahan tanpa mengubah total biaya kamar; penolakan kendaraan tidak tersedia dan destinasi di luar wilayah hotel.
- Pemetaan lima wilayah, ontologi Hotel–Wisata v1.0.0, keselarasan CRS v0.1.1, serta endpoint semantik.
- Tautan langsung ke aplikasi mitra dengan ID dan tanggal, tanpa data tamu, token, atau harga dalam URL.

## Checklist finalisasi S-0 sampai S-4

| Revisi | Status | Bukti |
| --- | --- | --- |
| S-0 — penerimaan tautan Hotel | Lulus tes lokal dan live sebelumnya | `test/deep-link-browser-smoke.mjs`, `test/deep-link-live-smoke.mjs` |
| S-0 — ID dan tanggal invalid | Lulus tes lokal | ID tidak ada, tanggal palsu, lampau, terbalik, lebih dari 30 malam, tanpa operasi tulis |
| S-1 — akses Itinerary | Perlu konfirmasi token live | Klien `Itinerary Yogyakarta`; `GET /api/v1/partner/me` menggunakan secret di backend Itinerary |
| S-2 — tautan Wisata | Lulus tes lokal dan live | ID destinasi, query, hash route, konteks tanggal/wilayah |
| S-3 — tautan JogjaTrans | Lulus tes lokal dan live | Kendaraan pilihan, periode rental, opsi sopir, Service Binding |
| S-4 — keselarasan CRS | Lulus tes otomatis | `test/crs-alignment.test.mjs`; kamus bersama dan ontologi lokal |

## Bukti deployment dan navigasi

Versi `dc25d7f` telah di-deploy melalui Wrangler dengan binding `DB` ke `jogjastay-db` dan `TRANSPORT_SERVICE` ke `jogjatrans-service`. Migrasi 001 telah diterapkan pada versi sebelumnya, tanpa reset database.

Keluaran smoke test produksi terbaru:

```text
PASS live outbound destinations and rental date prefill. Hotel booking and interest save mocked; no production writes.
```

Bukti tambahan tersedia pada artefak browser di [run PR #7](https://github.com/FaridAzis/jogjastay-hotel-service/actions/runs/45345158352). Gunakan screenshot tanpa data pribadi atau kredensial saat menyusun laporan.

## Pengujian yang masih memerlukan koordinasi tim

| Skenario | Status |
| --- | --- |
| Wisata → Hotel di aplikasi Wisata | Perlu konfirmasi konfigurasi dan hasil pengujian tim Wisata |
| Itinerary → Hotel dengan Bearer token | Perlu konfirmasi validitas token dan reservasi partner end-to-end |
| Keseragaman CRS pada keempat layanan | Perlu pengujian gabungan |
| Orkestrasi perjalanan lintas layanan | Perlu validasi tim Itinerary |
| Pengiriman email konfirmasi nyata | Ditunda; Brevo belum dikonfigurasi |
| Pembelian tiket langsung dari Hotel | Tidak diaktifkan tanpa kontrak partner yang siap |

## Cara mengulang pengujian

```bash
npm run check
npm run check:interop
npm install --no-save --no-audit --no-fund playwright
npx playwright install chromium
node test/deep-link-browser-smoke.mjs
node test/outbound-links-browser-smoke.mjs
node test/deep-link-live-smoke.mjs
node test/outbound-links-live-smoke.mjs
```

`check:interop` memeriksa API Wisata dan rekomendasi Hotel pada lima wilayah melalui GET publik. Tes live membutuhkan jaringan dan deployment yang berjalan. Jangan menggunakan data pribadi atau pembayaran nyata untuk demonstrasi.

Bukti kelulusan tes lokal, deployment, dan pengujian lintas layanan dicatat secara terpisah. Hasil mock bukan bukti transaksi produksi.

## Finalisasi handoff I5 — kandidat revisi

Tautan setelah reservasi mengirim konteks publik `from=jogjastay&hotelId=<id>&checkIn=YYYY-MM-DD&checkOut=YYYY-MM-DD`. Navigasi umum tetap menuju beranda JogjaTrip. Tautan tidak membawa token, kode reservasi, identitas tamu atau harga dan tidak membuat pemesanan. JogjaTrip harus memvalidasi ID dan tanggal, meminta pilihan kamar dan persetujuan baru, serta mengulang quote sebelum checkout. Penerimaan prefill belum dapat diklaim sampai source JogjaTrip mengimplementasikan penerima dan pengujian gabungan lulus.

Workflow `Verify JogjaStay live handoff (read-only)` dapat dijalankan secara independen dari deployment otomatis untuk memeriksa versi live yang telah dideploy manual. Booking dan penyimpanan minat dalam tes outbound dicegat dengan mock; tidak ada transaksi produksi. Kredensial deployment tetap wajib dipasang oleh pemilik akun Cloudflare; jangan mengubah job deploy menjadi PASS ketika secret belum ada. Catat versi yang diuji, hasil CI, dan bukti browser secara terpisah.
