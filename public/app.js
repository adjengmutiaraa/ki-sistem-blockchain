const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortHash(hash) {
  const s = String(hash || '');
  return s.length > 20 ? `${s.slice(0, 10)}...${s.slice(-8)}` : s;
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => {
    el.style.display = 'none';
  }, 3500);
}

function switchTab(tabId) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === tabId);
  });
}

function initDefaultDateTime() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  if (!$('attendance_date').value) {
    $('attendance_date').value = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }
  if (!$('check_in_time').value) {
    $('check_in_time').value = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Terjadi kesalahan');
  return data;
}

function renderAttendances(rows) {
  const tbody = $('attendanceBody');
  if (rows.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="5" style="color: var(--muted);">Belum ada data absensi. Tambahkan lewat form atau klik "Isi 4 Data Contoh".</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td><strong>#${escapeHtml(r.block_index ?? '-')}</strong></td>
        <td class="mono">${escapeHtml(r.participant_code)}</td>
        <td>${escapeHtml(r.full_name)} <span style="color:var(--muted);font-size:0.8rem;">(${escapeHtml(r.unit_name)})</span></td>
        <td class="mono">${escapeHtml(String(r.attendance_date).slice(0, 10))} ${escapeHtml(String(r.check_in_time).slice(0, 8))}</td>
        <td><strong>${escapeHtml(r.status)}</strong></td>
      </tr>`
    )
    .join('');
}

function renderTamperTargets(chainRows) {
  const select = $('tamperTarget');
  const prev = select.value;
  const nonGenesis = chainRows.filter((b) => Number(b.block_index) > 0);

  if (chainRows.length === 0) {
    select.innerHTML = '<option value="0">Belum ada blok</option>';
    return;
  }

  select.innerHTML = chainRows
    .map((b) => {
      const idx = Number(b.block_index);
      const label =
        idx === 0
          ? 'Blok #0 — Genesis Block'
          : `Blok #${idx} — ${b.full_name || 'Data Hilang'} (${b.attendance_status || '-'})`;
      return `<option value="${idx}">${escapeHtml(label)}</option>`;
    })
    .join('');

  if (prev && [...select.options].some((o) => o.value === prev)) {
    select.value = prev;
  } else if (nonGenesis.length > 0) {
    select.value = String(nonGenesis[0].block_index);
  }
}

