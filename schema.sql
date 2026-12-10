-- Skema Basis Data Hibrida: Sistem E-Voting Pilkades Berbasis Blockchain 3-Node
-- Catatan: Dalam implementasi SQLite 3-Node, tabel off-chain berada di data/offchain_registry.db,
-- sedangkan tabel `blocks` direplikasi secara independen di 3 node:
-- data/node_ppkd.db, data/node_saksi1.db, dan data/node_saksi2.db.

-- =====================================================================
-- 1. BAGIAN OFF-CHAIN (OTORITAS PPKD - TERPISAH TOTAL DARI LEDGER SUARA)
-- =====================================================================

-- Daftar Pemilih Tetap (DPT): tidak menyimpan NIK mentah & tidak terhubung ke pilihan suara
CREATE TABLE IF NOT EXISTS dpt_voters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nik_hash CHAR(64) NOT NULL UNIQUE,      -- SHA-256(NIK + ":" + DPT_SALT)
  voter_name TEXT NOT NULL,
  rt_rw TEXT NOT NULL,
  has_voted INTEGER NOT NULL DEFAULT 0 CHECK (has_voted IN (0, 1)),
  voted_at TEXT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Token Sekali Pakai: tanpa Foreign Key ke dpt_voters (menjaga unlinkability / kerahasiaan)
CREATE TABLE IF NOT EXISTS voting_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash CHAR(64) NOT NULL UNIQUE,    -- SHA-256(raw_token + ":" + TOKEN_SALT)
  is_used INTEGER NOT NULL DEFAULT 0 CHECK (is_used IN (0, 1)),
  issued_at TEXT NOT NULL,
  used_at TEXT NULL
);

-- Master Data Calon Kepala Desa
CREATE TABLE IF NOT EXISTS candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_code TEXT NOT NULL UNIQUE,    -- Contoh: '01', '02', '03'
  candidate_name TEXT NOT NULL,
  vision_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- =====================================================================
-- 2. BAGIAN ON-CHAIN LEDGER (DIREPLIKASI PADA 3 NODE INDEPENDEN)
-- =====================================================================

CREATE TABLE IF NOT EXISTS blocks (
  block_index INTEGER PRIMARY KEY,        -- 0 = Genesis Block, 1..N = Blok Suara
  timestamp TEXT NOT NULL,                -- ISO-8601 UTC deterministik
  token_hash CHAR(64) NOT NULL UNIQUE,    -- Mencegah token yang sama masuk 2x ke rantai
  candidate_code TEXT NOT NULL,           -- 'GENESIS' atau kode calon ('01', '02', ...)
  previous_hash CHAR(64) NOT NULL,        -- 64 nol untuk Genesis, atau hash blok sebelumnya
  hash CHAR(64) NOT NULL                  -- SHA-256(index|timestamp|token_hash|candidate_code|previous_hash)
);
