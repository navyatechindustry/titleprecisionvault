/**
 * Canonical Legal Description Normalization & 3-Tier Matching for Miami-Dade PA vs. Clerk Records.
 */

const KEYWORD_STOP_REGEX = /\b(?:LOT|BLK|UNIT|TRACT|PARCEL|BLDG|SEC|TWP|RGE|SUB|DIV|PB)\b/;

/**
 * Step A: Canonicalize whitespace, punctuation, connectors, abbreviations, and leading zeros.
 * Example: "LOT 65& 132" and "LOTS 65 & 132" both normalize to "LOT 65 & 132".
 */
function normalizeLegalText(str) {
  let text = String(str ?? '').toUpperCase();

  // Convert newlines/tabs to spaces and strip non-decimal periods (keep decimals like 200.000 intact).
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ');

  // Insert a clean space before fractional direction prefixes (e.g. W1/2 -> W 1/2, NW1/4 -> NW 1/4).
  text = text.replace(/\b([NSEW]{1,2})(\d+\/\d+)\b/g, '$1 $2');

  // Normalize connectors (, + &) and surrounding spaces while keeping slashes intact.
  text = text.replace(/[,+]/g, ' & ').replace(/\s*&\s*/g, ' & ');

  // Remove lingering punctuation noise.
  text = text.replace(/[()[\]{};:"'`]/g, ' ').replace(/\s+/g, ' ').trim();

  // Canonicalize Miami-Dade real-estate abbreviations & singular/plural forms.
  text = text
    .replace(/\b(?:LOTS|LTS|LT)\b/g, 'LOT')
    .replace(/\b(?:BLOCKS|BLKS|BLOCK)\b/g, 'BLK')
    .replace(/\b(?:UNITS|UNT|APTS|APT)\b/g, 'UNIT')
    .replace(/\b(?:TRACTS|TRS|TR)\b/g, 'TRACT')
    .replace(/\b(?:PARCELS|PAR)\b/g, 'PARCEL')
    .replace(/\b(?:BUILDINGS|BLDGS)\b/g, 'BLDG')
    .replace(/\bAND\b/g, '&');

  // Collapse repeated '&' connectors and strip leading zeros on standalone integers (LOT 05 -> LOT 5).
  text = text
    .replace(/(?:\s*&\s*){2,}/g, ' & ')
    .replace(/(^|\s)0+(\d+\b)/g, '$1$2');

  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Strip non-parcel lines/segments (LOT SIZE dimensions, OR/COC recording refs, Plat Book refs, 74R-66652)
 * before legal entity extraction so dimension and reference numbers never leak into lots/units.
 */
function stripNonParcelNoiseLines(textOrLines) {
  const rawLines = Array.isArray(textOrLines)
    ? textOrLines.flatMap((l) => String(l ?? '').split(/\r?\n/))
    : String(textOrLines ?? '').split(/\r?\n/);

  const cleanLines = [];
  for (const raw of rawLines) {
    let line = String(raw || '').toUpperCase().replace(/\s+/g, ' ').trim();
    if (!line) continue;

    // Discard full lines that are purely lot dimensions or recording references.
    if (
      /^\s*LOT\s+SIZE\b/i.test(line) ||
      /^\s*(?:OR|ORB|COC|CFN)\s+[0-9]/i.test(line) ||
      /^\s*\d{2,4}\s*R\s*[-]?\s*\d+(?:\s*,\s*GROUP\s*:\s*\d+)?\s*$/i.test(line)
    ) {
      continue;
    }

    // Strip inline LOT SIZE dimensions, OR/PB/PG book-page tokens, and R-file references.
    line = line
      .replace(/\bLOT\s+SIZE\b[^;\n]*/gi, ' ')
      .replace(/\b(?:PLAT\s+BOOK|PB|OR|ORB|PG|PAGE|COC|CFN)\s*[0-9]+(?:\s*[-/]\s*[0-9]+)*/gi, ' ')
      .replace(/\b\d{2,4}\s*R\s*[-]?\s*\d+\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (line) {
      cleanLines.push(line);
    }
  }

  return cleanLines;
}

/**
 * Extract Plat Book-Page tokens (e.g., "PB 20-54" -> "20/54") cleanly before noise stripping.
 */
function extractPlatBookPages(textOrLines) {
  const joined = Array.isArray(textOrLines) ? textOrLines.join(' ') : String(textOrLines ?? '');
  const matches = joined.toUpperCase().match(/\b(?:PB|PLAT\s+BOOK)?\s*(\d+)\s*[-/]\s*(\d+)\b/g) || [];
  const results = new Set();
  for (const m of matches) {
    const parts = m.match(/(\d+)\s*[-/]\s*(\d+)/);
    if (parts) {
      results.add(`${Number(parts[1])}/${Number(parts[2])}`);
    }
  }
  return Array.from(results);
}

/**
 * Expand small integer ranges ("1-3", "1 THRU 3", "1 TO 3") and extract parcel identifiers from a clause.
 */
function parseIdentifierClause(clauseText) {
  let slice = String(clauseText || '').toUpperCase();

  // Strip fractional/directional descriptors (W 1/2, NW 1/4) and filler words so "23 & W 1/2" yields "23".
  slice = slice
    .replace(/\b[NSEW]{1,2}\s+\d+\/\d+\b/g, ' ')
    .replace(/\b\d+\/\d+\b/g, ' ')
    .replace(/\b(?:OF|PT|PART|ALL|LESS|ONLY|IN|PORTION|BEING)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const items = [];
  const seen = new Set();
  const addItem = (val) => {
    let tok = String(val || '').trim();
    if (!tok || tok === '&') return;
    if (/^\d+$/.test(tok)) {
      tok = String(Number(tok));
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      items.push(tok);
    }
  };

  // Expand small pure-integer ranges like 1-3 or 1 THRU 3.
  slice = slice.replace(/\b(\d+)\s*(?:-|THRU|THROUGH|TO)\s*(\d+)\b/g, (_, a, b) => {
    const start = Number(a);
    const end = Number(b);
    if (Number.isInteger(start) && Number.isInteger(end) && end >= start && end - start <= 50) {
      for (let n = start; n <= end; n += 1) {
        addItem(String(n));
      }
      return ' ';
    }
    return `${a} ${b}`;
  });

  const tokens = slice.match(/[A-Z0-9-]+/g) || [];
  for (const t of tokens) {
    const cleaned = t.replace(/^-+|-+$/g, '');
    if (cleaned) addItem(cleaned);
  }

  return items;
}

/**
 * Step B: Extract structured sets (lots, blocks, units, tracts) ignoring dimensions and book-page refs.
 */
function extractLegalEntities(textOrLines) {
  const cleanRawLines = stripNonParcelNoiseLines(textOrLines);
  const cleanNormalizedLines = cleanRawLines.map(normalizeLegalText).filter(Boolean);
  const fullCleanText = cleanNormalizedLines.join(' ');

  const lots = new Set();
  const blocks = new Set();
  const units = new Set();
  const tracts = new Set();

  const targetMap = {
    LOT: lots,
    BLK: blocks,
    UNIT: units,
    TRACT: tracts
  };

  for (const normLine of cleanNormalizedLines) {
    const keywordMatches = Array.from(normLine.matchAll(/\b(LOT|BLK|UNIT|TRACT|PARCEL|BLDG|SEC|TWP|RGE|SUB|DIV|PB)\b/g));
    for (let i = 0; i < keywordMatches.length; i += 1) {
      const match = keywordMatches[i];
      const keyword = match[1];
      const targetSet = targetMap[keyword];
      if (!targetSet) continue;

      const sliceStart = match.index + match[0].length;
      const sliceEnd = i + 1 < keywordMatches.length ? keywordMatches[i + 1].index : normLine.length;
      const clause = normLine.slice(sliceStart, sliceEnd).trim();
      if (!clause) continue;

      for (const item of parseIdentifierClause(clause)) {
        targetSet.add(item);
      }
    }
  }

  return {
    lots: Array.from(lots),
    blocks: Array.from(blocks),
    units: Array.from(units),
    tracts: Array.from(tracts),
    cleanNormalizedLines,
    cleanFullText: fullCleanText
  };
}

/**
 * Backwards-compatible helper returning formatted entity tokens (used on PA baseline metadata).
 */
function extractLegalTokens(lines) {
  const entities = extractLegalEntities(lines);
  const tokens = [];
  for (const l of entities.lots) tokens.push(`LOT ${l}`);
  for (const b of entities.blocks) tokens.push(`BLK ${b}`);
  for (const u of entities.units) tokens.push(`UNIT ${u}`);
  for (const t of entities.tracts) tokens.push(`TRACT ${t}`);
  return tokens;
}

/**
 * Compute Damerau-Levenshtein edit distance (treats adjacent char transpositions like LTO/LOT as 1 edit).
 */
function damerauLevenshteinDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

function normalizedSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const dist = damerauLevenshteinDistance(a, b);
  return 1 - dist / Math.max(a.length, b.length);
}

/**
 * Extract standalone parcel numbers outside fractions so Levenshtein checks never cross different lot numbers.
 */
function extractComparableNumbers(cleanText) {
  const noFractions = String(cleanText || '')
    .replace(/\b[NSEW]{1,2}\s+\d+\/\d+\b/g, ' ')
    .replace(/\b\d+\/\d+\b/g, ' ');
  return (noFractions.match(/\b\d+[A-Z]?\b/g) || []).map((n) => (/^\d+$/.test(n) ? String(Number(n)) : n));
}

function normalizeAddressForCompare(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeBookPage(value) {
  const match = String(value || '').match(/(\d+)\s*[\/-]\s*(\d+)/);
  if (!match) return String(value || '').trim().toUpperCase();
  return `${Number(match[1])}/${Number(match[2])}`;
}

function tokenizePersonWords(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0 && !['ET', 'AL', 'LE', 'REM', 'TR', 'TRS'].includes(w));
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsWholeSegment(haystack, needle) {
  if (!haystack || !needle) return false;
  if (haystack === needle) return true;
  const re = new RegExp(`(?:^|[^A-Z0-9])${escapeRegex(needle)}(?:$|[^A-Z0-9])`, 'i');
  return re.test(haystack);
}

/**
 * Check if two structured entity objects explicitly disagree on lots, units, blocks, or tracts.
 */
function hasConflictingEntities(paEntities, clerkEntities) {
  const checkDisjoint = (paArr, clerkArr) => {
    if (!paArr.length || !clerkArr.length) return false;
    const paSet = new Set(paArr);
    return !clerkArr.some((item) => paSet.has(item));
  };

  return (
    checkDisjoint(paEntities.lots, clerkEntities.lots) ||
    checkDisjoint(paEntities.units, clerkEntities.units) ||
    checkDisjoint(paEntities.blocks, clerkEntities.blocks) ||
    checkDisjoint(paEntities.tracts, clerkEntities.tracts)
  );
}

/**
 * Normalize PA data input cleanly whether full baseline object or fullLegalDescription payload is passed.
 */
function normalizePaInput(paData) {
  if (paData && paData.fullLegalDescription) {
    return {
      lines: paData.fullLegalDescription.lines || [],
      fullText: paData.fullLegalDescription.fullText || '',
      propertyAddress: paData.propertyAddress || '',
      ownerName: paData.ownerName || ''
    };
  }
  return {
    lines: paData?.lines || [],
    fullText: paData?.fullText || '',
    propertyAddress: paData?.propertyAddress || '',
    ownerName: paData?.ownerName || ''
  };
}

function areEntitySetsEqual(aArr, bArr) {
  const a = Array.from(new Set(aArr || [])).sort();
  const b = Array.from(new Set(bArr || [])).sort();
  return a.length > 0 && a.length === b.length && a.every((v, idx) => v === b[idx]);
}

function hasSubsetOrSupersetOverlap(paArr, clerkArr) {
  if (!paArr.length || !clerkArr.length) return false;
  const paSet = new Set(paArr);
  const clerkSet = new Set(clerkArr);
  return clerkArr.every((item) => paSet.has(item)) || paArr.every((item) => clerkSet.has(item));
}

function doOptionalSetsConflict(paArr, clerkArr) {
  if (!paArr.length || !clerkArr.length) return false;
  const paSet = new Set(paArr);
  return !clerkArr.some((item) => paSet.has(item));
}

/**
 * Step C: 3-Tier Strict Clerk Card Matcher returning { matched, matchTier, confidence, reason }.
 * Priority 1: Exact Lot-Set Match (lots/units/blocks sets equal).
 * Priority 2 (when allowMultiLot=true): Combined Multi-Lot subset/superset overlap (no conflicting numbers).
 * Priority 3 (when allowFallback=true): Address/Book-Page fallback ONLY when no lot/unit numbers conflict.
 */
function matchClerkCard({ paData, card, selectedSale = null, allowMultiLot = true, allowFallback = true }) {
  const pa = normalizePaInput(paData);
  const rawPaLines = (pa.lines || []).map((l) => String(l || '').trim()).filter(Boolean);
  const rawClerkLegal = String(card?.legalDescription || '').trim();

  const paEntities = extractLegalEntities(rawPaLines.length > 0 ? rawPaLines : pa.fullText);
  const clerkEntities = extractLegalEntities(rawClerkLegal);
  const clerkNorm = normalizeLegalText(rawClerkLegal);
  const hasRealClerkLegal = Boolean(clerkNorm && clerkNorm !== 'N/A' && clerkNorm !== 'NONE');

  // Detect explicit entity set mismatches up front (LOT 130 vs LOT 131 never passes any tier).
  const blockConflict = doOptionalSetsConflict(paEntities.blocks, clerkEntities.blocks);
  const tractConflict = doOptionalSetsConflict(paEntities.tracts, clerkEntities.tracts);

  const exactLotsEqual =
    paEntities.lots.length === 0 && clerkEntities.lots.length === 0
      ? null
      : areEntitySetsEqual(paEntities.lots, clerkEntities.lots);
  const exactUnitsEqual =
    paEntities.units.length === 0 && clerkEntities.units.length === 0
      ? null
      : areEntitySetsEqual(paEntities.units, clerkEntities.units);
  const exactTractsEqual =
    paEntities.tracts.length === 0 && clerkEntities.tracts.length === 0
      ? null
      : areEntitySetsEqual(paEntities.tracts, clerkEntities.tracts);

  const exactSetMatches =
    !blockConflict &&
    !tractConflict &&
    (exactLotsEqual === true || exactUnitsEqual === true || (exactLotsEqual === null && exactUnitsEqual === null && exactTractsEqual === true)) &&
    (exactLotsEqual === null || exactLotsEqual === true) &&
    (exactUnitsEqual === null || exactUnitsEqual === true);

  // --- Priority 1: Exact Lot-Set Match (Highest Priority) ---
  if (hasRealClerkLegal && !blockConflict && !tractConflict) {
    const isRawExact =
      rawPaLines.some((l) => l.toUpperCase() === rawClerkLegal.toUpperCase()) &&
      (exactSetMatches || (exactLotsEqual === null && exactUnitsEqual === null));

    if (isRawExact) {
      return {
        matched: true,
        matchTier: 'TIER_1_EXACT',
        confidence: 'EXACT',
        reason: `Exact Lot-Set match between PA and Clerk Legal Description ("${rawClerkLegal}").`
      };
    }

    const tier1StringMatch =
      paEntities.cleanNormalizedLines.some((line) => containsWholeSegment(line, clerkNorm)) ||
      containsWholeSegment(paEntities.cleanFullText, clerkNorm);

    if (exactSetMatches) {
      return {
        matched: true,
        matchTier: tier1StringMatch ? 'TIER_1_NORMALIZED' : 'TIER_1_EXACT_SET',
        confidence: tier1StringMatch ? 'NORMALIZED' : 'STRUCTURAL',
        reason: `Exact Lot/Unit entity set match (${JSON.stringify({
          lots: clerkEntities.lots,
          blocks: clerkEntities.blocks,
          units: clerkEntities.units
        })}).`
      };
    }

    if (tier1StringMatch && exactLotsEqual === null && exactUnitsEqual === null && exactTractsEqual === null) {
      return {
        matched: true,
        matchTier: 'TIER_1_NORMALIZED',
        confidence: 'NORMALIZED',
        reason: `Normalized legal match ("${rawClerkLegal}" -> "${clerkNorm}").`
      };
    }

    // Alphabetic-only keyword typo check (e.g. LTO 53 vs LOT 53) strictly requiring identical extracted number sets.
    const stripNumbersToAlpha = (text) =>
      String(text || '')
        .replace(/\b\d+[A-Z]?\b/g, ' ')
        .replace(/[^A-Z\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const clerkCleanText = clerkEntities.cleanFullText || clerkNorm;
    const clerkNums = Array.from(new Set(extractComparableNumbers(clerkCleanText))).sort();
    const lotOrUnitDisjointConflict =
      doOptionalSetsConflict(paEntities.lots, clerkEntities.lots) ||
      doOptionalSetsConflict(paEntities.units, clerkEntities.units);

    if (clerkCleanText && clerkNums.length > 0 && !lotOrUnitDisjointConflict) {
      const clerkAlpha = stripNumbersToAlpha(clerkCleanText);

      for (const paLine of paEntities.cleanNormalizedLines) {
        const paNums = Array.from(new Set(extractComparableNumbers(paLine))).sort();
        if (paNums.length !== clerkNums.length || !paNums.every((n, idx) => n === clerkNums[idx])) {
          continue;
        }
        const paAlpha = stripNumbersToAlpha(paLine);
        if (paAlpha.length < 3 || clerkAlpha.length < 3) continue;

        const alphaSim = normalizedSimilarity(paAlpha, clerkAlpha);
        const alphaDist = damerauLevenshteinDistance(paAlpha, clerkAlpha);
        if (alphaSim >= 0.85 || alphaDist <= 1) {
          return {
            matched: true,
            matchTier: 'TIER_1_KEYWORD_TYPO',
            confidence: 'STRUCTURAL',
            reason: `Keyword typo-tolerant match (${(alphaSim * 100).toFixed(0)}% keyword similarity with identical parcel numbers [${paNums.join(', ')}]).`
          };
        }
      }
    }
  }

  // --- Priority 2: Multi-Lot Subset / Superset Match (ONLY if NO Exact Lot-Set Match exists on page) ---
  if (allowMultiLot && hasRealClerkLegal && !blockConflict && !tractConflict) {
    const lotOverlap =
      paEntities.lots.length > 0 &&
      clerkEntities.lots.length > 0 &&
      hasSubsetOrSupersetOverlap(paEntities.lots, clerkEntities.lots);
    const unitOverlap =
      paEntities.units.length > 0 &&
      clerkEntities.units.length > 0 &&
      hasSubsetOrSupersetOverlap(paEntities.units, clerkEntities.units);

    const lotDisjoint = doOptionalSetsConflict(paEntities.lots, clerkEntities.lots);
    const unitDisjoint = doOptionalSetsConflict(paEntities.units, clerkEntities.units);

    if ((lotOverlap && !unitDisjoint) || (unitOverlap && !lotDisjoint)) {
      return {
        matched: true,
        matchTier: 'TIER_2_MULTI_LOT',
        confidence: 'STRUCTURAL',
        reason: `Multi-lot subset/superset match (PA lots=${JSON.stringify(paEntities.lots)} vs Clerk lots=${JSON.stringify(
          clerkEntities.lots
        )}).`
      };
    }
  }

  // --- Priority 3: Smart Address Fallback (ONLY when NO conflicting LOT/UNIT/BLOCK numbers exist) ---
  if (allowFallback) {
    if (!hasConflictingEntities(paEntities, clerkEntities)) {
      const paAddr = normalizeAddressForCompare(pa.propertyAddress);
      const cardAddr = normalizeAddressForCompare(card?.address);
      const addressMatches = Boolean(
        paAddr && cardAddr && (paAddr === cardAddr || paAddr.startsWith(cardAddr) || cardAddr.startsWith(paAddr))
      );

      if (addressMatches) {
        const paBookPage = normalizeBookPage(selectedSale?.orBookPage);
        const cardBookPage = normalizeBookPage(card?.recBookPage);
        const bookPageMatches = Boolean(paBookPage && cardBookPage && paBookPage === cardBookPage);

        const paPlats = extractPlatBookPages(rawPaLines);
        const cardPlat = normalizeBookPage(card?.platBookPage);
        const platMatches = Boolean(cardPlat && paPlats.includes(cardPlat));

        const ownerTokens = tokenizePersonWords(pa.ownerName);
        const cardPartySet = new Set(tokenizePersonWords(card?.partyName));
        const ownerTokensMatch =
          ownerTokens.length > 0 && ownerTokens.some((tok) => cardPartySet.has(tok));

        if (bookPageMatches || platMatches || ownerTokensMatch) {
          return {
            matched: true,
            matchTier: 'TIER_3_ADDRESS_FALLBACK',
            confidence: 'ADDRESS_FALLBACK',
            reason: 'Matched via Address & Recording Book/Page due to Legal Description wording difference'
          };
        }
      }
    }
  }

  return {
    matched: false,
    matchTier: 'NONE',
    confidence: 'NONE',
    reason: hasRealClerkLegal
      ? `Clerk Legal Description ("${rawClerkLegal}") LOT/UNIT entities [${clerkEntities.lots.join(',') || clerkEntities.units.join(',') || 'none'}] did not match PA entities [${paEntities.lots.join(',') || paEntities.units.join(',') || 'none'}].`
      : 'Clerk Legal Description was blank and fallback criteria were not met.'
  };
}

/**
 * Score strictly matching Clerk cards sharing an OR Book-Page (tier precision + Address/Folio/Party affinity).
 */
function scoreMatchedCard({ paData, card, matchResult, selectedSale = null }) {
  let score = 0;
  if (matchResult.matchTier === 'TIER_1_EXACT') score += 120;
  else if (matchResult.matchTier === 'TIER_1_NORMALIZED') score += 110;
  else if (matchResult.matchTier?.startsWith('TIER_1_')) score += 100;
  else if (matchResult.matchTier === 'TIER_2_MULTI_LOT') score += 60;
  else if (matchResult.confidence === 'ADDRESS_FALLBACK') score += 20;

  const paAddr = normalizeAddressForCompare(paData?.propertyAddress);
  const cardAddr = normalizeAddressForCompare(card?.address);
  if (paAddr && cardAddr && (paAddr === cardAddr || paAddr.startsWith(cardAddr) || cardAddr.startsWith(paAddr))) {
    score += 40;
  }

  const paFolio = String(paData?.folio || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
  const cardFolio = String(card?.folioNo || '').replace(/[^0-9]/g, '').replace(/^0+/, '');
  if (paFolio && cardFolio && paFolio === cardFolio) {
    score += 50;
  }

  const paBp = normalizeBookPage(selectedSale?.orBookPage);
  const cardBp = normalizeBookPage(card?.recBookPage);
  if (paBp && cardBp && paBp === cardBp) {
    score += 20;
  }

  const ownerTokens = tokenizePersonWords(paData?.ownerName);
  const cardPartyTokens = new Set(tokenizePersonWords(card?.partyName));
  if (ownerTokens.length > 0 && ownerTokens.some((t) => cardPartyTokens.has(t))) {
    score += 10;
  }

  return score;
}

/**
 * Evaluate all cards on a Search Results page in strict priority order:
 * Pass 1: Priority 1 Exact Lot-Set matches only (discards partial/wrong lots).
 * Pass 2: Multi-lot subset/superset matches (only if Pass 1 found 0 matches).
 * Pass 3: Address fallback (only if Passes 1 & 2 found 0 matches and no conflicting lot/unit exists).
 */
function matchClerkCards({ paData, cards = [], selectedSale = null }) {
  const runPass = ({ allowMultiLot, allowFallback }) => {
    const matched = [];
    for (const card of cards) {
      const result = matchClerkCard({ paData, card, selectedSale, allowMultiLot, allowFallback });
      if (result.matched) {
        const score = scoreMatchedCard({ paData, card, matchResult: result, selectedSale });
        matched.push({ ...card, matchResult: result, matchScore: score });
      }
    }
    matched.sort(
      (a, b) =>
        b.matchScore - a.matchScore ||
        (a.domIndex ?? a.index ?? 0) - (b.domIndex ?? b.index ?? 0)
    );
    return matched;
  };

  const pa = normalizePaInput(paData);
  const paEntities = extractLegalEntities(pa.lines.length > 0 ? pa.lines : pa.fullText);
  const hasExplicitTargetParcel = paEntities.lots.length > 0 || paEntities.units.length > 0;

  const pass1Exact = runPass({ allowMultiLot: false, allowFallback: false });
  if (pass1Exact.length > 0) {
    return pass1Exact;
  }

  const pass2MultiLot = runPass({ allowMultiLot: true, allowFallback: false });
  if (pass2MultiLot.length > 0) {
    return pass2MultiLot;
  }

  // Only fall back to Address/Book-Page matching if PA has no explicit target LOT/UNIT numbers.
  if (hasExplicitTargetParcel) {
    return [];
  }

  return runPass({ allowMultiLot: false, allowFallback: true });
}

module.exports = {
  normalizeLegalText,
  extractLegalEntities,
  extractLegalTokens,
  extractPlatBookPages,
  matchClerkCard,
  matchClerkCards
};
