(() => {
  const kpiTotal = document.getElementById('keys-kpi-total');
  const kpiActive = document.getElementById('keys-kpi-active');
  const kpiUnused = document.getElementById('keys-kpi-unused');
  const kpiInactive = document.getElementById('keys-kpi-inactive');

  const genForm = document.getElementById('generate-key-form');
  const genNoteInput = document.getElementById('gen-client-note-input');
  const genRecipientInput = document.getElementById('gen-recipient-input');
  const genDurationInput = document.getElementById('gen-duration-input');
  const genSendWhatsappChk = document.getElementById('gen-send-whatsapp-chk');
  const genBtn = document.getElementById('gen-key-btn');

  const generatedBanner = document.getElementById('generated-key-banner');
  const generatedValue = document.getElementById('generated-key-value');
  const generatedMeta = document.getElementById('generated-key-meta');
  const generatedWaStatus = document.getElementById('generated-key-wa-status');
  const copyGeneratedBtn = document.getElementById('copy-generated-key-btn');

  const keysFilterInput = document.getElementById('keys-filter-input');
  const keyFilterButtons = Array.from(document.querySelectorAll('.key-filter-pill'));
  const durationPresetButtons = Array.from(document.querySelectorAll('.duration-preset-pill'));
  const keysEmpty = document.getElementById('keys-empty');
  const keysTableWrap = document.getElementById('keys-table-wrap');
  const keysTbody = document.getElementById('keys-tbody');

  const lockBtn = document.getElementById('admin-lock-btn');
  const unlockModal = document.getElementById('admin-unlock-modal');
  const unlockForm = document.getElementById('admin-unlock-form');
  const unlockKeyInput = document.getElementById('admin-unlock-key-input');
  const unlockError = document.getElementById('admin-unlock-error');
  const unlockSubmitBtn = document.getElementById('admin-unlock-submit-btn');

  const toastRegion = document.getElementById('toast-region');
  const srAnnouncer = document.getElementById('sr-announcer');

  let allKeys = [];
  let statusFilter = 'ALL';
  let searchQuery = '';
  let isAdminUnlocked = false;
  const sendingWhatsappKeyIds = new Set();

  function createWhatsappIconSvg() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'h-3.5 w-3.5 shrink-0');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M20 11.5a8 8 0 0 1-11.9 7L4 19.5l1.1-3.9A8 8 0 1 1 20 11.5Z'
    );
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    return svg;
  }

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function showToast(message, variant = 'info', durationMs = 4500) {
    for (const old of Array.from(toastRegion.querySelectorAll('.toast-item'))) {
      try {
        old.hidePopover?.();
      } catch {}
      old.remove();
    }

    const palette =
      variant === 'success'
        ? 'theme-toast-success'
        : variant === 'warning'
          ? 'theme-toast-warning'
          : variant === 'error'
            ? 'theme-toast-error'
            : 'theme-toast-info';

    const toast = document.createElement('div');
    toast.className = `toast-item flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border text-sm font-medium ${palette}`;
    toast.setAttribute('popover', 'manual');

    const textSpan = document.createElement('span');
    textSpan.className = 'min-w-0 break-words [overflow-wrap:anywhere]';
    textSpan.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.className = 'p-1 rounded-full hover:opacity-75 transition-opacity text-current cursor-pointer shrink-0';
    closeBtn.textContent = '✕';

    let timer = null;
    const dismiss = () => {
      clearTimeout(timer);
      try {
        toast.hidePopover?.();
      } catch {}
      toast.remove();
    };
    closeBtn.addEventListener('click', dismiss);

    toast.append(textSpan, closeBtn);
    toastRegion.append(toast);
    try {
      toast.showPopover?.();
    } catch {
      toast.classList.add(':popover-open');
    }
    srAnnouncer.textContent = message;
    timer = setTimeout(dismiss, durationMs);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
      document.body.append(ta);
      ta.select();
      try {
        return document.execCommand('copy');
      } finally {
        ta.remove();
      }
    }
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? '—'
      : d.toLocaleString(undefined, {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        });
  }

  function createStatusBadge(status) {
    const pill = document.createElement('span');
    const style =
      status === 'ACTIVE'
        ? 'pill-green'
        : status === 'UNUSED'
          ? 'pill-indigo'
          : status === 'EXPIRED'
            ? 'pill-amber'
            : 'pill-red';
    pill.className = `inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${style}`;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.setAttribute('aria-hidden', 'true');
    pill.append(dot, document.createTextNode(status));
    return pill;
  }

  function renderSummary(summary = {}) {
    if (kpiTotal) kpiTotal.textContent = String(summary.total || 0);
    if (kpiActive) kpiActive.textContent = String(summary.active || 0);
    if (kpiUnused) kpiUnused.textContent = String(summary.unused || 0);
    if (kpiInactive) kpiInactive.textContent = String((summary.expired || 0) + (summary.revoked || 0));
  }

  function renderKeysTable() {
    const q = searchQuery.trim().toLowerCase();
    const filtered = allKeys.filter((k) => {
      if (statusFilter !== 'ALL' && k.status !== statusFilter) return false;
      if (q) {
        const hay = `${k.keyCode} ${k.clientNote || ''} ${k.status} ${k.durationDays} days`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    keysTbody.replaceChildren();
    if (filtered.length === 0) {
      keysEmpty.hidden = false;
      keysTableWrap.hidden = true;
      return;
    }

    keysEmpty.hidden = true;
    keysTableWrap.hidden = false;

    for (const k of filtered) {
      const tr = document.createElement('tr');

      const tdKey = document.createElement('td');
      tdKey.className = 'mobile-card-title px-5 py-3.5 font-mono-code text-xs font-bold theme-text-primary whitespace-nowrap';
      const keyWrap = document.createElement('div');
      keyWrap.className = 'inline-flex items-center gap-2';
      const codeEl = document.createElement('span');
      codeEl.textContent = k.keyCode;
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn-glass-outline px-2 py-0.5 rounded-full text-[11px] cursor-pointer';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(k.keyCode);
        showToast(ok ? `Copied ${k.keyCode}` : 'Unable to copy key.', ok ? 'success' : 'error');
      });
      keyWrap.append(codeEl, copyBtn);
      tdKey.append(keyWrap);

      const tdNote = document.createElement('td');
      tdNote.className = 'mobile-card-meta px-4 py-3.5 text-xs theme-text-primary';
      tdNote.setAttribute('data-label', 'Client Note');
      tdNote.textContent = k.clientNote || 'Shared Client Access';

      const tdDuration = document.createElement('td');
      tdDuration.className = 'mobile-card-meta px-4 py-3.5 text-xs theme-text-secondary whitespace-nowrap tabular-nums';
      tdDuration.setAttribute('data-label', 'Duration');
      tdDuration.textContent = `${k.durationDays} day${k.durationDays === 1 ? '' : 's'}`;

      const tdStatus = document.createElement('td');
      tdStatus.className = 'mobile-card-meta px-4 py-3.5 whitespace-nowrap';
      tdStatus.setAttribute('data-label', 'Status');
      const statusStack = document.createElement('div');
      statusStack.className = 'inline-flex items-center gap-2';
      statusStack.append(createStatusBadge(k.status));
      if (k.status === 'ACTIVE' && Number(k.activeSessions) > 0) {
        const sessTag = document.createElement('span');
        sessTag.className = 'text-[11px] theme-text-muted tabular-nums';
        sessTag.textContent = `${k.activeSessions} device${k.activeSessions === 1 ? '' : 's'}`;
        statusStack.append(sessTag);
      }
      tdStatus.append(statusStack);

      const tdExp = document.createElement('td');
      tdExp.className = 'mobile-card-meta px-4 py-3.5 text-xs theme-text-secondary whitespace-nowrap';
      tdExp.setAttribute('data-label', 'Expires');
      if (k.expiresAt) {
        const expStr = formatDate(k.expiresAt);
        tdExp.textContent =
          k.status === 'ACTIVE' && typeof k.daysRemaining === 'number'
            ? `${expStr} (${k.daysRemaining}d left)`
            : expStr;
      } else {
        tdExp.textContent = 'Starts on first login';
      }

      const tdAct = document.createElement('td');
      tdAct.className = 'mobile-card-actions px-5 py-3.5 text-right whitespace-nowrap';
      const actWrap = document.createElement('div');
      actWrap.className = 'mobile-actions-wrap inline-flex items-center justify-end gap-1.5';

      if (k.status === 'UNUSED' || k.status === 'ACTIVE') {
        const isSendingWa = sendingWhatsappKeyIds.has(k.id);
        const waBtn = document.createElement('button');
        waBtn.type = 'button';
        waBtn.disabled = isSendingWa;
        waBtn.className =
          'mobile-action-pill btn-whatsapp-glass px-3 py-1 rounded-full text-xs inline-flex items-center gap-1 cursor-pointer';
        waBtn.title = 'Send or resend this Access Key on WhatsApp';
        waBtn.append(
          createWhatsappIconSvg(),
          document.createTextNode(isSendingWa ? 'Sending...' : 'WhatsApp')
        );
        waBtn.addEventListener('click', () => handleSendKeyWhatsapp(k, waBtn));

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'mobile-action-pill btn-rose-glass px-3 py-1 rounded-full text-xs cursor-pointer';
        revokeBtn.textContent = 'Revoke';
        revokeBtn.addEventListener('click', () => handleRevokeKey(k.id, k.keyCode, revokeBtn));
        actWrap.append(waBtn, revokeBtn);
      } else {
        const lockedPill = document.createElement('span');
        lockedPill.className = 'text-[11px] theme-text-muted font-medium';
        lockedPill.textContent = k.status === 'REVOKED' ? 'Revoked' : 'Expired';
        actWrap.append(lockedPill);
      }

      tdAct.append(actWrap);
      tr.append(tdKey, tdNote, tdDuration, tdStatus, tdExp, tdAct);
      keysTbody.append(tr);
    }

    refreshIcons();
  }

  function resetProtectedUi() {
    allKeys = [];
    renderSummary({ total: 0, active: 0, unused: 0, expired: 0, revoked: 0 });
    if (keysTbody) keysTbody.replaceChildren();
    if (keysEmpty) keysEmpty.hidden = true;
    if (keysTableWrap) keysTableWrap.hidden = true;
    if (generatedBanner) generatedBanner.hidden = true;
    if (generatedWaStatus) {
      generatedWaStatus.hidden = true;
      generatedWaStatus.textContent = '';
    }
    if (generatedValue) generatedValue.textContent = '—';
    if (generatedMeta) generatedMeta.textContent = '—';
  }

  function openUnlockModal(errorMessage = '') {
    isAdminUnlocked = false;
    resetProtectedUi();
    if (lockBtn) lockBtn.hidden = true;
    if (unlockKeyInput) unlockKeyInput.value = '';
    if (unlockError) {
      if (errorMessage) {
        unlockError.textContent = errorMessage;
        unlockError.hidden = false;
      } else {
        unlockError.hidden = true;
        unlockError.textContent = '';
      }
    }

    if (unlockModal) {
      if (typeof unlockModal.showModal === 'function') {
        if (!unlockModal.open) unlockModal.showModal();
      } else {
        unlockModal.setAttribute('open', '');
      }
      refreshIcons();
      setTimeout(() => unlockKeyInput?.focus(), 30);
    }
  }

  function closeUnlockModal() {
    isAdminUnlocked = true;
    if (lockBtn) lockBtn.hidden = false;
    if (unlockKeyInput) unlockKeyInput.value = '';
    if (unlockError) {
      unlockError.hidden = true;
      unlockError.textContent = '';
    }
    if (unlockModal) {
      if (typeof unlockModal.close === 'function') {
        if (unlockModal.open) unlockModal.close();
      } else {
        unlockModal.removeAttribute('open');
      }
    }
  }

  function handleAdminForbidden(res, data) {
    if (!res || res.status !== 403) return false;
    if (data?.error === 'ADMIN_KEY_REQUIRED') {
      openUnlockModal();
      return true;
    }
    window.location.replace('/');
    return true;
  }

  async function fetchKeys() {
    const res = await fetch('/api/admin/keys', {
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const data = await res.json().catch(() => ({}));
    if (window.VaultSession?.handleApiAuthError(res, data)) return;
    if (handleAdminForbidden(res, data)) return;
    if (!res.ok) {
      showToast(data.message || 'Unable to load keys.', 'error');
      return;
    }
    if (!isAdminUnlocked) closeUnlockModal();
    allKeys = data.keys || [];
    renderSummary(data.summary);
    renderKeysTable();
  }

  async function handleSendKeyWhatsapp(keyObj, btn) {
    if (!keyObj?.id || sendingWhatsappKeyIds.has(keyObj.id)) return;
    sendingWhatsappKeyIds.add(keyObj.id);
    if (btn) btn.disabled = true;
    renderKeysTable();

    const recipientPhone = String(genRecipientInput?.value || '').trim();

    try {
      const res = await fetch(`/api/admin/keys/${encodeURIComponent(keyObj.id)}/whatsapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(recipientPhone ? { recipientPhone } : {})
      });
      const data = await res.json().catch(() => ({}));
      if (window.VaultSession?.handleApiAuthError(res, data)) return;
      if (handleAdminForbidden(res, data)) return;
      if (!res.ok || !data.success) {
        throw new Error(data.error || data.message || 'WhatsApp delivery failed.');
      }

      showToast(`Key ${keyObj.keyCode} sent on WhatsApp (${data.recipient})!`, 'success');
    } catch (err) {
      showToast(`WhatsApp failed: ${err.message}`, 'error', 6500);
    } finally {
      sendingWhatsappKeyIds.delete(keyObj.id);
      renderKeysTable();
    }
  }

  async function handleRevokeKey(id, keyCode, btn) {
    if (btn) btn.disabled = true;
    try {
      const res = await fetch(`/api/admin/keys/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
        credentials: 'same-origin'
      });
      const data = await res.json().catch(() => ({}));
      if (window.VaultSession?.handleApiAuthError(res, data)) return;
      if (handleAdminForbidden(res, data)) return;
      if (!res.ok || !data.success) {
        throw new Error(data.message || 'Failed to revoke key.');
      }
      allKeys = data.keys || allKeys;
      renderSummary(data.summary);
      renderKeysTable();
      showToast(`Revoked ${keyCode}. Bound client access locked out.`, 'info');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  if (genForm) {
    genForm.addEventListener('submit', async (evt) => {
      evt.preventDefault();
      const clientNote = String(genNoteInput?.value || '').trim();
      const recipientPhone = String(genRecipientInput?.value || '').trim();
      const durationDays = Math.max(1, Math.min(3650, Number(genDurationInput?.value) || 30));
      const sendWhatsApp = genSendWhatsappChk ? Boolean(genSendWhatsappChk.checked) : true;

      if (genBtn) genBtn.disabled = true;
      try {
        const res = await fetch('/api/admin/keys/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ durationDays, clientNote, recipientPhone, sendWhatsApp })
        });
        const data = await res.json().catch(() => ({}));
        if (window.VaultSession?.handleApiAuthError(res, data)) return;
        if (handleAdminForbidden(res, data)) return;
        if (!res.ok || !data.success) {
          throw new Error(data.message || 'Unable to generate access key.');
        }

        const key = data.key;
        const waInfo = data.whatsappNotification || null;
        if (generatedBanner && generatedValue && generatedMeta) {
          generatedValue.textContent = key.keyCode;
          generatedMeta.textContent = `${key.durationDays}-day key${key.clientNote ? ` · ${key.clientNote}` : ''}`;
          if (generatedWaStatus) {
            if (sendWhatsApp && waInfo?.sent) {
              generatedWaStatus.className =
                'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green';
              generatedWaStatus.textContent = `WhatsApp sent · ${waInfo.recipient || 'Admin'}`;
              generatedWaStatus.hidden = false;
            } else if (sendWhatsApp) {
              generatedWaStatus.className =
                'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-amber';
              generatedWaStatus.textContent = 'WhatsApp failed';
              generatedWaStatus.hidden = false;
            } else {
              generatedWaStatus.hidden = true;
            }
          }
          generatedBanner.hidden = false;
        }

        if (genNoteInput) genNoteInput.value = '';
        await fetchKeys();

        if (sendWhatsApp && waInfo?.sent) {
          showToast('Key generated & sent on WhatsApp!', 'success');
        } else if (sendWhatsApp) {
          showToast(
            `Key generated (WhatsApp failed: ${waInfo?.error || 'Delivery failed'})`,
            'warning',
            7000
          );
        } else {
          showToast(`Generated ${key.keyCode}`, 'success');
        }
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        if (genBtn) genBtn.disabled = false;
      }
    });
  }

  if (copyGeneratedBtn) {
    copyGeneratedBtn.addEventListener('click', async () => {
      const val = String(generatedValue?.textContent || '').trim();
      if (!val || val === '—') return;
      const ok = await copyText(val);
      showToast(ok ? `Copied ${val} to clipboard.` : 'Copy failed.', ok ? 'success' : 'error');
    });
  }

  if (keysFilterInput) {
    keysFilterInput.addEventListener('input', () => {
      searchQuery = keysFilterInput.value;
      renderKeysTable();
    });
  }

  for (const pill of keyFilterButtons) {
    pill.addEventListener('click', () => {
      statusFilter = pill.dataset.keyFilter || 'ALL';
      for (const b of keyFilterButtons) {
        const active = b === pill;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'key-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-accent-tint cursor-pointer'
          : 'key-filter-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-glass-outline cursor-pointer';
      }
      renderKeysTable();
    });
  }

  if (unlockModal) {
    unlockModal.addEventListener('cancel', (evt) => {
      if (!isAdminUnlocked) {
        evt.preventDefault();
      }
    });
  }

  if (unlockKeyInput) {
    unlockKeyInput.addEventListener('input', () => {
      if (unlockError) unlockError.hidden = true;
    });
  }

  if (unlockForm) {
    unlockForm.addEventListener('submit', async (evt) => {
      evt.preventDefault();
      const adminKey = String(unlockKeyInput?.value || '');
      if (!adminKey) {
        if (unlockError) {
          unlockError.textContent = 'Enter your Admin Dashboard Key.';
          unlockError.hidden = false;
        }
        unlockKeyInput?.focus();
        return;
      }

      if (unlockError) unlockError.hidden = true;
      if (unlockSubmitBtn) unlockSubmitBtn.disabled = true;

      try {
        const res = await fetch('/api/admin/unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ adminKey })
        });
        const data = await res.json().catch(() => ({}));
        if (window.VaultSession?.handleApiAuthError(res, data)) return;
        if (res.status === 403 && data?.error === 'ADMIN_REQUIRED') {
          window.location.replace('/');
          return;
        }
        if (!res.ok || !data.unlocked) {
          throw new Error(data.message || data.error || 'Invalid Admin Dashboard Key.');
        }

        closeUnlockModal();
        await fetchKeys();
        showToast('Admin panel unlocked for 30 minutes.', 'success');
      } catch (err) {
        if (unlockError) {
          unlockError.textContent = err.message || 'Verification failed.';
          unlockError.hidden = false;
        }
        unlockKeyInput?.focus();
        unlockKeyInput?.select();
      } finally {
        if (unlockSubmitBtn) unlockSubmitBtn.disabled = false;
      }
    });
  }

  if (lockBtn) {
    lockBtn.addEventListener('click', async () => {
      lockBtn.disabled = true;
      try {
        const res = await fetch('/api/admin/lock', {
          method: 'POST',
          credentials: 'same-origin'
        });
        const data = await res.json().catch(() => ({}));
        if (window.VaultSession?.handleApiAuthError(res, data)) return;
        openUnlockModal();
        showToast('Admin panel locked.', 'info');
      } catch (err) {
        showToast(err.message || 'Failed to lock panel.', 'error');
      } finally {
        lockBtn.disabled = false;
      }
    });
  }

  function syncDurationPresetHighlight(value) {
    const num = Math.round(Number(value));
    for (const pill of durationPresetButtons) {
      const match = Number(pill.dataset.durationPreset) === num;
      pill.className = match
        ? 'duration-preset-pill px-3 py-1 rounded-full text-xs font-semibold btn-accent-tint btn-mauve-tint cursor-pointer'
        : 'duration-preset-pill px-3 py-1 rounded-full text-xs font-semibold btn-glass-outline cursor-pointer';
    }
  }

  for (const pill of durationPresetButtons) {
    pill.addEventListener('click', () => {
      const days = Number(pill.dataset.durationPreset) || 30;
      if (genDurationInput) genDurationInput.value = String(days);
      syncDurationPresetHighlight(days);
    });
  }

  if (genDurationInput) {
    genDurationInput.addEventListener('input', () => {
      syncDurationPresetHighlight(genDurationInput.value);
    });
  }

  async function init() {
    refreshIcons();
    const session = await window.VaultSession?.requireSession({
      requireAdmin: true
    });
    if (!session) return;
    await fetchKeys();
  }

  init();
})();
