# Sistem Pencatatan Kehadiran Berbasis Hash Chain (SHA-256)

Aplikasi pencatatan kehadiran dengan arsitektur hibrida (*off-chain* `attendances` + *hash chain* `attendance_blocks`) untuk menjamin integritas data menggunakan SHA-256, Genesis Block, *Avalanche Effect*, dan deteksi *Cascading Effect*.

## Struktur Proyek
- [schema.sql](schema.sql) — Skema DDL MySQL siap impor ke phpMyAdmin / HeidiSQL / MySQL Workbench.
- [src/db.js](src/db.js) — Adapter basis data ganda (`sqlite` bawaan Node.js & `mysql` untuk Laragon).
- [src/hashChainService.js](src/hashChainService.js) — Logika kanonisasi payload, SHA-256, pembentukan Genesis Block, penambahan blok transaksional, dan `validateChain()`.
- [src/server.js](src/server.js) — Server Express & REST API + endpoint Lab Simulasi Manipulasi.
- [public/index.html](public/index.html) & [public/app.js](public/app.js) — Antarmuka Web (Form Kehadiran, Lab Simulasi Manipulasi DB, Tabel Off-Chain, dan Ledger Explorer).
- [tests/hashChain.test.js](tests/hashChain.test.js) — Suite pengujian otomatis (9 skenario matriks + integrasi HTTP).

## Cara Menjalankan

### Mode 1: Langsung Jalan Tanpa Setup (SQLite Bawaan Node.js)
```powershell
npm start
```
Buka browser: `http://localhost:3000`. Database otomatis dibuat di `data/attendance_blockchain.db`.

### Mode 2: Menggunakan MySQL Laragon / phpMyAdmin
1. Jalankan Laragon dan pastikan service **MySQL** aktif di port `3306`.
2. (Opsional) Salin `.env.example` menjadi `.env` dan sesuaikan kredensial MySQL Anda.
3. Jalankan:
```powershell
npm run start:mysql
```
Aplikasi otomatis membuat database `attendance_blockchain` beserta tabel `attendances` dan `attendance_blocks` jika belum ada, sehingga dapat langsung diaudit/dimanipulasi lewat phpMyAdmin atau HeidiSQL.

## Menjalankan Pengujian Otomatis
```powershell
npm test
```
