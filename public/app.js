const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => {
    el.style.display = 'none';
  }, 4000);
}

function initDefaultDateTime() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');

  if (!$('attendance_date').value) $('attendance_date').value = `${y}-${m}-${d}`;
  if (!$('check_in_time').value) $('check_in_time').value = `${hh}:${mm}:${ss}`;
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Terjadi kesalahan permintaan');
  return data;
}

function renderAttendances(rows) {
  const tbody = $('attendanceTableBody');
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" style="color: var(--muted);">Belum ada data kehadiran. Gunakan form di atas atau klik "Seed 4 Data Demo".</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map(
      (r) => `
      <tr>
        <td>#${escapeHtml(r.id)}</td>
        <td>${r.block_index !== null && r.block_index !== undefined ? `Blok #${escapeHtml(r.block_index)}` : '-'}</td>
        <td class="mono">${escapeHtml(r.participant_code)}</td>
        <td>${escapeHtml(r.full_name)}</td>
        <td>${escapeHtml(r.unit_name)}</td>
        <td class="mono">${escapeHtml(String(r.attendance_date).slice(0, 10))}</td>
        <td class="mono">${escapeHtml(String(r.check_in_time).slice(0, 8))}</td>
        <td><strong>${escapeHtml(r.status)}</strong></td>
        <td>${escapeHtml(r.notes)}</td>
      </tr>`
    )
    .join('');
}

function renderTamperTargets(chainRows) {
  const select = $('tamperTarget');
  const nonGenesis = chainRows.filter((b) => Number(b.block_index) > 0);
  if (nonGenesis.length === 0) {
    select.innerHTML = '<option value="0">Blok #0 (Genesis Block)</option>';
    return;
  }

  const prevVal = select.value;
  select.innerHTML = chainRows
    .map((b) => {
      const label =
        Number(b.block_index) === 0
          ? 'Blok #0 (Genesis Block)'
          : `Blok #${b.block_index} - ${b.full_name || 'Data Off-Chain Hilang'} (${b.attendance_status || '-'})`;
      return `<option value="${escapeHtml(b.block_index)}">${escapeHtml(label)}</option>`;
    })
    .join('');

  if (prevVal && [...select.options].some((o) => o.value === prevVal)) {
    select.value = prevVal;
  } else {
    select.value = String(nonGenesis[0].block_index);
  }
}

