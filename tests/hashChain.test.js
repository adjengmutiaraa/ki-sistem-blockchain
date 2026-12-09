const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db');
const {
  GENESIS_PREV_HASH,
  calculateSHA256,
  ensureGenesisBlock,
  recordAttendanceAndBlock,
  validateChain,
} = require('../src/hashChainService');
const { createApp } = require('../src/server');

async function setupSampleChain(db) {
  await db.withTransaction((tx) => ensureGenesisBlock(tx));
  const samples = [
    {
      participant_code: '220101001',
      full_name: 'Budi Santoso',
      unit_name: 'TI-5A',
      attendance_date: '2026-12-09',
      check_in_time: '07:55:00',
      status: 'HADIR',
      notes: 'Tepat waktu',
    },
    {
      participant_code: '220101002',
      full_name: 'Sari Wulandari',
      unit_name: 'TI-5A',
      attendance_date: '2026-12-09',
      check_in_time: '08:00:00',
      status: 'HADIR',
      notes: 'Tepat waktu',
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
  ];
  for (const s of samples) {
    await recordAttendanceAndBlock(db, s);
  }
}

test('UJI-01: Inisialisasi Genesis Block (index 0) deterministik dan idempoten', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    const first = await db.withTransaction((tx) => ensureGenesisBlock(tx));
    assert.equal(first.created, true);
    assert.equal(first.block.block_index, 0);
    assert.equal(first.block.attendance_id, null);
    assert.equal(first.block.previous_hash, GENESIS_PREV_HASH);
    assert.equal(first.block.current_hash.length, 64);

    const second = await db.withTransaction((tx) => ensureGenesisBlock(tx));
    assert.equal(second.created, false);
    assert.equal(second.block.current_hash, first.block.current_hash);
  } finally {
    await db.close();
  }
});

test('UJI-02 & UJI-03: Input absensi normal membentuk rantai utuh dan validasi menghasilkan VALID', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);
    const report = await validateChain(db);

    assert.equal(report.chain_status, 'VALID');
    assert.equal(report.total_blocks, 4);
    assert.equal(report.valid_blocks, 4);
    assert.equal(report.compromised_blocks, 0);

    for (let i = 1; i < report.results.length; i++) {
      assert.equal(
        report.results[i].stored_previous_hash,
        report.results[i - 1].stored_current_hash
      );
    }
  } finally {
    await db.close();
  }
});

test('UJI-04: Perubahan 1 nilai data off-chain (attendances) memicu OFFCHAIN_MISMATCH & Avalanche Effect', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    // Ubah status Andi (id=3, block_index=3) dari TERLAMBAT menjadi HADIR langsung di tabel off-chain
    await db.execute("UPDATE attendances SET status = 'HADIR' WHERE id = 3");

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    assert.equal(report.results[0].status, 'VALID');
    assert.equal(report.results[1].status, 'VALID');
    assert.equal(report.results[2].status, 'VALID');
    assert.equal(report.results[3].status, 'OFFCHAIN_MISMATCH');
    assert.notEqual(
      report.results[3].recomputed_offchain_hash,
      report.results[3].stored_data_hash
    );
  } finally {
    await db.close();
  }
});

test('UJI-05: Perubahan 1 karakter pada payload_summary blok memicu TAMPERED & Cascading Effect', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    const [b1] = await db.query('SELECT payload_summary FROM attendance_blocks WHERE block_index = 1');
    await db.execute('UPDATE attendance_blocks SET payload_summary = ? WHERE block_index = 1', [
      `${b1.payload_summary} `,
    ]);

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    assert.equal(report.results[1].status, 'TAMPERED');
    assert.equal(report.results[2].status, 'BROKEN_LINK');
    assert.equal(report.results[3].status, 'BROKEN_LINK');
  } finally {
    await db.close();
  }
});

