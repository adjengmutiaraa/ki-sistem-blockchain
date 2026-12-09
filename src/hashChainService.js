const crypto = require('crypto');

const GENESIS_PREV_HASH = '0'.repeat(64);
const ALLOWED_STATUSES = ['HADIR', 'TERLAMBAT', 'IZIN', 'SAKIT', 'ALPA'];

/**
 * Menghasilkan digest SHA-256 sepanjang 64 karakter heksadesimal (256-bit).
 * @param {string} input
 * @returns {string}
 */
function calculateSHA256(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Normalisasi tanggal ke format YYYY-MM-DD agar deterministik lintas driver DB.
 * @param {Date|string} value
 * @returns {string}
 */
function formatDateOnly(value) {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

/**
 * Normalisasi waktu ke format HH:MM:SS.
 * @param {string} value
 * @returns {string}
 */
function normalizeTime(value) {
  const raw = String(value || '').trim();
  if (/^\d{2}:\d{2}$/.test(raw)) {
    return `${raw}:00`;
  }
  return raw.slice(0, 8);
}

/**
 * Membentuk payload JSON kanonik dengan urutan atribut tetap
 * agar hashing bersifat 100% deterministik.
 * @param {object} row
 * @returns {string}
 */
function buildCanonicalPayload(row) {
  return JSON.stringify({
    id: Number(row.id),
    participant_code: String(row.participant_code).trim(),
    full_name: String(row.full_name).trim(),
    unit_name: String(row.unit_name).trim(),
    attendance_date: formatDateOnly(row.attendance_date),
    check_in_time: normalizeTime(row.check_in_time),
    status: String(row.status).trim().toUpperCase(),
    notes: String(row.notes ?? '').trim(),
  });
}

/**
 * Menghitung hash blok berdasarkan anatomi blok:
 * block_index | timestamp | data_hash | previous_hash.
 * @param {object} block
 * @returns {string}
 */
function computeBlockHash({ block_index, timestamp, data_hash, previous_hash }) {
  const raw = `${block_index}|${timestamp}|${data_hash}|${previous_hash}`;
  return calculateSHA256(raw);
}

/**
 * Menginisialisasi Genesis Block (block_index = 0) jika rantai masih kosong.
 * @param {object} dbOrTx
 */
async function ensureGenesisBlock(dbOrTx) {
  const rows = await dbOrTx.query(
    'SELECT * FROM attendance_blocks ORDER BY block_index ASC LIMIT 1 FOR UPDATE'
  );
  if (rows.length > 0) {
    return { created: false, block: rows[0] };
  }

  const timestamp = new Date().toISOString();
  const payloadSummary = JSON.stringify({
    genesis: true,
    system: 'Sistem Kehadiran Hash Chain',
    algorithm: 'SHA-256',
  });
  const dataHash = calculateSHA256(payloadSummary);
  const currentHash = computeBlockHash({
    block_index: 0,
    timestamp,
    data_hash: dataHash,
    previous_hash: GENESIS_PREV_HASH,
  });

  await dbOrTx.execute(
    `INSERT INTO attendance_blocks
      (block_index, attendance_id, timestamp, data_hash, payload_summary, previous_hash, current_hash)
     VALUES (?, NULL, ?, ?, ?, ?, ?)`,
    [0, timestamp, dataHash, payloadSummary, GENESIS_PREV_HASH, currentHash]
  );

  const [genesis] = await dbOrTx.query(
    'SELECT * FROM attendance_blocks WHERE block_index = 0 LIMIT 1'
  );
  return { created: true, block: genesis };
}

/**
 * Mencatat data kehadiran ke tabel off-chain dan menambahkan blok baru ke hash chain.
 * @param {object} db
 * @param {object} input
 */
async function recordAttendanceAndBlock(db, input) {
  const participantCode = String(input.participant_code || '').trim();
  const fullName = String(input.full_name || '').trim();
  const unitName = String(input.unit_name || 'Umum').trim();
  const attendanceDate = formatDateOnly(input.attendance_date);
  const checkInTime = normalizeTime(input.check_in_time);
  const status = String(input.status || 'HADIR').trim().toUpperCase();
  const notes = String(input.notes ?? '').trim();

  if (!participantCode || !fullName || !attendanceDate || !checkInTime) {
    throw new Error('Data wajib (kode peserta, nama lengkap, tanggal, jam masuk) harus diisi.');
  }
  if (!ALLOWED_STATUSES.includes(status)) {
    throw new Error(`Status tidak valid. Pilih salah satu: ${ALLOWED_STATUSES.join(', ')}`);
  }

  return db.withTransaction(async (tx) => {
    await ensureGenesisBlock(tx);

    // 1. Simpan data operasional ke tabel off-chain
    const insertRes = await tx.execute(
      `INSERT INTO attendances
        (participant_code, full_name, unit_name, attendance_date, check_in_time, status, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [participantCode, fullName, unitName, attendanceDate, checkInTime, status, notes]
    );

    const attendanceId = insertRes.insertId;
    const [attendanceRow] = await tx.query('SELECT * FROM attendances WHERE id = ?', [attendanceId]);

    // 2. Hitung data_hash dari payload kanonik
    const payloadSummary = buildCanonicalPayload(attendanceRow);
    const dataHash = calculateSHA256(payloadSummary);

    // 3. Ambil blok terakhir secara terkunci untuk mencegah race condition
    const [lastBlock] = await tx.query(
      'SELECT block_index, current_hash FROM attendance_blocks ORDER BY block_index DESC LIMIT 1 FOR UPDATE'
    );

    const nextIndex = Number(lastBlock.block_index) + 1;
    const timestamp = new Date().toISOString();
    const previousHash = lastBlock.current_hash;
    const currentHash = computeBlockHash({
      block_index: nextIndex,
      timestamp,
      data_hash: dataHash,
      previous_hash: previousHash,
    });

    // 4. Simpan blok baru ke Hash Chain
    await tx.execute(
      `INSERT INTO attendance_blocks
        (block_index, attendance_id, timestamp, data_hash, payload_summary, previous_hash, current_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [nextIndex, attendanceId, timestamp, dataHash, payloadSummary, previousHash, currentHash]
    );

    const [newBlock] = await tx.query(
      'SELECT * FROM attendance_blocks WHERE block_index = ? LIMIT 1',
      [nextIndex]
    );

    return {
      attendance: attendanceRow,
      block: newBlock,
    };
  });
}

/**
 * Mengambil seluruh rantai blok beserta data kehadiran terkait.
 * @param {object} db
 */
async function getChain(db) {
  return db.query(`
    SELECT
      b.id,
      b.block_index,
      b.attendance_id,
      b.timestamp,
      b.data_hash,
      b.payload_summary,
      b.previous_hash,
      b.current_hash,
      b.created_at,
      a.participant_code,
      a.full_name,
      a.unit_name,
      a.attendance_date,
      a.check_in_time,
      a.status AS attendance_status,
      a.notes
    FROM attendance_blocks b
    LEFT JOIN attendances a ON a.id = b.attendance_id
    ORDER BY b.block_index ASC
  `);
}

/**
 * Memvalidasi integritas seluruh rantai blok serta kecocokan data off-chain.
 * Mendeteksi TAMPERED, OFFCHAIN_MISMATCH, BROKEN_LINK (cascading), dan SEQUENCE_ERROR.
 * @param {object} db
 */
async function validateChain(db) {
  const blocks = await db.query(`
    SELECT
      b.id AS block_row_id,
      b.block_index,
      b.attendance_id,
      b.timestamp,
      b.data_hash,
      b.payload_summary,
      b.previous_hash,
      b.current_hash,
      a.id AS offchain_id,
      a.participant_code,
      a.full_name,
      a.unit_name,
      a.attendance_date,
      a.check_in_time,
      a.status AS attendance_status,
      a.notes
    FROM attendance_blocks b
    LEFT JOIN attendances a ON a.id = b.attendance_id
    ORDER BY b.block_index ASC
  `);

  if (blocks.length === 0) {
    return {
      chain_status: 'EMPTY',
      checked_at: new Date().toISOString(),
      total_blocks: 0,
      valid_blocks: 0,
      compromised_blocks: 0,
      results: [],
    };
  }

  const results = [];
  let expectedIndex = 0;
  let upstreamCompromised = false;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const blockIndex = Number(block.block_index);
    const flags = [];
    const reasons = [];

    // A. Verifikasi kontinuitas indeks (deteksi penghapusan atau penyisipan blok)
    if (blockIndex !== expectedIndex) {
      flags.push('SEQUENCE_ERROR');
      reasons.push(
        `Urutan blok tidak konsisten: diharapkan indeks #${expectedIndex}, ditemukan #${blockIndex} (indikasi blok dihapus atau disisipkan).`
      );
      upstreamCompromised = true;
    }

    // B. Verifikasi payload_summary vs data_hash
    const summaryHash = calculateSHA256(String(block.payload_summary));
    if (summaryHash !== block.data_hash) {
      flags.push('TAMPERED');
      reasons.push(
        `payload_summary pada blok tidak cocok dengan data_hash (${summaryHash.slice(0, 16)}... != ${block.data_hash.slice(0, 16)}...).`
      );
    }

    // C. Verifikasi lintas-lapisan: tabel off-chain (attendances) vs data_hash blok
    let offchainHash = null;
    if (blockIndex > 0) {
      if (!block.offchain_id) {
        flags.push('OFFCHAIN_MISMATCH');
        reasons.push('Record kehadiran terkait di tabel off-chain (attendances) tidak ditemukan.');
      } else {
        const canonicalOffchain = buildCanonicalPayload({
          id: block.offchain_id,
          participant_code: block.participant_code,
          full_name: block.full_name,
          unit_name: block.unit_name,
          attendance_date: block.attendance_date,
          check_in_time: block.check_in_time,
          status: block.attendance_status,
          notes: block.notes,
        });
        offchainHash = calculateSHA256(canonicalOffchain);

        if (offchainHash !== block.data_hash) {
          flags.push('OFFCHAIN_MISMATCH');
          reasons.push(
            `Data off-chain dimodifikasi (Avalanche Effect): hash data aktual (${offchainHash.slice(0, 16)}...) != data_hash blok (${block.data_hash.slice(0, 16)}...).`
          );
        }
      }
    }

    // D. Verifikasi integritas internal blok (re-hashing current_hash)
    const recomputedCurrentHash = computeBlockHash({
      block_index: blockIndex,
      timestamp: block.timestamp,
      data_hash: block.data_hash,
      previous_hash: block.previous_hash,
    });

    if (recomputedCurrentHash !== block.current_hash) {
      if (!flags.includes('TAMPERED')) flags.push('TAMPERED');
      reasons.push(
        `Hash blok tidak valid: hasil hitung ulang (${recomputedCurrentHash.slice(0, 16)}...) != current_hash tersimpan (${block.current_hash.slice(0, 16)}...).`
      );
    }

    // E. Verifikasi keterkaitan rantai (previous_hash & cascading effect)
    if (i === 0) {
      if (block.previous_hash !== GENESIS_PREV_HASH) {
        flags.push('BROKEN_LINK');
        reasons.push('Genesis Block (#0) harus memiliki previous_hash berupa 64 karakter nol.');
      }
    } else {
      const prevBlock = blocks[i - 1];
      const prevResult = results[i - 1];

      if (block.previous_hash !== prevBlock.current_hash) {
        flags.push('BROKEN_LINK');
        reasons.push(
          `Rantai terputus: previous_hash (${block.previous_hash.slice(0, 16)}...) != current_hash Blok #${prevBlock.block_index} (${prevBlock.current_hash.slice(0, 16)}...).`
        );
      } else if (
        block.previous_hash !== prevResult.recomputed_current_hash ||
        upstreamCompromised
      ) {
        flags.push('BROKEN_LINK');
        reasons.push(
          `Cascading Effect: integritas rantai terdampak akibat anomali pada blok hulu sebelum Blok #${blockIndex}.`
        );
      }
    }

    if (flags.length > 0) {
      upstreamCompromised = true;
    }

    let primaryStatus = 'VALID';
    if (flags.includes('TAMPERED')) {
      primaryStatus = 'TAMPERED';
    } else if (flags.includes('OFFCHAIN_MISMATCH')) {
      primaryStatus = 'OFFCHAIN_MISMATCH';
    } else if (flags.includes('BROKEN_LINK')) {
      primaryStatus = 'BROKEN_LINK';
    } else if (flags.includes('SEQUENCE_ERROR')) {
      primaryStatus = 'SEQUENCE_ERROR';
    }

    results.push({
      block_index: blockIndex,
      attendance_id: block.attendance_id,
      participant_code: block.participant_code || null,
      full_name: block.full_name || (blockIndex === 0 ? 'GENESIS BLOCK' : null),
      attendance_status: block.attendance_status || null,
      timestamp: block.timestamp,
      status: primaryStatus,
      flags,
      reasons,
      stored_data_hash: block.data_hash,
      recomputed_offchain_hash: offchainHash,
      stored_previous_hash: block.previous_hash,
      stored_current_hash: block.current_hash,
      recomputed_current_hash: recomputedCurrentHash,
    });

    expectedIndex = blockIndex + 1;
  }

  const compromisedCount = results.filter((r) => r.status !== 'VALID').length;

  return {
    chain_status: compromisedCount === 0 ? 'VALID' : 'COMPROMISED',
    checked_at: new Date().toISOString(),
    total_blocks: results.length,
    valid_blocks: results.length - compromisedCount,
    compromised_blocks: compromisedCount,
    results,
  };
}

module.exports = {
  GENESIS_PREV_HASH,
  ALLOWED_STATUSES,
  calculateSHA256,
  buildCanonicalPayload,
  computeBlockHash,
  ensureGenesisBlock,
  recordAttendanceAndBlock,
  getChain,
  validateChain,
};
