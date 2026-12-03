(() => {
  const kpiUnresolved = document.getElementById('err-kpi-unresolved');
  const kpiAddresses = document.getElementById('err-kpi-addresses');
  const kpiStep = document.getElementById('err-kpi-step');
  const kpiResolvedCount = document.getElementById('err-kpi-resolved-count');
  const clearResolvedBtn = document.getElementById('clear-resolved-btn');
  const refreshNowBtn = document.getElementById('refresh-now-btn');

  const filterAddress = document.getElementById('filter-address');
  const filterStep = document.getElementById('filter-step');
  const filterCategory = document.getElementById('filter-category');
  const resToggleBtns = Array.from(document.querySelectorAll('.res-toggle'));

  const groupsCountLabel = document.getElementById('groups-count-label');
  const groupsEmpty = document.getElementById('groups-empty');
  const groupsList = document.getElementById('groups-list');

  const inspectorEmpty = document.getElementById('inspector-empty');
  const inspectorBody = document.getElementById('inspector-body');
  const inspStepBadge = document.getElementById('insp-step-badge');
  const inspCategoryPill = document.getElementById('insp-category-pill');
  const inspResolvedPill = document.getElementById('insp-resolved-pill');
  const inspCleanupBadge = document.getElementById('insp-cleanup-badge');
  const inspWhatsappBadge = document.getElementById('insp-whatsapp-badge');
  const inspectorHeading = document.getElementById('inspector-heading');
  const inspTimestamp = document.getElementById('insp-timestamp');

  const copyDebugBtn = document.getElementById('copy-debug-btn');
  const copyTip = document.getElementById('copy-tip');
  const whatsappErrorBtn = document.getElementById('whatsapp-error-btn');
  const retryAddressBtn = document.getElementById('retry-address-btn');
  const toggleResolveBtn = document.getElementById('toggle-resolve-btn');
  const deleteErrorBtn = document.getElementById('delete-error-btn');

  const inspUrlWrap = document.getElementById('insp-url-wrap');
  const inspMessage = document.getElementById('insp-message');
  const inspStack = document.getElementById('insp-stack');
  const inspShotName = document.getElementById('insp-shot-name');
  const inspShotEmpty = document.getElementById('insp-shot-empty');
  const inspShotBtn = document.getElementById('insp-shot-btn');
  const inspShotImg = document.getElementById('insp-shot-img');
  const inspPartialBox = document.getElementById('insp-partial-box');

  const screenshotModal = document.getElementById('screenshot-modal');
  const screenshotModalTitle = document.getElementById('screenshot-modal-title');
  const screenshotModalImg = document.getElementById('screenshot-modal-img');

  const toastRegion = document.getElementById('toast-region');
  const srAnnouncer = document.getElementById('sr-announcer');

  let groups = [];
  let summary = {
    totalErrors: 0,
    totalUnresolved: 0,
    totalResolved: 0,
    uniqueFailedAddresses: 0,
    mostCommonFailureStep: '—'
  };
  let selectedErrorId = null;
  let resolvedFilter = 'false'; // 'false' = Unresolved Only, 'all' = All
  let copyTimer = null;
  let lastCopyTip = '';
  const sendingWhatsappErrorIds = new Set();

  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function formatTimestamp(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
  }

  function formatTimeShort(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  function createSpinnerSvg(cls = 'h-3.5 w-3.5 animate-spin shrink-0') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', cls);

    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '12');
    circle.setAttribute('cy', '12');
    circle.setAttribute('r', '10');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '3');
    circle.setAttribute('opacity', '0.25');

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', 'M4 12a8 8 0 0 1 8-8V1C5.925 1 1 5.925 1 12h3z');

    svg.append(circle, path);
    return svg;
  }

  function createWhatsappIconSvg(cls = 'h-3.5 w-3.5 shrink-0') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', cls);

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z');
    svg.append(path);
    return svg;
  }

  function renderWhatsappErrorButton(errorId) {
    if (!whatsappErrorBtn) return;
    const isSending = Boolean(errorId && sendingWhatsappErrorIds.has(errorId));
    whatsappErrorBtn.disabled = isSending;
    whatsappErrorBtn.setAttribute('aria-busy', isSending ? 'true' : 'false');
    whatsappErrorBtn.replaceChildren(
      isSending ? createSpinnerSvg() : createWhatsappIconSvg(),
      document.createTextNode(isSending ? 'Sending...' : 'WhatsApp Error')
    );
  }

  // Light-dismiss fallback for native modal
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    screenshotModal.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e, screenshotModal);
    });
    screenshotModal.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, screenshotModal)) screenshotModal.close('');
    });
  }

  function showToast(message, variant = 'info', durationMs = 4500) {
    if (screenshotModal.open) return;

    for (const old of Array.from(toastRegion.querySelectorAll('.toast-item'))) {
      try {
        old.hidePopover?.();
      } catch {}
      old.remove();
    }

    const palette =
      variant === 'success'
        ? 'border-[rgba(52,211,153,0.42)] bg-[rgba(18,15,21,0.95)] text-[#34D399]'
        : variant === 'error'
          ? 'border-[rgba(251,113,133,0.45)] bg-[rgba(18,15,21,0.95)] text-[#FDA4AF]'
          : 'border-[rgba(197,149,188,0.38)] bg-[rgba(18,15,21,0.95)] text-[#F5F2F6]';

    const toast = document.createElement('div');
    toast.className = `toast-item flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border shadow-[0_18px_45px_rgba(0,0,0,0.6)] text-sm font-medium ${palette}`;
    toast.setAttribute('popover', 'manual');

    const span = document.createElement('span');
    span.className = 'min-w-0 break-words [overflow-wrap:anywhere]';
    span.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Dismiss notification');
    closeBtn.className = 'p-1 rounded-full hover:bg-[rgba(255,255,255,0.08)] text-current cursor-pointer shrink-0';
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
    toast.addEventListener('mouseenter', () => clearTimeout(timer));
    toast.addEventListener('mouseleave', () => {
      timer = setTimeout(dismiss, 3500);
    });

    toast.append(span, closeBtn);
    toastRegion.append(toast);
    try {
      toast.showPopover?.();
    } catch {
      toast.classList.add(':popover-open');
    }

    srAnnouncer.textContent = message;
    timer = setTimeout(dismiss, durationMs);
  }

  function findSelectedError() {
    for (const g of groups) {
      const found = (g.errors || []).find((e) => e.id === selectedErrorId);
      if (found) return found;
    }
    return null;
  }

  function renderSummary() {
    kpiUnresolved.textContent = String(summary.totalUnresolved || 0);
    kpiAddresses.textContent = String(summary.uniqueFailedAddresses || 0);
    kpiStep.textContent = summary.mostCommonFailureStep || '—';
    kpiResolvedCount.textContent = `${summary.totalResolved || 0} resolved logged`;
    clearResolvedBtn.disabled = !(summary.totalResolved > 0);
    clearResolvedBtn.classList.toggle('opacity-50', !(summary.totalResolved > 0));
  }

  function renderGroups() {
    groupsList.replaceChildren();
    groupsCountLabel.textContent = `${groups.length} address${groups.length === 1 ? '' : 'es'}`;

    if (groups.length === 0) {
      groupsEmpty.hidden = false;
      groupsList.hidden = true;
      selectedErrorId = null;
      renderInspector();
      refreshIcons();
      return;
    }

    groupsEmpty.hidden = true;
    groupsList.hidden = false;

    if (!findSelectedError()) {
      selectedErrorId = groups[0]?.errors?.[0]?.id || null;
    }

    for (const group of groups) {
      const details = document.createElement('details');
      details.open = true;
      details.className = 'group';

      const summaryEl = document.createElement('summary');
      summaryEl.className =
        'px-4 py-3.5 bg-[#17131B] hover:bg-[rgba(197,149,188,0.08)] cursor-pointer flex items-center justify-between gap-2 select-none transition-colors';

      const left = document.createElement('div');
      left.className = 'min-w-0';
      const addrTitle = document.createElement('p');
      addrTitle.className = 'text-sm font-semibold text-[#F5F2F6] truncate';
      addrTitle.textContent = group.address;

      const meta = document.createElement('p');
      meta.className = 'text-[11px] text-[#9A8F9E] mt-0.5';
      meta.textContent = `Latest: ${group.latestFailedStep} · ${formatTimestamp(group.latestTimestamp)}`;
      left.append(addrTitle, meta);

      const right = document.createElement('div');
      right.className = 'flex items-center gap-1.5 shrink-0';
      if (group.unresolvedCount > 0) {
        const unresBadge = document.createElement('span');
        unresBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-bold pill-red tabular-nums';
        unresBadge.textContent = `${group.unresolvedCount} open`;
        right.append(unresBadge);
      }
      const totalBadge = document.createElement('span');
      totalBadge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-muted tabular-nums';
      totalBadge.textContent = `${group.totalFailures}`;
      right.append(totalBadge);

      summaryEl.append(left, right);
      details.append(summaryEl);

      const listWrap = document.createElement('div');
      listWrap.className = 'divide-y divide-[rgba(255,255,255,0.05)] bg-[#120F15]';

      for (const err of group.errors || []) {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isSelected = err.id === selectedErrorId;
        btn.className = `w-full text-left px-4 py-3 pl-5 transition-colors cursor-pointer ${
          isSelected
            ? 'bg-[rgba(197,149,188,0.12)] border-l-4 border-[#C595BC]'
            : 'hover:bg-[rgba(197,149,188,0.05)]'
        }`;

        const rowTop = document.createElement('div');
        rowTop.className = 'flex items-center justify-between gap-2';

        const stepPill = document.createElement('span');
        stepPill.className = 'text-xs font-semibold text-[#F5F2F6] truncate';
        stepPill.textContent = err.failedStep;

        const statePill = document.createElement('span');
        statePill.className = err.resolved
          ? 'px-2 py-0.5 rounded-full text-[10px] font-semibold pill-green'
          : 'px-2 py-0.5 rounded-full text-[10px] font-semibold pill-red';
        statePill.textContent = err.resolved ? 'Resolved' : err.errorCategory;

        rowTop.append(stepPill, statePill);

        const msgPreview = document.createElement('p');
        msgPreview.className = 'text-xs text-[#9A8F9E] truncate mt-1';
        msgPreview.textContent = err.message;

        btn.append(rowTop, msgPreview);

        if (err.cleanedUpOnFailure !== false) {
          const cleanupNote = document.createElement('span');
          cleanupNote.className =
            'mt-1.5 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium pill-muted';
          cleanupNote.textContent = 'Partial files auto-deleted';
          btn.append(cleanupNote);
        }
        btn.addEventListener('click', () => {
          selectedErrorId = err.id;
          renderGroups();
          renderInspector();
          if (window.matchMedia('(max-width: 1023px)').matches) {
            inspectorBody?.closest('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        listWrap.append(btn);
      }

      details.append(listWrap);
      groupsList.append(details);
    }

    renderInspector();
    refreshIcons();
  }

  function renderInspector() {
    const err = findSelectedError();
    if (!err) {
      inspectorEmpty.hidden = false;
      inspectorBody.hidden = true;
      return;
    }

    inspectorEmpty.hidden = true;
    inspectorBody.hidden = false;

    inspectorHeading.textContent = err.address;
    inspStepBadge.textContent = err.failedStep;
    inspCategoryPill.textContent = err.errorCategory;
    inspTimestamp.textContent = `${formatTimestamp(err.timestamp)}${err.jobId ? ` · Job ${err.jobId}` : ''}`;

    inspResolvedPill.textContent = err.resolved ? 'Resolved' : 'Unresolved';
    inspResolvedPill.className = err.resolved
      ? 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold pill-green'
      : 'inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold pill-red';

    if (inspCleanupBadge) {
      inspCleanupBadge.hidden = err.cleanedUpOnFailure === false;
    }

    if (inspWhatsappBadge) {
      const wa = err.whatsappAlert || {};
      if (wa.status === 'SENT' && wa.sentAt) {
        inspWhatsappBadge.hidden = false;
        inspWhatsappBadge.className =
          'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold pill-green';
        inspWhatsappBadge.textContent = `WhatsApp Alert Sent • ${formatTimeShort(wa.sentAt)}`;
        inspWhatsappBadge.title = wa.recipient ? `Sent to ${wa.recipient}` : '';
      } else if (wa.status === 'FAILED') {
        inspWhatsappBadge.hidden = false;
        inspWhatsappBadge.className =
          'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold pill-amber';
        inspWhatsappBadge.textContent = 'WhatsApp Alert Failed';
        inspWhatsappBadge.title = wa.lastError || 'WhatsApp alert delivery failed.';
      } else {
        inspWhatsappBadge.hidden = true;
        inspWhatsappBadge.textContent = '';
        inspWhatsappBadge.title = '';
      }
    }

    renderWhatsappErrorButton(err.id);

    toggleResolveBtn.innerHTML = err.resolved
      ? '<i data-lucide="rotate-ccw" class="h-3.5 w-3.5" aria-hidden="true"></i><span>Reopen</span>'
      : '<i data-lucide="check" class="h-3.5 w-3.5" aria-hidden="true"></i><span>Mark Resolved</span>';

    inspUrlWrap.replaceChildren();
    if (err.failedUrl && /^https?:\/\//i.test(err.failedUrl)) {
      const a = document.createElement('a');
      a.href = err.failedUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.className = 'text-[#C595BC] hover:underline font-mono-code';
      a.textContent = err.failedUrl;
      inspUrlWrap.append(a);
    } else {
      inspUrlWrap.textContent = err.failedUrl || 'Not available (failed before navigation)';
    }

    inspMessage.textContent = err.message;
    inspStack.textContent = err.stack || '(No stack trace recorded)';

    if (err.screenshotFile) {
      const shotUrl = `/api/errors/screenshots/${encodeURIComponent(err.screenshotFile)}`;
      inspShotName.textContent = err.screenshotFile;
      inspShotEmpty.hidden = true;
      inspShotBtn.hidden = false;
      inspShotImg.src = shotUrl;
    } else {
      inspShotName.textContent = '';
      inspShotEmpty.hidden = false;
      inspShotBtn.hidden = true;
      inspShotImg.removeAttribute('src');
    }

    // Partial Data Scraped
    inspPartialBox.replaceChildren();
    const entries = Object.entries(err.partialData || {}).filter(
      ([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)
    );

    if (entries.length === 0) {
      const p = document.createElement('p');
      p.className = 'text-[#9A8F9E]';
      p.textContent = 'No partial fields were scraped before this step failed.';
      inspPartialBox.append(p);
    } else {
      const dl = document.createElement('dl');
      dl.className = 'grid grid-cols-1 sm:grid-cols-2 gap-3';
      for (const [k, v] of entries) {
        const div = document.createElement('div');
        const dt = document.createElement('dt');
        dt.className = 'text-[11px] font-semibold uppercase tracking-wider text-[#9A8F9E]';
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.className = 'text-[#F5F2F6] font-mono-code break-words mt-0.5';
        dd.textContent = Array.isArray(v) ? v.join(' | ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
        div.append(dt, dd);
        dl.append(div);
      }
      inspPartialBox.append(dl);
    }

    refreshIcons();
  }

  function buildDebugMarkdown(err) {
    return [
      `### Property Research Error Debug Report`,
      `- **Address:** ${err.address}`,
      `- **Failed Step:** ${err.failedStep}`,
      `- **Error Category:** ${err.errorCategory}`,
      `- **Timestamp:** ${err.timestamp}`,
      `- **Failed URL:** ${err.failedUrl || 'N/A'}`,
      `- **Screenshot:** ${err.screenshotFile || 'None'}`,
      ``,
      `#### Error Message`,
      '```',
      err.message || 'Unknown error',
      '```',
      ``,
      `#### Partial Data Scraped`,
      '```json',
      JSON.stringify(err.partialData || {}, null, 2),
      '```',
      ``,
      `#### Stack Trace`,
      '```',
      err.stack || '(none)',
      '```'
    ].join('\n');
  }

  function reportCopyTip(ok) {
    clearTimeout(copyTimer);
    let msg = ok ? 'Copied' : 'Copy failed';
    if (msg === lastCopyTip) msg += '\u00A0';
    lastCopyTip = msg;

    copyTip.textContent = '';
    copyTip.className = ok
      ? 'text-xs font-semibold text-[#34D399] opacity-100 transition-opacity'
      : 'text-xs font-semibold text-[#FB7185] opacity-100 transition-opacity';

    requestAnimationFrame(() => {
      copyTip.textContent = msg;
    });

    copyTimer = setTimeout(() => {
      copyTip.classList.replace('opacity-100', 'opacity-0');
      copyTip.textContent = '';
    }, 2000);
  }

  function legacyCopy(text) {
    const previousFocus = document.activeElement;
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } finally {
      field.remove();
      previousFocus?.focus({ preventScroll: true });
    }
  }

  copyDebugBtn.addEventListener('click', async () => {
    const err = findSelectedError();
    if (!err) return;
    const text = buildDebugMarkdown(err);
    try {
      await navigator.clipboard.writeText(text);
      reportCopyTip(true);
    } catch {
      reportCopyTip(legacyCopy(text));
    }
  });

  if (whatsappErrorBtn) {
    whatsappErrorBtn.addEventListener('click', async () => {
      const err = findSelectedError();
      if (!err || sendingWhatsappErrorIds.has(err.id)) return;
      sendingWhatsappErrorIds.add(err.id);
      renderWhatsappErrorButton(err.id);
      try {
        const res = await fetch(`/api/errors/${encodeURIComponent(err.id)}/whatsapp`, {
          method: 'POST'
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
          throw new Error(data.error || 'Failed to send WhatsApp error alert.');
        }
        await fetchGroupedErrors();
        showToast(
          `WhatsApp error alert sent (${data.delivery?.recipient || '+917451812065'}).`,
          'success'
        );
      } catch (e) {
        await fetchGroupedErrors();
        showToast(e.message, 'error', 7000);
      } finally {
        sendingWhatsappErrorIds.delete(err.id);
        renderWhatsappErrorButton(findSelectedError()?.id || null);
      }
    });
  }

  retryAddressBtn.addEventListener('click', async () => {
    const err = findSelectedError();
    if (!err) return;
    retryAddressBtn.disabled = true;
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address: err.address })
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Failed to retry address.');
      showToast(`Re-queued "${err.address}" in the main FIFO queue.`, 'success');
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      retryAddressBtn.disabled = false;
    }
  });

  toggleResolveBtn.addEventListener('click', async () => {
    const err = findSelectedError();
    if (!err) return;
    try {
      const res = await fetch(`/api/errors/${encodeURIComponent(err.id)}/resolve`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resolved: !err.resolved })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Unable to update status.');
      await fetchGroupedErrors();
      showToast(data.error.resolved ? 'Marked error as resolved.' : 'Reopened error log.', 'info');
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  deleteErrorBtn.addEventListener('click', async () => {
    const err = findSelectedError();
    if (!err) return;
    try {
      const res = await fetch(`/api/errors/${encodeURIComponent(err.id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete error.');
      selectedErrorId = null;
      await fetchGroupedErrors();
      showToast('Deleted error log and screenshot.', 'info');
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  clearResolvedBtn.addEventListener('click', async () => {
    try {
      const res = await fetch('/api/errors?resolved=true', { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to clear resolved logs.');
      await fetchGroupedErrors();
      showToast(`Cleared ${data.removedCount} resolved error log(s).`, 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  });

  inspShotBtn.addEventListener('click', () => {
    const err = findSelectedError();
    if (!err || !err.screenshotFile) return;
    screenshotModalTitle.textContent = `${err.address} — ${err.failedStep}`;
    screenshotModalImg.src = `/api/errors/screenshots/${encodeURIComponent(err.screenshotFile)}`;
    screenshotModal.showModal();
    refreshIcons();
  });

  screenshotModal.addEventListener('close', () => {
    screenshotModalImg.removeAttribute('src');
    screenshotModal.returnValue = '';
  });

  for (const btn of resToggleBtns) {
    btn.addEventListener('click', () => {
      resolvedFilter = btn.dataset.resolvedFilter;
      for (const b of resToggleBtns) {
        const active = b === btn;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'res-toggle px-3.5 py-1.5 rounded-full text-xs font-semibold btn-rose-glass cursor-pointer'
          : 'res-toggle px-3.5 py-1.5 rounded-full text-xs font-semibold btn-glass-outline cursor-pointer';
      }
      fetchGroupedErrors();
    });
  }

  filterAddress.addEventListener('input', () => fetchGroupedErrors());
  filterStep.addEventListener('change', () => fetchGroupedErrors());
  filterCategory.addEventListener('change', () => fetchGroupedErrors());
  refreshNowBtn.addEventListener('click', () => fetchGroupedErrors());

  async function fetchGroupedErrors() {
    const params = new URLSearchParams();
    if (filterAddress.value.trim()) params.set('address', filterAddress.value.trim());
    if (filterStep.value) params.set('step', filterStep.value);
    if (filterCategory.value) params.set('category', filterCategory.value);
    if (resolvedFilter === 'false') params.set('resolved', 'false');

    try {
      const res = await fetch(`/api/errors/grouped?${params.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      groups = data.groups || [];
      summary = data.summary || summary;
      renderSummary();
      renderGroups();
    } catch {
      // Ignore transient poll errors.
    }
  }

  function connectEvents() {
    if (typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events');
    for (const evtName of ['error:created', 'error:updated', 'error:deleted', 'job:failed', 'job:completed']) {
      es.addEventListener(evtName, () => fetchGroupedErrors());
    }
  }

  refreshIcons();
  fetchGroupedErrors();
  connectEvents();
  setInterval(fetchGroupedErrors, 5000);
})();
