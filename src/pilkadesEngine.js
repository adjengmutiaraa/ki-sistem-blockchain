const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  sha256,
  calculateBitDifferencePercent,
  hashNik,
  generateVotingToken,
  hashVotingToken,
  computeBlockHash,
  createGenesisBlock,
  compareThreeNodes,
  tallyVotesFromChain,
} = require('./votingCryptoService');

const DPT_SALT = process.env.DPT_SALT || 'PILKADES_DPT_SALT_2026';
const TOKEN_SALT = process.env.TOKEN_SALT || 'PILKADES_TOKEN_SALT_2026';

const NODE_METADATA = {
  ppkd: { id: 'ppkd', label: 'Node 1 — Panitia (PPKD)', port: 3001 },
  saksi_1: { id: 'saksi_1', label: 'Node 2 — Saksi Calon 01', port: 3002 },
  saksi_2: { id: 'saksi_2', label: 'Node 3 — Saksi Calon 02', port: 3003 },
};

class PilkadesBlockchainEngine {
  /**
   * @param {string} dataDir
   */
  constructor(dataDir = path.resolve(process.cwd(), 'data')) {
    this.dataDir = dataDir;
    fs.mkdirSync(this.dataDir, { recursive: true });

    // 1. Database Off-Chain terpisah untuk verifikasi DPT, token sekali pakai, dan master calon
    this.offChainDb = new DatabaseSync(path.join(this.dataDir, 'offchain_registry.db'));
    this._initOffChainSchema();

    // 2. Tiga database ledger independen mewakili 3 pihak (PPKD, Saksi 1, Saksi 2)
    this.nodes = {
      ppkd: new DatabaseSync(path.join(this.dataDir, 'node_ppkd.db')),
      saksi_1: new DatabaseSync(path.join(this.dataDir, 'node_saksi1.db')),
      saksi_2: new DatabaseSync(path.join(this.dataDir, 'node_saksi2.db')),
    };

    for (const nodeDb of Object.values(this.nodes)) {
      this._initNodeSchema(nodeDb);
      this._ensureGenesis(nodeDb);
    }
  }

  _initOffChainSchema() {
    this.offChainDb.exec(`
      CREATE TABLE IF NOT EXISTS dpt_voters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        nik_hash CHAR(64) NOT NULL UNIQUE,
        voter_name TEXT NOT NULL,
        rt_rw TEXT NOT NULL,
        has_voted INTEGER NOT NULL DEFAULT 0 CHECK (has_voted IN (0, 1)),
        voted_at TEXT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS voting_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash CHAR(64) NOT NULL UNIQUE,
        is_used INTEGER NOT NULL DEFAULT 0 CHECK (is_used IN (0, 1)),
        issued_at TEXT NOT NULL,
        used_at TEXT NULL
      );

      CREATE TABLE IF NOT EXISTS candidates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        candidate_code TEXT NOT NULL UNIQUE,
        candidate_name TEXT NOT NULL,
        vision_summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  _initNodeSchema(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS blocks (
        block_index INTEGER PRIMARY KEY,
        timestamp TEXT NOT NULL,
        token_hash CHAR(64) NOT NULL UNIQUE,
        candidate_code TEXT NOT NULL,
        previous_hash CHAR(64) NOT NULL,
        hash CHAR(64) NOT NULL
      );
    `);
  }

