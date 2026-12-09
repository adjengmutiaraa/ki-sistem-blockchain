const path = require('path');
const express = require('express');
const { createDatabase } = require('./db');
const {
  calculateSHA256,
  ensureGenesisBlock,
  recordAttendanceAndBlock,
  getChain,
  validateChain,
} = require('./hashChainService');

function createApp(db) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.resolve(__dirname, '..', 'public')));

  // Informasi sistem & driver basis data aktif
  app.get('/api/info', async (req, res) => {
    try {
      const chain = await getChain(db);
      res.json({
        ...db.info,
        total_blocks: chain.length,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Inisialisasi Genesis Block (index 0)
  app.post('/api/chain/init', async (req, res) => {
    try {
      const result = await db.withTransaction((tx) => ensureGenesisBlock(tx));
      res.json({
        message: result.created ? 'Genesis Block (#0) berhasil dibuat.' : 'Genesis Block (#0) sudah ada.',
        ...result,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Daftar data kehadiran off-chain
  app.get('/api/attendances', async (req, res) => {
    try {
      const rows = await db.query(`
        SELECT a.*, b.block_index, b.data_hash, b.current_hash
        FROM attendances a
        LEFT JOIN attendance_blocks b ON b.attendance_id = a.id
        ORDER BY a.id ASC
      `);
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Catat kehadiran baru + bentuk blok baru pada hash chain
  app.post('/api/attendance', async (req, res) => {
    try {
      const created = await recordAttendanceAndBlock(db, req.body || {});
      res.status(201).json(created);
    } catch (err) {
      const statusCode = err.message.includes('harus diisi') || err.message.includes('Status tidak valid') ? 400 : 500;
      res.status(statusCode).json({ error: err.message });
    }
  });

  // Ambil seluruh rantai blok
  app.get('/api/chain', async (req, res) => {
    try {
      const chain = await getChain(db);
      res.json(chain);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Audit & validasi integritas rantai blok
  app.get('/api/chain/validate', async (req, res) => {
    try {
      const report = await validateChain(db);
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lab: Seed data contoh untuk demo cepat
  app.post('/api/lab/seed', async (req, res) => {
    try {
      await db.resetDatabase();
      await db.withTransaction((tx) => ensureGenesisBlock(tx));

      const samples = [
        {
          participant_code: '220101001',
          full_name: 'Budi Santoso',
          unit_name: 'TI-5A',
          attendance_date: '2026-12-09',
          check_in_time: '07:55:00',
          status: 'HADIR',
          notes: 'Hadir tepat waktu',
        },
        {
          participant_code: '220101002',
          full_name: 'Sari Wulandari',
          unit_name: 'TI-5A',
          attendance_date: '2026-12-09',
          check_in_time: '08:00:00',
          status: 'HADIR',
          notes: 'Hadir tepat waktu',
        },
        {
          participant_code: '220101003',
          full_name: 'Andi Pratama',
          unit_name: 'TI-5A',
          attendance_date: '2026-12-09',
          check_in_time: '08:25:00',
          status: 'TERLAMBAT',
          notes: 'Terlambat 25 menit',
        },
        {
          participant_code: '220101004',
          full_name: 'Dewi Anggraini',
          unit_name: 'TI-5A',
          attendance_date: '2026-12-09',
          check_in_time: '08:02:00',
          status: 'HADIR',
          notes: 'Hadir',
        },
      ];

      for (const item of samples) {
        await recordAttendanceAndBlock(db, item);
      }

      res.json({
        message: 'Berhasil mereset dan membuat Genesis Block + 4 blok kehadiran contoh.',
        total_blocks: 5,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lab: Reset database + Genesis Block baru
  app.post('/api/lab/reset', async (req, res) => {
    try {
      await db.resetDatabase();
      const genesis = await db.withTransaction((tx) => ensureGenesisBlock(tx));
      res.json({ message: 'Database direset. Genesis Block (#0) dibuat ulang.', ...genesis });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lab: Simulasi serangan manipulasi langsung ke database (untuk uji & presentasi)
  app.post('/api/lab/tamper', async (req, res) => {
    try {
      const { scenario, block_index = 1 } = req.body || {};
      const targetIndex = Number(block_index);

      const [targetBlock] = await db.query(
        'SELECT * FROM attendance_blocks WHERE block_index = ?',
        [targetIndex]
      );
      if (!targetBlock) {
        return res.status(404).json({ error: `Blok #${targetIndex} tidak ditemukan.` });
      }

      let executedSql = '';
      let description = '';

      if (scenario === 'offchain_status') {
        if (!targetBlock.attendance_id) {
          return res.status(400).json({ error: 'Genesis Block tidak memiliki data off-chain. Pilih blok >= 1.' });
        }
        const [att] = await db.query('SELECT status FROM attendances WHERE id = ?', [targetBlock.attendance_id]);
        const newStatus = att && att.status === 'HADIR' ? 'IZIN' : 'HADIR';
        executedSql = `UPDATE attendances SET status = '${newStatus}' WHERE id = ${targetBlock.attendance_id};`;
        await db.execute('UPDATE attendances SET status = ? WHERE id = ?', [newStatus, targetBlock.attendance_id]);
        description = `Mengubah kolom status pada tabel off-chain attendances (id=${targetBlock.attendance_id}) menjadi '${newStatus}' tanpa menyentuh tabel blok.`;
      } else if (scenario === 'block_payload') {
        const tamperedSummary = `${targetBlock.payload_summary} `; // tambah 1 spasi saja!
        executedSql = `UPDATE attendance_blocks SET payload_summary = CONCAT(payload_summary, ' ') WHERE block_index = ${targetIndex};`;
        await db.execute('UPDATE attendance_blocks SET payload_summary = ? WHERE block_index = ?', [
          tamperedSummary,
          targetIndex,
        ]);
        description = `Menambahkan 1 karakter spasi pada payload_summary Blok #${targetIndex} untuk menguji Avalanche Effect.`;
      } else if (scenario === 'block_current_hash') {
        const lastChar = targetBlock.current_hash.slice(-1);
        const flipped = lastChar === 'a' ? 'b' : 'a';
        const tamperedHash = targetBlock.current_hash.slice(0, -1) + flipped;
        executedSql = `UPDATE attendance_blocks SET current_hash = '${tamperedHash}' WHERE block_index = ${targetIndex};`;
        await db.execute('UPDATE attendance_blocks SET current_hash = ? WHERE block_index = ?', [
          tamperedHash,
          targetIndex,
        ]);
        description = `Mengubah 1 karakter terakhir current_hash Blok #${targetIndex} ('${lastChar}' -> '${flipped}') untuk memicu TAMPERED + BROKEN_LINK (Cascading Effect).`;
      } else if (scenario === 'block_previous_hash') {
        if (targetIndex === 0) {
          return res.status(400).json({ error: 'Pilih blok >= 1 untuk simulasi putus rantai previous_hash.' });
        }
        const fakePrev = calculateSHA256(`fake-prev-${Date.now()}`);
        executedSql = `UPDATE attendance_blocks SET previous_hash = '${fakePrev}' WHERE block_index = ${targetIndex};`;
        await db.execute('UPDATE attendance_blocks SET previous_hash = ? WHERE block_index = ?', [
          fakePrev,
          targetIndex,
        ]);
        description = `Memodifikasi previous_hash pada Blok #${targetIndex} agar tidak cocok dengan blok sebelumnya.`;
      } else if (scenario === 'delete_block') {
        if (targetIndex === 0) {
          return res.status(400).json({ error: 'Pilih blok tengah (>= 1) untuk simulasi penghapusan blok.' });
        }
        executedSql = `DELETE FROM attendance_blocks WHERE block_index = ${targetIndex};`;
        await db.execute('DELETE FROM attendance_blocks WHERE block_index = ?', [targetIndex]);
        description = `Menghapus Blok #${targetIndex} langsung dari attendance_blocks untuk memicu SEQUENCE_ERROR & BROKEN_LINK.`;
      } else {
        return res.status(400).json({ error: 'Skenario manipulasi tidak dikenal.' });
      }

      res.json({
        message: 'Simulasi manipulasi database berhasil dijalankan.',
        scenario,
        target_block_index: targetIndex,
        description,
        executed_sql: executedSql,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return app;
}

async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const db = await createDatabase();
  await db.withTransaction((tx) => ensureGenesisBlock(tx));

  const app = createApp(db);
  const server = app.listen(port, () => {
    console.log(`[Attendance Hash Chain] Server aktif di http://localhost:${port}`);
    console.log(`[Database] Driver: ${db.info.driver} | Target: ${db.info.target}`);
  });

  process.on('SIGINT', async () => {
    server.close();
    await db.close();
    process.exit(0);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Gagal menjalankan server:', err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
