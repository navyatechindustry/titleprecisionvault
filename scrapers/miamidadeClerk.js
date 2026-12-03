const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');
const {
  normalizeLegalText,
  extractLegalEntities,
  extractLegalTokens,
  matchClerkCard,
  matchClerkCards
} = require('../services/legalMatcher');

/**
 * Normalize whitespace and uppercase text for consistent comparisons.
 */
function normalizeText(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Match a Clerk card's concise Legal Description against the PA Full Legal Description
 * using the canonical 3-tier matcher cleanly.
 */
function doesLegalMatch(paFullLegal, clerkLegal, options = {}) {
  return matchClerkCard({
    paData: paFullLegal,
    card: {
      legalDescription: clerkLegal,
      address: options.clerkAddress || '',
      partyName: options.clerkPartyName || '',
      recBookPage: options.clerkRecBookPage || '',
      platBookPage: options.clerkPlatBookPage || ''
    },
    selectedSale: options.selectedSale || null,
    allowFallback: Boolean(options.allowFallback)
  }).matched;
}

/**
 * Sanitize a Clerk's File Number into a clean filename component.
 */
function sanitizeCfnFilename(cfn) {
  const raw = String(cfn || '')
    .replace(/^Clerk's File(?:\s*Number)?\s*:\s*/i, '')
    .trim();

  // Omit redundant "Group: 1" suffix while keeping higher group numbers to avoid collisions.
  const groupNormalized = raw.replace(/,?\s*Group\s*:\s*1\b/i, '').replace(/,?\s*Group\s*:\s*(\d+)/i, '_Group_$1');

  const cleaned = groupNormalized
    .replace(/[<>:"/\\|?*,;\x00-\x1f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  return cleaned || 'CFN';
}

/**
 * Detect CAPTCHA or anti-bot verification gates cleanly and fail without bypassing.
 */
async function assertNoCaptcha(page, locationLabel) {
  const probe = await page.evaluate(() => {
    const hasWidget = Boolean(
      document.querySelector(
        'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile'
      )
    );
    const bodyText = document.body ? document.body.innerText : '';
    const hasChallengeText =
      /verify you are human|complete the captcha|please solve the captcha|security challenge|unusual traffic|bot detection/i.test(
        bodyText
      );
    return { hasWidget, hasChallengeText };
  });

  if (probe.hasWidget || probe.hasChallengeText) {
    throw new Error(
      `${locationLabel} presented a CAPTCHA or verification challenge. Automation stopped without bypassing the gate.`
    );
  }
}

/**
 * Normalize an address for cross-check comparison.
 */
function normalizeAddressForCompare(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalize a Folio number by removing dashes/spaces and leading zeros.
 */
function normalizeFolio(value) {
  const digits = String(value || '').replace(/[^0-9]/g, '');
  return digits.replace(/^0+/, '') || digits;
}

/**
 * Normalize OR Book/Page values (e.g., "19056-0173" and "19056/173" -> "19056/173").
 */
function normalizeBookPage(value) {
  const match = String(value || '').match(/(\d+)\s*[\/-]\s*(\d+)/);
  if (!match) return normalizeText(value);
  return `${Number(match[1])}/${Number(match[2])}`;
}

/**
 * Tokenize owner or party names for order-insensitive comparison.
 */
function tokenizePersonWords(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['ET', 'AL', 'LE', 'REM', 'TR', 'TRS'].includes(w));
}

/**
 * Compare PA owner name against Clerk party names order-insensitively.
 */
function matchOwnerWithParties(paOwnerName, parties, fallbackCardPartyName) {
  const ownerLines = String(paOwnerName || '')
    .split(/\r?\n|&|\/|;/)
    .map((s) => s.trim())
    .filter(Boolean);

  const partyCandidates = [];
  for (const p of parties || []) {
    if (p?.partyName) partyCandidates.push(p.partyName);
  }
  if (partyCandidates.length === 0 && fallbackCardPartyName) {
    for (const seg of String(fallbackCardPartyName).split('/')) {
      if (seg.trim()) partyCandidates.push(seg.trim());
    }
  }

  for (const ownerLine of ownerLines) {
    const ownerTokens = tokenizePersonWords(ownerLine);
    if (ownerTokens.length === 0) continue;

    for (const party of partyCandidates) {
      const partyTokens = new Set(tokenizePersonWords(party));
      if (ownerTokens.every((t) => partyTokens.has(t))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Check whether a Clerk field value is absent or listed as N/A / blank / dash.
 */
function isClerkValueMissing(value) {
  const trimmed = String(value ?? '').trim();
  return !trimmed || /^(?:N\/?A|NONE|NULL|UNDEFINED|-+|—)$/i.test(trimmed);
}

/**
 * Build structured Cross-Check verification results comparing PA baseline vs. Clerk records.
 */
function buildCrossCheckVerification(baseline, selectedSale, cfnRecords) {
  const perRecord = cfnRecords.map((rec) => {
    const d = rec.cfnDetails || {};
    const paAddrNorm = normalizeAddressForCompare(baseline.propertyAddress);
    const rawClerkAddress = !isClerkValueMissing(d.address)
      ? d.address
      : !isClerkValueMissing(rec.card?.address)
        ? rec.card.address
        : '';

    let addressStatus = 'NOT_LISTED';
    if (!isClerkValueMissing(rawClerkAddress)) {
      const clerkAddrNorm = normalizeAddressForCompare(rawClerkAddress);
      const addressMatches = Boolean(
        paAddrNorm &&
          clerkAddrNorm &&
          (paAddrNorm === clerkAddrNorm || paAddrNorm.startsWith(clerkAddrNorm) || clerkAddrNorm.startsWith(paAddrNorm))
      );
      addressStatus = addressMatches ? 'MATCH' : 'MISMATCH';
    }

    const ownerMatch = matchOwnerWithParties(baseline.ownerName, rec.parties, rec.card?.partyName);

    const paFolioNorm = normalizeFolio(baseline.folio);
    const rawClerkFolio = !isClerkValueMissing(d.folioNo) ? d.folioNo : '';
    let folioStatus = 'NOT_LISTED';
    if (!isClerkValueMissing(rawClerkFolio)) {
      const clerkFolioNorm = normalizeFolio(rawClerkFolio);
      folioStatus = Boolean(paFolioNorm && clerkFolioNorm && paFolioNorm === clerkFolioNorm) ? 'MATCH' : 'MISMATCH';
    }

    const cardMatchFallback = rec.card?.matchResult?.confidence === 'ADDRESS_FALLBACK';
    const rawClerkLegal = !isClerkValueMissing(d.legalDescription)
      ? d.legalDescription
      : rec.card?.legalDescription || '';

    const detailLegalEval = matchClerkCard({
      paData: baseline,
      card: {
        ...(rec.card || {}),
        address: rawClerkAddress,
        partyName: rec.card?.partyName || '',
        recBookPage: d.recBookPage || rec.card?.recBookPage || '',
        platBookPage: d.platBookPage || rec.card?.platBookPage || '',
        legalDescription: rawClerkLegal
      },
      selectedSale,
      allowFallback: cardMatchFallback
    });

    const legalMatch = Boolean(detailLegalEval.matched);
    const isFallbackLegal = legalMatch && detailLegalEval.confidence === 'ADDRESS_FALLBACK';

    const paBookPageNorm = normalizeBookPage(selectedSale?.orBookPage);
    const clerkBookPageNorm = normalizeBookPage(d.recBookPage || rec.card?.recBookPage);
    const bookPageMatch = Boolean(paBookPageNorm && clerkBookPageNorm && paBookPageNorm === clerkBookPageNorm);

    let legalNote = null;
    if (isFallbackLegal) {
      legalNote = detailLegalEval.reason;
    } else if (!legalMatch && !isClerkValueMissing(rawClerkLegal) && (rec.card?.matchResult?.matched || (ownerMatch && bookPageMatch))) {
      legalNote = 'Multi-parcel or adjacent lot indexed on Clerk';
    }

    const partiesSummary =
      (rec.parties || []).length > 0
        ? rec.parties.map((p) => `${p.partyName} (${p.partyType})`).join('; ')
        : rec.card?.partyName || 'N/A';

    const checks = [
      {
        field: 'Property Address',
        paValue: baseline.propertyAddress || 'N/A',
        clerkValue: isClerkValueMissing(rawClerkAddress) ? 'N/A' : rawClerkAddress,
        status: addressStatus,
        statusLabel:
          addressStatus === 'NOT_LISTED'
            ? '— N/A (Not Listed)'
            : addressStatus === 'MATCH'
              ? 'MATCH'
              : 'MISMATCH'
      },
      {
        field: 'Owner / Party Name',
        paValue: baseline.ownerName || 'N/A',
        clerkValue: partiesSummary,
        status: ownerMatch ? 'MATCH' : 'MISMATCH'
      },
      {
        field: 'Folio Number',
        paValue: baseline.folio || 'N/A',
        clerkValue: isClerkValueMissing(rawClerkFolio) ? 'N/A' : rawClerkFolio,
        status: folioStatus,
        statusLabel:
          folioStatus === 'NOT_LISTED'
            ? '— N/A (Not Listed)'
            : folioStatus === 'MATCH'
              ? 'MATCH'
              : 'MISMATCH'
      },
      {
        field: 'Legal Description',
        paValue: (baseline.fullLegalDescription?.lines || []).join(' | ') || 'N/A',
        clerkValue: isClerkValueMissing(rawClerkLegal) ? 'N/A' : rawClerkLegal,
        status: legalMatch ? 'MATCH' : 'MISMATCH',
        statusLabel: isFallbackLegal ? 'MATCH (NORMALIZED / FALLBACK)' : legalMatch ? 'MATCH' : 'MISMATCH',
        confidence: detailLegalEval.confidence,
        matchTier: detailLegalEval.matchTier,
        matchNote: legalNote
      },
      {
        field: 'Latest OR Book-Page',
        paValue: selectedSale?.orBookPage || 'N/A',
        clerkValue: d.recBookPage || rec.card?.recBookPage || 'N/A',
        status: bookPageMatch ? 'MATCH' : 'MISMATCH'
      }
    ];

    const coreFieldsPass = ownerMatch && legalMatch && bookPageMatch;
    const noExplicitConflicts = checks.every((c) => c.status === 'MATCH' || c.status === 'NOT_LISTED');
    const recordAllMatch = coreFieldsPass && noExplicitConflicts;
    return {
      clerkFileNumber: rec.clerkFileNumber,
      sanitizedCfn: rec.sanitizedCfn,
      overallStatus: recordAllMatch ? 'MATCH' : 'MISMATCH',
      checks
    };
  });

  const primaryChecks = perRecord[0]?.checks || [];
  const allMatch = perRecord.length > 0 && perRecord.every((r) => r.overallStatus === 'MATCH');

  return {
    overallStatus: allMatch ? 'MATCH' : 'MISMATCH',
    summaryLabel: allMatch ? 'VERIFIED' : 'MISMATCH DETECTED',
    checks: primaryChecks,
    perRecord
  };
}

/**
 * Escape HTML entities cleanly for generated summary report markup.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render clean print-ready HTML for the CFN Summary & Cross-Check Verification PDF.
 */
function renderSummaryHtml({ baseline, selectedSale, verification, cfnRecords, generatedAt, warnings = [] }) {
  const isAllMatch = verification.overallStatus === 'MATCH';
  const statusBadgeClass = isAllMatch ? 'badge-match' : 'badge-mismatch';

  const warningList = Array.isArray(warnings) ? warnings : [];
  const hasHttp500 = warningList.some((w) => Number(w.errorStatus) === 500 || /HTTP 500/i.test(w.message || ''));
  const firstHttpMatch = warningList
    .map((w) => String(w.message || '').match(/HTTP\s+(\d{3})/i)?.[1])
    .find(Boolean);
  const warningHeadlineText = hasHttp500
    ? 'Scanned Deed Image could not be downloaded because Miami-Dade Clerk returned HTTP 500 after 3 retries.'
    : firstHttpMatch
      ? `Scanned Deed Image could not be downloaded because Miami-Dade Clerk returned HTTP ${firstHttpMatch} after 3 retries.`
      : 'Scanned Deed Image could not be downloaded after 3 retries.';

  const warningBannerHtml =
    warningList.length > 0
      ? `
  <section class="warning-banner" role="alert">
    <strong>Document Image Warning</strong>
    <p>${escapeHtml(warningHeadlineText)}</p>
    <p class="warning-meta">
      Affected CFN(s): ${escapeHtml(
        warningList.map((w) => w.clerkFileNumber).filter(Boolean).join(', ') || 'Official Record'
      )}.
      CFN metadata, Parties, and Property Appraiser Cross-Check Verification remain intact below.
    </p>
  </section>`
      : '';

  const recordSections = cfnRecords
    .map((rec, idx) => {
      const d = rec.cfnDetails || {};
      const recVerification = verification.perRecord[idx];
      const fieldPairs = [
        ['Rec Book/Page', d.recBookPage],
        ['Rec Date', d.recDate],
        ['Document Type', d.documentType],
        ['Page(s)', d.pages],
        ['Entry Date', d.entryDate],
        ['Orig. CFN No.', d.origCfnNo],
        ['Orig. Book/Page', d.origBookPage],
        ['Misc Reference', d.miscReference],
        ['Legal Description', d.legalDescription],
        ['Subdivision Name', d.subdivisionName],
        ['Folio No.', d.folioNo],
        ['Plat Book/Page', d.platBookPage],
        ['Block No.', d.blockNo],
        ['Township', d.township],
        ['Range', d.range],
        ['Section', d.section],
        ['Address', d.address]
      ];

      const fieldRowsHtml = fieldPairs
        .map(
          ([label, val]) => `
          <div class="kv-item">
            <div class="kv-label">${escapeHtml(label)}</div>
            <div class="kv-val">${escapeHtml(val || 'N/A')}</div>
          </div>`
        )
        .join('');

      const partiesHtml =
        (rec.parties || []).length > 0
          ? rec.parties
              .map(
                (p) => `
              <tr>
                <td>${escapeHtml(p.partyName)}</td>
                <td>${escapeHtml(p.partyType)}</td>
              </tr>`
              )
              .join('')
          : '<tr><td colspan="2">No party rows recorded</td></tr>';

      const recCheckRows = (recVerification?.checks || [])
        .map((c) => {
          const isNotListed = c.status === 'NOT_LISTED';
          const isFallback = c.status === 'MATCH' && c.confidence === 'ADDRESS_FALLBACK';
          const pillClass = isNotListed
            ? 'pill-not-listed'
            : isFallback
              ? 'pill-fallback'
              : c.status === 'MATCH'
                ? 'pill-match'
                : 'pill-mismatch';
          const pillLabel = isNotListed ? '— N/A (Not Listed)' : c.statusLabel || c.status;
          const noteMarkup = c.matchNote ? `<div class="match-note">${escapeHtml(c.matchNote)}</div>` : '';
          return `
          <tr>
            <td class="cell-field">${escapeHtml(c.field)}</td>
            <td>${escapeHtml(c.paValue)}</td>
            <td>${escapeHtml(c.clerkValue)}${noteMarkup}</td>
            <td><span class="pill ${pillClass}">${escapeHtml(pillLabel)}</span></td>
          </tr>`;
        })
        .join('');

      const fileLabel =
        rec.deedDownloaded !== false && rec.deedFilename
          ? `File: ${rec.deedFilename}`
          : `Document Image: Unavailable (${rec.errorStatus ? `HTTP ${rec.errorStatus}` : 'Download failed'})`;

      return `
        <section class="record-block">
          <div class="record-header">
            <div>
              <h2>CFN Details — ${escapeHtml(d.clerkFile || rec.clerkFileNumber)}</h2>
              <p class="sub-line">Matched Card Legal: ${escapeHtml(rec.card?.legalDescription || 'N/A')} &middot; ${escapeHtml(
        fileLabel
      )}</p>
            </div>
            <span class="pill ${recVerification?.overallStatus === 'MATCH' ? 'pill-match' : 'pill-mismatch'}">
              ${escapeHtml(recVerification?.overallStatus || 'MATCH')}
            </span>
          </div>

          <h3>Cross-Check Verification</h3>
          <table>
            <thead>
              <tr>
                <th>Field</th>
                <th>Property Appraiser Baseline</th>
                <th>Clerk Official Records</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${recCheckRows}
            </tbody>
          </table>

          <h3>Official Records Metadata</h3>
          <div class="kv-grid">
            ${fieldRowsHtml}
          </div>

          <h3>Parties</h3>
          <table>
            <thead>
              <tr>
                <th>Party Name</th>
                <th>Party Type</th>
              </tr>
            </thead>
            <tbody>
              ${partiesHtml}
            </tbody>
          </table>
        </section>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Official Record Summary — ${escapeHtml(baseline.propertyAddress)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Segoe UI', Arial, sans-serif;
      color: #16222a;
      font-size: 10.5pt;
      line-height: 1.4;
      background: #ffffff;
    }
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 12px;
      border-bottom: 2px solid #0e5a6a;
      margin-bottom: 14px;
    }
    .eyebrow {
      font-size: 8.5pt;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #0e5a6a;
      margin: 0 0 4px;
    }
    h1 {
      font-size: 16pt;
      margin: 0 0 4px;
      color: #16222a;
    }
    .header-meta {
      font-size: 9pt;
      color: #4a5963;
      margin: 0;
    }
    .badge {
      padding: 6px 12px;
      border-radius: 4px;
      font-weight: 700;
      font-size: 9.5pt;
      white-space: nowrap;
      border: 1px solid transparent;
    }
    .badge-match {
      background: #e6f4ec;
      color: #11623d;
      border-color: #9cd4b5;
    }
    .badge-mismatch {
      background: #fbeae9;
      color: #b3261e;
      border-color: #eab0ac;
    }
    .warning-banner {
      background: #fef3c7;
      border: 1px solid #f59e0b;
      border-left: 4px solid #d97706;
      color: #78350f;
      border-radius: 4px;
      padding: 10px 12px;
      margin-bottom: 14px;
      font-size: 9.5pt;
    }
    .warning-banner strong {
      display: block;
      font-size: 9.5pt;
      color: #92400e;
      margin-bottom: 3px;
    }
    .warning-banner p {
      margin: 2px 0;
    }
    .warning-meta {
      font-size: 8.5pt;
      color: #92400e;
    }
    .baseline-box {
      background: #f6f4ef;
      border: 1px solid #d5cfc2;
      border-radius: 4px;
      padding: 10px 12px;
      margin-bottom: 14px;
    }
    .baseline-box h2 {
      font-size: 11pt;
      margin: 0 0 6px;
      color: #0e5a6a;
    }
    .baseline-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px 14px;
      font-size: 9pt;
    }
    .baseline-grid strong {
      display: block;
      font-size: 8pt;
      color: #4a5963;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .record-block {
      margin-top: 14px;
      page-break-inside: avoid;
    }
    .record-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
      padding-bottom: 6px;
      border-bottom: 1px solid #d5cfc2;
    }
    .record-header h2 {
      font-size: 12pt;
      margin: 0;
      color: #16222a;
    }
    .sub-line {
      font-size: 8.5pt;
      color: #4a5963;
      margin: 2px 0 0;
    }
    h3 {
      font-size: 10pt;
      margin: 12px 0 6px;
      color: #0e5a6a;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9pt;
      margin-bottom: 10px;
    }
    th, td {
      border: 1px solid #d5cfc2;
      padding: 5px 8px;
      text-align: left;
      vertical-align: top;
    }
    th {
      background: #ece7dc;
      font-weight: 700;
      color: #16222a;
    }
    .cell-field {
      font-weight: 600;
      white-space: nowrap;
    }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 3px;
      font-size: 8pt;
      font-weight: 700;
    }
    .pill-match {
      background: #e6f4ec;
      color: #11623d;
    }
    .pill-fallback {
      background: #fef3c7;
      color: #78350f;
      border: 1px solid #86efac;
    }
    .pill-not-listed {
      background: #f1f5f9;
      color: #475569;
      border: 1px solid #cbd5e1;
    }
    .pill-mismatch {
      background: #fbeae9;
      color: #b3261e;
    }
    .match-note {
      font-size: 7.5pt;
      color: #92400e;
      margin-top: 2px;
    }
    .kv-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px 12px;
      padding: 8px 10px;
      border: 1px solid #d5cfc2;
      border-radius: 4px;
      background: #fcfbf7;
    }
    .kv-label {
      font-size: 7.5pt;
      font-weight: 700;
      color: #4a5963;
      text-transform: uppercase;
    }
    .kv-val {
      font-size: 9pt;
      color: #16222a;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <header class="doc-header">
    <div>
      <p class="eyebrow">Miami-Dade Official Records &amp; Cross-Check Report</p>
      <h1>${escapeHtml(baseline.propertyAddress || 'Property Record')}</h1>
      <p class="header-meta">
        Folio: ${escapeHtml(baseline.folio || 'N/A')} &middot;
        Latest OR Book-Page: ${escapeHtml(selectedSale?.orBookPage || 'N/A')} (${escapeHtml(selectedSale?.previousSale || 'N/A')}) &middot;
        Generated: ${escapeHtml(generatedAt)}
      </p>
    </div>
    <div class="badge ${statusBadgeClass}">
      Cross-Check: ${escapeHtml(verification.summaryLabel)}
    </div>
  </header>
  ${warningBannerHtml}

  <section class="baseline-box">
    <h2>Property Appraiser Baseline</h2>
    <div class="baseline-grid">
      <div><strong>Property Address</strong>${escapeHtml(baseline.propertyAddress || 'N/A')}</div>
      <div><strong>Owner</strong>${escapeHtml(baseline.ownerName || 'N/A')}</div>
      <div><strong>Folio</strong>${escapeHtml(baseline.folio || 'N/A')}</div>
      <div><strong>Subdivision</strong>${escapeHtml(baseline.subdivision || 'N/A')}</div>
      <div><strong>Mailing Address</strong>${escapeHtml(baseline.mailingAddress || 'N/A')}</div>
      <div><strong>PA Full Legal Description</strong>${escapeHtml((baseline.fullLegalDescription?.lines || []).join(' | ') || 'N/A')}</div>
    </div>
  </section>

  ${recordSections}
</body>
</html>`;
}

/**
 * Scrape all fields and Parties from an open Clerk recordpage (`CFN Details`).
 */
async function scrapeCfnDetails(recPage) {
  await recPage.waitForLoadState('domcontentloaded', { timeout: 30000 });
  await assertNoCaptcha(recPage, 'Miami-Dade Clerk CFN Details');

  await recPage.waitForFunction(() => /CFN DETAILS/i.test(document.body?.innerText || ''), null, {
    timeout: 30000
  });

  // Wait for async getparties and financial-details requests so cfnMasterId and session state hydrate completely.
  await recPage
    .waitForFunction(
      () => /Parties:/i.test(document.body?.innerText || '') && /(Direct|Reverse)/i.test(document.body?.innerText || ''),
      null,
      { timeout: 10000 }
    )
    .catch(() => {});
  await recPage.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  await recPage.waitForTimeout(1800);

  return recPage.evaluate(() => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

    const headerNode = document.querySelector('.col-md-9 h5, h5');
    const headerText = clean(headerNode?.innerText || '');
    const clerkFile = headerText.replace(/^Clerk's File\s*:\s*/i, '').trim();

    const rawFields = {};
    const gridBoxes = Array.from(document.querySelectorAll('.grid-container > div'));
    for (const box of gridBoxes) {
      const ps = box.querySelectorAll('p');
      if (ps.length >= 2) {
        const key = clean(ps[0].innerText).replace(/:$/, '');
        const val = clean(ps[1].innerText);
        rawFields[key] = val;
      }
    }

    const cfnDetails = {
      clerkFile,
      recBookPage: rawFields['Rec Book/Page'] || '',
      recDate: rawFields['Rec Date'] || '',
      documentType: rawFields['Document Type'] || '',
      pages: rawFields['Page(s)'] || '',
      entryDate: rawFields['Entry Date'] || '',
      origCfnNo: rawFields['Orig. CFN No.'] || '',
      origBookPage: rawFields['Orig. Book/Page'] || '',
      miscReference: rawFields['Misc Reference'] || '',
      legalDescription: rawFields['Legal Description'] || '',
      subdivisionName: rawFields['Subdivision Name'] || '',
      folioNo: rawFields['Folio No.'] || '',
      platBookPage: rawFields['Plat Book/Page'] || '',
      blockNo: rawFields['Block No.'] || '',
      township: rawFields['Township'] || '',
      range: rawFields['Range'] || '',
      section: rawFields['Section'] || '',
      address: rawFields['Address'] || ''
    };

    const parties = [];
    const cards = Array.from(document.querySelectorAll('.col-md-9 .border.rounded, .border.rounded'));
    const partiesCard = cards.find((c) => /Parties:/i.test(c.innerText));
    if (partiesCard) {
      const rows = Array.from(partiesCard.querySelectorAll('.row'));
      for (const row of rows) {
        const cols = row.querySelectorAll('.col-6');
        if (cols.length >= 2) {
          const name = clean(cols[0].innerText);
          const type = clean(cols[1].innerText);
          if (!name || /^Party Name:?$/i.test(name)) continue;
          parties.push({ partyName: name, partyType: type });
        }
      }
    }

    return { cfnDetails, parties };
  });
}

/**
 * Try downloading or extracting the Document Image PDF from the active viewer or iframe state.
 */
async function capturePdfFromViewer(recPage, targetPdfPath, capturedPdfBuffers, capturedImageBuffers) {
  await recPage.waitForTimeout(600);

  // (a) Try clicking the viewer's Download button across the main page and child iframes.
  let downloadTrigger = null;
  const downloadSelector =
    '[data-testid="get-file__download-button"], button[title="Download" i], button[aria-label="Download" i], a[title="Download" i], a[aria-label="Download" i]';

  const mainBtn = recPage.locator(downloadSelector).first();
  if ((await mainBtn.count()) > 0 && (await mainBtn.isVisible().catch(() => false))) {
    downloadTrigger = mainBtn;
  } else {
    for (const frame of recPage.frames()) {
      if (frame === recPage.mainFrame()) continue;
      const fBtn = frame.locator(downloadSelector).first();
      if ((await fBtn.count()) > 0 && (await fBtn.isVisible().catch(() => false))) {
        downloadTrigger = fBtn;
        break;
      }
    }
  }

  if (downloadTrigger) {
    try {
      const [download] = await Promise.all([
        recPage.waitForEvent('download', { timeout: 15000 }),
        downloadTrigger.click()
      ]);
      await download.saveAs(targetPdfPath);
      if (fs.existsSync(targetPdfPath) && fs.statSync(targetPdfPath).size > 1000) {
        const head = fs.readFileSync(targetPdfPath).slice(0, 4).toString('ascii');
        if (head === '%PDF') {
          return 'download-button';
        }
      }
    } catch {
      // Fall through to intercepted 200 OK PDF stream or canvas capture.
    }
  }

  // (b) Intercepted browser 200 OK application/pdf network response buffer.
  if (capturedPdfBuffers.length > 0) {
    const largestPdf = [...capturedPdfBuffers].sort((a, b) => b.length - a.length)[0];
    fs.writeFileSync(targetPdfPath, largestPdf);
    return 'network-pdf-stream';
  }

  // (c) Fallback: Build PDF pages from rendered viewer canvases or captured document images.
  const canvasDataUrls = await recPage
    .evaluate(() => {
      const canvases = Array.from(document.querySelectorAll('.rpv-core__inner-page canvas, #pdf-container canvas'));
      return canvases
        .filter((c) => c.width > 100 && c.height > 100)
        .map((c) => c.toDataURL('image/png'));
    })
    .catch(() => []);

  if (canvasDataUrls.length > 0 || capturedImageBuffers.length > 0) {
    const fallbackPdf = await PDFDocument.create();

    for (const dataUrl of canvasDataUrls) {
      const base64 = dataUrl.split(',')[1];
      const imgBytes = Buffer.from(base64, 'base64');
      const pngImage = await fallbackPdf.embedPng(imgBytes);
      const page = fallbackPdf.addPage([pngImage.width, pngImage.height]);
      page.drawImage(pngImage, { x: 0, y: 0, width: pngImage.width, height: pngImage.height });
    }

    if (canvasDataUrls.length === 0) {
      for (const item of capturedImageBuffers) {
        const img = item.ct.includes('png')
          ? await fallbackPdf.embedPng(item.buf)
          : await fallbackPdf.embedJpg(item.buf);
        const page = fallbackPdf.addPage([img.width, img.height]);
        page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
      }
    }

    const savedBytes = await fallbackPdf.save();
    fs.writeFileSync(targetPdfPath, savedBytes);
    return 'image-to-pdf-fallback';
  }

  return null;
}

/**
 * Click Document Image, wait for the viewer/iframe PDF stream, retry HTTP 500/502/503 up to 3 times,
 * and capture via the viewer Download button or intercepted 200 OK PDF stream (never standalone fetch).
 */
async function downloadDocumentImagePdf(recPage, targetPdfPath, options = {}) {
  const { onStatus, onProgress, diagState, cfnNumber } = options || {};
  const notify = typeof onStatus === 'function' ? onStatus : () => {};
  const progress = typeof onProgress === 'function' ? onProgress : () => {};

  const capturedPdfBuffers = [];
  const capturedImageBuffers = [];
  let inFlightPdfReads = 0;
  let proxyPdfErrorStatus = null;
  let proxyPdfErrorDetail = null;

  const onResponse = async (res) => {
    try {
      const url = res.url();
      const ct = (res.headers()['content-type'] || '').toLowerCase();
      const status = res.status();

      if (/(proxypdf|getdocumenturl|getdocumentimage)/i.test(url) && status >= 400) {
        proxyPdfErrorStatus = status;
        const rawBody = await res.text().catch(() => '');
        const bodySnippet = rawBody.replace(/\s+/g, ' ').trim().slice(0, 300);
        proxyPdfErrorDetail = {
          status,
          url,
          bodySnippet: bodySnippet || `(empty response body for HTTP ${status})`,
          timestamp: new Date().toISOString()
        };
        if (diagState) {
          diagState.partialData = {
            ...(diagState.partialData || {}),
            httpErrorDetail: proxyPdfErrorDetail
          };
        }
        return;
      }
      if (status !== 200) return;

      if (ct.includes('application/pdf') || /(proxypdf|getdocumentimage)/i.test(url)) {
        inFlightPdfReads += 1;
        try {
          const buf = await res.body();
          if (buf && buf.slice(0, 4).toString('ascii') === '%PDF') {
            capturedPdfBuffers.push(buf);
            proxyPdfErrorStatus = null;
          }
        } finally {
          inFlightPdfReads = Math.max(0, inFlightPdfReads - 1);
        }
      } else if (/image\/(png|jpeg|jpg|tiff)/i.test(ct) && /documentimage|page|render/i.test(url)) {
        const buf = await res.body();
        if (buf && buf.length > 2048) {
          capturedImageBuffers.push({ ct, buf });
        }
      }
    } catch {
      // Ignore responses whose bodies were released during navigation.
    }
  };

  recPage.on('response', onResponse);

  try {
    const clickDocumentImageTab = async () => {
      const docImgLink = recPage
        .locator('.d-md-block [id="desktop-Document Image"] a, a:has-text("Document Image"):visible')
        .first();
      await docImgLink.waitFor({ state: 'visible', timeout: 20000 });
      await docImgLink.click();
    };

    const clickCfnDetailsTab = async () => {
      const cfnTab = recPage
        .locator('.d-md-block [id="desktop-CFN Details"] a, a:has-text("CFN Details"):visible')
        .first();
      if ((await cfnTab.count()) > 0) {
        await cfnTab.click().catch(() => {});
        await recPage.waitForTimeout(1500);
      }
    };

    const waitForViewerOrFailure = async (maxWaitMs, maxExtendedMs = 60000) => {
      const startedAt = Date.now();
      let deadline = startedAt + maxWaitMs;
      let firstErrorObservedAt = null;

      while (Date.now() < deadline) {
        if (capturedPdfBuffers.length > 0 && inFlightPdfReads === 0) {
          await recPage.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
          return 'pdf-ready';
        }

        if (proxyPdfErrorStatus && inFlightPdfReads === 0) {
          if (!firstErrorObservedAt) firstErrorObservedAt = Date.now();
          if (Date.now() - firstErrorObservedAt >= 1200) {
            return 'proxy-error';
          }
        }

        const viewerState = await recPage
          .evaluate(() => {
            const col = document.querySelector('.col-md-9');
            if (!col) return { ready: false, stillLoading: false };
            const text = (col.innerText || '').trim();
            const stillLoading = /loading|please wait while we load/i.test(text);
            const hasDownload = Boolean(
              col.querySelector(
                '[data-testid="get-file__download-button"], [aria-label="Download"], [title="Download"]'
              )
            );
            const hasCanvasOrEmbed = Boolean(
              col.querySelector('.rpv-core__inner-page canvas, iframe, embed, object')
            );
            return {
              ready: hasDownload || hasCanvasOrEmbed || Boolean(col.querySelector('.rpv-core__viewer')),
              stillLoading
            };
          })
          .catch(() => ({ ready: false, stillLoading: false }));

        // If Clerk viewer explicitly shows "Loading document..." or a PDF download is in progress, grant up to maxExtendedMs.
        if (
          (viewerState.stillLoading || inFlightPdfReads > 0) &&
          !proxyPdfErrorStatus &&
          deadline < startedAt + maxExtendedMs
        ) {
          deadline = Math.min(startedAt + maxExtendedMs, Math.max(deadline, Date.now() + 5000));
        }

        if (viewerState.ready && !proxyPdfErrorStatus) {
          await recPage.waitForTimeout(1200);
          if (capturedPdfBuffers.length > 0 && inFlightPdfReads === 0) return 'pdf-ready';
          const hasCanvasOrBtn = await recPage
            .evaluate(() => {
              const col = document.querySelector('.col-md-9');
              if (!col) return false;
              const canvas = col.querySelector('.rpv-core__inner-page canvas, #pdf-container canvas');
              const btn = col.querySelector(
                '[data-testid="get-file__download-button"], [aria-label="Download"], [title="Download"]'
              );
              return Boolean((canvas && canvas.width > 100) || btn);
            })
            .catch(() => false);
          if (hasCanvasOrBtn) return 'viewer-ready';
        }

        await recPage.waitForTimeout(500);
      }

      return proxyPdfErrorStatus ? 'proxy-error' : 'timeout';
    };

    const BACKOFF_DELAYS_MS = [3000, 6000, 10000];
    const MAX_ATTEMPTS = 3;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      if (attempt === 1) {
        proxyPdfErrorStatus = null;
        await clickDocumentImageTab();
      } else if (attempt === 2) {
        const reasonTag = proxyPdfErrorStatus ? `HTTP ${proxyPdfErrorStatus}` : 'timeout';
        const retryMsg = `Clerk image server returned ${reasonTag}${cfnNumber ? ` for CFN ${cfnNumber}` : ''} — retrying (2/${MAX_ATTEMPTS})...`;
        notify('deed-retry', retryMsg);
        progress(4, retryMsg);
        await recPage.waitForTimeout(BACKOFF_DELAYS_MS[0]);
        proxyPdfErrorStatus = null;
        await clickCfnDetailsTab();
        await clickDocumentImageTab();
      } else {
        const reasonTag = proxyPdfErrorStatus ? `HTTP ${proxyPdfErrorStatus}` : 'timeout';
        const retryMsg = `Clerk image server returned ${reasonTag}${cfnNumber ? ` for CFN ${cfnNumber}` : ''} — reloading record page and retrying (3/${MAX_ATTEMPTS})...`;
        notify('deed-retry', retryMsg);
        progress(4, retryMsg);
        await recPage.waitForTimeout(BACKOFF_DELAYS_MS[1]);
        proxyPdfErrorStatus = null;
        await recPage
          .reload({ waitUntil: 'networkidle', timeout: 30000 })
          .catch(() => recPage.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {}));
        await recPage.waitForTimeout(2000);
        await clickDocumentImageTab();
      }

      await waitForViewerOrFailure(35000, 75000);
      const method = await capturePdfFromViewer(
        recPage,
        targetPdfPath,
        capturedPdfBuffers,
        capturedImageBuffers
      );
      if (method) {
        return { success: true, captureMethod: method };
      }

      const shouldRetry =
        !proxyPdfErrorStatus ||
        proxyPdfErrorStatus >= 500 ||
        proxyPdfErrorStatus === 429 ||
        proxyPdfErrorStatus === 408 ||
        proxyPdfErrorStatus === 404;
      if (!shouldRetry) break;

      if (attempt === MAX_ATTEMPTS) {
        const finalMsg = `Clerk image server returned ${proxyPdfErrorStatus ? `HTTP ${proxyPdfErrorStatus}` : 'timeout'} — waiting 10s before final fallback check...`;
        notify('deed-retry', finalMsg);
        progress(4, finalMsg);
        await recPage.waitForTimeout(BACKOFF_DELAYS_MS[2]);
        proxyPdfErrorStatus = null;
        await clickCfnDetailsTab();
        await clickDocumentImageTab();
        await waitForViewerOrFailure(20000);
        const finalMethod = await capturePdfFromViewer(
          recPage,
          targetPdfPath,
          capturedPdfBuffers,
          capturedImageBuffers
        );
        if (finalMethod) {
          return { success: true, captureMethod: finalMethod };
        }
      }
    }

    const colSnippet = await recPage
      .evaluate(() => (document.querySelector('.col-md-9')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200))
      .catch(() => '');
    const reason = proxyPdfErrorStatus
      ? `Miami-Dade Clerk Document Image server returned HTTP ${proxyPdfErrorStatus} while fetching the scanned deed PDF (after 3 retries).`
      : `Document Image viewer did not yield a downloadable PDF or rendered pages after 3 retries (col="${colSnippet}").`;

    return {
      success: false,
      captureMethod: null,
      errorStatus: proxyPdfErrorStatus,
      httpErrorDetail: proxyPdfErrorDetail,
      reason
    };
  } finally {
    recPage.off('response', onResponse);
  }
}

/**
 * Parse an OR Book-Page reference (e.g. "34712-0516" or "28307/321") into raw and leading-zero-stripped parts.
 */
function parseBookAndPage(orBookPage) {
  const match = String(orBookPage || '').trim().match(/(\d+)\s*[\/-]\s*(\d+)/);
  if (!match) return null;
  const book = String(Number(match[1]));
  const rawPage = match[2];
  const strippedPage = String(Number(rawPage));
  return {
    book,
    rawPage,
    strippedPage,
    hasLeadingZeros: rawPage !== strippedPage
  };
}

/**
 * Inspect live Clerk SearchResults DOM state (cards, spinners, CAPTCHA/bot gates, errors, or 0 results).
 */
async function probeSearchResultsDomState(clerkPage) {
  return clerkPage.evaluate(() => {
    const isVisible = (el) => Boolean(el && (el.offsetParent !== null || el.getClientRects().length > 0));
    const cardCount = document.querySelectorAll('.TitleSearchTab').length;
    const rawText = document.body ? document.body.innerText : '';
    const bodySnippet = rawText.replace(/\s+/g, ' ').trim().slice(0, 500);

    const headerMatch = bodySnippet.match(/\b(\d+)\s+RESULTS?\s+RETURNED\b/i);
    const headerCount = headerMatch ? Number(headerMatch[1]) : null;

    const spinnerEls = Array.from(
      document.querySelectorAll('.spinner-border, .spinner-grow, [role="status"], .loading-overlay, [class*="spinner" i], [class*="loading" i]')
    );
    const hasVisibleSpinner = spinnerEls.some(isVisible) || /^\s*loading(?:\.{3}|…)?\s*(?:loading(?:\.{3}|…)?\s*)*$/i.test(bodySnippet);

    const captchaEls = Array.from(
      document.querySelectorAll(
        'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, #cf-challenge-running'
      )
    );
    const hasCaptchaWidget = captchaEls.some(isVisible);
    const hasCaptchaText =
      /verify you are human|complete the captcha|please solve the captcha|security challenge|unusual traffic|bot detection|checking your browser|enable javascript and cookies to continue/i.test(
        bodySnippet
      );

    const hasServerErrorText =
      cardCount === 0 &&
      /\b500\s+internal server error\b|\b503\s+service unavailable\b|\bserver error in\b|\bapplication error\b|\bsession\s+(?:has\s+)?(?:expired|timed out)\b|\bunable to process your request\b/i.test(
        bodySnippet
      );

    const hasZeroResultsText =
      /\b0\s+RESULTS?\s+RETURNED\b|\bno\s+(?:records|results)\s+found\b/i.test(bodySnippet);

    return {
      cardCount,
      headerCount,
      hasSpinner: hasVisibleSpinner,
      hasCaptchaWidget,
      hasCaptchaText,
      hasServerErrorText,
      hasZeroResultsText,
      bodySnippet
    };
  });
}

/**
 * Wait up to 25s for Clerk SearchResults to reach a true terminal state (cards, settled 0 results,
 * CAPTCHA/block, or server error), reloading once if it remains stuck loading.
 */
async function waitForSearchResultsTerminalState(
  clerkPage,
  { timeoutMs = 25000, settleZeroMs = 2500, pollIntervalMs = 400, allowReload = true, onStatus } = {}
) {
  const notify = typeof onStatus === 'function' ? onStatus : () => {};
  const deadline = Date.now() + timeoutMs;
  let lastSnap = null;

  while (Date.now() < deadline) {
    lastSnap = await probeSearchResultsDomState(clerkPage).catch(() => null);
    if (lastSnap) {
      if (lastSnap.hasCaptchaWidget || lastSnap.hasCaptchaText) {
        const captchaErr = new Error(
          `Miami-Dade Clerk Official Records displayed a CAPTCHA or verification challenge. Automation stopped without bypassing the gate. (Visible text: "${lastSnap.bodySnippet.slice(0, 200)}")`
        );
        captchaErr.errorCategory = 'CAPTCHA_OR_BLOCK';
        throw captchaErr;
      }

      if (lastSnap.hasServerErrorText) {
        const netErr = new Error(
          `Miami-Dade Clerk Official Records returned a server or session error page instead of search results: "${lastSnap.bodySnippet.slice(0, 220)}"`
        );
        netErr.errorCategory = 'NETWORK_ERROR';
        throw netErr;
      }

      // Cards rendered cleanly and spinner has cleared.
      if (lastSnap.cardCount > 0 && !lastSnap.hasSpinner) {
        await clerkPage.waitForTimeout(Math.min(300, pollIntervalMs));
        return { state: 'results', ...lastSnap };
      }

      // Confirm true zero results only after networkidle + settle window so React hydration flashes ("0 RESULTS RETURNED") do not abort early.
      if (!lastSnap.hasSpinner && lastSnap.hasZeroResultsText && lastSnap.cardCount === 0) {
        await clerkPage.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
        const settleEnd = Date.now() + settleZeroMs;
        let settledSnap = lastSnap;
        while (Date.now() < settleEnd) {
          settledSnap = await probeSearchResultsDomState(clerkPage).catch(() => settledSnap);
          if (settledSnap.hasCaptchaWidget || settledSnap.hasCaptchaText) {
            const captchaErr = new Error(
              'Miami-Dade Clerk Official Records displayed a CAPTCHA or verification challenge. Automation stopped without bypassing the gate.'
            );
            captchaErr.errorCategory = 'CAPTCHA_OR_BLOCK';
            throw captchaErr;
          }
          if (settledSnap.hasServerErrorText) {
            const netErr = new Error(
              `Miami-Dade Clerk Official Records returned a server/session error page: "${settledSnap.bodySnippet.slice(0, 220)}"`
            );
            netErr.errorCategory = 'NETWORK_ERROR';
            throw netErr;
          }
          if (settledSnap.cardCount > 0) {
            return { state: 'results', ...settledSnap };
          }
          if (!settledSnap.hasZeroResultsText && !settledSnap.hasSpinner) {
            break;
          }
          await clerkPage.waitForTimeout(pollIntervalMs);
        }

        if (settledSnap.cardCount === 0 && !settledSnap.hasSpinner && settledSnap.hasZeroResultsText) {
          return { state: 'empty', ...settledSnap };
        }
      }
    }

    await clerkPage.waitForTimeout(pollIntervalMs);
  }

  // Still loading / inconclusive after timeoutMs -> reload SearchResults tab once and re-check.
  if (allowReload) {
    notify('clerk-reload', 'Clerk Search Results still loading after 25s — reloading results page once...');
    console.log('[clerk] SearchResults still loading after 25s; reloading tab once with networkidle...');
    await clerkPage
      .reload({ waitUntil: 'networkidle', timeout: 30000 })
      .catch(() => clerkPage.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {}));
    await clerkPage.waitForTimeout(1000);
    return waitForSearchResultsTerminalState(clerkPage, {
      timeoutMs,
      settleZeroMs,
      pollIntervalMs,
      allowReload: false,
      onStatus
    });
  }

  const snippet = lastSnap?.bodySnippet || '(empty page body)';
  const timeoutErr = new Error(
    `Clerk Search Results did not render cards or a 0-results state after reload (still loading/inconclusive). Visible text: "${snippet.slice(0, 250)}"`
  );
  timeoutErr.errorCategory = 'SELECTOR_TIMEOUT';
  throw timeoutErr;
}

/**
 * Fallback when PA QS= link genuinely returns 0 results: retry via Clerk's Official Records
 * Recording Book/Page form using page number with leading zeros stripped (e.g., 34712 / 516).
 */
async function runStandardSearchFallback(
  clerkPage,
  { orBookPage, paDiagnostics, onStatus, onProgress, diagState }
) {
  const notify = typeof onStatus === 'function' ? onStatus : () => {};
  const progress = typeof onProgress === 'function' ? onProgress : () => {};
  const parsed = parseBookAndPage(orBookPage);

  const attachClerkDiag = (extra = {}) => {
    if (!diagState) return;
    diagState.partialData = {
      ...(diagState.partialData || {}),
      clerkDiagnostics: {
        rawOrBookPage: orBookPage,
        testedBook: parsed?.book || null,
        testedPage: parsed?.strippedPage || null,
        paUrl: paDiagnostics?.url || null,
        paVisibleText: paDiagnostics?.bodySnippet || null,
        ...extra
      }
    };
  };

  if (!parsed) {
    attachClerkDiag({ fallbackSkipped: 'Could not parse Book/Page numbers' });
    const err = new Error(
      `Miami-Dade Clerk returned 0 records for OR Book-Page ${orBookPage} (unparseable Book/Page for Standard Search fallback).`
    );
    err.errorCategory = 'CLERK_RECORD_NOT_FOUND';
    throw err;
  }

  const fallbackMsg = `PA link returned 0 records — retrying via Clerk Standard Search (Book ${parsed.book}, Page ${parsed.strippedPage})...`;
  notify('clerk-standard-search', fallbackMsg);
  progress(3, fallbackMsg);
  console.log(`[clerk] ${fallbackMsg}`);

  // Clerk Official Records SPA mounts Standard Search controls at /officialrecords/ ("Recording Book/Page").
  await clerkPage.goto('https://onlineservices.miamidadeclerk.gov/officialrecords/', {
    waitUntil: 'domcontentloaded',
    timeout: 45000
  });
  await clerkPage.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

  const bookPageMenuLink = clerkPage
    .locator('a:has-text("Recording Book/Page"), button:has-text("Recording Book/Page"), [role="button"]:has-text("Recording Book/Page")')
    .first();
  await bookPageMenuLink.waitFor({ state: 'visible', timeout: 20000 });
  await bookPageMenuLink.click();

  const bookInput = clerkPage.locator('#recordingBookNumber, input[name="recordingBookNumber"]').first();
  const pageInput = clerkPage.locator('#recordingPageNumber, input[name="recordingPageNumber"]').first();
  await bookInput.waitFor({ state: 'visible', timeout: 15000 });
  await pageInput.waitFor({ state: 'visible', timeout: 15000 });

  await bookInput.fill(parsed.book);
  await pageInput.fill(parsed.strippedPage);

  const bookTypeSelect = clerkPage.locator('#bookType, select[name="bookType"]').first();
  if ((await bookTypeSelect.count()) > 0) {
    await bookTypeSelect.selectOption('O').catch(() => {});
  }

  const searchSubmit = clerkPage.locator('button[type="submit"]:has-text("SEARCH")').first();
  await searchSubmit.waitFor({ state: 'visible', timeout: 10000 });
  await searchSubmit.click();

  // Check if form submission navigated to SearchResults (wait briefly without bypassing any Turnstile gate).
  const navigated = await clerkPage
    .waitForURL(/\/officialrecords\/SearchResults/i, { timeout: 5000 })
    .then(() => true)
    .catch(() => false);

  if (!navigated) {
    const formState = await clerkPage
      .evaluate(() => {
        const turnstileInput = document.querySelector('input[name="cf-turnstile-response"]');
        const bodySnippet = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500);
        return {
          url: location.href,
          hasTurnstileTokenInput: Boolean(turnstileInput),
          turnstileTokenPresent: Boolean(turnstileInput?.value),
          bodySnippet
        };
      })
      .catch(() => ({ url: clerkPage.url(), hasTurnstileTokenInput: false, turnstileTokenPresent: false, bodySnippet: '' }));

    if (formState.hasTurnstileTokenInput && !formState.turnstileTokenPresent) {
      attachClerkDiag({
        standardSearchUrl: formState.url,
        standardSearchVisibleText: formState.bodySnippet,
        turnstileBlocked: true
      });
      const gateErr = new Error(
        `PA link returned 0 records for OR Book-Page ${orBookPage}, and Clerk Standard Search fallback (Book ${parsed.book}, Page ${parsed.strippedPage}) could not submit automatically because Clerk's Standard Search form requires Cloudflare Turnstile verification.`
      );
      gateErr.errorCategory = 'CAPTCHA_OR_BLOCK';
      throw gateErr;
    }
  }

  const stdTerminal = await waitForSearchResultsTerminalState(clerkPage, {
    timeoutMs: 25000,
    allowReload: true,
    onStatus
  });

  if (stdTerminal.state === 'results') {
    console.log(
      `[clerk] Standard Search fallback (Book ${parsed.book}, Page ${parsed.strippedPage}) recovered ${stdTerminal.cardCount} result card(s).`
    );
    return stdTerminal;
  }

  attachClerkDiag({
    standardSearchUrl: clerkPage.url(),
    standardSearchVisibleText: stdTerminal.bodySnippet
  });

  const notFoundErr = new Error(
    `Miami-Dade Clerk returned 0 records for OR Book-Page ${orBookPage} (verified via both PA link and Standard Search ${parsed.book}/${parsed.strippedPage}). Record may be newly recorded/unindexed, redacted, or have a PA typo.`
  );
  notFoundErr.errorCategory = 'CLERK_RECORD_NOT_FOUND';
  throw notFoundErr;
}

/**
 * Process #2: Official Records Legal Description Matching, CFN Extraction,
 * Document Image Download, Cross-Check Verification, and Single Merged PDF Packaging.
 */
async function runOfficialRecordsProcess({
  context,
  paPage,
  baseline,
  selectedSale,
  stagingDir,
  createdFiles,
  addressDir,
  sanitizedAddress,
  jobId,
  onStatus,
  onProgress,
  diagState
}) {
  const notify = typeof onStatus === 'function' ? onStatus : () => {};
  const progress = typeof onProgress === 'function' ? onProgress : () => {};
  const targetDir = stagingDir || addressDir;
  if (targetDir) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const trackCreatedFile = (filePath) => {
    if (Array.isArray(createdFiles) && filePath) {
      createdFiles.push(filePath);
    }
  };
  const setDiag = (step, pageRef, partialPatch) => {
    if (!diagState) return;
    if (step) diagState.failedStep = step;
    if (pageRef !== undefined) diagState.activePage = pageRef;
    if (partialPatch) {
      diagState.partialData = { ...(diagState.partialData || {}), ...partialPatch };
    }
  };

  setDiag('Sales Table / Latest OR Link', paPage);
  if (!selectedSale || !selectedSale.orBookPage) {
    throw new Error('No Sales Information row with an OR Book-Page link was found on the Property Appraiser profile.');
  }

  // Step 1: Dynamically extract target LOT/UNIT/BLOCK identifiers from Property Appraiser FIRST.
  const paTargetEntities = extractLegalEntities(
    baseline?.fullLegalDescription?.lines?.length > 0
      ? baseline.fullLegalDescription.lines
      : baseline?.fullLegalDescription?.fullText || ''
  );
  if (baseline?.fullLegalDescription) {
    baseline.fullLegalDescription.entities = paTargetEntities;
  }
  console.log(
    `[clerk] Extracted PA target parcel identifiers for "${sanitizedAddress}": lots=[${paTargetEntities.lots.join(', ')}], units=[${paTargetEntities.units.join(', ')}], blocks=[${paTargetEntities.blocks.join(', ')}], tracts=[${paTargetEntities.tracts.join(', ')}]`
  );

  const openMsg = `Opening Miami-Dade Clerk Official Records for OR ${selectedSale.orBookPage}...`;
  notify('clerk-opening', openMsg);
  progress(3, openMsg);

  // Click the exact selected row's OR Book-Page link on the PA profile page.
  const salesTable = paPage.locator('table:has-text("Sales Information")').first();
  const targetRow = salesTable.locator('tr').nth(selectedSale.rowIndex);
  let orLink = targetRow.locator('a').first();
  if ((await orLink.count()) === 0) {
    orLink = paPage.locator('a', { hasText: selectedSale.orBookPage }).first();
  }
  await orLink.waitFor({ state: 'visible', timeout: 15000 });

  let clerkPage = null;
  const newPagePromise = context.waitForEvent('page', { timeout: 25000 }).catch(() => null);
  await orLink.click();
  clerkPage = await newPagePromise;
  if (!clerkPage) {
    clerkPage = paPage;
    await clerkPage.waitForURL(/officialrecords/i, { timeout: 25000 });
  }
  setDiag('Clerk Search Results', clerkPage);

  await clerkPage.waitForLoadState('domcontentloaded', { timeout: 60000 });
  await assertNoCaptcha(clerkPage, 'Miami-Dade Clerk Official Records');

  let terminalState = await waitForSearchResultsTerminalState(clerkPage, {
    timeoutMs: 25000,
    allowReload: true,
    onStatus: notify
  });

  if (terminalState.state === 'empty') {
    terminalState = await runStandardSearchFallback(clerkPage, {
      orBookPage: selectedSale.orBookPage,
      paDiagnostics: {
        url: clerkPage.url(),
        bodySnippet: terminalState.bodySnippet
      },
      onStatus: notify,
      onProgress: progress,
      diagState
    });
  }

  // Step 2: Scroll through SearchResults (and handle pagination / Next if present) until ALL cards render.
  const scrollAndStabilizePageCards = async () => {
    let prevCount = 0;
    for (let pass = 0; pass < 8; pass += 1) {
      const lastCard = clerkPage.locator('.TitleSearchTab').last();
      if ((await lastCard.count()) > 0) {
        await lastCard.scrollIntoViewIfNeeded().catch(() => {});
      }
      await clerkPage.evaluate(() => {
        window.scrollTo(0, document.body.scrollHeight);
        const firstCard = document.querySelector('.TitleSearchTab');
        let p = firstCard?.parentElement;
        while (p && p !== document.body) {
          if (p.scrollHeight > p.clientHeight + 20) {
            p.scrollTop = p.scrollHeight;
          }
          p = p.parentElement;
        }
      });
      await clerkPage.waitForTimeout(450);
      const currCount = await clerkPage.locator('.TitleSearchTab').count();
      if (currCount === prevCount && pass >= 1) break;
      prevCount = currCount;
    }
    await clerkPage.evaluate(() => {
      window.scrollTo(0, 0);
      const firstCard = document.querySelector('.TitleSearchTab');
      let p = firstCard?.parentElement;
      while (p && p !== document.body) {
        if (p.scrollHeight > p.clientHeight + 20) {
          p.scrollTop = 0;
        }
        p = p.parentElement;
      }
    });
    await clerkPage.waitForTimeout(400);
  };

  const scrapeCurrentPageCards = async (pageNum, baseOffset) =>
    clerkPage.evaluate(
      ({ pNum, offset }) => {
        const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
        const cardEls = Array.from(document.querySelectorAll('.TitleSearchTab'));

        return cardEls.map((card, pageDomIndex) => {
          const headerEl = card.querySelector('p');
          const headerText = clean(headerEl?.innerText || '');
          const cfnMatch = headerText.match(/Clerk's File Number\s*:\s*(.+)/i);
          const clerkFileNumber = cfnMatch ? clean(cfnMatch[1]) : headerText;

          const fieldVal = (dataId) => {
            const col = card.querySelector(`[data-id="${dataId}"]`);
            if (!col) return '';
            const ps = col.querySelectorAll('p');
            return ps.length >= 2 ? clean(ps[ps.length - 1].innerText) : clean(col.innerText);
          };

          const expandEl = card.querySelector('.TitleSearchTabExpand[title="View Details"], .TitleSearchTabExpand');
          const enclosingAnchor = expandEl?.closest('a') || card.querySelector('a[href*="recordpage"], a[href*="qs="]');

          return {
            domIndex: offset + pageDomIndex,
            pageNumber: pNum,
            pageDomIndex,
            index: offset + pageDomIndex,
            clerkFileNumber,
            partyName: fieldVal('Party Name'),
            address: fieldVal('Address'),
            documentType: fieldVal('Document Type'),
            recDate: fieldVal('Rec Date'),
            recBookPage: fieldVal('Rec Book/Page'),
            platBookPage: fieldVal('Plat Book/Page'),
            legalDescription: fieldVal('Legal Description'),
            blockNumber: fieldVal('Block Number'),
            miscRef: fieldVal('Misc Ref'),
            expandMeta: {
              tag: expandEl?.tagName || null,
              title: expandEl?.getAttribute('title') || null,
              href: enclosingAnchor?.getAttribute('href') || expandEl?.getAttribute('href') || null,
              onclick: expandEl?.getAttribute('onclick') || enclosingAnchor?.getAttribute('onclick') || null
            }
          };
        });
      },
      { pNum: pageNum, offset: baseOffset }
    );

  const findEnabledNextPager = () =>
    clerkPage
      .locator(
        [
          'ul.pagination li:not(.disabled) a[rel="next"]',
          'ul.pagination li:not(.disabled) a[aria-label*="Next" i]',
          'ul.pagination li:not(.disabled) button:has-text("Next")',
          'nav[aria-label*="pagination" i] button:not([disabled]):has-text("Next")',
          'nav[aria-label*="pagination" i] a:not([aria-disabled="true"]):has-text("Next")',
          'button:not([disabled]):has-text("Load More")'
        ].join(', ')
      )
      .first();

  const cards = [];
  const seenPageSignatures = new Set();
  let currentPageNumber = 1;
  let totalPagesScanned = 1;

  for (let pageGuard = 0; pageGuard < 20; pageGuard += 1) {
    await scrollAndStabilizePageCards();
    const pageCards = await scrapeCurrentPageCards(currentPageNumber, cards.length);
    const sig = pageCards.map((c) => `${c.clerkFileNumber}|${c.legalDescription}|${c.partyName}`).join('||');
    if (seenPageSignatures.has(sig) && pageGuard > 0) {
      break;
    }
    seenPageSignatures.add(sig);
    cards.push(...pageCards);
    totalPagesScanned = currentPageNumber;

    const nextPager = findEnabledNextPager();
    const hasNext = (await nextPager.count()) > 0 && (await nextPager.isVisible().catch(() => false));
    if (!hasNext) break;

    await nextPager.scrollIntoViewIfNeeded().catch(() => {});
    await nextPager.click();
    await clerkPage.waitForTimeout(1200);
    await clerkPage.waitForSelector('.TitleSearchTab', { timeout: 15000 }).catch(() => {});
    currentPageNumber += 1;
  }

  const navigateToSearchResultsPage = async (targetPageNum) => {
    if (totalPagesScanned <= 1 || targetPageNum === currentPageNumber) return;
    const prevPager = clerkPage
      .locator(
        'ul.pagination li:not(.disabled) a[rel="prev"], ul.pagination li:not(.disabled) a[aria-label*="Prev" i], nav[aria-label*="pagination" i] button:not([disabled]):has-text("Previous")'
      )
      .first();
    const pageBtn = clerkPage.locator(`ul.pagination li a:text-is("${targetPageNum}"), nav[aria-label*="pagination" i] button:text-is("${targetPageNum}")`).first();
    if ((await pageBtn.count()) > 0) {
      await pageBtn.click();
      await clerkPage.waitForTimeout(1000);
      await clerkPage.waitForSelector('.TitleSearchTab', { timeout: 15000 }).catch(() => {});
      currentPageNumber = targetPageNum;
      return;
    }
    while (currentPageNumber > targetPageNum && (await prevPager.count()) > 0) {
      await prevPager.click();
      await clerkPage.waitForTimeout(1000);
      currentPageNumber -= 1;
    }
  };

  const matchMsg = 'Matching result cards against PA Full Legal Description...';
  notify('clerk-matching', matchMsg);
  progress(3, matchMsg);

  // Step 3: Strictly filter ALL scraped cards FIRST (before deduplication).
  const matchedCards = matchClerkCards({
    paData: baseline,
    cards,
    selectedSale
  });

  // Deduplicate ONLY strictly matched cards by (CFN + normalized Legal Description).
  const uniqueCardsMap = new Map();
  for (const card of matchedCards) {
    const compositeKey = `${normalizeText(card.clerkFileNumber)}__${normalizeLegalText(card.legalDescription)}`;
    if (!uniqueCardsMap.has(compositeKey)) {
      uniqueCardsMap.set(compositeKey, card);
    }
  }
  const uniqueCards = Array.from(uniqueCardsMap.values());

  const matchedByDomIndex = new Map(matchedCards.map((c) => [c.domIndex, c]));
  const openedDomSet = new Set(uniqueCards.map((u) => u.domIndex));

  console.log(
    `[clerk] Scanned ${cards.length} SearchResults card(s) across ${totalPagesScanned} page(s) for PA="${sanitizedAddress}" (OR ${selectedSale.orBookPage}) | Target LOT(s)=[${paTargetEntities.lots.join(', ')}] UNIT(s)=[${paTargetEntities.units.join(', ')}]:`
  );
  for (const c of cards) {
    const sel = matchedByDomIndex.get(c.domIndex);
    if (openedDomSet.has(c.domIndex)) {
      console.log(
        `  domIndex ${c.domIndex}: CFN="${c.clerkFileNumber}" | Legal="${c.legalDescription}" — SELECTED & TO BE OPENED [${sel?.matchResult?.matchTier}, score=${sel?.matchScore}]`
      );
    } else if (sel) {
      console.log(
        `  domIndex ${c.domIndex}: CFN="${c.clerkFileNumber}" | Legal="${c.legalDescription}" — SKIPPED (duplicate CFN + matched LOT; covered by primary matched card)`
      );
    } else {
      console.log(
        `  domIndex ${c.domIndex}: CFN="${c.clerkFileNumber}" | Legal="${c.legalDescription}" — SKIPPED (LOT/UNIT mismatch)`
      );
    }
  }

  if (matchedCards.length === 0) {
    setDiag('Clerk Search Results', clerkPage, {
      unmatchedClerkCards: cards.map((c) => ({
        domIndex: c.domIndex,
        clerkFileNumber: c.clerkFileNumber,
        address: c.address,
        legalDescription: c.legalDescription
      }))
    });
    const foundLegals = cards.map((c) => `[domIndex=${c.domIndex}] ${c.clerkFileNumber}: "${c.legalDescription}"`).join('; ');
    throw new Error(
      `No Clerk Official Records matched PA target parcel (lots=[${paTargetEntities.lots.join(', ')}], units=[${paTargetEntities.units.join(', ')}], Legal="${baseline.fullLegalDescription.lines.join(
        ' | '
      )}"). Found ${cards.length} card(s) on page: ${foundLegals || 'none'}`
    );
  }

  if (matchedCards.some((c) => c.matchResult?.confidence === 'ADDRESS_FALLBACK')) {
    const fallbackNotice =
      'Matched Clerk card via Address & Recording Book/Page due to Legal Description wording difference.';
    notify('clerk-matching-fallback', fallbackNotice);
    progress(3, fallbackNotice);
  }

  console.log(
    `[clerk] Deduplicated matched cards to ${uniqueCards.length} unique card(s): ${uniqueCards
      .map((u) => `domIndex ${u.domIndex} (${u.clerkFileNumber} / ${u.legalDescription})`)
      .join(', ')}`
  );

  setDiag('CFN Card Open', clerkPage, {
    matchedCardCount: matchedCards.length,
    uniqueCfnCount: uniqueCards.length,
    matchedCfns: uniqueCards.map((c) => c.clerkFileNumber),
    selectedDomIndices: uniqueCards.map((c) => c.domIndex)
  });

  const cfnRecords = [];
  const usedFilenames = new Set();

  for (let i = 0; i < uniqueCards.length; i += 1) {
    const card = uniqueCards[i];
    const extractMsg = `Extracting CFN ${card.clerkFileNumber} (card domIndex=${card.domIndex}, "${card.legalDescription}") & downloading document image...`;
    notify('clerk-extracting', extractMsg);
    progress(4, extractMsg);
    setDiag('CFN Card Open', clerkPage, { activeCfn: card.clerkFileNumber, activeDomIndex: card.domIndex });

    await navigateToSearchResultsPage(card.pageNumber || 1);
    const allCardsLocator = clerkPage.locator('.TitleSearchTab');
    const cardEl = allCardsLocator.nth(card.pageDomIndex ?? card.domIndex);
    await cardEl.scrollIntoViewIfNeeded();
    const expandIcon = cardEl
      .locator('.TitleSearchTabExpand[title="View Details"], .TitleSearchTabExpand')
      .first();
    await expandIcon.waitFor({ state: 'visible', timeout: 15000 });

    console.log(
      `[clerk] domIndex ${card.domIndex}: ${card.legalDescription} — CLICKING expand icon inside cardEl (CFN="${card.clerkFileNumber}", title="${card.expandMeta?.title || 'View Details'}")`
    );
    const popupPromise = context.waitForEvent('page', { timeout: 10000 }).catch(() => null);
    await expandIcon.click();
    const openedPage = await popupPromise;

    let recPage = clerkPage;
    let openedNewTab = false;
    if (openedPage) {
      recPage = openedPage;
      openedNewTab = true;
      setDiag('Document Image Download', recPage, { activeCfn: card.clerkFileNumber });
    } else {
      await recPage.waitForURL(/recordpage/i, { timeout: 15000 });
      setDiag('Document Image Download', recPage, { activeCfn: card.clerkFileNumber });
    }

    let loopErrorThrown = false;
    try {
      setDiag('Document Image Download', recPage, { activeCfn: card.clerkFileNumber });
      const { cfnDetails, parties } = await scrapeCfnDetails(recPage);
      const openedUrl = recPage.url();
      console.log(
        `[clerk] Opened recordpage for domIndex ${card.domIndex} ("${card.legalDescription}") -> Legal Description="${cfnDetails.legalDescription}", Folio No.="${cfnDetails.folioNo}", Address="${cfnDetails.address}" (URL=${openedUrl})`
      );
      setDiag('Document Image Download', recPage, {
        cfnFolio: cfnDetails.folioNo || null,
        cfnAddress: cfnDetails.address || null,
        cfnBookPage: cfnDetails.recBookPage || null
      });

      let sanitizedCfn = sanitizeCfnFilename(cfnDetails.clerkFile || card.clerkFileNumber);
      if (usedFilenames.has(sanitizedCfn)) {
        sanitizedCfn = `${sanitizedCfn}_${i + 1}`;
      }
      usedFilenames.add(sanitizedCfn);

      const deedFilename = `${sanitizedAddress} - Deed_${sanitizedCfn}.pdf`;
      const deedPath = path.join(targetDir, deedFilename);

      const deedResult = await downloadDocumentImagePdf(recPage, deedPath, {
        onStatus: notify,
        onProgress: progress,
        diagState,
        cfnNumber: card.clerkFileNumber
      });

      if (!deedResult.success) {
        throw new Error(
          deedResult.reason ||
            `Failed to download Document Image PDF for CFN ${card.clerkFileNumber}.`
        );
      }

      trackCreatedFile(deedPath);
      cfnRecords.push({
        clerkFileNumber: card.clerkFileNumber,
        sanitizedCfn,
        deedDownloaded: true,
        deedFilename,
        deedPath,
        captureMethod: deedResult.captureMethod,
        card,
        cfnDetails,
        parties
      });
    } catch (innerErr) {
      loopErrorThrown = true;
      throw innerErr;
    } finally {
      if (!loopErrorThrown) {
        if (openedNewTab) {
          await recPage.close().catch(() => {});
        } else if (i < uniqueCards.length - 1) {
          await clerkPage.goBack({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
          await clerkPage.waitForSelector('.TitleSearchTab', { timeout: 20000 }).catch(() => {});
        }
        setDiag('CFN Card Open', clerkPage);
      }
    }
  }

  const crossCheckMsg = 'Running Cross-Check Verification across PA and Official Records...';
  notify('cross-checking', crossCheckMsg);
  progress(4, crossCheckMsg);
  const verification = buildCrossCheckVerification(baseline, selectedSale, cfnRecords);

  const generatedAt = new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });

  const summaryHtml = renderSummaryHtml({
    baseline,
    selectedSale,
    verification,
    cfnRecords,
    generatedAt
  });

  // Render CFN Summary & Cross-Check Verification HTML to PDF using headless Brave.
  setDiag('PDF Merge', clerkPage);
  const summaryPage = await context.newPage();
  setDiag('PDF Merge', summaryPage);
  let summaryPdfBytes;
  try {
    await summaryPage.setContent(summaryHtml, { waitUntil: 'load' });
    summaryPdfBytes = await summaryPage.pdf({
      format: 'Letter',
      printBackground: true,
      margin: {
        top: '0.4in',
        right: '0.4in',
        bottom: '0.4in',
        left: '0.4in'
      }
    });
  } finally {
    await summaryPage.close().catch(() => {});
    setDiag('PDF Merge', clerkPage || paPage);
  }

  // Merge CFN Summary & Cross-Check PDF pages first, followed by every downloaded Document Image PDF.
  const mergeMsg = 'Merging CFN Summary & Deed PDFs and bundling address folder...';
  notify('merging-pdf', mergeMsg);
  progress(5, mergeMsg);
  const mergedPdf = await PDFDocument.create();
  const summaryDoc = await PDFDocument.load(summaryPdfBytes);
  const summaryPages = await mergedPdf.copyPages(summaryDoc, summaryDoc.getPageIndices());
  for (const p of summaryPages) {
    mergedPdf.addPage(p);
  }

  for (const rec of cfnRecords) {
    const deedBytes = fs.readFileSync(rec.deedPath);
    const deedDoc = await PDFDocument.load(deedBytes, { ignoreEncryption: true });
    const deedPages = await mergedPdf.copyPages(deedDoc, deedDoc.getPageIndices());
    for (const p of deedPages) {
      mergedPdf.addPage(p);
    }
  }

  const officialRecordFilename = `${sanitizedAddress} - Official Record.pdf`;
  const officialRecordPath = path.join(targetDir, officialRecordFilename);

  const mergedBytes = await mergedPdf.save();
  fs.writeFileSync(officialRecordPath, mergedBytes);
  trackCreatedFile(officialRecordPath);

  if (clerkPage && clerkPage !== paPage) {
    await clerkPage.close().catch(() => {});
  }

  return {
    officialRecordFilename,
    officialRecordPath,
    mergedPageCount: mergedPdf.getPageCount(),
    matchedCardCount: matchedCards.length,
    uniqueCfnCount: uniqueCards.length,
    verification,
    cfnRecords: cfnRecords.map((r) => ({
      clerkFileNumber: r.clerkFileNumber,
      sanitizedCfn: r.sanitizedCfn,
      deedDownloaded: true,
      deedFilename: r.deedFilename,
      deedPath: r.deedPath,
      captureMethod: r.captureMethod,
      card: r.card || null,
      cfnDetails: r.cfnDetails,
      parties: r.parties
    }))
  };
}

module.exports = {
  runOfficialRecordsProcess,
  extractLegalTokens,
  doesLegalMatch,
  sanitizeCfnFilename,
  buildCrossCheckVerification,
  parseBookAndPage,
  waitForSearchResultsTerminalState
};