  _ensureGenesis(db) {
    const existing = db.prepare('SELECT block_index FROM blocks WHERE block_index = 0').get();
    if (!existing) {
      const g = createGenesisBlock();
      db.prepare(
        'INSERT INTO blocks (block_index, timestamp, token_hash, candidate_code, previous_hash, hash) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(g.block_index, g.timestamp, g.token_hash, g.candidate_code, g.previous_hash, g.hash);
    }
  }

  close() {
    this.offChainDb.close();
    for (const nodeDb of Object.values(this.nodes)) {
      nodeDb.close();
    }
  }

  resetAll() {
    this.offChainDb.exec(`
      DELETE FROM dpt_voters;
      DELETE FROM voting_tokens;
      DELETE FROM candidates;
    `);
    for (const nodeDb of Object.values(this.nodes)) {
      nodeDb.exec('DELETE FROM blocks;');
      this._ensureGenesis(nodeDb);
    }
  }

  /**
   * Mengisi data contoh calon dan DPT untuk simulasi/presentasi cepat.
   */
  seedDemoData() {
    this.resetAll();

    const sampleCandidates = [
      {
        candidate_code: '01',
        candidate_name: 'H. Budi Santoso',
        vision_summary: 'Desa Digital Transparan & Pemberdayaan UMKM Pertanian',
      },
      {
        candidate_code: '02',
        candidate_name: 'Hj. Siti Aminah',
        vision_summary: 'Infrastruktur Merata, Layanan Kesehatan & Pendidikan Desa',
      },
    ];

    for (const c of sampleCandidates) {
      this.registerCandidate(c);
    }

    const sampleVoters = [
      { nik: '3201010101010001', voter_name: 'Ahmad Fauzi', rt_rw: 'RT 01 / RW 02' },
      { nik: '3201010101010002', voter_name: 'Dewi Lestari', rt_rw: 'RT 02 / RW 02' },
      { nik: '3201010101010003', voter_name: 'Rahmat Hidayat', rt_rw: 'RT 03 / RW 01' },
      { nik: '3201010101010004', voter_name: 'Sari Wulandari', rt_rw: 'RT 04 / RW 03' },
    ];

    for (const v of sampleVoters) {
      this.registerVoter(v);
    }

    return {
      candidates: this.listCandidates(),
      sampleVoters,
    };
  }

  registerCandidate({ candidate_code, candidate_name, vision_summary = '' }) {
    const code = String(candidate_code || '').trim().toUpperCase();
    const name = String(candidate_name || '').trim();
    const vision = String(vision_summary || '').trim();

    if (!code || !name) {
      throw new Error('Kode calon dan nama calon wajib diisi.');
    }
    if (code === 'GENESIS') {
      throw new Error('Kode calon GENESIS dicadangkan untuk sistem.');
    }

    try {
      this.offChainDb
        .prepare('INSERT INTO candidates (candidate_code, candidate_name, vision_summary) VALUES (?, ?, ?)')
        .run(code, name, vision);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw new Error(`Kode calon '${code}' sudah terdaftar.`);
      }
      throw err;
    }

    return { candidate_code: code, candidate_name: name, vision_summary: vision };
  }

  listCandidates() {
    return this.offChainDb
      .prepare('SELECT id, candidate_code, candidate_name, vision_summary, created_at FROM candidates ORDER BY candidate_code ASC')
      .all();
  }

  registerVoter({ nik, voter_name, rt_rw }) {
    const nikHash = hashNik(nik, DPT_SALT);
    const name = String(voter_name || '').trim();
    const region = String(rt_rw || '').trim();

    if (!name || !region) {
      throw new Error('Nama pemilih dan RT/RW wajib diisi.');
    }

    try {
      this.offChainDb
        .prepare('INSERT INTO dpt_voters (nik_hash, voter_name, rt_rw) VALUES (?, ?, ?)')
        .run(nikHash, name, region);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw new Error('NIK sudah terdaftar di DPT (duplikasi ditolak).');
      }
      throw err;
    }

