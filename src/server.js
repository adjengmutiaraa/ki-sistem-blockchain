const path = require('node:path');
const express = require('express');
const { PilkadesBlockchainEngine } = require('./pilkadesEngine');

function createApp(engine) {
  const app = express();
  app.use(express.json());
  app.use(express.static(path.resolve(__dirname, '..', 'public')));

  // Audit lengkap 3 node + rekapitulasi suara dari konsensus valid
  app.get('/api/audit', (req, res) => {
    try {
      res.json(engine.auditThreeNodes());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Daftar calon kepala desa
  app.get('/api/candidates', (req, res) => {
    try {
      res.json(engine.listCandidates());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Pendaftaran calon kepala desa (Panitia PPKD)
  app.post('/api/candidates', (req, res) => {
    try {
      const created = engine.registerCandidate(req.body || {});
      res.status(201).json(created);
    } catch (err) {
      const status = err.message.includes('sudah terdaftar') ? 409 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Daftar DPT publik/panitia (hanya nik_hash, tanpa NIK asli maupun pilihan)
  app.get('/api/dpt', (req, res) => {
    try {
      res.json(engine.listDptPublicView());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Pendaftaran DPT oleh Panitia PPKD
  app.post('/api/dpt', (req, res) => {
    try {
      const voter = engine.registerVoter(req.body || {});
      res.status(201).json(voter);
    } catch (err) {
      const status = err.message.includes('sudah terdaftar') ? 409 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Verifikasi NIK pemilih & penerbitan token sekali pakai
  app.post('/api/voter/verify', (req, res) => {
    try {
      const { nik } = req.body || {};
      const result = engine.verifyVoterAndIssueToken(nik);
      res.json(result);
    } catch (err) {
      const status = err.message.includes('ANTI-DOUBLE VOTING') ? 409 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Pencoblosan & broadcast blok baru ke 3 node
  app.post('/api/vote', (req, res) => {
    try {
      const result = engine.castVote(req.body || {});
      res.status(201).json(result);
    } catch (err) {
      const status = err.message.includes('ANTI-DOUBLE VOTING') ? 409 : 400;
      res.status(status).json({ error: err.message });
    }
  });

  // Lab: Seed data demo
  app.post('/api/lab/seed', (req, res) => {
    try {
      const seeded = engine.seedDemoData();
      res.json({
        message: 'Data demo Pilkades berhasil dibuat (2 Calon, 4 DPT, dan Genesis Block identik di 3 node).',
        ...seeded,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lab: Reset total seluruh DB & 3 node
  app.post('/api/lab/reset', (req, res) => {
    try {
      engine.resetAll();
      res.json({ message: 'Seluruh data & ledger 3 node berhasil direset ke Genesis Block.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Lab: Simulasi serangan manipulasi database pada 1 node
  app.post('/api/lab/tamper', (req, res) => {
    try {
      const result = engine.simulateTamper(req.body || {});
      res.json({
        message: `Simulasi manipulasi (${result.mode}) berhasil dijalankan pada Node '${result.nodeName}' Blok #${result.block_index}.`,
        ...result,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Lab: Sinkronkan ulang node terkompromi ke konsensus mayoritas 2/3
  app.post('/api/lab/resync', (req, res) => {
    try {
      const { nodeName } = req.body || {};
      const result = engine.resyncNodeFromConsensus(nodeName);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Lab: Demonstrasi Avalanche Effect SHA-256
  app.post('/api/lab/avalanche', (req, res) => {
    try {
      const { originalInput, mutatedInput } = req.body || {};
      res.json(engine.demonstrateAvalanche(originalInput, mutatedInput));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  const engine = new PilkadesBlockchainEngine(dataDir);
  const app = createApp(engine);

  app.listen(port, () => {
    console.log(`E-Voting Pilkades Blockchain (3-Node) berjalan di http://localhost:${port}`);
  });
}

module.exports = { createApp };
