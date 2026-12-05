(() => {
  // --- DOM References ---
  const navButtons = Array.from(document.querySelectorAll('.nav-btn'));
  const mobileDockButtons = Array.from(document.querySelectorAll('.mobile-dock-btn'));
  const navHistoryCount = document.getElementById('nav-history-count');
  const navVaultCount = document.getElementById('nav-vault-count');
  const navErrorCount = document.getElementById('nav-error-count');
  const mobileDockErrorCount = document.getElementById('mobile-dock-error-count');
  const popoutErrorsBtn = document.getElementById('popout-errors-btn');
  const headerPageTitle = document.getElementById('header-page-title');
  const sidebarWhatsappBtn = document.getElementById('sidebar-whatsapp-btn');
  const navAdminLink = document.getElementById('nav-admin-link');
  const headerAdminLink = document.getElementById('header-admin-link');
  const sidebarLicenseCard = document.getElementById('sidebar-license-card');
  const sidebarLicenseLabel = document.getElementById('sidebar-license-label');
  const sidebarRenewLink = document.getElementById('sidebar-renew-link');
  const headerLicenseBadge = document.getElementById('header-license-badge');
  const headerLicenseText = document.getElementById('header-license-text');

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options
    });
    let parsed = null;
    try {
      parsed = await res.clone().json();
    } catch {
      parsed = null;
    }
    if (window.VaultSession?.handleApiAuthError(res, parsed)) {
      const authErr = new Error(parsed?.message || 'Session or license check required.');
      authErr.handledAuthRedirect = true;
      throw authErr;
    }
    return { res, data: parsed || {} };
  }

  function applySessionRoleAndLicense(auth) {
    const isAdmin = auth?.role === 'admin';
    if (navAdminLink) navAdminLink.hidden = !isAdmin;
    if (headerAdminLink) {
      headerAdminLink.hidden = !isAdmin;
      headerAdminLink.classList.toggle('hidden', !isAdmin);
    }
    for (const btn of syncButtons) {
      btn.hidden = false;
    }

    if (isAdmin) {
      if (sidebarLicenseCard && sidebarLicenseLabel) {
        sidebarLicenseCard.hidden = false;
        sidebarLicenseLabel.className =
          'inline-flex items-center gap-1.5 text-[11px] font-semibold theme-text-accent';
        const spanEl = sidebarLicenseLabel.querySelector('span:last-child');
        if (spanEl) spanEl.textContent = 'Admin Mode';
      }
      if (sidebarRenewLink) sidebarRenewLink.hidden = true;
      if (headerLicenseBadge && headerLicenseText) {
        headerLicenseBadge.hidden = false;
        headerLicenseBadge.className =
          'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold pill-indigo';
        headerLicenseText.textContent = 'Admin Mode';
      }
      return;
    }

    const days = Math.max(0, Number(auth?.daysRemaining) || 0);
    const expiringSoon = days <= 5;
    const statusText = `Access Active • ${days} day${days === 1 ? '' : 's'} left`;

    if (sidebarLicenseCard && sidebarLicenseLabel) {
      sidebarLicenseCard.hidden = false;
      sidebarLicenseLabel.className = expiringSoon
        ? 'inline-flex items-center gap-1.5 text-[11px] font-semibold theme-text-amber'
        : 'inline-flex items-center gap-1.5 text-[11px] font-semibold theme-text-green';
      const spanEl = sidebarLicenseLabel.querySelector('span:last-child');
      if (spanEl) spanEl.textContent = statusText;
    }
    if (sidebarRenewLink) {
      sidebarRenewLink.hidden = !expiringSoon;
    }
    if (headerLicenseBadge && headerLicenseText) {
      headerLicenseBadge.hidden = false;
      headerLicenseBadge.className = expiringSoon
        ? 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold pill-amber'
        : 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold pill-green';
      headerLicenseText.textContent = statusText;
    }
  }

  function isMobileViewport() {
    return window.matchMedia('(max-width: 768px)').matches;
  }

  function isLocalDesktopClient() {
    const host = String(window.location.hostname || '').toLowerCase();
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    return isLocalHost && !isMobileViewport();
  }
  const headerWhatsappToggleBtn = document.getElementById('header-whatsapp-toggle-btn');
  const headerWhatsappDot = document.getElementById('header-whatsapp-dot');
  const headerWhatsappToggleLabel = document.getElementById('header-whatsapp-toggle-label');
  const sidebarQueueText = document.getElementById('sidebar-queue-text');
  const sidebarWhatsappStatus = document.getElementById('sidebar-whatsapp-status');

  const viewDashboard = document.getElementById('view-dashboard');
  const heroSearchSection = document.getElementById('hero-search-section');
  const historySection = document.getElementById('history-section');
  const vaultSection = document.getElementById('vault-section');

  const kpiTotal = document.getElementById('kpi-total');
  const kpiVerified = document.getElementById('kpi-verified');
  const kpiDocs = document.getElementById('kpi-docs');
  const kpiActive = document.getElementById('kpi-active');

  const singleForm = document.getElementById('single-search-form');
  const addressInput = document.getElementById('address-input');
  const singleSubmitBtn = document.getElementById('single-submit-btn');

  const batchToggleBtn = document.getElementById('batch-toggle-btn');
  const batchForm = document.getElementById('batch-search-form');
  const batchInput = document.getElementById('batch-input');
  const batchSubmitBtn = document.getElementById('batch-submit-btn');

  const syncButtons = Array.from(document.querySelectorAll('.sync-btn'));

  const liveTrackerPanel = document.getElementById('live-tracker-panel');
  const liveStatusPill = document.getElementById('live-status-pill');
  const liveAddressSubtitle = document.getElementById('live-address-subtitle');
  const liveQueueBadge = document.getElementById('live-queue-badge');
  const liveElapsed = document.getElementById('live-elapsed');
  const liveProgressBar = document.getElementById('live-progress-bar');
  const liveStepperCards = Array.from(document.querySelectorAll('#live-stepper .step-card'));
  const liveStepFeed = document.getElementById('live-step-feed');

  const historyFilterInput = document.getElementById('history-filter-input');
  const statusFilterButtons = Array.from(document.querySelectorAll('.filter-pill'));
  const historyEmpty = document.getElementById('history-empty');
  const historyTableWrap = document.getElementById('history-table-wrap');
  const historyTbody = document.getElementById('history-tbody');

  const detailPanel = document.getElementById('detail-panel');
  const detailStatusBadge = document.getElementById('detail-status-badge');
  const detailCrosscheckBadge = document.getElementById('detail-crosscheck-badge');
  const detailAddressHeading = document.getElementById('detail-address-heading');
  const detailFolderPath = document.getElementById('detail-folder-path');
  const detailZipBtn = document.getElementById('detail-zip-btn');
  const detailOpenFolderBtn = document.getElementById('detail-open-folder-btn');
  const detailRerunBtn = document.getElementById('detail-rerun-btn');
  const detailDeleteBtn = document.getElementById('detail-delete-btn');
  const detailCloseBtn = document.getElementById('detail-close-btn');
  const detailErrorCard = document.getElementById('detail-error-card');
  const detailErrorText = document.getElementById('detail-error-text');
  const detailCleanupBadge = document.getElementById('detail-cleanup-badge');
  const detailWarningCard = document.getElementById('detail-warning-card');
  const detailWarningText = document.getElementById('detail-warning-text');

  const metaFolio = document.getElementById('meta-folio');
  const metaOwner = document.getElementById('meta-owner');
  const metaSubdivision = document.getElementById('meta-subdivision');
  const metaLegal = document.getElementById('meta-legal');
  const metaSale = document.getElementById('meta-sale');

  const detailCrosscheckEmpty = document.getElementById('detail-crosscheck-empty');
  const detailCrosscheckWrap = document.getElementById('detail-crosscheck-wrap');
  const detailCrosscheckTbody = document.getElementById('detail-crosscheck-tbody');
  const detailDocsGrid = document.getElementById('detail-docs-grid');

  const vaultFilterInput = document.getElementById('vault-filter-input');
  const vaultTypeButtons = Array.from(document.querySelectorAll('.vault-type-pill'));
  const vaultEmpty = document.getElementById('vault-empty');
  const vaultTableWrap = document.getElementById('vault-table-wrap');
  const vaultTbody = document.getElementById('vault-tbody');

  const pdfModal = document.getElementById('pdf-modal');
  const pdfModalTitle = document.getElementById('pdf-modal-title');
  const pdfModalNewTab = document.getElementById('pdf-modal-newtab');
  const pdfModalDownload = document.getElementById('pdf-modal-download');
  const pdfModalFrame = document.getElementById('pdf-modal-frame');

  const deleteModal = document.getElementById('delete-modal');
  const deleteModalDesc = document.getElementById('delete-modal-desc');
  const deleteLocalFilesChk = document.getElementById('delete-local-files-chk');

  const toastRegion = document.getElementById('toast-region');
  const srAnnouncer = document.getElementById('sr-announcer');

  // --- App State ---
  let activeView = 'dashboard';
  let allJobs = [];
  let currentKpis = { totalSearched: 0, allMatchCount: 0, totalDocuments: 0, activeQueueCount: 0 };
  let searchQuery = '';
  let statusFilter = 'ALL';
  let vaultQuery = '';
  let vaultTypeFilter = 'ALL';
  let selectedJobId = null;
  let pendingDeleteJobId = null;
  let elapsedInterval = null;
  let whatsappConfig = {
    configured: false,
    enabled: false,
    autoSendEnabled: false,
    recipient: '+917451812065'
  };
  const sendingWhatsAppJobIds = new Set();
  let activeWhatsappSendJobId = null;
  let recentWhatsappFeedJobId = null;
  let recentWhatsappFeedTimer = null;
  let recentCompletedJobId = null;
  let recentCompletedFeedTimer = null;
  let activeJobPollTimer = null;
  const activePollTrackIds = new Set();

  // --- Helpers ---
  function refreshIcons() {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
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

  function formatElapsed(startIso) {
    if (!startIso) return '00:00';
    const sec = Math.max(0, Math.floor((Date.now() - new Date(startIso).getTime()) / 1000));
    const m = String(Math.floor(sec / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function fileUrl(jobId, fileName, download = false) {
    const base = `/api/jobs/${encodeURIComponent(jobId)}/files/${encodeURIComponent(fileName)}`;
    return download ? `${base}?download=1` : base;
  }

  function zipUrl(jobId) {
    return `/api/jobs/${encodeURIComponent(jobId)}/zip`;
  }

  function fileTypeLabel(type) {
    switch (type) {
      case 'master_merged':
        return 'All-in-One Merged PDF';
      case 'official_record':
        return 'Official Record (Merged)';
      case 'detailed_report':
        return 'Detailed Report';
      case 'deed_image':
        return 'Official Deed PDF';
      case 'zip':
        return 'ZIP Package';
      default:
        return 'Document';
    }
  }

  function getMergedFile(job) {
    return (job?.files || []).find((f) => f.type === 'master_merged') || null;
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

  function upsertJobInList(updatedJob) {
    if (!updatedJob?.id) return;
    const idx = allJobs.findIndex((j) => j.id === updatedJob.id);
    if (idx !== -1) {
      allJobs[idx] = updatedJob;
    } else {
      allJobs.unshift(updatedJob);
    }
  }

  function createWhatsappButton({ job, fileName, compact = false }) {
    const isSending = sendingWhatsAppJobIds.has(job.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.disabled = isSending;
    btn.setAttribute('aria-busy', isSending ? 'true' : 'false');
    btn.setAttribute(
      'aria-label',
      isSending ? `Sending ${fileName} on WhatsApp` : `WhatsApp this (${fileName})`
    );
    btn.title = job.whatsapp?.sentAt
      ? `Resend on WhatsApp (${whatsappConfig.recipient || '+917451812065'}) · Last sent ${formatTimeShort(job.whatsapp.sentAt)}`
      : `Send Merged PDF to WhatsApp (${whatsappConfig.recipient || '+917451812065'})`;

    btn.className = compact
      ? 'btn-whatsapp-glass inline-flex items-center justify-center gap-1.5 px-3 py-1 rounded-full text-xs cursor-pointer'
      : 'btn-whatsapp-glass inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs cursor-pointer';

    if (isSending) {
      btn.append(createSpinnerSvg(), document.createTextNode('Sending...'));
    } else {
      btn.append(createWhatsappIconSvg(), document.createTextNode('WhatsApp this'));
    }

    btn.addEventListener('click', () => triggerWhatsappSend(job.id));
    return btn;
  }

  async function triggerWhatsappSend(jobId) {
    if (!jobId || sendingWhatsAppJobIds.has(jobId)) return;
    sendingWhatsAppJobIds.add(jobId);
    renderDetailPanel();
    if (activeView === 'vault') renderVault();

    try {
      const { res, data } = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/whatsapp`, {
        method: 'POST'
      });
      if (data.job) {
        upsertJobInList(data.job);
      }
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to send Merged PDF on WhatsApp.');
      }
      showToast(
        `Merged PDF delivered on WhatsApp (${data.recipient || whatsappConfig.recipient || '+917451812065'}).`,
        'success'
      );
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error', 7000);
    } finally {
      sendingWhatsAppJobIds.delete(jobId);
      renderDetailPanel();
      if (activeView === 'vault') renderVault();
    }
  }

  function renderWhatsAppToggle() {
    if (!headerWhatsappToggleBtn || !headerWhatsappToggleLabel) return;
    const isOn = Boolean(whatsappConfig.autoSendEnabled);
    const recipient = whatsappConfig.recipient || '+917451812065';

    headerWhatsappToggleBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    headerWhatsappToggleLabel.textContent = isOn ? 'Auto-WhatsApp: ON' : 'Auto-WhatsApp: OFF';
    headerWhatsappToggleBtn.title = whatsappConfig.configured
      ? `Automatically send Merged PDFs to ${recipient} after each completed search`
      : 'WhatsApp Cloud API credentials are missing or WHATSAPP_ENABLED is false in .env';

    if (isOn) {
      headerWhatsappToggleBtn.className =
        'inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs sm:text-sm font-semibold pill-green hover:brightness-105 transition-all cursor-pointer';
      if (headerWhatsappDot) {
        headerWhatsappDot.className = 'status-dot theme-text-green shrink-0';
      }
    } else {
      headerWhatsappToggleBtn.className =
        'btn-glass-outline inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs sm:text-sm cursor-pointer';
      if (headerWhatsappDot) {
        headerWhatsappDot.className = 'status-dot theme-text-muted shrink-0';
      }
    }

    const iconEl = headerWhatsappToggleBtn.querySelector('svg, i');
    if (iconEl) {
      iconEl.setAttribute(
        'class',
        isOn ? 'h-4 w-4 theme-text-green shrink-0' : 'h-4 w-4 theme-text-secondary shrink-0'
      );
    }

    if (sidebarWhatsappBtn) {
      sidebarWhatsappBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    }

    if (sidebarWhatsappStatus) {
      sidebarWhatsappStatus.className = isOn
        ? 'inline-flex items-center gap-1.5 text-[11px] font-bold theme-text-green'
        : 'inline-flex items-center gap-1.5 text-[11px] font-bold theme-text-secondary';
      const dot = sidebarWhatsappStatus.querySelector('span:first-child');
      const label = sidebarWhatsappStatus.querySelector('span:last-child');
      if (dot) {
        dot.className = isOn ? 'status-dot theme-text-green' : 'status-dot theme-text-muted';
      }
      if (label) {
        label.textContent = isOn ? 'ON' : 'OFF';
      }
    }
  }

  async function loadWhatsAppConfig() {
    try {
      const { res, data } = await apiFetch('/api/whatsapp/config');
      if (res.ok) {
        whatsappConfig = data;
        renderWhatsAppToggle();
      }
    } catch {
      // Ignore startup error; SSE snapshot also delivers whatsappConfig.
    }
  }

  async function toggleAutoWhatsapp() {
    if (!headerWhatsappToggleBtn || headerWhatsappToggleBtn.disabled) return;
    headerWhatsappToggleBtn.disabled = true;
    if (sidebarWhatsappBtn) sidebarWhatsappBtn.disabled = true;
    try {
      const { res, data } = await apiFetch('/api/whatsapp/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSendEnabled: !whatsappConfig.autoSendEnabled })
      });
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update Auto-WhatsApp setting.');
      }
      whatsappConfig = data;
      renderWhatsAppToggle();
      if (data.autoSendEnabled && !data.configured) {
        showToast(
          'Auto-WhatsApp enabled, but WhatsApp credentials are missing or disabled in .env.',
          'warning',
          6500
        );
      } else {
        showToast(
          `Auto-WhatsApp turned ${data.autoSendEnabled ? 'ON' : 'OFF'} (${data.recipient || '+917451812065'}).`,
          data.autoSendEnabled ? 'success' : 'info'
        );
      }
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error');
    } finally {
      headerWhatsappToggleBtn.disabled = false;
      if (sidebarWhatsappBtn) sidebarWhatsappBtn.disabled = false;
    }
  }

  async function triggerBuildMergedPdf(jobId, triggerBtn = null) {
    if (!jobId) return;
    const prevText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Merging...';
    }
    try {
      const { res, data } = await apiFetch(`/api/jobs/${encodeURIComponent(jobId)}/build-merged-pdf`, {
        method: 'POST'
      });
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Unable to generate Master Merged PDF.');
      }
      await refreshJobsList();
      showToast(
        `Generated ${data.mergedFile?.filename || 'Master Merged PDF'} (${data.mergedFile?.pageCount || '?'} pages).`,
        'success'
      );
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = prevText;
      }
    }
  }

  // --- Dialog Light-Dismiss Fallback (for browsers without closedby) ---
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dlg) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dlg of [pdfModal, deleteModal]) {
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dlg);
      });
      dlg.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dlg)) {
          dlg.close('');
        }
      });
    }
  }

  pdfModal.addEventListener('close', () => {
    pdfModalFrame.removeAttribute('src');
    pdfModal.returnValue = '';
  });

  // --- Accessible Validation (:user-invalid + ARIA sync) ---
  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  let announceTimer;
  const announcePolite = (msg) => {
    clearTimeout(announceTimer);
    srAnnouncer.textContent = '';
    announceTimer = setTimeout(() => {
      srAnnouncer.textContent = msg;
    }, 350);
  };

  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const flagged = new WeakSet();

  const syncAria = (el) => {
    if (!el.matches?.('input, textarea')) return;
    const invalid = supportsUserInvalid
      ? el.matches(':user-invalid') || el.classList.contains('user-invalid-fallback')
      : el.classList.contains('user-invalid-fallback');

    if (invalid) {
      el.setAttribute('aria-invalid', 'true');
      linkError(el, true);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
      el.setAttribute('aria-invalid', 'false');
      linkError(el, false);
      flagged.delete(el);
    }
  };

  for (const field of [addressInput, batchInput]) {
    syncAria(field);
    field.addEventListener('blur', () => syncAria(field));
    field.addEventListener('input', () => {
      field.setCustomValidity('');
      if (field.value.trim().length >= 4) {
        field.classList.remove('user-invalid-fallback');
      }
      syncAria(field);
    });
    field.addEventListener('invalid', () => {
      field.classList.add('user-invalid-fallback');
      syncAria(field);
    });
  }

  // --- Accessible Toast Notifications ---
  function showToast(message, variant = 'info', durationMs = 4500) {
    // Do not surface background toasts while a modal dialog makes page inert
    if (pdfModal.open || deleteModal.open) return;

    // Replace any prior active toast cleanly so stacked popovers never overlap
    for (const oldToast of Array.from(toastRegion.querySelectorAll('.toast-item'))) {
      try {
        oldToast.hidePopover?.();
      } catch {}
      oldToast.remove();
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

    let dismissTimer = null;
    const removeToast = () => {
      clearTimeout(dismissTimer);
      try {
        toast.hidePopover?.();
      } catch {}
      toast.remove();
    };

    closeBtn.addEventListener('click', removeToast);
    toast.addEventListener('mouseenter', () => clearTimeout(dismissTimer));
    toast.addEventListener('mouseleave', () => {
      dismissTimer = setTimeout(removeToast, 3500);
    });
    toast.addEventListener('focusin', () => clearTimeout(dismissTimer));
    toast.addEventListener('focusout', () => {
      dismissTimer = setTimeout(removeToast, 3500);
    });

    toast.append(textSpan, closeBtn);
    toastRegion.append(toast);

    try {
      toast.showPopover?.();
    } catch {
      toast.classList.add(':popover-open');
    }

    announcePolite(message);
    dismissTimer = setTimeout(removeToast, durationMs);
  }

  // --- Navigation ---
  const PAGE_TITLES = {
    dashboard: 'Overview',
    search: 'New Search',
    vault: 'Document Vault',
    history: 'Search History'
  };

  function setActiveView(view) {
    activeView = view;
    if (headerPageTitle) {
      headerPageTitle.textContent = PAGE_TITLES[view] || 'Overview';
    }
    for (const btn of navButtons) {
      const isCurrent = btn.dataset.nav === view;
      btn.setAttribute('aria-current', isCurrent ? 'page' : 'false');
      btn.className = isCurrent ? 'nav-btn nav-pill nav-pill-active' : 'nav-btn nav-pill';
    }
    for (const btn of mobileDockButtons) {
      const isCurrent = btn.dataset.mobileNav === view;
      btn.setAttribute('aria-current', isCurrent ? 'page' : 'false');
      btn.className = isCurrent
        ? 'mobile-dock-btn mobile-dock-item mobile-dock-active'
        : 'mobile-dock-btn mobile-dock-item';
    }

    const showDash = view === 'dashboard' || view === 'search';
    viewDashboard.hidden = !showDash;
    historySection.hidden = view === 'vault';
    vaultSection.hidden = view !== 'vault';

    if (view === 'vault') {
      detailPanel.hidden = true;
      renderVault();
      if (isMobileViewport()) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else {
      if (selectedJobId) {
        const stillExists = allJobs.some((j) => j.id === selectedJobId);
        detailPanel.hidden = !stillExists;
      }
      if (view === 'search' && heroSearchSection) {
        heroSearchSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        addressInput?.focus({ preventScroll: true });
      } else if (view === 'history' && historySection) {
        historySection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else if (view === 'dashboard') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    }
  }

  for (const btn of navButtons) {
    btn.addEventListener('click', () => setActiveView(btn.dataset.nav));
  }
  for (const btn of mobileDockButtons) {
    btn.addEventListener('click', () => setActiveView(btn.dataset.mobileNav));
  }

  // --- Batch Mode Toggle ---
  batchToggleBtn.addEventListener('click', () => {
    const willOpen = batchForm.hidden;
    batchForm.hidden = !willOpen;
    batchToggleBtn.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) batchInput.focus();
  });

  // --- Rendering KPIs & Live Progress Tracker ---
  function renderKpis() {
    kpiTotal.textContent = String(currentKpis.totalSearched || 0);
    kpiVerified.textContent = String(currentKpis.allMatchCount || 0);
    kpiDocs.textContent = String(currentKpis.totalDocuments || 0);
    kpiActive.textContent = String(currentKpis.activeQueueCount || 0);

    navHistoryCount.textContent = String(currentKpis.totalSearched || 0);
    navVaultCount.textContent = String(currentKpis.totalDocuments || 0);

    sidebarQueueText.textContent =
      currentKpis.activeQueueCount > 0
        ? `Sequential FIFO · ${currentKpis.activeQueueCount} active`
        : 'Sequential FIFO · Idle';
  }

  function renderLiveTracker() {
    const runningJob = allJobs.find((j) => j.status === 'RUNNING');
    const queuedJobs = allJobs.filter((j) => j.status === 'QUEUED');
    const whatsappFeedId = activeWhatsappSendJobId || recentWhatsappFeedJobId;
    const whatsappJob = whatsappFeedId ? allJobs.find((j) => j.id === whatsappFeedId) : null;
    const completedFeedJob = recentCompletedJobId ? allJobs.find((j) => j.id === recentCompletedJobId) : null;
    const activeJob = runningJob || whatsappJob || queuedJobs[0] || completedFeedJob || null;

    if (!activeJob) {
      liveTrackerPanel.hidden = true;
      if (elapsedInterval) {
        clearInterval(elapsedInterval);
        elapsedInterval = null;
      }
      return;
    }

    const isWhatsappPostRun = Boolean(whatsappJob && activeJob === whatsappJob && activeJob.status !== 'RUNNING');
    const isWhatsappSendingNow = Boolean(isWhatsappPostRun && activeWhatsappSendJobId === activeJob.id);
    const isCompletedFeed = Boolean(
      !runningJob &&
        !isWhatsappSendingNow &&
        (activeJob.status === 'COMPLETED' || activeJob.status === 'COMPLETED_WITH_WARNINGS')
    );

    liveTrackerPanel.hidden = false;
    if (isWhatsappSendingNow) {
      liveStatusPill.textContent = 'WHATSAPP SENDING';
      liveStatusPill.className =
        'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green';
    } else if (isWhatsappPostRun) {
      const waFailed = activeJob.whatsapp?.status === 'FAILED';
      liveStatusPill.textContent = waFailed ? 'WHATSAPP FAILED' : 'WHATSAPP DELIVERED';
      liveStatusPill.className = waFailed
        ? 'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-amber'
        : 'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green';
    } else if (isCompletedFeed) {
      const hasWarn = activeJob.status === 'COMPLETED_WITH_WARNINGS';
      liveStatusPill.textContent = hasWarn ? 'COMPLETED WITH WARNINGS' : 'COMPLETED';
      liveStatusPill.className = hasWarn
        ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-amber'
        : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green';
    } else {
      liveStatusPill.textContent = activeJob.status;
      liveStatusPill.className =
        activeJob.status === 'RUNNING'
          ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-indigo'
          : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-amber';
    }

    liveAddressSubtitle.textContent = `${activeJob.address}${
      activeJob.propertyInfo?.folio ? ` · Folio ${activeJob.propertyInfo.folio}` : ''
    }`;

    if (queuedJobs.length > 0) {
      liveQueueBadge.textContent = `${queuedJobs.length} queued`;
      liveQueueBadge.classList.remove('hidden');
    } else {
      liveQueueBadge.classList.add('hidden');
    }

    const stepNum = isCompletedFeed
      ? 5
      : Number(activeJob.currentStep) || (activeJob.status === 'RUNNING' ? 1 : 0);
    liveProgressBar.value = Math.max(0, Math.min(5, stepNum));

    for (const card of liveStepperCards) {
      const s = Number(card.dataset.step);
      const label = card.querySelector('.step-state-label');
      if ((isCompletedFeed || (isWhatsappPostRun && !isWhatsappSendingNow)) && s <= 5) {
        card.className = 'step-card theme-step-done rounded-2xl border p-3.5 text-xs';
        label.textContent = '✓ Completed';
        label.className = 'step-state-label theme-text-green font-semibold mt-1';
      } else if (s < stepNum) {
        card.className = 'step-card theme-step-done rounded-2xl border p-3.5 text-xs';
        label.textContent = '✓ Completed';
        label.className = 'step-state-label theme-text-green font-semibold mt-1';
      } else if (s === stepNum && (activeJob.status === 'RUNNING' || isWhatsappSendingNow)) {
        card.className = 'step-card theme-step-active rounded-2xl border p-3.5 text-xs';
        label.textContent = isWhatsappSendingNow ? '● Sending WhatsApp' : '● In Progress';
        label.className = 'step-state-label theme-text-accent font-semibold mt-1';
      } else {
        card.className = 'step-card theme-step-pending rounded-2xl border p-3.5 text-xs';
        label.textContent = 'Pending';
        label.className = 'step-state-label theme-text-secondary mt-1';
      }
    }

    liveStepFeed.replaceChildren();
    const recentLogs = (activeJob.stepLog || []).slice(-8).reverse();
    for (const entry of recentLogs) {
      const li = document.createElement('li');
      li.className = 'flex items-start justify-between gap-3';
      const msg = document.createElement('span');
      msg.className = 'theme-text-primary';
      msg.textContent = entry.message;
      const time = document.createElement('span');
      time.className = 'theme-text-secondary font-mono-code tabular-nums shrink-0';
      time.textContent = new Date(entry.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
      li.append(msg, time);
      liveStepFeed.append(li);
    }

    const startRef = activeJob.startedAt || activeJob.createdAt;
    liveElapsed.textContent = formatElapsed(startRef);
    if (!elapsedInterval) {
      elapsedInterval = setInterval(() => {
        const current = allJobs.find((j) => j.status === 'RUNNING') || allJobs.find((j) => j.status === 'QUEUED');
        if (current) {
          liveElapsed.textContent = formatElapsed(current.startedAt || current.createdAt);
        }
      }, 1000);
    }
  }

  // --- Status Badge Builder ---
  function fillPillContent(el, text, withDot = true) {
    el.replaceChildren();
    if (withDot) {
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      dot.setAttribute('aria-hidden', 'true');
      el.append(dot);
    }
    el.append(document.createTextNode(text));
    return el;
  }

  function createStatusBadge(job) {
    const span = document.createElement('span');
    span.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold';

    if (job.status === 'RUNNING') {
      span.className += ' pill-indigo';
      return fillPillContent(span, `Running (Step ${job.currentStep || 1}/5)`);
    }
    if (job.status === 'QUEUED') {
      span.className += ' pill-muted';
      return fillPillContent(span, 'Queued');
    }
    if (job.status === 'FAILED') {
      span.className += ' pill-red';
      return fillPillContent(span, 'Failed');
    }
    if (job.status === 'COMPLETED_WITH_WARNINGS') {
      span.className += ' pill-amber';
      return fillPillContent(
        span,
        job.crossCheck?.overallStatus === 'REVIEW_NEEDED'
          ? 'Warnings · Review Needed'
          : 'Completed w/ Warnings'
      );
    }
    if (job.crossCheck?.overallStatus === 'REVIEW_NEEDED') {
      span.className += ' pill-amber';
      return fillPillContent(span, job.crossCheck.summaryLabel || 'MISMATCH DETECTED');
    }

    span.className += ' pill-green';
    return fillPillContent(span, job.crossCheck?.summaryLabel || 'VERIFIED');
  }

  // --- History Table ---
  function getFilteredJobs() {
    const q = searchQuery.trim().toLowerCase();
    return allJobs.filter((job) => {
      if (statusFilter !== 'ALL') {
        const isDone = job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS';
        if (statusFilter === 'REVIEW_NEEDED') {
          if (!(isDone && job.crossCheck?.overallStatus === 'REVIEW_NEEDED')) return false;
        } else if (job.status !== statusFilter) {
          return false;
        }
      }
      if (q) {
        const hay = [
          job.address,
          job.sanitizedAddress,
          job.propertyInfo?.ownerName,
          job.propertyInfo?.folio,
          job.propertyInfo?.subdivision
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderHistoryTable() {
    const filtered = getFilteredJobs();
    historyTbody.replaceChildren();

    if (filtered.length === 0) {
      historyEmpty.hidden = false;
      historyTableWrap.hidden = true;
      refreshIcons();
      return;
    }

    historyEmpty.hidden = true;
    historyTableWrap.hidden = false;

    for (const job of filtered) {
      const tr = document.createElement('tr');
      const isSelected = job.id === selectedJobId;
      tr.className = isSelected ? 'row-selected cursor-pointer' : 'cursor-pointer';
      tr.tabIndex = 0;

      tr.addEventListener('click', (e) => {
        if (e.target.closest('a, button')) return;
        selectJob(job.id);
      });
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectJob(job.id);
        }
      });

      const tdAddr = document.createElement('td');
      tdAddr.className = 'mobile-card-title px-5 py-3.5 font-medium theme-text-primary';
      const addrLine = document.createElement('div');
      addrLine.textContent = job.address;
      const subLine = document.createElement('div');
      subLine.className = 'text-xs theme-text-secondary mt-0.5';
      subLine.textContent = job.propertyInfo?.subdivision || job.sanitizedAddress;
      tdAddr.append(addrLine, subLine);

      const tdFolio = document.createElement('td');
      tdFolio.className =
        'mobile-card-meta px-4 py-3.5 theme-text-primary font-mono-code text-xs tabular-nums whitespace-nowrap';
      tdFolio.setAttribute('data-label', 'Folio');
      tdFolio.textContent = job.propertyInfo?.folio || '—';

      const tdOwner = document.createElement('td');
      tdOwner.className = 'mobile-card-meta px-4 py-3.5 theme-text-primary max-w-xs truncate';
      tdOwner.setAttribute('data-label', 'Owner');
      tdOwner.textContent = job.propertyInfo?.ownerName || '—';

      const tdStatus = document.createElement('td');
      tdStatus.className = 'mobile-card-meta px-4 py-3.5 whitespace-nowrap';
      tdStatus.setAttribute('data-label', 'Status');
      tdStatus.append(createStatusBadge(job));

      const tdDocs = document.createElement('td');
      tdDocs.className = 'mobile-card-meta px-4 py-3.5 theme-text-secondary tabular-nums whitespace-nowrap';
      tdDocs.setAttribute('data-label', 'Docs');
      const docCount = (job.files || []).length;
      if (job.status === 'FAILED' && docCount === 0) {
        const deletedNote = document.createElement('span');
        deletedNote.className =
          'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium pill-muted';
        deletedNote.textContent = 'Partial files auto-deleted';
        tdDocs.append(deletedNote);
      } else {
        tdDocs.textContent = `${docCount} PDF${docCount === 1 ? '' : 's'}`;
      }

      const tdUpdated = document.createElement('td');
      tdUpdated.className = 'mobile-card-meta px-4 py-3.5 text-xs theme-text-secondary whitespace-nowrap';
      tdUpdated.setAttribute('data-label', 'Updated');
      tdUpdated.textContent = formatTimeShort(job.completedAt || job.createdAt);

      const tdActions = document.createElement('td');
      tdActions.className = 'mobile-card-actions px-5 py-3.5 text-right whitespace-nowrap';

      const actWrap = document.createElement('div');
      actWrap.className = 'mobile-actions-wrap inline-flex items-center justify-end gap-1.5';

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.className = 'mobile-action-pill btn-glass-outline px-3 py-1 rounded-full text-xs cursor-pointer';
      viewBtn.textContent = 'View';
      viewBtn.addEventListener('click', () => selectJob(job.id));
      actWrap.append(viewBtn);

      const mergedFile = getMergedFile(job);
      const isDoneJob = job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS';
      if (mergedFile) {
        const mergedLink = document.createElement('a');
        mergedLink.href = fileUrl(job.id, mergedFile.name, true);
        mergedLink.download = mergedFile.name;
        mergedLink.title = `Download ${mergedFile.name}`;
        mergedLink.className =
          'mobile-action-pill btn-whatsapp-glass inline-block px-3 py-1 rounded-full text-xs';
        mergedLink.textContent = 'Merged PDF';
        actWrap.append(mergedLink);
      } else if (isDoneJob && (job.files || []).length > 0) {
        const buildBtn = document.createElement('button');
        buildBtn.type = 'button';
        buildBtn.className = 'mobile-action-pill btn-amber-glass px-3 py-1 rounded-full text-xs cursor-pointer';
        buildBtn.textContent = 'Generate Merged PDF';
        buildBtn.addEventListener('click', () => triggerBuildMergedPdf(job.id, buildBtn));
        actWrap.append(buildBtn);
      }

      if ((job.files || []).length > 0) {
        const zipLink = document.createElement('a');
        zipLink.href = zipUrl(job.id);
        zipLink.download = `${job.sanitizedAddress}.zip`;
        zipLink.className = 'mobile-action-pill btn-mauve-tint inline-block px-3 py-1 rounded-full text-xs';
        zipLink.textContent = 'ZIP';
        actWrap.append(zipLink);
      }

      tdActions.append(actWrap);

      tr.append(tdAddr, tdFolio, tdOwner, tdStatus, tdDocs, tdUpdated, tdActions);
      historyTbody.append(tr);
    }

    refreshIcons();
  }

  // --- Detail Drawer / Panel ---
  function selectJob(id) {
    selectedJobId = id;
    renderHistoryTable();
    renderDetailPanel();
    if (!detailPanel.hidden) {
      detailPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function renderDetailPanel() {
    const job = allJobs.find((j) => j.id === selectedJobId);
    if (!job || activeView === 'vault') {
      detailPanel.hidden = true;
      return;
    }

    detailPanel.hidden = false;
    detailAddressHeading.textContent = job.address;
    detailFolderPath.textContent = job.folderPath || '—';

    detailStatusBadge.className =
      job.status === 'COMPLETED'
        ? 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-green'
        : job.status === 'COMPLETED_WITH_WARNINGS'
          ? 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-amber'
          : job.status === 'FAILED'
            ? 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-red'
            : 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-indigo';
    fillPillContent(
      detailStatusBadge,
      job.status === 'COMPLETED_WITH_WARNINGS' ? 'COMPLETED WITH WARNINGS' : job.status
    );

    if (job.crossCheck) {
      detailCrosscheckBadge.hidden = false;
      const isMatch = job.crossCheck.overallStatus === 'ALL_MATCH';
      detailCrosscheckBadge.className = isMatch
        ? 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-green'
        : 'inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full text-xs font-semibold pill-amber';
      fillPillContent(
        detailCrosscheckBadge,
        job.crossCheck.summaryLabel || (isMatch ? 'VERIFIED' : 'MISMATCH DETECTED')
      );
    } else {
      detailCrosscheckBadge.hidden = true;
      detailCrosscheckBadge.textContent = '';
    }

    const hasFiles = (job.files || []).length > 0;
    detailZipBtn.hidden = !hasFiles;
    detailZipBtn.href = hasFiles ? zipUrl(job.id) : '#';
    detailZipBtn.download = `${job.sanitizedAddress}.zip`;
    detailZipBtn.classList.toggle('pointer-events-none', !hasFiles);
    detailZipBtn.classList.toggle('opacity-50', !hasFiles);
    detailOpenFolderBtn.hidden = !isLocalDesktopClient() || (!hasFiles && job.status === 'FAILED');

    detailRerunBtn.disabled = job.status === 'RUNNING' || job.status === 'QUEUED';
    detailDeleteBtn.disabled = job.status === 'RUNNING';

    if (job.status === 'FAILED') {
      detailErrorCard.hidden = false;
      detailErrorText.textContent = job.errorMessage || 'Automation job failed.';
      if (detailCleanupBadge) {
        detailCleanupBadge.hidden = job.cleanedUpOnFailure === false;
      }
      detailWarningCard.hidden = true;
    } else if (job.status === 'COMPLETED_WITH_WARNINGS') {
      detailErrorCard.hidden = true;
      if (detailCleanupBadge) detailCleanupBadge.hidden = true;
      detailWarningCard.hidden = false;
      const warningMsg =
        (Array.isArray(job.warnings) && job.warnings.length > 0
          ? job.warnings.map((w) => w.message).join(' | ')
          : job.errorMessage) || 'Completed with warnings while fetching scanned Official Records.';
      detailWarningText.textContent = warningMsg;
    } else {
      detailErrorCard.hidden = true;
      if (detailCleanupBadge) detailCleanupBadge.hidden = true;
      detailWarningCard.hidden = true;
    }

    const info = job.propertyInfo || {};
    metaFolio.textContent = info.folio || '—';
    metaOwner.textContent = info.ownerName || '—';
    metaSubdivision.textContent = info.subdivision || '—';
    metaLegal.textContent = info.legalDescription || '—';
    metaSale.textContent = info.latestOrBookPage
      ? `OR ${info.latestOrBookPage}${info.latestSaleDate ? ` (${info.latestSaleDate})` : ''}${
          info.latestSalePrice ? ` · ${info.latestSalePrice}` : ''
        }`
      : '—';

    // Cross-Check Table
    const checks = job.crossCheck?.checks || [];
    detailCrosscheckTbody.replaceChildren();
    if (checks.length === 0) {
      detailCrosscheckEmpty.hidden = false;
      detailCrosscheckWrap.hidden = true;
      if (job.status === 'FAILED') {
        detailCrosscheckEmpty.innerHTML =
          'Cross-check verification did not complete because automation stopped early. Click <strong>Re-run Search</strong> to retry.';
      } else if (job.status === 'QUEUED' || job.status === 'RUNNING') {
        detailCrosscheckEmpty.textContent =
          'Cross-check verification will populate once automation completes Step 4.';
      } else {
        detailCrosscheckEmpty.innerHTML =
          'This folder was synced from Downloads/Title Precision Vault. Click <strong>Re-run Search</strong> to run a live field-by-field Property Appraiser vs. Clerk cross-check.';
      }
    } else {
      detailCrosscheckEmpty.hidden = true;
      detailCrosscheckWrap.hidden = false;

      for (const c of checks) {
        const isMonoField = /folio|or book/i.test(c.field || '');
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.scope = 'row';
        th.className = 'px-3.5 py-3 font-semibold theme-text-primary whitespace-nowrap';
        th.textContent = c.field;

        const tdPa = document.createElement('td');
        tdPa.className = isMonoField
          ? 'px-3.5 py-3 theme-text-primary font-mono-code'
          : 'px-3.5 py-3 theme-text-primary';
        tdPa.textContent = c.paValue;

        const tdClerk = document.createElement('td');
        tdClerk.className = isMonoField
          ? 'px-3.5 py-3 theme-text-primary font-mono-code'
          : 'px-3.5 py-3 theme-text-primary';
        tdClerk.textContent = c.clerkValue;
        if (c.matchNote) {
          const noteEl = document.createElement('div');
          noteEl.className = 'text-[11px] font-sans theme-text-amber mt-1';
          noteEl.textContent = c.matchNote;
          tdClerk.append(noteEl);
        }

        const tdStatus = document.createElement('td');
        tdStatus.className = 'px-3.5 py-3 whitespace-nowrap';
        const pill = document.createElement('span');
        const isNotListed = c.status === 'NOT_LISTED';
        const matched = c.status === 'MATCH';
        const isFallback = matched && c.confidence === 'ADDRESS_FALLBACK';
        pill.className = isNotListed
          ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-muted'
          : isFallback
            ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-amber'
            : matched
              ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green'
              : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-red';
        fillPillContent(
          pill,
          isNotListed
            ? 'N/A (Not Listed)'
            : isFallback
              ? '✓ MATCH (NORMALIZED)'
              : matched
                ? '✓ Verified'
                : '✕ Mismatch'
        );
        tdStatus.append(pill);

        tr.append(th, tdPa, tdClerk, tdStatus);
        detailCrosscheckTbody.append(tr);
      }
    }

    // Documents Grid
    detailDocsGrid.replaceChildren();
    const files = job.files || [];

    if (files.length === 0) {
      const emptyNote = document.createElement('p');
      emptyNote.className = 'text-xs theme-text-secondary col-span-full';
      emptyNote.textContent =
        job.status === 'FAILED'
          ? 'Partial files from this failed run were automatically deleted. No PDFs or temporary folders remain in Downloads/Title Precision Vault.'
          : 'No documents generated yet for this search.';
      detailDocsGrid.append(emptyNote);
    } else {
      const masterFile = files.find((f) => f.type === 'master_merged') || null;
      const otherFiles = files.filter((f) => f.type !== 'master_merged' && f.type !== 'zip');
      const isDoneJob = job.status === 'COMPLETED' || job.status === 'COMPLETED_WITH_WARNINGS';

      if (masterFile) {
        detailDocsGrid.append(createFeaturedMergedCard(job, masterFile));
      } else if (isDoneJob) {
        detailDocsGrid.append(createMissingMergedPromptCard(job.id));
      }

      for (const file of otherFiles) {
        detailDocsGrid.append(createDocumentCard(job.id, file));
      }

      // Add Complete Address Folder ZIP card alongside PDFs
      const totalPdfBytes = files.reduce((s, f) => s + (Number(f.sizeBytes) || 0), 0);
      const zipCard = document.createElement('div');
      zipCard.className = 'bento-subcard p-4 flex flex-col justify-between gap-3';
      zipCard.innerHTML = `
        <div>
          <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-indigo">ZIP Bundle</span>
          <p class="mt-2 text-xs font-semibold theme-text-primary break-all">${escapeText(`${job.sanitizedAddress}.zip`)}</p>
          <p class="text-[11px] theme-text-secondary mt-1 tabular-nums">${files.length} PDF(s) · ~${formatBytes(totalPdfBytes)}</p>
        </div>
      `;
      const zipActionRow = document.createElement('div');
      zipActionRow.className = 'flex items-center gap-2';
      const zipDl = document.createElement('a');
      zipDl.href = zipUrl(job.id);
      zipDl.download = `${job.sanitizedAddress}.zip`;
      zipDl.className = 'btn-mauve-tint w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full text-xs';
      zipDl.textContent = 'Download Complete ZIP';
      zipActionRow.append(zipDl);
      zipCard.append(zipActionRow);
      detailDocsGrid.append(zipCard);
    }

    refreshIcons();
  }

  function escapeText(str) {
    const div = document.createElement('div');
    div.textContent = String(str || '');
    return div.innerHTML;
  }

  function createFeaturedMergedCard(job, file) {
    const jobId = job.id;
    const card = document.createElement('div');
    card.className =
      'col-span-full featured-merged-card p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4';

    const left = document.createElement('div');
    left.className = 'min-w-0 space-y-1.5';

    const badgeRow = document.createElement('div');
    badgeRow.className = 'flex flex-wrap items-center gap-2';

    const badge = document.createElement('span');
    badge.className =
      'inline-flex items-center gap-1 px-3 py-0.5 rounded-full text-[11px] font-bold pill-green';
    badge.textContent = 'All-in-One Merged PDF';

    badgeRow.append(badge);

    if (Number(file.pageCount) > 0) {
      const pagePill = document.createElement('span');
      pagePill.className =
        'inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-indigo tabular-nums';
      pagePill.textContent = `${file.pageCount} page${file.pageCount === 1 ? '' : 's'}`;
      badgeRow.append(pagePill);
    }

    const nameEl = document.createElement('p');
    nameEl.className = 'text-sm font-bold theme-text-primary break-all';
    nameEl.textContent = file.name;

    const metaEl = document.createElement('p');
    metaEl.className = 'text-xs theme-text-secondary tabular-nums';
    metaEl.textContent = `Detailed Report + Official Records (non-duplicated) · ${formatBytes(file.sizeBytes)}`;

    left.append(badgeRow, nameEl, metaEl);

    if (job.whatsapp?.sentAt) {
      const waSentEl = document.createElement('p');
      waSentEl.className = 'inline-flex items-center gap-1.5 text-xs font-semibold theme-text-green pt-0.5';
      const checkIcon = document.createElement('i');
      checkIcon.setAttribute('data-lucide', 'check-check');
      checkIcon.className = 'h-3.5 w-3.5 shrink-0';
      checkIcon.setAttribute('aria-hidden', 'true');
      waSentEl.append(
        checkIcon,
        document.createTextNode(`Sent on WhatsApp • ${formatTimeShort(job.whatsapp.sentAt)}`)
      );
      left.append(waSentEl);
    }

    if (job.whatsapp?.status === 'FAILED' && job.whatsapp?.lastError) {
      const waErrEl = document.createElement('p');
      waErrEl.className = 'text-xs font-medium theme-text-red pt-0.5';
      waErrEl.textContent = `WhatsApp delivery failed: ${job.whatsapp.lastError}`;
      left.append(waErrEl);
    }

    const actions = document.createElement('div');
    actions.className = 'w-full sm:w-auto flex flex-wrap items-center gap-2 shrink-0';

    const whatsappBtn = createWhatsappButton({ job, fileName: file.name, compact: false });
    whatsappBtn.classList.add('w-full', 'sm:w-auto', 'min-h-[42px]', 'sm:min-h-0');

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className =
      'btn-glass-outline flex-1 sm:flex-none min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs cursor-pointer';
    previewBtn.textContent = 'Preview PDF';
    previewBtn.addEventListener('click', () => openPdfPreviewModal(jobId, file.name));

    const dlLink = document.createElement('a');
    dlLink.href = fileUrl(jobId, file.name, true);
    dlLink.download = file.name;
    dlLink.className =
      'btn-mauve-tint flex-1 sm:flex-none min-h-[42px] sm:min-h-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-full text-xs';
    dlLink.textContent = 'Download PDF';

    actions.append(whatsappBtn, previewBtn, dlLink);
    card.append(left, actions);
    return card;
  }

  function createMissingMergedPromptCard(jobId) {
    const card = document.createElement('div');
    card.className =
      'col-span-full theme-alert-warning rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3';

    const info = document.createElement('div');
    info.innerHTML =
      '<p class="text-xs font-bold theme-text-amber">All-in-One Merged PDF not built yet</p>' +
      '<p class="text-xs theme-alert-warning-text mt-0.5">Combine this property package into one Master Merged PDF without re-scraping.</p>';

    const buildBtn = document.createElement('button');
    buildBtn.type = 'button';
    buildBtn.className = 'btn-amber-glass px-4 py-2 rounded-full text-xs shrink-0 cursor-pointer';
    buildBtn.textContent = 'Generate Merged PDF';
    buildBtn.addEventListener('click', () => triggerBuildMergedPdf(jobId, buildBtn));

    card.append(info, buildBtn);
    return card;
  }

  function createDocumentCard(jobId, file) {
    const card = document.createElement('div');
    card.className = 'bento-subcard p-4 flex flex-col justify-between gap-3.5';

    const top = document.createElement('div');
    const badge = document.createElement('span');
    badge.className =
      file.type === 'official_record'
        ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green'
        : file.type === 'detailed_report'
          ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-indigo'
          : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-muted';
    fillPillContent(badge, fileTypeLabel(file.type));

    const nameEl = document.createElement('p');
    nameEl.className = 'mt-2 text-xs font-semibold theme-text-primary break-all';
    nameEl.textContent = file.name;

    const sizeEl = document.createElement('p');
    sizeEl.className = 'text-[11px] theme-text-secondary mt-1 tabular-nums';
    sizeEl.textContent = formatBytes(file.sizeBytes);

    top.append(badge, nameEl, sizeEl);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-2';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className =
      'btn-glass-outline flex-1 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-full text-xs cursor-pointer';
    previewBtn.textContent = 'Preview';
    previewBtn.addEventListener('click', () => openPdfPreviewModal(jobId, file.name));

    const dlLink = document.createElement('a');
    dlLink.href = fileUrl(jobId, file.name, true);
    dlLink.download = file.name;
    dlLink.className =
      'btn-mauve-tint inline-flex items-center justify-center px-3 py-1.5 rounded-full text-xs';
    dlLink.textContent = 'Download';

    actions.append(previewBtn, dlLink);
    card.append(top, actions);
    return card;
  }

  // --- Document Vault ---
  function matchesVaultType(fileType) {
    if (vaultTypeFilter === 'ALL') return true;
    if (vaultTypeFilter === 'reports') {
      return fileType === 'detailed_report' || fileType === 'official_record';
    }
    return fileType === vaultTypeFilter;
  }

  function renderVault() {
    const q = vaultQuery.trim().toLowerCase();
    const docs = [];

    for (const job of allJobs) {
      for (const file of job.files || []) {
        if (file.type === 'zip') continue;
        if (!matchesVaultType(file.type)) continue;
        if (q) {
          const hay = `${job.address} ${job.propertyInfo?.folio || ''} ${job.propertyInfo?.ownerName || ''} ${file.name} ${file.type}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        docs.push({ job, file });
      }
    }

    vaultTbody.replaceChildren();
    if (docs.length === 0) {
      vaultEmpty.hidden = false;
      vaultTableWrap.hidden = true;
      return;
    }

    vaultEmpty.hidden = true;
    vaultTableWrap.hidden = false;

    for (const { job, file } of docs) {
      const tr = document.createElement('tr');

      const tdDoc = document.createElement('td');
      tdDoc.className = 'mobile-card-title px-5 py-3.5 font-medium theme-text-primary';
      const docTitle = document.createElement('div');
      docTitle.textContent = file.name;
      tdDoc.append(docTitle);
      if (file.type === 'master_merged' && job.whatsapp?.sentAt) {
        const waBadge = document.createElement('div');
        waBadge.className = 'text-[11px] font-medium theme-text-green mt-0.5';
        waBadge.textContent = `Sent on WhatsApp • ${formatTimeShort(job.whatsapp.sentAt)}`;
        tdDoc.append(waBadge);
      }

      const tdAddr = document.createElement('td');
      tdAddr.className = 'mobile-card-meta px-4 py-3.5 theme-text-primary';
      tdAddr.setAttribute('data-label', 'Address');
      tdAddr.textContent = job.address;

      const tdType = document.createElement('td');
      tdType.className = 'mobile-card-meta px-4 py-3.5 text-xs whitespace-nowrap';
      tdType.setAttribute('data-label', 'Type');
      const typePill = document.createElement('span');
      typePill.className =
        file.type === 'master_merged'
          ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-green'
          : file.type === 'detailed_report' || file.type === 'official_record'
            ? 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-indigo'
            : 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold pill-muted';
      fillPillContent(
        typePill,
        file.type === 'master_merged' && Number(file.pageCount) > 0
          ? `${fileTypeLabel(file.type)} (${file.pageCount}p)`
          : fileTypeLabel(file.type)
      );
      tdType.append(typePill);

      const tdSize = document.createElement('td');
      tdSize.className =
        'mobile-card-meta px-4 py-3.5 text-xs theme-text-secondary font-mono-code tabular-nums whitespace-nowrap';
      tdSize.setAttribute('data-label', 'Size');
      tdSize.textContent = formatBytes(file.sizeBytes);

      const tdAct = document.createElement('td');
      tdAct.className = 'mobile-card-actions px-5 py-3.5 text-right whitespace-nowrap';

      const actWrap = document.createElement('div');
      actWrap.className = 'mobile-actions-wrap inline-flex items-center justify-end gap-1.5';

      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'mobile-action-pill btn-glass-outline px-3 py-1 rounded-full text-xs cursor-pointer';
      pBtn.textContent = 'Preview';
      pBtn.addEventListener('click', () => openPdfPreviewModal(job.id, file.name));

      const dLink = document.createElement('a');
      dLink.href = fileUrl(job.id, file.name, true);
      dLink.download = file.name;
      dLink.className = 'mobile-action-pill btn-mauve-tint inline-block px-3 py-1 rounded-full text-xs';
      dLink.textContent = 'Download';

      const mergedFile = getMergedFile(job);
      if (file.type === 'master_merged') {
        const waBtn = createWhatsappButton({ job, fileName: file.name, compact: true });
        waBtn.classList.add('mobile-action-pill', 'mobile-full-cta');
        actWrap.append(waBtn, pBtn, dLink);
      } else if (mergedFile) {
        const mLink = document.createElement('a');
        mLink.href = fileUrl(job.id, mergedFile.name, true);
        mLink.download = mergedFile.name;
        mLink.title = `Download ${mergedFile.name}`;
        mLink.className = 'mobile-action-pill btn-whatsapp-glass inline-block px-3 py-1 rounded-full text-xs';
        mLink.textContent = 'Merged PDF';
        actWrap.append(pBtn, dLink, mLink);
      } else {
        actWrap.append(pBtn, dLink);
      }

      const zLink = document.createElement('a');
      zLink.href = zipUrl(job.id);
      zLink.download = `${job.sanitizedAddress}.zip`;
      zLink.className = 'mobile-action-pill btn-glass-outline inline-block px-3 py-1 rounded-full text-xs';
      zLink.textContent = 'ZIP';

      actWrap.append(zLink);
      tdAct.append(actWrap);
      tr.append(tdDoc, tdAddr, tdType, tdSize, tdAct);
      vaultTbody.append(tr);
    }

    refreshIcons();
  }

  // --- PDF Preview Modal ---
  function openPdfPreviewModal(jobId, filename) {
    const inlineSrc = fileUrl(jobId, filename, false);
    const dlSrc = fileUrl(jobId, filename, true);

    pdfModalTitle.textContent = filename;
    pdfModalNewTab.href = inlineSrc;
    pdfModalDownload.href = dlSrc;
    pdfModalDownload.download = filename;
    pdfModalFrame.src = inlineSrc;

    pdfModal.showModal();
    refreshIcons();
  }

  // --- Form & Action Handlers ---
  async function enqueueAddresses(addresses) {
    const { res, data } = await apiFetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ addresses })
    });
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Unable to enqueue search.');
    }
    return data;
  }

  singleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const trimmed = addressInput.value.trim();
    if (trimmed.length < 4) {
      addressInput.setCustomValidity('Enter a valid Miami-Dade property address (at least 4 characters).');
    } else {
      addressInput.setCustomValidity('');
    }

    if (!singleForm.checkValidity()) {
      addressInput.classList.add('user-invalid-fallback');
      syncAria(addressInput);
      addressInput.focus();
      return;
    }

    singleSubmitBtn.disabled = true;
    try {
      const data = await enqueueAddresses([trimmed]);
      singleForm.reset();
      addressInput.classList.remove('user-invalid-fallback');
      setTimeout(() => syncAria(addressInput), 0);
      selectedJobId = data.job.id;
      await refreshJobsList();
      showToast(`Queued "${trimmed}" for processing.`, 'info');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      singleSubmitBtn.disabled = false;
    }
  });

  batchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const lines = batchInput.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0 || lines.some((l) => l.length < 4)) {
      batchInput.setCustomValidity('Enter at least one address (4+ characters per line).');
    } else {
      batchInput.setCustomValidity('');
    }

    if (!batchForm.checkValidity()) {
      batchInput.classList.add('user-invalid-fallback');
      syncAria(batchInput);
      batchInput.focus();
      return;
    }

    batchSubmitBtn.disabled = true;
    try {
      const data = await enqueueAddresses(lines);
      batchForm.reset();
      batchInput.classList.remove('user-invalid-fallback');
      setTimeout(() => syncAria(batchInput), 0);
      selectedJobId = data.jobs[0]?.id || selectedJobId;
      await refreshJobsList();
      showToast(`Queued ${data.jobs.length} address(es) sequentially.`, 'info');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      batchSubmitBtn.disabled = false;
    }
  });

  // Filters
  historyFilterInput.addEventListener('input', () => {
    searchQuery = historyFilterInput.value;
    renderHistoryTable();
  });

  vaultFilterInput.addEventListener('input', () => {
    vaultQuery = vaultFilterInput.value;
    renderVault();
  });

  for (const pill of statusFilterButtons) {
    pill.addEventListener('click', () => {
      statusFilter = pill.dataset.statusFilter;
      for (const b of statusFilterButtons) {
        const active = b === pill;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'filter-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-accent-tint cursor-pointer'
          : 'filter-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-glass-outline cursor-pointer';
      }
      renderHistoryTable();
    });
  }

  for (const pill of vaultTypeButtons) {
    pill.addEventListener('click', () => {
      vaultTypeFilter = pill.dataset.vaultFilter || 'ALL';
      for (const b of vaultTypeButtons) {
        const active = b === pill;
        b.setAttribute('aria-pressed', String(active));
        b.className = active
          ? 'vault-type-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-accent-tint cursor-pointer'
          : 'vault-type-pill px-3 py-1.5 rounded-full text-xs font-semibold btn-glass-outline cursor-pointer';
      }
      renderVault();
    });
  }

  // Detail Actions
  detailCloseBtn.addEventListener('click', () => {
    selectedJobId = null;
    detailPanel.hidden = true;
    renderHistoryTable();
  });

  detailOpenFolderBtn.addEventListener('click', async () => {
    if (!selectedJobId) return;
    try {
      const { res, data } = await apiFetch(`/api/jobs/${encodeURIComponent(selectedJobId)}/open-folder`, { method: 'POST' });
      if (!res.ok) throw new Error(data.error || 'Could not open folder.');
      showToast(`Opened folder: ${data.folderPath}`, 'success');
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error');
    }
  });

  detailRerunBtn.addEventListener('click', async () => {
    if (!selectedJobId) return;
    try {
      const { res, data } = await apiFetch(`/api/jobs/${encodeURIComponent(selectedJobId)}/rerun`, { method: 'POST' });
      if (!res.ok) throw new Error(data.error || 'Unable to re-run job.');
      await refreshJobsList();
      showToast(`Re-queued "${data.job.address}" to refresh documents.`, 'info');
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error');
    }
  });

  detailDeleteBtn.addEventListener('click', () => {
    if (!selectedJobId) return;
    const job = allJobs.find((j) => j.id === selectedJobId);
    if (!job) return;
    pendingDeleteJobId = job.id;
    deleteLocalFilesChk.checked = false;
    deleteModalDesc.textContent = `Remove "${job.address}" from search history?`;
    deleteModal.showModal();
  });

  deleteModal.addEventListener('close', async () => {
    const choice = deleteModal.returnValue;
    deleteModal.returnValue = '';
    const targetId = pendingDeleteJobId;
    pendingDeleteJobId = null;

    if (choice !== 'delete' || !targetId) return;

    const deleteFiles = deleteLocalFilesChk.checked;
    try {
      const { res, data } = await apiFetch(
        `/api/jobs/${encodeURIComponent(targetId)}?deleteFiles=${deleteFiles ? '1' : '0'}`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error(data.error || 'Delete failed.');
      if (selectedJobId === targetId) selectedJobId = null;
      await refreshJobsList();
      showToast(`Deleted "${data.deleted?.address || 'record'}".`, 'info');
    } catch (err) {
      if (!err.handledAuthRedirect) showToast(err.message, 'error');
    }
  });

  // Sync Downloads Buttons
  for (const btn of syncButtons) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const { res, data } = await apiFetch('/api/sync-downloads', { method: 'POST' });
        if (!res.ok) throw new Error(data.message || data.error || 'Sync failed.');
        applyServerSnapshot(data);
        showToast(
          data.syncedCount > 0
            ? `Synced ${data.syncedCount} existing property folder(s) from Downloads/Title Precision Vault.`
            : 'Downloads/Title Precision Vault checked — all property folders are already synced.',
          'success'
        );
      } catch (err) {
        if (!err.handledAuthRedirect) showToast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  // --- Data Sync & Live SSE ---
  function updateErrorBadge(summary) {
    if (!navErrorCount || !summary) return;
    const count = Number(summary.totalUnresolved) || 0;
    navErrorCount.textContent = String(count);
    navErrorCount.className =
      count > 0
        ? 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold pill-red tabular-nums'
        : 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold pill-muted tabular-nums';
    if (mobileDockErrorCount) {
      mobileDockErrorCount.textContent = count > 99 ? '99+' : String(count);
      mobileDockErrorCount.hidden = count === 0;
    }
  }

  async function refreshErrorCount() {
    try {
      const { res, data } = await apiFetch('/api/errors?resolved=false');
      if (res.ok) {
        updateErrorBadge(data.summary);
      }
    } catch {
      // Ignore background count refresh errors.
    }
  }

  function openErrorMonitorWindow() {
    if (isMobileViewport()) {
      window.location.href = '/errors.html';
      return;
    }
    window.open('/errors.html', 'ErrorMonitorWindow', 'width=1100,height=750,resizable=yes,scrollbars=yes');
  }

  if (detailOpenFolderBtn && !isLocalDesktopClient()) {
    detailOpenFolderBtn.hidden = true;
  }

  window.matchMedia('(max-width: 768px)').addEventListener('change', () => {
    if (detailPanel && !detailPanel.hidden) {
      renderDetailPanel();
    }
  });

  if (popoutErrorsBtn) {
    popoutErrorsBtn.addEventListener('click', openErrorMonitorWindow);
  }
  if (headerWhatsappToggleBtn) {
    headerWhatsappToggleBtn.addEventListener('click', toggleAutoWhatsapp);
  }
  if (sidebarWhatsappBtn) {
    sidebarWhatsappBtn.addEventListener('click', toggleAutoWhatsapp);
  }

  function markRecentCompleted(jobId) {
    if (!jobId) return;
    recentCompletedJobId = jobId;
    clearTimeout(recentCompletedFeedTimer);
    recentCompletedFeedTimer = setTimeout(() => {
      if (recentCompletedJobId === jobId) {
        recentCompletedJobId = null;
        renderLiveTracker();
      }
    }, 9000);
  }

  function syncActiveJobPolling() {
    const hasActive = Boolean(
      activeWhatsappSendJobId ||
        allJobs.some((j) => j.status === 'RUNNING' || j.status === 'QUEUED')
    );

    if (hasActive && !activeJobPollTimer) {
      activeJobPollTimer = setInterval(() => {
        refreshJobsList();
      }, 2500);
    } else if (!hasActive && activeJobPollTimer) {
      clearInterval(activeJobPollTimer);
      activeJobPollTimer = null;
    }
  }

  function applyServerSnapshot(payload, { viaPoll = false } = {}) {
    if (!payload) return;
    if (Array.isArray(payload.jobs)) {
      allJobs = payload.jobs;

      if (viaPoll) {
        for (const trackedId of Array.from(activePollTrackIds)) {
          const match = allJobs.find((j) => j.id === trackedId);
          if (match && match.status !== 'RUNNING' && match.status !== 'QUEUED') {
            activePollTrackIds.delete(trackedId);
            selectedJobId = match.id;
            if (match.status === 'COMPLETED' || match.status === 'COMPLETED_WITH_WARNINGS') {
              markRecentCompleted(match.id);
            }
          }
        }
      }

      for (const j of allJobs) {
        if (j.status === 'RUNNING' || j.status === 'QUEUED') {
          activePollTrackIds.add(j.id);
        }
      }
    }
    if (payload.kpis) currentKpis = payload.kpis;
    if (payload.errorSummary) updateErrorBadge(payload.errorSummary);
    if (payload.summary && typeof payload.summary.totalUnresolved === 'number') {
      updateErrorBadge(payload.summary);
    }
    if (payload.whatsappConfig) {
      whatsappConfig = payload.whatsappConfig;
      renderWhatsAppToggle();
    }

    if (!selectedJobId && allJobs.length > 0 && activeView === 'dashboard') {
      const completed =
        allJobs.find((j) => j.status === 'COMPLETED' || j.status === 'COMPLETED_WITH_WARNINGS') || allJobs[0];
      if (completed && completed.status !== 'QUEUED') {
        selectedJobId = completed.id;
      }
    }

    renderKpis();
    renderLiveTracker();
    renderHistoryTable();
    renderDetailPanel();
    if (activeView === 'vault') renderVault();
    syncActiveJobPolling();
  }

  async function refreshJobsList() {
    try {
      const { res, data } = await apiFetch('/api/jobs');
      if (res.ok) {
        applyServerSnapshot(data, { viaPoll: true });
      }
    } catch {
      // Redirected cleanly if session or access expired.
    }
  }

  function connectEvents() {
    if (typeof EventSource === 'undefined') {
      refreshJobsList();
      return;
    }

    const es = new EventSource('/api/events');
    let lastAuthCheckMs = 0;

    es.onerror = () => {
      const now = Date.now();
      if (now - lastAuthCheckMs < 3000) return;
      lastAuthCheckMs = now;
      window.VaultSession?.requireSession();
      refreshJobsList();
    };

    es.addEventListener('snapshot', (evt) => {
      applyServerSnapshot(JSON.parse(evt.data));
    });

    for (const evtName of ['job:queued', 'job:started', 'job:progress', 'job:updated', 'job:deleted', 'history:synced', 'error:created', 'error:updated', 'error:deleted']) {
      es.addEventListener(evtName, (evt) => {
        applyServerSnapshot(JSON.parse(evt.data));
      });
    }

    es.addEventListener('job:completed', (evt) => {
      const payload = JSON.parse(evt.data);
      if (payload.job?.id) {
        selectedJobId = payload.job.id;
        activePollTrackIds.delete(payload.job.id);
        markRecentCompleted(payload.job.id);
      }
      if (payload.whatsappSendingJobId) {
        activeWhatsappSendJobId = payload.whatsappSendingJobId;
        clearTimeout(recentWhatsappFeedTimer);
        recentWhatsappFeedJobId = null;
      }
      applyServerSnapshot(payload);
      if (payload.job?.status === 'COMPLETED_WITH_WARNINGS') {
        showToast(`Completed "${payload.job?.address}" with warnings (see details & Error Monitor).`, 'warning');
      } else {
        showToast(`Completed "${payload.job?.address}" (${payload.job?.crossCheck?.summaryLabel || 'Ready'}).`, 'success');
      }
    });

    es.addEventListener('whatsapp:config', (evt) => {
      applyServerSnapshot(JSON.parse(evt.data));
    });

    es.addEventListener('whatsapp:sending', (evt) => {
      const payload = JSON.parse(evt.data);
      if (payload.jobId) {
        activeWhatsappSendJobId = payload.jobId;
        clearTimeout(recentWhatsappFeedTimer);
        recentWhatsappFeedJobId = null;
      }
      applyServerSnapshot(payload);
    });

    es.addEventListener('whatsapp:sent', (evt) => {
      const payload = JSON.parse(evt.data);
      if (payload.jobId && activeWhatsappSendJobId === payload.jobId) {
        activeWhatsappSendJobId = null;
        recentWhatsappFeedJobId = payload.jobId;
        clearTimeout(recentWhatsappFeedTimer);
        recentWhatsappFeedTimer = setTimeout(() => {
          recentWhatsappFeedJobId = null;
          renderLiveTracker();
        }, 5000);
      }
      applyServerSnapshot(payload);
      if (payload.jobId && !sendingWhatsAppJobIds.has(payload.jobId)) {
        showToast(
          `Merged PDF delivered on WhatsApp (${payload.delivery?.recipient || whatsappConfig.recipient || '+917451812065'}).`,
          'success'
        );
      }
    });

    es.addEventListener('whatsapp:failed', (evt) => {
      const payload = JSON.parse(evt.data);
      if (payload.jobId && activeWhatsappSendJobId === payload.jobId) {
        activeWhatsappSendJobId = null;
        recentWhatsappFeedJobId = payload.jobId;
        clearTimeout(recentWhatsappFeedTimer);
        recentWhatsappFeedTimer = setTimeout(() => {
          recentWhatsappFeedJobId = null;
          renderLiveTracker();
        }, 6000);
      }
      applyServerSnapshot(payload);
      if (payload.jobId && !sendingWhatsAppJobIds.has(payload.jobId)) {
        showToast(
          `WhatsApp auto-send failed: ${payload.error || 'Click "WhatsApp this" to retry.'}`,
          'warning',
          7000
        );
      }
    });

    es.addEventListener('job:failed', (evt) => {
      const payload = JSON.parse(evt.data);
      if (payload.job?.id) selectedJobId = payload.job.id;
      applyServerSnapshot(payload);
      showToast(`Failed "${payload.job?.address}": ${payload.job?.errorMessage || 'Error'}`, 'error');
    });
  }

  async function initDashboard() {
    refreshIcons();
    const session = await window.VaultSession?.requireSession();
    if (!session) return;

    applySessionRoleAndLicense(session);
    refreshErrorCount();
    loadWhatsAppConfig();
    connectEvents();
    await refreshJobsList();
    refreshIcons();
  }

  initDashboard();
})();
