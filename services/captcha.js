const crypto = require('crypto');

const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SVG_TTL_MS = 5 * 60 * 1000;
const MAX_ACTIVE_CHALLENGES = 5000;
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const svgChallenges = new Map();

function getCaptchaConfig() {
  const siteKey = String(process.env.TURNSTILE_SITE_KEY || '').trim();
  const secretKey = String(process.env.TURNSTILE_SECRET_KEY || '').trim();
  return {
    mode: siteKey && secretKey ? 'turnstile' : 'svg',
    siteKey,
    secretKey
  };
}

function hashAnswer(value) {
  return crypto
    .createHash('sha256')
    .update(String(value || '').trim().toUpperCase(), 'utf8')
    .digest();
}

function pruneSvgChallenges(nowMs = Date.now()) {
  for (const [id, entry] of svgChallenges.entries()) {
    if (entry.expiresAt <= nowMs) {
      svgChallenges.delete(id);
    }
  }
  while (svgChallenges.size >= MAX_ACTIVE_CHALLENGES) {
    const oldestKey = svgChallenges.keys().next().value;
    if (!oldestKey) break;
    svgChallenges.delete(oldestKey);
  }
}

function generateChallengeCode(length = 5) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += CAPTCHA_ALPHABET[bytes[i] & 31];
  }
  return out;
}

function buildSvgMarkup(code) {
  const width = 188;
  const height = 56;
  const chars = code.split('');

  const lineColors = ['#C595BC', '#7C3AED', '#94A3B8'];
  const textColors = ['#E5C8DF', '#A5B4FC', '#F1F5F9', '#C4B5FD'];

  const decoys = [];
  for (let i = 0; i < 4; i += 1) {
    const y1 = 10 + ((crypto.randomBytes(1)[0] % 36));
    const y2 = 10 + ((crypto.randomBytes(1)[0] % 36));
    const cy = 4 + ((crypto.randomBytes(1)[0] % 48));
    const stroke = lineColors[i % lineColors.length];
    decoys.push(
      `<path d="M 4 ${y1} Q ${Math.round(width / 2)} ${cy} ${width - 4} ${y2}" fill="none" stroke="${stroke}" stroke-width="1.35" stroke-opacity="0.45" />`
    );
  }

  for (let i = 0; i < 14; i += 1) {
    const r = crypto.randomBytes(3);
    const cx = 8 + (r[0] % (width - 16));
    const cy = 6 + (r[1] % (height - 12));
    const radius = 1 + (r[2] % 2);
    decoys.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="#C595BC" fill-opacity="0.28" />`);
  }

  const glyphs = chars.map((ch, idx) => {
    const rnd = crypto.randomBytes(3);
    const x = 24 + idx * 32 + ((rnd[0] % 5) - 2);
    const y = 36 + ((rnd[1] % 9) - 4);
    const angle = (rnd[2] % 25) - 12;
    const fill = textColors[idx % textColors.length];
    return `<text x="${x}" y="${y}" transform="rotate(${angle} ${x} ${y})" fill="${fill}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="26" font-weight="700" letter-spacing="1">${ch}</text>`;
  });

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Security verification code">`,
    '<defs><linearGradient id="capBg" x1="0%" y1="0%" x2="100%" y2="100%">',
    '<stop offset="0%" stop-color="#17131B"/>',
    '<stop offset="100%" stop-color="#221A29"/>',
    '</linearGradient></defs>',
    `<rect width="${width}" height="${height}" rx="12" fill="url(#capBg)" stroke="rgba(197,149,188,0.35)" stroke-width="1"/>`,
    ...decoys,
    ...glyphs,
    '</svg>'
  ].join('');
}

function issueCaptcha() {
  const cfg = getCaptchaConfig();
  if (cfg.mode === 'turnstile') {
    return {
      mode: 'turnstile',
      siteKey: cfg.siteKey
    };
  }

  pruneSvgChallenges();
  const code = generateChallengeCode(5);
  const captchaId = crypto.randomUUID();
  svgChallenges.set(captchaId, {
    codeHash: hashAnswer(code),
    expiresAt: Date.now() + SVG_TTL_MS
  });

  const svg = buildSvgMarkup(code);
  const imageDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;

  return {
    mode: 'svg',
    captchaId,
    imageDataUrl,
    expiresInSeconds: Math.round(SVG_TTL_MS / 1000)
  };
}

/**
 * Helper for automated tests in this repo to read/verify SVG challenge state safely.
 */
function clearChallenges() {
  svgChallenges.clear();
}

async function verifyCaptcha({
  captchaId = '',
  captchaAnswer = '',
  turnstileToken = '',
  remoteIp = ''
} = {}) {
  const cfg = getCaptchaConfig();

  if (cfg.mode === 'turnstile') {
    const token = String(turnstileToken || '').trim();
    if (!token) {
      return {
        ok: false,
        error: 'CAPTCHA_REQUIRED',
        message: 'Please complete the CAPTCHA challenge.'
      };
    }

    try {
      const body = new URLSearchParams();
      body.set('secret', cfg.secretKey);
      body.set('response', token);
      if (remoteIp && remoteIp !== 'unknown') {
        body.set('remoteip', remoteIp);
      }

      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(10000)
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success === true) {
        return { ok: true };
      }
      return {
        ok: false,
        error: 'CAPTCHA_FAILED',
        message: 'CAPTCHA verification failed. Please try again.'
      };
    } catch {
      return {
        ok: false,
        error: 'CAPTCHA_UNAVAILABLE',
        message: 'Unable to verify CAPTCHA right now. Please try again.'
      };
    }
  }

  const id = String(captchaId || '').trim();
  const answer = String(captchaAnswer || '').trim().toUpperCase();

  if (!id || !answer) {
    if (id) svgChallenges.delete(id);
    return {
      ok: false,
      error: 'CAPTCHA_REQUIRED',
      message: 'Please enter the security code shown in the image.'
    };
  }

  const entry = svgChallenges.get(id);
  svgChallenges.delete(id); // Always single-use

  if (!entry || entry.expiresAt <= Date.now()) {
    return {
      ok: false,
      error: 'CAPTCHA_EXPIRED',
      message: 'Security code expired. Please refresh and try again.'
    };
  }

  const actualHash = hashAnswer(answer);
  const match =
    actualHash.length === entry.codeHash.length &&
    crypto.timingSafeEqual(actualHash, entry.codeHash);

  if (!match) {
    return {
      ok: false,
      error: 'CAPTCHA_FAILED',
      message: 'Incorrect security code. Please try again.'
    };
  }

  return { ok: true };
}

module.exports = {
  getCaptchaConfig,
  issueCaptcha,
  verifyCaptcha,
  clearChallenges
};