test('UJI-06: Perubahan current_hash pada blok tengah memicu TAMPERED & BROKEN_LINK (Cascading Effect)', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    const [b1] = await db.query('SELECT current_hash FROM attendance_blocks WHERE block_index = 1');
    const flipped = b1.current_hash.slice(0, -1) + (b1.current_hash.endsWith('a') ? 'b' : 'a');
    await db.execute('UPDATE attendance_blocks SET current_hash = ? WHERE block_index = 1', [flipped]);

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    assert.equal(report.results[1].status, 'TAMPERED');
    assert.equal(report.results[2].status, 'BROKEN_LINK');
    assert.equal(report.results[3].status, 'BROKEN_LINK');
  } finally {
    await db.close();
  }
});

test('UJI-07: Perubahan previous_hash pada suatu blok memicu TAMPERED + BROKEN_LINK', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    const fakePrev = calculateSHA256('tampered-previous-hash');
    await db.execute('UPDATE attendance_blocks SET previous_hash = ? WHERE block_index = 2', [fakePrev]);

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    assert.equal(report.results[2].status, 'TAMPERED');
    assert.ok(report.results[2].flags.includes('BROKEN_LINK'));
    assert.equal(report.results[3].status, 'BROKEN_LINK');
  } finally {
    await db.close();
  }
});

test('UJI-08: Penghapusan blok di tengah rantai memicu SEQUENCE_ERROR & BROKEN_LINK', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    await db.execute('DELETE FROM attendance_blocks WHERE block_index = 2');

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    assert.equal(report.total_blocks, 3);
    // Indeks ke-2 dalam array hasil adalah block_index 3
    assert.ok(report.results[2].flags.includes('SEQUENCE_ERROR'));
    assert.ok(report.results[2].flags.includes('BROKEN_LINK'));
  } finally {
    await db.close();
  }
});

test('UJI-09: Penyisipan blok palsu dengan indeks lompat atau hash tidak sah terdeteksi', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    await setupSampleChain(db);

    await db.execute(
      `INSERT INTO attendance_blocks
        (block_index, attendance_id, timestamp, data_hash, payload_summary, previous_hash, current_hash)
       VALUES (5, NULL, '2026-12-09T10:00:00.000Z', ?, '{"fake":true}', ?, ?)`,
      [calculateSHA256('{"fake":true}'), calculateSHA256('prev'), calculateSHA256('curr')]
    );

    const report = await validateChain(db);
    assert.equal(report.chain_status, 'COMPROMISED');
    const inserted = report.results.find((r) => r.block_index === 5);
    assert.ok(inserted);
    assert.ok(inserted.flags.includes('SEQUENCE_ERROR'));
    assert.ok(inserted.flags.includes('TAMPERED'));
    assert.ok(inserted.flags.includes('BROKEN_LINK'));
  } finally {
    await db.close();
  }
});

test('Integrasi HTTP API: POST /api/attendance, GET /api/chain/validate, dan /api/lab/tamper', async () => {
  const db = await createDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const app = createApp(db);
  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const seedRes = await fetch(`${baseUrl}/api/lab/seed`, { method: 'POST' });
    assert.equal(seedRes.status, 200);

    const addRes = await fetch(`${baseUrl}/api/attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participant_code: '220101005',
        full_name: 'Rina Kartika',
        unit_name: 'TI-5A',
        attendance_date: '2026-12-09',
        check_in_time: '08:05:00',
        status: 'HADIR',
        notes: 'Demo HTTP',
      }),
    });
    assert.equal(addRes.status, 201);
    const created = await addRes.json();
    assert.equal(created.block.block_index, 5);

    const validRes = await fetch(`${baseUrl}/api/chain/validate`);
    const validBody = await validRes.json();
    assert.equal(validBody.chain_status, 'VALID');
    assert.equal(validBody.total_blocks, 6);

    const tamperRes = await fetch(`${baseUrl}/api/lab/tamper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'block_current_hash', block_index: 2 }),
    });
    assert.equal(tamperRes.status, 200);

    const compromisedRes = await fetch(`${baseUrl}/api/chain/validate`);
    const compromisedBody = await compromisedRes.json();
    assert.equal(compromisedBody.chain_status, 'COMPROMISED');
    assert.equal(compromisedBody.results[2].status, 'TAMPERED');
    assert.equal(compromisedBody.results[3].status, 'BROKEN_LINK');
  } finally {
    server.close();
    await db.close();
  }
});
