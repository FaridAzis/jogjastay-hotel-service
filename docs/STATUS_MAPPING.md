# Pemetaan status JogjaStay

Draf untuk review pemilik JogjaStay dan PM. Acuan kontrak adalah [PR #43, revisi 2b6e8f2](https://github.com/Sapexxx/jogjatrip-itinerary/blob/2b6e8f2f830761bbcf41d06a920dc1f538a052c1/docs/STATUS_VOCABULARY.md). JogjaStay mengumumkan 0.2.0. Pengumuman event dengan schemaVersion "1" memerlukan persetujuan pemetaan dan bukti transisi lengkap.

| Sumber data dan kondisi | Dimensi dan nilai kanonik | Label |
| --- | --- | --- |
| lodging_holds.state = awaiting_payment | reservationState = awaiting_payment | Ditahan |
| Hold reserved atau booking confirmed, checked_in, checked_out | reservationState = reserved. Kegiatan menginap tetap tercatat di fulfillmentState. | Terkonfirmasi |
| Respons release 0.2 bernilai cancelled dengan bukti operasi release berhasil | reservationState = released | Dilepas |
| Hold expired | reservationState = expired | Kedaluwarsa |
| Pembatalan staf atau booking cancelled. Respons cancelled tanpa bukti release mengikuti jawaban penyedia. | reservationState = cancelled | Dibatalkan |
| bookings.payment_status = unpaid, termasuk reservasi yang dikonfirmasi tanpa pembayaran | paymentState = unpaid | Belum dibayar |
| Pembayaran simulasi tercatat sebagai paid | paymentState = paid | Dibayar (simulasi) |
| Nilai eksplisit mitra not_applicable | paymentState = not_applicable | Tidak ada pembayaran |
| Kegagalan pembayaran terbukti sebelum dana dicatat | paymentState = failed | Gagal |
| refund_amount sama dengan jumlah yang dibayar, pembayaran positif, atau refund penuh baris tercatat | paymentState = refunded, refundState = done | Dikembalikan (simulasi) |
| 0 < refund_amount < paid_amount, payment_status = partially_refunded | paymentState = partially_refunded, refundState = done. Tampilkan jumlah rupiah dari catatan. | Dikembalikan sebagian (simulasi) |
| Keranjang belum disetujui atau harus ditinjau ulang (REVIEW_REQUIRED) | orderStatus = draft | Tinjau pesanan |
| PREPARING, produk sedang disiapkan sebelum pembayaran | orderStatus = awaiting_payment | Menunggu pembayaran |
| PAID_CONFIRMING, UNKNOWN, UNKNOWN_BEFORE_PAYMENT, atau hasil masih belum pasti saat RECOVERING | orderStatus = pending_confirmation. Gunakan jurnal untuk status pembayaran secara terpisah. | Sedang dipastikan |
| PARTIAL setelah hasil tiap baris diketahui | orderStatus = partially_fulfilled | Sebagian terkonfirmasi |
| CONFIRMED, jurnal pembayaran induk paid dan konfirmasi setiap baris terbukti | orderStatus = paid | Dibayar (simulasi) |
| Pesanan induk dibatalkan secara otoritatif | orderStatus = cancelled | Dibatalkan |
| Jurnal alokasi positif untuk baris berhasil, atau pengembalian sesudahnya | settlementState = allocated atas nilai hold atau reversed sebesar refundAmount | Dialokasikan / dikembalikan (simulasi) |

Sumber implementasi adalah `src/lodging-interop.mjs`, `src/origin-checkout.mjs`, `src/worker.mjs` dan `src/logic.mjs`. Jika baris dalam PARTIAL masih mempunyai hasil yang belum pasti, tampilkan baris tersebut sebagai sedang dipastikan. Hasil refund nol mempertahankan status pembayaran sebelumnya. Reservasi legacy reserved dengan unpaid atau not_applicable membuktikan reservasi saja. Jangan membentuk refund positif dari harga hold. Hold aktif yang dilepas tetap memakai release 0.2.

## Pencatatan yang masih dibutuhkan

- cancellationState memakai none, requested, done atau rejected berdasarkan operasi pembatalan dan hasil penyedia. RefundState memakai none, pending atau done berdasarkan pengembalian per baris. Pembatalan kamar yang ada menghitung refund dari paid_amount menggunakan tanggal check-in. Pembatalan reservasi mitra melalui endpoint cancel sudah diimplementasikan di kandidat; bukti staging masih diperlukan.
- syncState memakai current setelah halaman event tersimpan dan backlog habis, lagging saat ada backlog atau dalam jeda pemulihan, dan failed saat pengambilan atau penyimpanan gagal. Inbox kandidat sudah menyimpan sequence. Metrik keterlambatan dan riwayat percobaan diperlukan untuk acceptance.
- Event lama dari trigger bookings menyimpan status operasional hotel. Event hold, release, expire dan bukti operasi harus tersedia sebelum menandai event dengan schemaVersion "1". Proyeksi di tabel ini merupakan panduan implementasi dan harus disetujui sebelum aktivasi.

## Candidate runtime projection

Origin responses preserve legacy fields and add orderStatus, order.canonical and addons[].canonical. Unknown reservation/payment evidence remains null; pending cancellation is not success. The revision endpoint exposes scoped syncState and timestamps when enabled; four-minute freshness is a conservative candidate threshold, not measured SLA. Approval and staging evidence remain mandatory. Primary and per-line cancellation journals now exist behind disabled-by-default flags.

### Cancellation receipt wire compatibility
Install `db/migrations/016_lodging_cancel_wire.sql` before enabling cancellation. New unpaid legacy cancellations expose `unpaid` with zero refund; existing historical cancellation journal results are not rewritten. The canonical journal continues to classify no-payment cancellation as `not_applicable`. Original simulated receipt (including persisted timestamp) and recorded refund amount remain visible in scoped cancelled hold GET; voucher is removed. Advertising cancelSupported requires the wire migration. No activation or contract version change is implied.

### Final 0.3 reconciliation gate

Final contract head `2b6e8f2` requires GET after successful CANCEL to return the persisted refundAmount, including zero, with historical receipt when paid. Origin refund proof rejects missing, mismatched or unsafe integer amounts (maximum 9007199254740991 IDR). Legacy unpaid cancellation creates no fictional refund or reversal; RELEASE remains a distinct operation. Source inspection and local regression are not remote acceptance. Verify original receipt, hold identity, replay, policy, events and allocation in isolated staging before activation.
