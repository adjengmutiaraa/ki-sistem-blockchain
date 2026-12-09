const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

// Muat file .env jika tersedia (fitur bawaan Node.js modern)
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const SQLITE_SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS attendances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  unit_name TEXT NOT NULL,
  attendance_date TEXT NOT NULL,
  check_in_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'HADIR'
    CHECK (status IN ('HADIR', 'TERLAMBAT', 'IZIN', 'SAKIT', 'ALPA')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_participant_date
  ON attendances (participant_code, attendance_date);

CREATE TABLE IF NOT EXISTS attendance_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  block_index INTEGER NOT NULL UNIQUE,
  attendance_id INTEGER NULL UNIQUE,
  timestamp TEXT NOT NULL,
  data_hash TEXT NOT NULL,
  payload_summary TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  current_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CONSTRAINT fk_block_attendance
    FOREIGN KEY (attendance_id) REFERENCES attendances(id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT
);
`;

const MYSQL_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS attendances (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    participant_code VARCHAR(32) NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    unit_name VARCHAR(80) NOT NULL,
    attendance_date DATE NOT NULL,
    check_in_time TIME NOT NULL,
    status ENUM('HADIR', 'TERLAMBAT', 'IZIN', 'SAKIT', 'ALPA') NOT NULL DEFAULT 'HADIR',
    notes VARCHAR(255) NOT NULL DEFAULT '',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_participant_date (participant_code, attendance_date)
  ) ENGINE=InnoDB`,
  `CREATE TABLE IF NOT EXISTS attendance_blocks (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    block_index INT UNSIGNED NOT NULL UNIQUE,
    attendance_id BIGINT UNSIGNED NULL UNIQUE,
    timestamp VARCHAR(30) NOT NULL,
    data_hash CHAR(64) NOT NULL,
    payload_summary TEXT NOT NULL,
    previous_hash CHAR(64) NOT NULL,
    current_hash CHAR(64) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_block_attendance
      FOREIGN KEY (attendance_id) REFERENCES attendances(id)
      ON DELETE RESTRICT
      ON UPDATE RESTRICT
  ) ENGINE=InnoDB`,
];

function sanitizeParams(params = []) {
  return params.map((v) => (v === undefined ? null : v));
}

function createSqliteAdapter(sqlitePath) {
  const { DatabaseSync } = require('node:sqlite');
  if (sqlitePath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(sqlitePath)), { recursive: true });
  }

  const db = new DatabaseSync(sqlitePath);
  db.exec(SQLITE_SCHEMA);

  let txQueue = Promise.resolve();

  const normalizeSql = (sql) => sql.replace(/\s+FOR\s+UPDATE\s*$/i, '');

  const runner = {
    driver: 'sqlite',
    async query(sql, params = []) {
      const stmt = db.prepare(normalizeSql(sql));
      return stmt.all(...sanitizeParams(params));
    },
    async execute(sql, params = []) {
      const stmt = db.prepare(normalizeSql(sql));
      const res = stmt.run(...sanitizeParams(params));
      return {
        insertId: Number(res.lastInsertRowid || 0),
        affectedRows: Number(res.changes || 0),
      };
    },
  };

  return {
    ...runner,
    info: { driver: 'sqlite', target: sqlitePath },
    async withTransaction(fn) {
      // Serialisasi transaksi pada SQLite agar await di dalam fn() tidak saling bertabrakan
      const runTx = async () => {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(runner);
          db.exec('COMMIT');
          return result;
        } catch (err) {
          try {
            db.exec('ROLLBACK');
          } catch (_) {
            // abaikan jika transaksi sudah rollback
          }
          throw err;
        }
      };

      const next = txQueue.then(runTx, runTx);
      txQueue = next.catch(() => {});
      return next;
    },
    async resetDatabase() {
      db.exec('DELETE FROM attendance_blocks; DELETE FROM attendances;');
      if (sqlitePath !== ':memory:') {
        db.exec("DELETE FROM sqlite_sequence WHERE name IN ('attendances', 'attendance_blocks');");
      }
    },
    async close() {
      db.close();
    },
  };
}

async function createMysqlAdapter(config) {
  const dbName = config.database;
  // Pastikan database ada terlebih dahulu
  const bootstrapConn = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
  });
  await bootstrapConn.query(
    `CREATE DATABASE IF NOT EXISTS \`${dbName.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await bootstrapConn.end();

  const pool = mysql.createPool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: dbName,
    waitForConnections: true,
    connectionLimit: 10,
  });

  for (const ddl of MYSQL_TABLES_SQL) {
    await pool.query(ddl);
  }

  return {
    driver: 'mysql',
    info: { driver: 'mysql', target: `${config.host}:${config.port}/${dbName}` },
    async query(sql, params = []) {
      const [rows] = await pool.query(sql, sanitizeParams(params));
      return rows;
    },
    async execute(sql, params = []) {
      const [res] = await pool.execute(sql, sanitizeParams(params));
      return {
        insertId: Number(res.insertId || 0),
        affectedRows: Number(res.affectedRows || 0),
      };
    },
    async withTransaction(fn) {
      const conn = await pool.getConnection();
      const tx = {
        driver: 'mysql',
        async query(sql, params = []) {
          const [rows] = await conn.query(sql, sanitizeParams(params));
          return rows;
        },
        async execute(sql, params = []) {
          const [res] = await conn.execute(sql, sanitizeParams(params));
          return {
            insertId: Number(res.insertId || 0),
            affectedRows: Number(res.affectedRows || 0),
          };
        },
      };

      try {
        await conn.beginTransaction();
        const result = await fn(tx);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    async resetDatabase() {
      await pool.query('DELETE FROM attendance_blocks');
      await pool.query('DELETE FROM attendances');
      await pool.query('ALTER TABLE attendance_blocks AUTO_INCREMENT = 1');
      await pool.query('ALTER TABLE attendances AUTO_INCREMENT = 1');
    },
    async close() {
      await pool.end();
    },
  };
}

async function createDatabase(overrides = {}) {
  const driver = (overrides.driver || process.env.DB_DRIVER || 'sqlite').toLowerCase();

  if (driver === 'mysql') {
    return createMysqlAdapter({
      host: overrides.host || process.env.MYSQL_HOST || '127.0.0.1',
      port: Number(overrides.port || process.env.MYSQL_PORT || 3306),
      user: overrides.user || process.env.MYSQL_USER || 'root',
      password: overrides.password ?? process.env.MYSQL_PASSWORD ?? '',
      database: overrides.database || process.env.MYSQL_DATABASE || 'attendance_blockchain',
    });
  }

  const sqlitePath =
    overrides.sqlitePath ||
    process.env.SQLITE_PATH ||
    path.resolve(process.cwd(), 'data', 'attendance_blockchain.db');
  return createSqliteAdapter(sqlitePath);
}

module.exports = { createDatabase };
