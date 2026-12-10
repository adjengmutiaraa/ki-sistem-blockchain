const crypto = require('node:crypto');

const GENESIS_PREV_HASH = '0'.repeat(64);
const GENESIS_TIMESTAMP = '2026-01-01T00:00:00.000Z';

/**
 * Menghasilkan digest SHA-256 sepanjang 64 karakter heksadesimal (256-bit).
 * @param {string} input
 * @returns {string}
 */
function sha256(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

/**
 * Menghitung persentase perbedaan bit antara dua hash hex (untuk demonstrasi Avalanche Effect).
 * @param {string} hexA
 * @param {string} hexB
 * @returns {number}
 */
function calculateBitDifferencePercent(hexA, hexB) {
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  const len = Math.min(bufA.length, bufB.length);
  if (len === 0) return 0;

  let diffBits = 0;
  for (let i = 0; i < len; i += 1) {
    let xor = bufA[i] ^ bufB[i];
    while (xor > 0) {
      diffBits += xor & 1;
      xor >>= 1;
    }
  }
  return Number(((diffBits / (len * 8)) * 100).toFixed(2));
}

/**
 * Hashing NIK dengan salt agar NIK mentah tidak pernah tersimpan di database.
 * @param {string} nik
 * @param {string} salt
 * @returns {string}
 */
function hashNik(nik, salt) {
  const normalized = String(nik || '').trim();
  if (!/^\d{16}$/.test(normalized)) {
    throw new Error('NIK harus terdiri dari tepat 16 digit angka.');
  }
  return sha256(`${normalized}:${salt}`);
}

/**
 * Membangkitkan token pencoblosan acak sekali pakai beserta hash-nya.
 * @param {string} tokenSalt
 * @returns {{ rawToken: string, tokenHash: string }}
 */
function generateVotingToken(tokenSalt) {
  const rawToken = crypto.randomBytes(16).toString('hex').toUpperCase();
  const tokenHash = sha256(`${rawToken}:${tokenSalt}`);
  return { rawToken, tokenHash };
}

/**
 * Menghitung hash dari rawToken yang dikirim pemilih di bilik suara.
 * @param {string} rawToken
 * @param {string} tokenSalt
 * @returns {string}
 */
function hashVotingToken(rawToken, tokenSalt) {
  const normalized = String(rawToken || '').trim().toUpperCase();
  if (!normalized) {
    throw new Error('Token pencoblosan wajib diisi.');
  }
  return sha256(`${normalized}:${tokenSalt}`);
}

/**
 * Menghitung hash blok berdasarkan anatomi blok Pilkades:
 * block_index | timestamp | token_hash | candidate_code | previous_hash
 * @param {object} block
 * @returns {string}
 */
function computeBlockHash({ block_index, timestamp, token_hash, candidate_code, previous_hash }) {
  const canonical = [
    Number(block_index),
    String(timestamp).trim(),
    String(token_hash).trim().toLowerCase(),
    String(candidate_code).trim().toUpperCase(),
    String(previous_hash).trim().toLowerCase(),
  ].join('|');
  return sha256(canonical);
}

/**
 * Membentuk Genesis Block deterministik agar ketiga node memiliki blok awal identik.
 * @returns {object}
 */
function createGenesisBlock() {
  const block = {
    block_index: 0,
    timestamp: GENESIS_TIMESTAMP,
    token_hash: sha256('GENESIS_PILKADES_2026'),
    candidate_code: 'GENESIS',
    previous_hash: GENESIS_PREV_HASH,
  };
  return {
    ...block,
    hash: computeBlockHash(block),
  };
}

/**
 * Memvalidasi integritas internal seluruh rantai blok pada satu node.
 * Mendeteksi perubahan field (BLOCK_HASH_MISMATCH) maupun putus rantai (PREVIOUS_HASH_MISMATCH / Cascading Effect).
 * @param {Array<object>} blocks
 * @returns {object}
 */
function validateChain(blocks) {
  const issues = [];

  if (!Array.isArray(blocks) || blocks.length === 0) {
    return {
      isValid: false,
      totalBlocks: 0,
      headHash: null,
      issues: [
        {
          block_index: 0,
          type: 'EMPTY_CHAIN',
          message: 'Ledger kosong (tidak ditemukan Genesis Block).',
        },
      ],
    };
  }

  for (let i = 0; i < blocks.length; i += 1) {
    const current = blocks[i];

    if (Number(current.block_index) !== i) {
      issues.push({
        block_index: Number(current.block_index),
        expected_index: i,
        type: 'INDEX_SEQUENCE_ERROR',
        message: `Urutan block_index rusak: diharapkan #${i}, ditemukan #${current.block_index} (indikasi penghapusan/sisipan blok).`,
      });
    }

    if (i === 0) {
      if (current.previous_hash !== GENESIS_PREV_HASH) {
        issues.push({
          block_index: 0,
          type: 'INVALID_GENESIS_PREV_HASH',
          message: 'previous_hash pada Genesis Block tidak bernilai 64 nol.',
        });
      }
    } else {
      const prev = blocks[i - 1];
      if (current.previous_hash !== prev.hash) {
        issues.push({
          block_index: Number(current.block_index),
          type: 'PREVIOUS_HASH_MISMATCH',
          message: `Cascading break pada Blok #${current.block_index}: previous_hash tidak cocok dengan hash Blok #${prev.block_index}.`,
          expected_previous_hash: prev.hash,
          actual_previous_hash: current.previous_hash,
        });
      }
    }

    const recalculatedHash = computeBlockHash(current);
    if (current.hash !== recalculatedHash) {
      issues.push({
        block_index: Number(current.block_index),
        type: 'BLOCK_HASH_MISMATCH',
        message: `Data pada Blok #${current.block_index} dimodifikasi (hash tersimpan != hash kalkulasi ulang).`,
        expected_hash: recalculatedHash,
        actual_hash: current.hash,
      });
    }
  }

  return {
    isValid: issues.length === 0,
    totalBlocks: blocks.length,
    headHash: blocks[blocks.length - 1].hash,
    issues,
  };
}

/**
 * Membandingkan ledger dari 3 node (ppkd, saksi_1, saksi_2) dengan aturan kuorum mayoritas (>= 2/3).
 * @param {Record<string, Array<object>>} nodeChains
 * @returns {object}
 */
function compareThreeNodes(nodeChains) {
  const nodeNames = Object.keys(nodeChains);
  const validations = {};
  const fingerprintCount = new Map();
  const validNodeChains = [];

  for (const name of nodeNames) {
    const chain = nodeChains[name] || [];
    const val = validateChain(chain);
    validations[name] = val;

    if (val.isValid) {
      const fingerprint = chain
        .map((b) => `${b.block_index}:${b.timestamp}:${b.token_hash}:${b.candidate_code}:${b.previous_hash}:${b.hash}`)
        .join(';');
      fingerprintCount.set(fingerprint, (fingerprintCount.get(fingerprint) || 0) + 1);
      validNodeChains.push({ name, chain, fingerprint });
    }
  }

  let consensusFingerprint = null;
  let maxVotes = 0;
  for (const [fp, count] of fingerprintCount.entries()) {
    if (count > maxVotes) {
      maxVotes = count;
      consensusFingerprint = fp;
    }
  }

  const quorumRequired = Math.floor(nodeNames.length / 2) + 1;
  const consensusReached = maxVotes >= quorumRequired;
  const consensusChain = consensusReached
    ? validNodeChains.find((entry) => entry.fingerprint === consensusFingerprint).chain
    : null;

  const nodeStatuses = {};
  for (const name of nodeNames) {
    const val = validations[name];
    const chain = nodeChains[name] || [];
    const fp = chain
      .map((b) => `${b.block_index}:${b.timestamp}:${b.token_hash}:${b.candidate_code}:${b.previous_hash}:${b.hash}`)
      .join(';');
    const matchesMajority = consensusReached && val.isValid && fp === consensusFingerprint;

    const divergentBlocks = [];
    if (consensusChain) {
      const maxLen = Math.max(consensusChain.length, chain.length);
      for (let i = 0; i < maxLen; i += 1) {
        const ref = consensusChain[i];
        const cur = chain[i];
        if (
          !ref ||
          !cur ||
          ref.block_index !== cur.block_index ||
          ref.hash !== cur.hash ||
          ref.candidate_code !== cur.candidate_code ||
          ref.previous_hash !== cur.previous_hash
        ) {
          divergentBlocks.push({
            block_index: i,
            expected_hash: ref ? ref.hash : null,
            node_hash: cur ? cur.hash : null,
            expected_candidate: ref ? ref.candidate_code : null,
            node_candidate: cur ? cur.candidate_code : null,
          });
        }
      }
    }

    nodeStatuses[name] = {
      status: matchesMajority ? 'TRUSTED_SYNCED' : 'REJECTED_COMPROMISED',
      internalValid: val.isValid,
      matchesMajority,
      totalBlocks: chain.length,
      headHash: val.headHash,
      issues: val.issues,
      divergentBlocks,
    };
  }

  return {
    consensusReached,
    quorumRequired,
    agreeingNodesCount: maxVotes,
    totalNodes: nodeNames.length,
    consensusChain,
    nodeStatuses,
  };
}

/**
 * Menghitung rekapitulasi suara otomatis dari rantai blok yang tervalidasi (melewati Genesis Block).
 * @param {Array<object>} validChain
 * @param {Array<object>} candidates
 * @returns {{ totalValidVotes: number, results: Array<object> }}
 */
function tallyVotesFromChain(validChain, candidates = []) {
  const counts = {};
  for (const c of candidates) {
    counts[c.candidate_code] = {
      candidate_code: c.candidate_code,
      candidate_name: c.candidate_name,
      vision_summary: c.vision_summary || '',
      votes: 0,
    };
  }

  let totalValidVotes = 0;
  for (const block of validChain || []) {
    if (Number(block.block_index) === 0) continue;
    totalValidVotes += 1;
    if (!counts[block.candidate_code]) {
      counts[block.candidate_code] = {
        candidate_code: block.candidate_code,
        candidate_name: `Calon ${block.candidate_code}`,
        vision_summary: '',
        votes: 0,
      };
    }
    counts[block.candidate_code].votes += 1;
  }

  const results = Object.values(counts)
    .map((item) => ({
      ...item,
      percentage: totalValidVotes > 0 ? Number(((item.votes / totalValidVotes) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => a.candidate_code.localeCompare(b.candidate_code));

  return {
    totalValidVotes,
    results,
  };
}

module.exports = {
  GENESIS_PREV_HASH,
  GENESIS_TIMESTAMP,
  sha256,
  calculateBitDifferencePercent,
  hashNik,
  generateVotingToken,
  hashVotingToken,
  computeBlockHash,
  createGenesisBlock,
  validateChain,
  compareThreeNodes,
  tallyVotesFromChain,
};
