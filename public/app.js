async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request gagal (${res.status})`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function showAlert(containerId, type, messageHtml) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = `<div class="alert ${type}">${messageHtml}</div>`;
}

// Tab switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    refreshAll();
  });
});

async function refreshAll() {
  try {
    const [candidates, dpt, audit] = await Promise.all([
      api('/api/candidates'),
      api('/api/dpt'),
      api('/api/audit'),
    ]);

    renderCandidates(candidates);
    renderDpt(dpt);
    renderVoteChoices(candidates);
    renderAudit(audit);
  } catch (err) {
    console.error(err);
  }
}

function renderCandidates(candidates) {
  const tbody = document.getElementById('tableCandidatesBody');
  if (!candidates.length) {
    tbody.innerHTML = '<tr><td colspan="3">Belum ada calon terdaftar. Klik "Seed Data Demo Pilkades" atau tambah manual.</td></tr>';
    return;
  }
  tbody.innerHTML = candidates
    .map(
      (c) => `
      <tr>
        <td><strong>${escapeHtml(c.candidate_code)}</strong></td>
        <td>${escapeHtml(c.candidate_name)}</td>
        <td>${escapeHtml(c.vision_summary)}</td>
      </tr>`
    )
    .join('');
}

function renderDpt(dpt) {
  const tbody = document.getElementById('tableDptBody');
  if (!dpt.length) {
    tbody.innerHTML = '<tr><td colspan="3">DPT masih kosong.</td></tr>';
    return;
  }
  tbody.innerHTML = dpt
    .map(
      (v) => `
      <tr>
        <td><strong>${escapeHtml(v.voter_name)}</strong><br><small>${escapeHtml(v.rt_rw)}</small></td>
        <td class="mono-cell">${escapeHtml(v.nik_hash)}</td>
        <td>
          <span class="pill ${v.has_voted ? 'valid' : 'warn'}">
            ${v.has_voted ? 'SUDAH MEMILIH' : 'BELUM MEMILIH'}
          </span>
        </td>
      </tr>`
    )
    .join('');
}

function renderVoteChoices(candidates) {
  const container = document.getElementById('voteCandidateChoices');
  if (!candidates.length) {
    container.innerHTML = '<div class="alert warn">Belum ada calon kepala desa. Tambahkan calon di Tab Panitia (PPKD).</div>';
    return;
  }
  container.innerHTML = candidates
    .map(
      (c, idx) => `
      <label class="candidate-option">
        <input type="radio" name="voteCandidate" value="${escapeHtml(c.candidate_code)}" ${idx === 0 ? 'checked' : ''} />
        <div>
          <strong>[${escapeHtml(c.candidate_code)}] ${escapeHtml(c.candidate_name)}</strong>
          <div style="font-size:0.82rem;color:#475569;">${escapeHtml(c.vision_summary)}</div>
        </div>
      </label>`
    )
    .join('');
}

function renderAudit(audit) {
  const badge = document.getElementById('globalConsensusBadge');
  const compromisedList = Object.values(audit.nodes)
    .filter((n) => n.status !== 'TRUSTED_SYNCED')
    .map((n) => n.label);

  if (audit.consensusReached && compromisedList.length === 0) {
    badge.className = 'pill valid';
    badge.textContent = `3/3 NODE VALID & SINKRON`;
  } else if (audit.consensusReached) {
    badge.className = 'pill warn';
    badge.textContent = `KONSENSUS ${audit.agreeingNodesCount}/3 VALID (1 NODE TERKOMPROMI)`;
  } else {
    badge.className = 'pill danger';
    badge.textContent = `KONSENSUS GAGAL`;
  }

  document.getElementById('statTotalDpt').textContent = audit.stats.totalDpt;
  document.getElementById('statVotedDpt').textContent = audit.stats.totalVotedDpt;
  document.getElementById('statOnChainVotes').textContent = audit.stats.totalOnChainVotes;
  document.getElementById('statAgreeingNodes').textContent = `${audit.agreeingNodesCount}/${audit.totalNodes}`;

  const banner = document.getElementById('auditBanner');
  if (compromisedList.length === 0 && audit.consensusReached) {
    banner.innerHTML = `<div class="alert success"><strong>INTEGRITAS TERVERIFIKASI:</strong> Seluruh 3 node (PPKD, Saksi 1, Saksi 2) memiliki rantai blok yang valid dan 100% identik.</div>`;
  } else if (audit.consensusReached) {
    banner.innerHTML = `<div class="alert error"><strong>PERINGATAN MANIPULASI TERDETEKSI!</strong> Node bermasalah: <strong>${escapeHtml(compromisedList.join(', '))}</strong>. Versi node tersebut <strong>DITOLAK</strong> oleh mayoritas ${audit.agreeingNodesCount}/3 node saksi yang valid. Rekapitulasi tetap menggunakan data asli konsensus.</div>`;
  } else {
    banner.innerHTML = `<div class="alert error"><strong>KRITIS:</strong> Konsensus mayoritas tidak tercapai karena lebih dari 1 node terkompromi.</div>`;
  }

  // Rekapitulasi suara otomatis dari consensusChain
  const tallyDiv = document.getElementById('tallyContainer');
  if (!audit.tally.results.length) {
    tallyDiv.innerHTML = '<div class="alert">Belum ada calon untuk direkap.</div>';
  } else {
    tallyDiv.innerHTML = audit.tally.results
      .map(
        (r) => `
        <div style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;font-size:0.9rem;">
            <span><strong>[${escapeHtml(r.candidate_code)}] ${escapeHtml(r.candidate_name)}</strong></span>
            <span><strong>${r.votes} suara</strong> (${r.percentage}%)</span>
          </div>
          <div class="tally-bar-bg">
            <div class="tally-bar-fill" style="width:${r.percentage}%;"></div>
          </div>
        </div>`
      )
      .join('');
  }

  // Render 3 Node Columns
  const nodesContainer = document.getElementById('threeNodesContainer');
  nodesContainer.innerHTML = Object.values(audit.nodes)
    .map((node) => {
      const isTrusted = node.status === 'TRUSTED_SYNCED';
      const divergentMap = new Map(node.divergentBlocks.map((d) => [d.block_index, d]));
      const issueMap = new Map();
      for (const iss of node.issues) {
        if (!issueMap.has(iss.block_index)) issueMap.set(iss.block_index, []);
        issueMap.get(iss.block_index).push(iss);
      }

      const issuesHtml = node.issues.length
        ? `<div class="alert error" style="font-size:0.78rem;">
             <strong>Deteksi Validasi Internal:</strong>
             <ul style="margin:4px 0 0 16px;padding:0;">
               ${node.issues.map((i) => `<li>[${escapeHtml(i.type)}] ${escapeHtml(i.message)}</li>`).join('')}
             </ul>
           </div>`
        : '';

      const divergentNote = !node.matchesMajority && node.divergentBlocks.length
        ? `<div class="alert error" style="font-size:0.78rem;">
             <strong>Ditolak Konsensus 2/3:</strong> ${node.divergentBlocks.length} blok menyimpang dari mayoritas (Blok #${node.divergentBlocks.map((d) => d.block_index).join(', #')}).
           </div>`
        : '';

      const blocksHtml = node.chain
        .map((blk) => {
          const isGenesis = blk.block_index === 0;
          const isBad = issueMap.has(blk.block_index) || divergentMap.has(blk.block_index);
          const cls = isBad ? 'tampered' : isGenesis ? 'genesis' : '';
          return `
            <div class="block-item ${cls}">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <strong>Blok #${blk.block_index} ${isGenesis ? '(Genesis)' : ''}</strong>
                <span class="pill ${isBad ? 'danger' : 'valid'}" style="padding:2px 8px;font-size:0.7rem;">
                  ${isBad ? 'RUSAK / BEDA' : `CALON: ${escapeHtml(blk.candidate_code)}`}
                </span>
              </div>
              <div class="kv"><strong>timestamp:</strong> ${escapeHtml(blk.timestamp)}</div>
              <div class="kv"><strong>token_hash:</strong> ${escapeHtml(blk.token_hash.slice(0, 24))}...</div>
              <div class="kv"><strong>prev_hash:</strong> ${escapeHtml(blk.previous_hash.slice(0, 24))}...</div>
              <div class="kv"><strong>hash:</strong> ${escapeHtml(blk.hash.slice(0, 24))}...</div>
            </div>`;
        })
        .join('');

      return `
        <div class="node-col ${isTrusted ? 'trusted' : 'compromised'}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <h3 style="margin:0;">${escapeHtml(node.label)}</h3>
            <span class="pill ${isTrusted ? 'valid' : 'danger'}">
              ${isTrusted ? 'TRUSTED' : 'COMPROMISED'}
            </span>
          </div>
          <div style="font-size:0.78rem;color:#475569;margin-top:4px;">
            Total Blok: <strong>${node.totalBlocks}</strong> &bull; Validasi Lokal: <strong>${node.internalValid ? 'VALID' : 'GAGAL'}</strong>
          </div>
          ${issuesHtml}
          ${divergentNote}
          ${blocksHtml}
        </div>`;
    })
    .join('');
}

// Event Handlers
document.getElementById('btnQuickRefresh').addEventListener('click', refreshAll);
document.getElementById('btnValidateAudit').addEventListener('click', refreshAll);

document.getElementById('btnSeedDemo').addEventListener('click', async () => {
  try {
    const res = await api('/api/lab/seed', { method: 'POST' });
    showAlert('ppkdNotice', 'success', escapeHtml(res.message));
    const sampleBox = document.getElementById('demoSampleBox');
    sampleBox.style.display = 'block';
    sampleBox.innerHTML = `
      <strong>NIK Uji Demo (klik untuk salin ke form Verifikasi):</strong><br/>
      <div class="btn-row" style="margin-top:6px;">
        ${res.sampleVoters
          .map(
            (v) =>
              `<button type="button" class="btn secondary sm btn-fill-nik" data-nik="${escapeHtml(v.nik)}">${escapeHtml(v.voter_name)} (${escapeHtml(v.nik)})</button>`
          )
          .join('')}
      </div>`;

    document.querySelectorAll('.btn-fill-nik').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById('verifyNikInput').value = btn.dataset.nik;
        document.querySelector('[data-tab="voter"]').click();
      });
    });

    await refreshAll();
  } catch (err) {
    showAlert('ppkdNotice', 'error', escapeHtml(err.message));
  }
});

document.getElementById('btnResetAll').addEventListener('click', async () => {
  try {
    const res = await api('/api/lab/reset', { method: 'POST' });
    document.getElementById('demoSampleBox').style.display = 'none';
    showAlert('ppkdNotice', 'warn', escapeHtml(res.message));
    await refreshAll();
  } catch (err) {
    showAlert('ppkdNotice', 'error', escapeHtml(err.message));
  }
});

document.getElementById('formCandidate').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/candidates', {
      method: 'POST',
      body: JSON.stringify({
        candidate_code: document.getElementById('candCode').value,
        candidate_name: document.getElementById('candName').value,
        vision_summary: document.getElementById('candVision').value,
      }),
    });
    e.target.reset();
    showAlert('ppkdNotice', 'success', 'Calon berhasil didaftarkan.');
    await refreshAll();
  } catch (err) {
    showAlert('ppkdNotice', 'error', escapeHtml(err.message));
  }
});

document.getElementById('formDpt').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/dpt', {
      method: 'POST',
      body: JSON.stringify({
        nik: document.getElementById('dptNik').value,
        voter_name: document.getElementById('dptName').value,
        rt_rw: document.getElementById('dptRegion').value,
      }),
    });
    e.target.reset();
    showAlert('ppkdNotice', 'success', `Warga terdaftar ke DPT. NIK Hash: <code>${escapeHtml(res.nik_hash)}</code>`);
    await refreshAll();
  } catch (err) {
    showAlert('ppkdNotice', 'error', escapeHtml(err.message));
  }
});

document.getElementById('formVerifyNik').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/voter/verify', {
      method: 'POST',
      body: JSON.stringify({ nik: document.getElementById('verifyNikInput').value }),
    });
    document.getElementById('voteTokenInput').value = res.raw_token;
    showAlert(
      'verifyResultBox',
      'success',
      `<strong>${escapeHtml(res.message)}</strong><br/>Pemilih: ${escapeHtml(res.voter_name)} (${escapeHtml(res.rt_rw)})<br/>Token Sekali Pakai: <code>${escapeHtml(res.raw_token)}</code> <em>(otomatis diisikan ke Bilik Suara)</em>`
    );
    await refreshAll();
  } catch (err) {
    showAlert('verifyResultBox', 'error', `<strong>DITOLAK:</strong> ${escapeHtml(err.message)}`);
  }
});

document.getElementById('formCastVote').addEventListener('submit', async (e) => {
  e.preventDefault();
  const checked = document.querySelector('input[name="voteCandidate"]:checked');
  if (!checked) {
    showAlert('voteResultBox', 'error', 'Pilih salah satu calon terlebih dahulu.');
    return;
  }
  try {
    const res = await api('/api/vote', {
      method: 'POST',
      body: JSON.stringify({
        raw_token: document.getElementById('voteTokenInput').value,
        candidate_code: checked.value,
      }),
    });
    showAlert(
      'voteResultBox',
      'success',
      `<strong>${escapeHtml(res.message)}</strong><br/>Hash Blok: <code>${escapeHtml(res.block.hash)}</code>`
    );
    await refreshAll();
  } catch (err) {
    showAlert('voteResultBox', 'error', `<strong>DITOLAK:</strong> ${escapeHtml(err.message)}`);
  }
});

document.getElementById('formTamper').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/lab/tamper', {
      method: 'POST',
      body: JSON.stringify({
        nodeName: document.getElementById('tamperNode').value,
        blockIndex: Number(document.getElementById('tamperBlockIndex').value),
        newCandidateCode: document.getElementById('tamperCandidate').value,
        mode: document.getElementById('tamperMode').value,
      }),
    });
    showAlert(
      'tamperResultBox',
      'warn',
      `<strong>${escapeHtml(res.message)}</strong><br/>Buka Tab <strong>3. Explorer 3-Node &amp; Rekap</strong> untuk melihat deteksi manipulasi &amp; penolakan oleh 2 node saksi.`
    );
    await refreshAll();
  } catch (err) {
    showAlert('tamperResultBox', 'error', escapeHtml(err.message));
  }
});

document.getElementById('btnResyncNode').addEventListener('click', async () => {
  try {
    const res = await api('/api/lab/resync', {
      method: 'POST',
      body: JSON.stringify({ nodeName: document.getElementById('tamperNode').value }),
    });
    showAlert('tamperResultBox', 'success', escapeHtml(res.message));
    await refreshAll();
  } catch (err) {
    showAlert('tamperResultBox', 'error', escapeHtml(err.message));
  }
});

document.getElementById('formAvalanche').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/lab/avalanche', {
      method: 'POST',
      body: JSON.stringify({
        originalInput: document.getElementById('avInputA').value,
        mutatedInput: document.getElementById('avInputB').value,
      }),
    });
    showAlert(
      'avalancheResultBox',
      'success',
      `<strong>Perbedaan Bit: ${res.bitDifferencePercent}%</strong><br/>Hash A: <code>${escapeHtml(res.hashA)}</code><br/>Hash B: <code>${escapeHtml(res.hashB)}</code>`
    );
  } catch (err) {
    showAlert('avalancheResultBox', 'error', escapeHtml(err.message));
  }
});

refreshAll();
