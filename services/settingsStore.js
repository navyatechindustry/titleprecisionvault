const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

let writeChain = Promise.resolve();
let settingsState = {
  version: 1,
  whatsappAutoSend: false,
  updatedAt: null
};

function getEnvAutoSendDefault() {
  return String(process.env.WHATSAPP_AUTO_SEND || '').trim().toLowerCase() === 'true';
}

function writeAtomicSync(nextState) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmpFile = `${SETTINGS_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tmpFile, SETTINGS_FILE);
}

function persistAsync() {
  const snapshot = JSON.parse(JSON.stringify(settingsState));
  writeChain = writeChain
    .then(() => {
      writeAtomicSync(snapshot);
    })
    .catch((err) => {
      console.error('[settingsStore] Atomic write failed:', err);
    });
  return writeChain;
}

/**
 * Initialize data/settings.json safely, seeding defaults from process.env on first boot.
 */
function initSettingsStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const envDefault = getEnvAutoSendDefault();

  if (!fs.existsSync(SETTINGS_FILE)) {
    settingsState = {
      version: 1,
      whatsappAutoSend: envDefault,
      updatedAt: new Date().toISOString()
    };
    writeAtomicSync(settingsState);
    return { ...settingsState };
  }

  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.whatsappAutoSend === 'boolean') {
      settingsState = {
        version: 1,
        whatsappAutoSend: parsed.whatsappAutoSend,
        updatedAt: parsed.updatedAt || null
      };
    } else {
      settingsState = {
        version: 1,
        whatsappAutoSend: envDefault,
        updatedAt: new Date().toISOString()
      };
      writeAtomicSync(settingsState);
    }
  } catch (err) {
    console.error('[settingsStore] Failed to parse settings.json; resetting defaults:', err.message);
    settingsState = {
      version: 1,
      whatsappAutoSend: envDefault,
      updatedAt: new Date().toISOString()
    };
    writeAtomicSync(settingsState);
  }

  return { ...settingsState };
}

function getWhatsAppAutoSend() {
  return Boolean(settingsState.whatsappAutoSend);
}

/**
 * Persist Auto-WhatsApp enabled state to data/settings.json.
 */
async function setWhatsAppAutoSend(enabled) {
  settingsState.whatsappAutoSend = Boolean(enabled);
  settingsState.updatedAt = new Date().toISOString();
  await persistAsync();
  return getWhatsAppAutoSend();
}

module.exports = {
  initSettingsStore,
  getWhatsAppAutoSend,
  setWhatsAppAutoSend,
  SETTINGS_FILE
};
