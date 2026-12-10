const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PilkadesBlockchainEngine } = require('../src/pilkadesEngine');
const { computeBlockHash, validateChain } = require('../src/votingCryptoService');
const { createApp } = require('../src/server');

function createTempEngine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilkades-bc-'));
  const engine = new PilkadesBlockchainEngine(dir);
  return {
    engine,
    cleanup() {
      engine.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('TC-01: Pendaftaran calon & DPT menyimpan NIK dalam bentuk hash (tanpa plaintext)', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.registerCandidate({ candidate_code: '01', candidate_name: 'H. Budi' });
    const rawNik = '3201010101010001';
    const voter = engine.registerVoter({ nik: rawNik, voter_name: 'Ahmad', rt_rw: 'RT 01/02' });

    assert.equal(voter.nik_hash.length, 64);
    assert.notEqual(voter.nik_hash, rawNik);

    const rows = engine.listDptPublicView();
    assert.equal(rows.length, 1);
    assert.equal(JSON.stringify(rows).includes(rawNik), false);

    assert.throws(
      () => engine.registerVoter({ nik: rawNik, voter_name: 'Ahmad Duplikat', rt_rw: 'RT 01/02' }),
      /duplikasi ditolak/i
    );
  } finally {
    cleanup();
  }
});

test('TC-02: Pencoblosan valid membentuk blok identik pada 3 node & Genesis identik', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const t1 = engine.verifyVoterAndIssueToken('3201010101010001');
    const voteRes = engine.castVote({ raw_token: t1.raw_token, candidate_code: '01' });

    assert.equal(voteRes.block.block_index, 1);
    assert.equal(voteRes.nodeAcceptances.ppkd.accepted, true);
    assert.equal(voteRes.nodeAcceptances.saksi_1.accepted, true);
    assert.equal(voteRes.nodeAcceptances.saksi_2.accepted, true);

    const audit = engine.auditThreeNodes();
    assert.equal(audit.consensusReached, true);
    assert.equal(audit.agreeingNodesCount, 3);
    assert.equal(audit.nodes.ppkd.chain.length, 2);
    assert.equal(audit.nodes.ppkd.headHash, audit.nodes.saksi_1.headHash);
    assert.equal(audit.nodes.saksi_1.headHash, audit.nodes.saksi_2.headHash);
  } finally {
    cleanup();
  }
});

test('TC-03 & TC-04: Anti-Double Voting menolak NIK ulang maupun token ulang', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const nik = '3201010101010001';
    const { raw_token } = engine.verifyVoterAndIssueToken(nik);

    // TC-03: Verifikasi ulang dengan NIK yang sama harus ditolak
    assert.throws(() => engine.verifyVoterAndIssueToken(nik), /ANTI-DOUBLE VOTING/i);

    // Coblos pertama sah
    engine.castVote({ raw_token, candidate_code: '01' });

    // TC-04: Coblos ulang dengan token yang sama harus ditolak
    assert.throws(() => engine.castVote({ raw_token, candidate_code: '02' }), /ANTI-DOUBLE VOTING/i);
  } finally {
    cleanup();
  }
});

test('TC-05: Privasi (Unlinkability) — ledger blok tidak mengandung identitas pemilih', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const { raw_token } = engine.verifyVoterAndIssueToken('3201010101010002');
    engine.castVote({ raw_token, candidate_code: '02' });

    const blocks = engine.getNodeChain('ppkd');
    const serialized = JSON.stringify(blocks);
    assert.equal(serialized.includes('3201010101010002'), false);
    assert.equal(serialized.includes('Dewi Lestari'), false);
    assert.equal(serialized.includes(raw_token), false);
    assert.deepEqual(Object.keys(blocks[1]).sort(), [
      'block_index',
      'candidate_code',
      'hash',
      'previous_hash',
      'timestamp',
      'token_hash',
    ]);
  } finally {
    cleanup();
  }
});

test('TC-06: Avalanche Effect SHA-256 pada perubahan 1 karakter kode calon', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    const res = engine.demonstrateAvalanche(
      '1|2026-12-10T10:00:00.000Z|abc123|01|0000',
      '1|2026-12-10T10:00:00.000Z|abc123|02|0000'
    );
    assert.notEqual(res.hashA, res.hashB);
    assert.ok(res.bitDifferencePercent > 35, `Bit diff terlalu kecil: ${res.bitDifferencePercent}%`);
  } finally {
    cleanup();
  }
});

test('TC-07: Manipulasi 1 field suara di Node PPKD memicu BLOCK_HASH_MISMATCH & ditolak Saksi 1 & 2', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const v1 = engine.verifyVoterAndIssueToken('3201010101010001');
    const v2 = engine.verifyVoterAndIssueToken('3201010101010002');
    const v3 = engine.verifyVoterAndIssueToken('3201010101010003');
    engine.castVote({ raw_token: v1.raw_token, candidate_code: '01' });
    engine.castVote({ raw_token: v2.raw_token, candidate_code: '01' });
    engine.castVote({ raw_token: v3.raw_token, candidate_code: '02' });

    // Serangan: Ubah Blok #1 di node ppkd dari 01 -> 02
    engine.simulateTamper({
      nodeName: 'ppkd',
      blockIndex: 1,
      newCandidateCode: '02',
      mode: 'field_only',
    });

    const audit = engine.auditThreeNodes();
    assert.equal(audit.consensusReached, true);
    assert.equal(audit.agreeingNodesCount, 2);
    assert.equal(audit.nodes.ppkd.status, 'REJECTED_COMPROMISED');
    assert.equal(audit.nodes.ppkd.internalValid, false);
    assert.equal(audit.nodes.ppkd.issues[0].type, 'BLOCK_HASH_MISMATCH');
    assert.equal(audit.nodes.saksi_1.status, 'TRUSTED_SYNCED');
    assert.equal(audit.nodes.saksi_2.status, 'TRUSTED_SYNCED');

    // Rekapitulasi tetap 01: 2, 02: 1
    assert.equal(audit.tally.results.find((r) => r.candidate_code === '01').votes, 2);
    assert.equal(audit.tally.results.find((r) => r.candidate_code === '02').votes, 1);
  } finally {
    cleanup();
  }
});