function renderAuditAndChain(chainRows, validation) {
  const badge = $('globalStatusBadge');
  const summary = $('auditSummary');
  const headline = $('auditHeadline');
  const subline = $('auditSubline');
  const counters = $('auditCounters');

  if (validation.chain_status === 'VALID') {
    badge.className = 'badge badge-valid';
    badge.textContent = 'STATUS RANTAI: VALID';
    summary.className = 'audit-banner valid';
    headline.textContent = 'Integritas Rantai Terverifikasi (VALID)';
    subline.textContent = `Seluruh blok dan data off-chain cocok secara matematis (diperiksa: ${validation.checked_at}).`;
  } else if (validation.chain_status === 'COMPROMISED') {
    badge.className = 'badge badge-danger';
    badge.textContent = 'STATUS RANTAI: COMPROMISED';
    summary.className = 'audit-banner compromised';
    headline.textContent = 'PERINGATAN: Manipulasi / Kerusakan Rantai Terdeteksi!';
    subline.textContent = `Ditemukan ${validation.compromised_blocks} blok bermasalah akibat perubahan data atau efek berantai (cascading effect).`;
  } else {
    badge.className = 'badge badge-neutral';
    badge.textContent = 'STATUS RANTAI: KOSONG';
    summary.className = 'audit-banner';
    headline.textContent = 'Rantai Blok Belum Diinisialisasi';
    subline.textContent = 'Klik "Reset DB (Genesis)" atau catat kehadiran pertama.';
  }

  counters.textContent = `Total: ${validation.total_blocks} | Valid: ${validation.valid_blocks} | Bermasalah: ${validation.compromised_blocks}`;

  const resultMap = new Map(validation.results.map((r) => [Number(r.block_index), r]));
  const chainList = $('chainList');

  if (chainRows.length === 0) {
    chainList.innerHTML = '<div style="color: var(--muted);">Belum ada blok di dalam tabel attendance_blocks.</div>';
    return;
  }

  chainList.innerHTML = chainRows
    .map((block) => {
      const idx = Number(block.block_index);
      const audit = resultMap.get(idx);
      const isValid = audit ? audit.status === 'VALID' : true;
      const statusText = audit ? audit.flags.join(', ') || 'VALID' : 'UNKNOWN';

      const reasonsHtml =
        audit && audit.reasons.length > 0
          ? `<div class="reason-box">
              <strong>Detail Deteksi Anomali (${escapeHtml(statusText)}):</strong>
              <ul>${audit.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>
              ${
                audit.recomputed_offchain_hash && audit.recomputed_offchain_hash !== audit.stored_data_hash
                  ? `<div class="mono" style="margin-top:6px;">
                      Hash Off-Chain Aktual : ${escapeHtml(audit.recomputed_offchain_hash)}<br/>
                      data_hash Tersimpan   : ${escapeHtml(audit.stored_data_hash)}
                    </div>`
                  : ''
              }
              ${
                audit.recomputed_current_hash !== audit.stored_current_hash
                  ? `<div class="mono" style="margin-top:6px;">
                      Hash Blok Hitung Ulang: ${escapeHtml(audit.recomputed_current_hash)}<br/>
                      current_hash Tersimpan: ${escapeHtml(audit.stored_current_hash)}
                    </div>`
                  : ''
              }
            </div>`
          : '';

      return `
        <article class="block-card ${isValid ? '' : 'invalid'}">
          <div class="block-header">
            <div class="block-title">
              ${idx === 0 ? 'Blok #0 — GENESIS BLOCK' : `Blok #${idx} — ${escapeHtml(block.full_name || '(Data Off-Chain Hilang)')} (${escapeHtml(block.participant_code || '-')})`}
            </div>
            <span class="badge ${isValid ? 'badge-valid' : 'badge-danger'}">
              ${isValid ? 'VALID' : escapeHtml(statusText)}
            </span>
          </div>
          <div class="hash-grid">
            <div class="hash-label">Timestamp (UTC)</div>
            <div class="mono">${escapeHtml(block.timestamp)}</div>

            <div class="hash-label">Payload Kanonik</div>
            <div class="mono">${escapeHtml(block.payload_summary)}</div>

            <div class="hash-label">data_hash (SHA-256)</div>
            <div class="mono">${escapeHtml(block.data_hash)}</div>

            <div class="hash-label">previous_hash</div>
            <div class="mono">${escapeHtml(block.previous_hash)}</div>

            <div class="hash-label">current_hash</div>
            <div class="mono">${escapeHtml(block.current_hash)}</div>
          </div>
          ${reasonsHtml}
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

    $('dbInfo').textContent = `DB: ${info.driver.toUpperCase()} (${info.target}) • Total Blok: ${info.total_blocks}`;
    renderAttendances(attendances);
    renderTamperTargets(chain);
    renderAuditAndChain(chain, validation);
  } catch (err) {
    showToast(`Gagal memuat data: ${err.message}`);
  }
}

$('attendanceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const payload = {
      participant_code: $('participant_code').value,
      full_name: $('full_name').value,
      unit_name: $('unit_name').value,
      attendance_date: $('attendance_date').value,
      check_in_time: $('check_in_time').value,
      status: $('status').value,
      notes: $('notes').value,
    };
    const res = await fetchJson('/api/attendance', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    showToast(`Kehadiran tersimpan dan Blok #${res.block.block_index} berhasil ditambahkan!`);
    $('participant_code').value = '';
    $('full_name').value = '';
    $('notes').value = '';
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btnValidate').addEventListener('click', async () => {
  await refreshAll();
  showToast('Validasi rantai selesai dijalankan.');
});

$('btnSeed').addEventListener('click', async () => {
  try {
    const res = await fetchJson('/api/lab/seed', { method: 'POST' });
    $('sqlLog').textContent = 'Database di-seed ulang dengan Genesis Block (#0) + 4 data kehadiran contoh.';
    showToast(res.message);
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

$('btnReset').addEventListener('click', async () => {
  try {
    const res = await fetchJson('/api/lab/reset', { method: 'POST' });
    $('sqlLog').textContent = 'Database dibersihkan & Genesis Block (#0) dibuat ulang.';
    showToast(res.message);
    await refreshAll();
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
});

document.querySelectorAll('[data-scenario]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const scenario = btn.getAttribute('data-scenario');
    const blockIndex = Number($('tamperTarget').value);
    try {
      const res = await fetchJson('/api/lab/tamper', {
        method: 'POST',
        body: JSON.stringify({ scenario, block_index: blockIndex }),
      });
      $('sqlLog').textContent = `[SQL DIEKSEKUSI] ${res.executed_sql}\n[KETERANGAN] ${res.description}`;
      showToast(`Simulasi "${scenario}" dijalankan. Memperbarui audit...`);
      await refreshAll();
    } catch (err) {
      showToast(`Gagal simulasi: ${err.message}`);
    }
  });
});

initDefaultDateTime();
refreshAll();