function renderChainAndAudit(chainRows, validation) {
  const badge = $('globalBadge');
  const auditBox = $('auditBox');
  const auditTitle = $('auditTitle');
  const auditDesc = $('auditDesc');

  if (validation.chain_status === 'VALID') {
    badge.className = 'pill valid';
    badge.textContent = `RANTAI VALID (${validation.total_blocks} Blok)`;
    auditBox.className = 'status-box valid';
    auditTitle.textContent = 'Semua Blok Valid & Terhubung Utuh';
    auditDesc.textContent = `${validation.valid_blocks} dari ${validation.total_blocks} blok cocok dengan data off-chain dan hash SHA-256.`;
  } else if (validation.chain_status === 'COMPROMISED') {
    badge.className = 'pill danger';
    badge.textContent = `MANIPULASI TERDETEKSI (${validation.compromised_blocks} Blok)`;
    auditBox.className = 'status-box danger';
    auditTitle.textContent = 'Peringatan: Perubahan Data Terdeteksi!';
    auditDesc.textContent = `Ditemukan ${validation.compromised_blocks} blok bermasalah dari total ${validation.total_blocks} blok.`;
  } else {
    badge.className = 'pill';
    badge.textContent = 'RANTAI KOSONG';
    auditBox.className = 'status-box';
    auditTitle.textContent = 'Belum Ada Blok';
    auditDesc.textContent = 'Silakan input absensi atau klik "Isi 4 Data Contoh".';
  }

  const auditMap = new Map(validation.results.map((r) => [Number(r.block_index), r]));
  const list = $('chainList');

  if (chainRows.length === 0) {
    list.innerHTML = '<div style="color: var(--muted);">Belum ada blok tersimpan.</div>';
    return;
  }

  list.innerHTML = chainRows
    .map((block) => {
      const idx = Number(block.block_index);
      const audit = auditMap.get(idx);
      const isValid = !audit || audit.status === 'VALID';
      const statusText = audit ? audit.flags.join(', ') || 'VALID' : 'VALID';

      const reasonsHtml =
        audit && audit.reasons.length > 0
          ? `<ul class="alert-list">${audit.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`
          : '';

      return `
        <article class="block ${isValid ? '' : 'invalid'}">
          <div class="block-top">
            <strong>${idx === 0 ? 'Blok #0 — Genesis Block' : `Blok #${idx} — ${escapeHtml(block.full_name || 'Data Hilang')}`}</strong>
            <span class="pill ${isValid ? 'valid' : 'danger'}">${isValid ? 'VALID' : escapeHtml(statusText)}</span>
          </div>
          <div class="block-meta">
            <span>Prev: <code class="mono">${escapeHtml(shortHash(block.previous_hash))}</code></span>
            <span>Hash: <code class="mono">${escapeHtml(shortHash(block.current_hash))}</code></span>
          </div>
          ${reasonsHtml}
          <details ${isValid ? '' : 'open'}>
            <summary>Lihat detail hash 64 karakter &amp; payload</summary>
            <div class="hash-detail">
              <div><strong>Timestamp</strong></div>
              <div class="mono">${escapeHtml(block.timestamp)}</div>
              <div><strong>Payload</strong></div>
              <div class="mono">${escapeHtml(block.payload_summary)}</div>
              <div><strong>data_hash</strong></div>
              <div class="mono">${escapeHtml(block.data_hash)}</div>
              <div><strong>previous_hash</strong></div>
              <div class="mono">${escapeHtml(block.previous_hash)}</div>
              <div><strong>current_hash</strong></div>
              <div class="mono">${escapeHtml(block.current_hash)}</div>
              ${
                audit && audit.recomputed_current_hash !== audit.stored_current_hash
                  ? `<div><strong>Hash Hitung Ulang</strong></div><div class="mono" style="color:var(--red);">${escapeHtml(audit.recomputed_current_hash)}</div>`
                  : ''
              }
            </div>
          </details>
        </article>
      `;
    })
    .join('');
}

async function refreshAll() {
  try {
    const [info, attendances, chain, validation] = await Promise.all([
      fetchJson('/api/info'),
      fetchJson('/api/attendances'),
      fetchJson('/api/chain'),
      fetchJson('/api/chain/validate'),
    ]);

    $('dbInfo').textContent = `Hash Chain SHA-256 • DB: ${info.driver.toUpperCase()} • ${info.total_blocks} Blok`;
    renderAttendances(attendances);
    renderTamperTargets(chain);
    renderChainAndAudit(chain, validation);
  } catch (err) {
    showToast(`Gagal memuat: ${err.message}`);
  }
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('attendanceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await fetchJson('/api/attendance', {
      method: 'POST',
      body: JSON.stringify({
        participant_code: $('participant_code').value,
        full_name: $('full_name').value,
        unit_name: $('unit_name').value,
        attendance_date: $('attendance_date').value,
        check_in_time: $('check_in_time').value,
        status: $('status').value,
        notes: $('notes').value,
      }),
    });
    showToast(`Tersimpan di Blok #${res.block.block_index}`);
    $('participant_code').value = '';
    $('full_name').value = '';
    $('notes').value = '';
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btnSeedQuick').addEventListener('click', async () => {
  try {
    await fetchJson('/api/lab/seed', { method: 'POST' });
    showToast('4 data contoh berhasil dibuat.');
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btnValidate').addEventListener('click', async () => {
  await refreshAll();
  showToast('Validasi rantai selesai.');
});

$('btnReset').addEventListener('click', async () => {
  try {
    await fetchJson('/api/lab/reset', { method: 'POST' });
    $('sqlLog').textContent = 'Database direset ke Genesis Block (#0).';
    showToast('Database direset.');
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btnRunTamper').addEventListener('click', async () => {
  try {
    const blockIndex = Number($('tamperTarget').value);
    const scenario = $('tamperScenario').value;
    const res = await fetchJson('/api/lab/tamper', {
      method: 'POST',
      body: JSON.stringify({ scenario, block_index: blockIndex }),
    });
    $('sqlLog').textContent = `${res.executed_sql}\n-- ${res.description}`;
    showToast('Manipulasi dijalankan! Cek tab Validasi.');
    await refreshAll();
  } catch (err) {
    showToast(`Gagal: ${err.message}`);
  }
});

$('btnGoValidate').addEventListener('click', () => {
  switchTab('tab-chain');
});

initDefaultDateTime();
refreshAll();