test('TC-08: Manipulasi blok tengah + hitung ulang hash target memicu Cascading Effect (PREVIOUS_HASH_MISMATCH)', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const v1 = engine.verifyVoterAndIssueToken('3201010101010001');
    const v2 = engine.verifyVoterAndIssueToken('3201010101010002');
    engine.castVote({ raw_token: v1.raw_token, candidate_code: '01' });
    engine.castVote({ raw_token: v2.raw_token, candidate_code: '01' });

    engine.simulateTamper({
      nodeName: 'ppkd',
      blockIndex: 1,
      newCandidateCode: '02',
      mode: 'recompute_target',
    });

    const ppkdValidation = validateChain(engine.getNodeChain('ppkd'));
    assert.equal(ppkdValidation.isValid, false);
    assert.ok(
      ppkdValidation.issues.some((i) => i.type === 'PREVIOUS_HASH_MISMATCH' && i.block_index === 2)
    );
  } finally {
    cleanup();
  }
});

test('TC-09 & TC-10: Rekalkulasi paksa seluruh rantai di 1 node tetap ditolak kuorum 2/3 & rekap tetap sah', () => {
  const { engine, cleanup } = createTempEngine();
  try {
    engine.seedDemoData();
    const v1 = engine.verifyVoterAndIssueToken('3201010101010001');
    const v2 = engine.verifyVoterAndIssueToken('3201010101010002');
    const v3 = engine.verifyVoterAndIssueToken('3201010101010003');
    engine.castVote({ raw_token: v1.raw_token, candidate_code: '01' });
    engine.castVote({ raw_token: v2.raw_token, candidate_code: '01' });
    engine.castVote({ raw_token: v3.raw_token, candidate_code: '02' });

    // Penyerang menghitung ulang seluruh hash dari Blok #1 sampai #3 pada node ppkd
    engine.simulateTamper({
      nodeName: 'ppkd',
      blockIndex: 1,
      newCandidateCode: '02',
      mode: 'recompute_chain',
    });

    const audit = engine.auditThreeNodes();
    assert.equal(audit.nodes.ppkd.internalValid, true);
    assert.equal(audit.nodes.ppkd.matchesMajority, false);
    assert.equal(audit.nodes.ppkd.status, 'REJECTED_COMPROMISED');
    assert.equal(audit.agreeingNodesCount, 2);

    // TC-10: Rekapitulasi tetap utuh (01: 2, 02: 1)
    assert.equal(audit.tally.totalValidVotes, 3);
    assert.equal(audit.tally.results.find((r) => r.candidate_code === '01').votes, 2);
    assert.equal(audit.tally.results.find((r) => r.candidate_code === '02').votes, 1);

    // Pemulihan node dari konsensus mayoritas
    engine.resyncNodeFromConsensus('ppkd');
    const afterResync = engine.auditThreeNodes();
    assert.equal(afterResync.agreeingNodesCount, 3);
    assert.equal(afterResync.nodes.ppkd.status, 'TRUSTED_SYNCED');
  } finally {
    cleanup();
  }
});

test('Integrasi HTTP API: alur lengkap seed -> verify -> vote -> anti-double -> tamper -> audit', async () => {
  const { engine, cleanup } = createTempEngine();
  const app = createApp(engine);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Seed demo data
    const seedRes = await fetch(`${baseUrl}/api/lab/seed`, { method: 'POST' });
    assert.equal(seedRes.status, 200);

    // 2. Verifikasi NIK & dapat token
    const verRes = await fetch(`${baseUrl}/api/voter/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nik: '3201010101010001' }),
    });
    assert.equal(verRes.status, 200);
    const { raw_token } = await verRes.json();
    assert.ok(raw_token);

    // 3. Coblos sah
    const voteRes = await fetch(`${baseUrl}/api/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_token, candidate_code: '01' }),
    });
    assert.equal(voteRes.status, 201);

    // 4. Coblos ulang dengan token sama -> 409
    const dupVoteRes = await fetch(`${baseUrl}/api/vote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_token, candidate_code: '02' }),
    });
    assert.equal(dupVoteRes.status, 409);

    // 5. Tamper Node PPKD -> Audit mendeteksi
    const tamperRes = await fetch(`${baseUrl}/api/lab/tamper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeName: 'ppkd',
        blockIndex: 1,
        newCandidateCode: '02',
        mode: 'field_only',
      }),
    });
    assert.equal(tamperRes.status, 200);

    const auditRes = await fetch(`${baseUrl}/api/audit`);
    const audit = await auditRes.json();
    assert.equal(audit.nodes.ppkd.status, 'REJECTED_COMPROMISED');
    assert.equal(audit.tally.results.find((r) => r.candidate_code === '01').votes, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cleanup();
  }
});