    return {
      nik_hash: nikHash,
      voter_name: name,
      rt_rw: region,
      has_voted: 0,
    };
  }

  listDptPublicView() {
    return this.offChainDb
      .prepare('SELECT id, nik_hash, voter_name, rt_rw, has_voted, voted_at, created_at FROM dpt_voters ORDER BY id ASC')
      .all();
  }

  /**
   * Verifikasi NIK di DPT dan terbitkan token sekali pakai.
   * Privasi terjaga: token_hash TIDAK dihubungkan dengan nik_hash atau identitas pemilih.
   * @param {string} nik
   */
  verifyVoterAndIssueToken(nik) {
    const nikHash = hashNik(nik, DPT_SALT);

    this.offChainDb.exec('BEGIN IMMEDIATE');
    try {
      const voter = this.offChainDb
        .prepare('SELECT id, voter_name, rt_rw, has_voted FROM dpt_voters WHERE nik_hash = ?')
        .get(nikHash);

      if (!voter) {
        throw new Error('NIK tidak ditemukan pada Daftar Pemilih Tetap (DPT).');
      }
      if (voter.has_voted === 1) {
        throw new Error('ANTI-DOUBLE VOTING: Warga dengan NIK ini sudah pernah diverifikasi/memilih.');
      }

      const now = new Date().toISOString();
      const upd = this.offChainDb
        .prepare('UPDATE dpt_voters SET has_voted = 1, voted_at = ? WHERE id = ? AND has_voted = 0')
        .run(now, voter.id);

      if (upd.changes !== 1) {
        throw new Error('ANTI-DOUBLE VOTING: Hak pilih sudah digunakan.');
      }

      const { rawToken, tokenHash } = generateVotingToken(TOKEN_SALT);
      this.offChainDb
        .prepare('INSERT INTO voting_tokens (token_hash, is_used, issued_at) VALUES (?, 0, ?)')
        .run(tokenHash, now);

      this.offChainDb.exec('COMMIT');
      return {
        message: 'Verifikasi DPT berhasil. Simpan token sekali pakai berikut untuk mencoblos.',
        voter_name: voter.voter_name,
        rt_rw: voter.rt_rw,
        raw_token: rawToken,
      };
    } catch (err) {
      this.offChainDb.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Mencoblos menggunakan raw_token, lalu mem-broadcast blok suara ke 3 node (kuorum >= 2/3).
   * @param {{ raw_token: string, candidate_code: string }} input
   */
  castVote({ raw_token, candidate_code }) {
    const tokenHash = hashVotingToken(raw_token, TOKEN_SALT);
    const code = String(candidate_code || '').trim().toUpperCase();

    const candidate = this.offChainDb
      .prepare('SELECT candidate_code, candidate_name FROM candidates WHERE candidate_code = ?')
      .get(code);
    if (!candidate) {
      throw new Error(`Calon dengan kode '${code}' tidak terdaftar.`);
    }

    const tokenRow = this.offChainDb
      .prepare('SELECT id, is_used FROM voting_tokens WHERE token_hash = ?')
      .get(tokenHash);
    if (!tokenRow) {
      throw new Error('Token pencoblosan tidak valid atau tidak terdaftar.');
    }
    if (tokenRow.is_used === 1) {
      throw new Error('ANTI-DOUBLE VOTING: Token ini sudah pernah digunakan untuk mencoblos.');
    }

    const audit = this.auditThreeNodes();
    if (!audit.consensusReached || !audit.consensusChain) {
      throw new Error('Konsensus 3 node gagal: mayoritas node dalam kondisi tidak valid.');
    }

    const baseChain = audit.consensusChain;
    if (baseChain.some((b) => b.token_hash === tokenHash)) {
      throw new Error('ANTI-DOUBLE VOTING: Hash token sudah tercatat di dalam ledger blockchain.');
    }

    const lastBlock = baseChain[baseChain.length - 1];
    const timestamp = new Date().toISOString();

    const newBlock = {
      block_index: Number(lastBlock.block_index) + 1,
      timestamp,
      token_hash: tokenHash,
      candidate_code: code,
      previous_hash: lastBlock.hash,
    };
    newBlock.hash = computeBlockHash(newBlock);

    // Broadcast ke 3 node; setiap node memvalidasi integritas lokal sebelum menerima blok
    const nodeAcceptances = {};
    let acceptedCount = 0;

    for (const [nodeName, nodeDb] of Object.entries(this.nodes)) {
      try {
        const nodeStatus = audit.nodes[nodeName];
        if (!nodeStatus.matchesMajority) {
          throw new Error('Node sedang dalam status REJECTED_COMPROMISED (tidak sinkron dengan mayoritas).');
        }

        const localLast = nodeDb
          .prepare('SELECT * FROM blocks ORDER BY block_index DESC LIMIT 1')
          .get();

        if (!localLast || Number(localLast.block_index) + 1 !== newBlock.block_index) {
          throw new Error('Urutan block_index tidak cocok dengan ledger lokal.');
        }
        if (localLast.hash !== newBlock.previous_hash) {
          throw new Error('previous_hash tidak cocok dengan blok terakhir lokal.');
        }
        if (computeBlockHash(newBlock) !== newBlock.hash) {
          throw new Error('Hash blok tidak valid.');
        }

        nodeDb
          .prepare(
            'INSERT INTO blocks (block_index, timestamp, token_hash, candidate_code, previous_hash, hash) VALUES (?, ?, ?, ?, ?, ?)'
          )
          .run(
            newBlock.block_index,
            newBlock.timestamp,
            newBlock.token_hash,
            newBlock.candidate_code,
            newBlock.previous_hash,
            newBlock.hash
          );

        nodeAcceptances[nodeName] = { accepted: true };
        acceptedCount += 1;
      } catch (err) {
        nodeAcceptances[nodeName] = { accepted: false, reason: err.message };
      }
    }

    if (acceptedCount < 2) {
      throw new Error(`Suara ditolak oleh jaringan (hanya ${acceptedCount}/3 node menerima blok).`);
    }

    this.offChainDb
      .prepare('UPDATE voting_tokens SET is_used = 1, used_at = ? WHERE id = ?')
      .run(timestamp, tokenRow.id);

    return {
      message: `Suara sah tercatat pada Blok #${newBlock.block_index} (${acceptedCount}/3 node menyetujui).`,
      block: newBlock,
      nodeAcceptances,
    };
  }

  getNodeChain(nodeName) {
    const db = this.nodes[nodeName];
    if (!db) {
      throw new Error(`Node '${nodeName}' tidak ditemukan.`);
    }
    return db.prepare('SELECT * FROM blocks ORDER BY block_index ASC').all();
  }

  auditThreeNodes() {
    const nodeChains = {
      ppkd: this.getNodeChain('ppkd'),
      saksi_1: this.getNodeChain('saksi_1'),
      saksi_2: this.getNodeChain('saksi_2'),
    };

    const comparison = compareThreeNodes(nodeChains);
    const candidates = this.listCandidates();
    const tally = comparison.consensusChain
      ? tallyVotesFromChain(comparison.consensusChain, candidates)
      : { totalValidVotes: 0, results: [] };

    const dptSummary = this.offChainDb
      .prepare('SELECT COUNT(*) AS total_dpt, SUM(has_voted) AS total_voted FROM dpt_voters')
      .get();

    const nodes = {};
    for (const [name, status] of Object.entries(comparison.nodeStatuses)) {
      nodes[name] = {
        ...NODE_METADATA[name],
        ...status,
        chain: nodeChains[name],
      };
    }

    return {
      consensusReached: comparison.consensusReached,
      quorumRequired: comparison.quorumRequired,
      agreeingNodesCount: comparison.agreeingNodesCount,
      totalNodes: comparison.totalNodes,
      consensusChain: comparison.consensusChain,
      nodes,
      tally,
      stats: {
        totalDpt: Number(dptSummary.total_dpt || 0),
        totalVotedDpt: Number(dptSummary.total_voted || 0),
        totalOnChainVotes: tally.totalValidVotes,
      },
    };
  }

  /**
   * Simulasi Serangan (Insider Threat) langsung ke DB salah satu node.
   * mode:
   * - 'field_only': ubah candidate_code saja -> BLOCK_HASH_MISMATCH (Avalanche Effect)
   * - 'recompute_target': ubah candidate_code + hitung ulang hash blok target -> PREVIOUS_HASH_MISMATCH di blok berikutnya (Cascading Effect)
   * - 'recompute_chain': ubah candidate_code + hitung ulang hash seluruh rantai di 1 node -> internal valid, tapi ditolak kuorum 2/3
   * - 'delete_block': hapus blok tengah di 1 node -> INDEX_SEQUENCE_ERROR + PREVIOUS_HASH_MISMATCH
   */
  simulateTamper({ nodeName = 'ppkd', blockIndex, newCandidateCode = '02', mode = 'field_only' }) {
    const db = this.nodes[nodeName];
    if (!db) {
      throw new Error(`Node '${nodeName}' tidak ditemukan.`);
    }

    const idx = Number(blockIndex);
    const target = db.prepare('SELECT * FROM blocks WHERE block_index = ?').get(idx);
    if (!target || target.block_index === 0) {
      throw new Error('Blok target tidak ditemukan atau merupakan Genesis Block (#0).');
    }

    if (mode === 'delete_block') {
      db.prepare('DELETE FROM blocks WHERE block_index = ?').run(idx);
      return {
        nodeName,
        mode,
        block_index: idx,
        detail: `Blok #${idx} dihapus paksa dari ledger Node ${nodeName}.`,
      };
    }

    const updatedCode = String(newCandidateCode || '').trim().toUpperCase();
    if (!updatedCode) {
      throw new Error('Kode calon pengganti wajib diisi.');
    }

    if (mode === 'field_only') {
      db.prepare('UPDATE blocks SET candidate_code = ? WHERE block_index = ?').run(updatedCode, idx);
    } else if (mode === 'recompute_target') {
      const updatedHash = computeBlockHash({ ...target, candidate_code: updatedCode });
      db.prepare('UPDATE blocks SET candidate_code = ?, hash = ? WHERE block_index = ?')
        .run(updatedCode, updatedHash, idx);
    } else if (mode === 'recompute_chain') {
      const chain = db.prepare('SELECT * FROM blocks ORDER BY block_index ASC').all();
      const pos = chain.findIndex((b) => Number(b.block_index) === idx);
      if (pos === -1) throw new Error('Blok tidak ditemukan.');

      db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = pos; i < chain.length; i += 1) {
          const blk = { ...chain[i] };
          if (i === pos) {
            blk.candidate_code = updatedCode;
          } else {
            blk.previous_hash = chain[i - 1].hash;
          }
          blk.hash = computeBlockHash(blk);
          chain[i] = blk;

          db.prepare('UPDATE blocks SET candidate_code = ?, previous_hash = ?, hash = ? WHERE block_index = ?')
            .run(blk.candidate_code, blk.previous_hash, blk.hash, blk.block_index);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    } else {
      throw new Error(`Mode tamper '${mode}' tidak dikenal.`);
    }

    return {
      nodeName,
      mode,
      block_index: idx,
      old_candidate: target.candidate_code,
      new_candidate: updatedCode,
    };
  }

  /**
   * Memulihkan 1 node yang terkompromi dari rantai konsensus mayoritas (2/3).
   * @param {string} nodeName
   */
  resyncNodeFromConsensus(nodeName) {
    const db = this.nodes[nodeName];
    if (!db) {
      throw new Error(`Node '${nodeName}' tidak ditemukan.`);
    }

    const audit = this.auditThreeNodes();
    if (!audit.consensusReached || !audit.consensusChain) {
      throw new Error('Tidak dapat menyinkronkan: konsensus mayoritas tidak tersedia.');
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('DELETE FROM blocks;');
      const insert = db.prepare(
        'INSERT INTO blocks (block_index, timestamp, token_hash, candidate_code, previous_hash, hash) VALUES (?, ?, ?, ?, ?, ?)'
      );
      for (const blk of audit.consensusChain) {
        insert.run(blk.block_index, blk.timestamp, blk.token_hash, blk.candidate_code, blk.previous_hash, blk.hash);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return {
      message: `Node '${nodeName}' berhasil disinkronkan ulang ke rantai konsensus (${audit.consensusChain.length} blok).`,
    };
  }

  /**
   * Demonstrasi Avalanche Effect SHA-256 untuk input teks/blok.
   */
  demonstrateAvalanche(originalInput, mutatedInput) {
    const a = String(originalInput || '1|2026-12-10T10:00:00.000Z|abc123|01|0000');
    const b = String(mutatedInput || '1|2026-12-10T10:00:00.000Z|abc123|02|0000');
    const hashA = sha256(a);
    const hashB = sha256(b);
    return {
      originalInput: a,
      mutatedInput: b,
      hashA,
      hashB,
      bitDifferencePercent: calculateBitDifferencePercent(hashA, hashB),
    };
  }
}

module.exports = {
  PilkadesBlockchainEngine,
  NODE_METADATA,
  DPT_SALT,
  TOKEN_SALT,
};
