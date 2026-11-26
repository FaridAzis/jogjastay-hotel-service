# Penyedia kamar JogjaStay

Penyedia memakai enam rute pada awalan `/api/v1/interop`. Endpoint GET `capabilities`, GET `offers`, POST `holds`, GET `holds/{id}`, POST `holds/{id}/confirm`, dan POST `holds/{id}/release` memerlukan bearer token mitra JogjaStay yang aktif. Identitas mitra membatasi akses setiap hold.

Penawaran memakai ID kamar pada `resourceId` dan ID hotel pada `attributes.hotelId`. Nilai `endDate` adalah tanggal check-out eksklusif. Satu hold berlaku untuk satu kamar selama 15 menit. Konfirmasi menghasilkan satu booking JogjaStay dengan pembayaran berstatus unpaid. Harga, skema respons, dan pilihan identitas ini mengikuti implementasi sementara yang diuji pada dua layanan. Rekonsiliasi dengan kontrak induk masih terbuka.

Terapkan migrasi aditif `db/migrations/003_lodging_holds.sql` sebelum memasang Worker. Stok situs, pemesanan mitra lama, dan hold memakai inventaris D1 yang sama. Kamar kembali tersedia saat hold kedaluwarsa. Pelepasan, konfirmasi, dan pembersihan hold kedaluwarsa menghapus salinan kontak dari tabel hold.

Staging menggunakan `LODGING_INTEROP_ENABLED=true` dan secret server `LODGING_OFFER_SIGNING_KEY` dengan sedikitnya 32 karakter. Produksi menunggu gerbang uji silang sebelum aktivasi. Alur pemesanan kamar yang sudah ada dan fitur Hotel ke Transport memiliki pengaturan terpisah.
