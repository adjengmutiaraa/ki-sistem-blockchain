# Sistem E-Voting Pilkades Berbasis Blockchain 3-Node (SHA-256)

Prototipe akademik Sistem E-Voting Pemilihan Kepala Desa (Pilkades) dengan arsitektur hibrida (*Off-Chain Registry* + *On-Chain Hash Chain*) pada **3 node independen**:
1. **Node 1 (`ppkd`)** — Panitia Pemilihan Kepala Desa (`data/node_ppkd.db`)
2. **Node 2 (`saksi_1`)** — Saksi Calon 01 (`data/node_saksi1.db`)
3. **Node 3 (`saksi_2`)** — Saksi Calon 02 (`data/node_saksi2.db`)

## Fitur Utama Keamanan Informasi
- **Privasi & Anonimitas (*Unlinkability*)**: NIK di-hash (`SHA-256(NIK + salt)`), tidak disimpan mentah; tabel `dpt_voters` hanya mencatat `has_voted` tanpa tautan ke `voting_tokens` maupun `blocks`.
- **Anti-Double Voting**: Penolakan ganda pada tingkat verifikasi NIK (`has_voted = 1`), pemakaian token (`is_used = 1`), dan keunikan `token_hash` di ledger blok.
- **Deteksi Manipulasi & *Cascading Effect***: `validateChain()` mendeteksi perubahan 1 field (`BLOCK_HASH_MISMATCH`) maupun putusnya tautan `previous_hash` (`PREVIOUS_HASH_MISMATCH`).
- **Konsensus Kuorum 2/3 & Rekapitulasi Otomatis**: Jika 1 node dimanipulasi langsung via database, 2 node saksi menolak versi yang rusak dan rekapitulasi suara tetap dihitung dari rantai mayoritas yang sah.

## Struktur Berkas
- [schema.sql](schema.sql) — Skema SQL off-chain & on-chain.
- [src/votingCryptoService.js](src/votingCryptoService.js) — Hashing NIK+salt, token sekali pakai, SHA-256 blok, `validateChain()`, `compareThreeNodes()`, dan `tallyVotesFromChain()`.
- [src/pilkadesEngine.js](src/pilkadesEngine.js) — Mesin 3-node SQLite (`node:sqlite`), verifikasi DPT, pencoblosan, konsensus 2/3, dan Lab Simulasi Manipulasi.
- [src/server.js](src/server.js) — Server Express & REST API.
- [public/index.html](public/index.html) & [public/app.js](public/app.js) — UI Web 4 tab (Panitia PPKD, Bilik Suara, Explorer 3-Node & Rekap, Lab Manipulasi).
- [tests/pilkades.test.js](tests/pilkades.test.js) — Suite pengujian otomatis (`node --test`).

## Cara Menjalankan
```powershell
npm start
```
Buka browser ke `http://localhost:3000`.

## Menjalankan Pengujian Otomatis
```powershell
npm test
```
