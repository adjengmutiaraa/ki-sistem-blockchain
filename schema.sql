-- Skema Basis Data MySQL: Sistem Pencatatan Kehadiran Berbasis Hash Chain
CREATE DATABASE IF NOT EXISTS attendance_blockchain
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE attendance_blockchain;

-- 1. Tabel Operasional Kehadiran (Off-Chain)
CREATE TABLE IF NOT EXISTS attendances (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  participant_code VARCHAR(32) NOT NULL COMMENT 'NIM / NIP / ID Pegawai',
  full_name VARCHAR(120) NOT NULL,
  unit_name VARCHAR(80) NOT NULL COMMENT 'Kelas / Divisi',
  attendance_date DATE NOT NULL,
  check_in_time TIME NOT NULL,
  status ENUM('HADIR', 'TERLAMBAT', 'IZIN', 'SAKIT', 'ALPA') NOT NULL DEFAULT 'HADIR',
  notes VARCHAR(255) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_participant_date (participant_code, attendance_date)
) ENGINE=InnoDB;

-- 2. Tabel Rantai Blok Integritas (Hash Chain Ledger)
CREATE TABLE IF NOT EXISTS attendance_blocks (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  block_index INT UNSIGNED NOT NULL UNIQUE,
  attendance_id BIGINT UNSIGNED NULL UNIQUE COMMENT 'NULL khusus Genesis Block (index 0)',
  timestamp VARCHAR(30) NOT NULL COMMENT 'ISO-8601 UTC deterministik',
  data_hash CHAR(64) NOT NULL COMMENT 'SHA-256 (64 hex) dari payload kanonik',
  payload_summary TEXT NOT NULL COMMENT 'Salinan JSON kanonik untuk transparansi audit',
  previous_hash CHAR(64) NOT NULL COMMENT '64 nol untuk Genesis, atau current_hash blok sebelumnya',
  current_hash CHAR(64) NOT NULL COMMENT 'SHA-256 dari index|timestamp|data_hash|previous_hash',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_block_attendance
    FOREIGN KEY (attendance_id) REFERENCES attendances(id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
) ENGINE=InnoDB;
