/**
 * SOKO R-01 — Kriptografski Rider Trezor (Web Crypto PBKDF2 + AES-GCM + SHA-256),
 * klijentski klizni rate-limiter i „Stit & Integritet“ bezbednosni inspektor.
 */

import { getState, setState, subscribe, getSerializableSetup } from './config-store.js';
import {
  sanitizeTextForHtml,
  validateFinish,
  validateRidingMode,
  validateSurface,
  validateIntRange,
  RANGES,
} from './validation.js';

const VAULT_STORAGE_KEY = 'soko_r01_vault_v1';
const PBKDF2_ITERATIONS = 210000;

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function base64ToBytes(b64) {
  const binary = window.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(buffer) {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeSha256Hex(text) {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  if (window.crypto && window.crypto.subtle) {
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return bytesToHex(digest);
  }
  // Deterministicki fallback samo za ne-HTTPS kontekste bez SubtleCrypto
  let h = 2166136261;
  for (let i = 0; i < data.length; i += 1) {
    h ^= data[i];
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0').repeat(8);
}

async function deriveAesKey(passphrase, saltBytes) {
  const encoder = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Klijentski klizni rate-limiter (max 10 pokusaja rezervacije u 60s)
 */
export class ClientRateLimiter {
  constructor(limit = 10, windowMs = 60000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.timestamps = [];
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) {
      this.timestamps.shift();
    }
  }

  getRemaining() {
    const now = Date.now();
    this._prune(now);
    return Math.max(0, this.limit - this.timestamps.length);
  }

  consume() {
    const now = Date.now();
    this._prune(now);
    if (this.timestamps.length >= this.limit) {
      const retrySec = Math.max(1, Math.ceil((this.windowMs - (now - this.timestamps[0])) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec: retrySec };
    }
    this.timestamps.push(now);
    return { allowed: true, remaining: Math.max(0, this.limit - this.timestamps.length), retryAfterSec: 0 };
  }
}

export const bookingRateLimiter = new ClientRateLimiter(10, 60000);

export function updateRateLimiterDisplay() {
  const remaining = bookingRateLimiter.getRemaining();
  const countEl = document.getElementById('sec-rate-count');
  const meterEl = document.getElementById('sec-rate-meter');
  if (countEl) {
    countEl.textContent = `${remaining} / ${bookingRateLimiter.limit} dostupno`;
  }
  if (meterEl) {
    meterEl.setAttribute('value', String(remaining));
  }
}

export function initSecurityVault({ openFocusTrap, closeFocusTrap } = {}) {
  const vaultPinInput = document.getElementById('vault-pin');
  const btnVaultSave = document.getElementById('btn-vault-save');
  const btnVaultUnlock = document.getElementById('btn-vault-unlock');
  const btnVaultClear = document.getElementById('btn-vault-clear');
  const vaultBadge = document.getElementById('vault-status-badge');
  const vaultHashEl = document.getElementById('vault-integrity-hash');
  const vaultMsgEl = document.getElementById('vault-msg');

  const drawerBackdrop = document.getElementById('security-drawer-backdrop');
  const drawerEl = document.getElementById('security-drawer');
  const btnOpenDrawer = document.getElementById('open-security-drawer');
  const btnFooterDrawer = document.getElementById('footer-open-security');
  const btnCloseDrawer = document.getElementById('close-security-drawer');
  const secModeBadge = document.getElementById('sec-mode-badge');
  const secModeDesc = document.getElementById('sec-mode-desc');
  const secConfigHash = document.getElementById('sec-config-hash');
  const secVaultHash = document.getElementById('sec-vault-hash');
  const secXssInput = document.getElementById('sec-xss-input');
  const btnTestXss = document.getElementById('btn-test-xss');
  const secXssOutput = document.getElementById('sec-xss-output');

  function setVaultMessage(text, kind = 'neutral') {
    if (!vaultMsgEl) return;
    vaultMsgEl.textContent = text;
    vaultMsgEl.classList.toggle('is-ok', kind === 'ok');
    vaultMsgEl.classList.toggle('is-err', kind === 'err');
  }

  function readStoredEnvelope() {
    try {
      const raw = window.localStorage.getItem(VAULT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.v === 1 && parsed.ct && parsed.iv && parsed.salt && parsed.sha256) {
        return parsed;
      }
      return null;
    } catch (_err) {
      return null;
    }
  }

  let isVaultUnlocked = false;

  function refreshVaultStatus(unlocked) {
    if (typeof unlocked === 'boolean') {
      isVaultUnlocked = unlocked;
    }
    const env = readStoredEnvelope();
    if (!env) {
      isVaultUnlocked = false;
      if (vaultBadge) {
        vaultBadge.textContent = 'Prazan';
        vaultBadge.className = 'status-badge';
      }
      if (vaultHashEl) vaultHashEl.textContent = 'Nema sačuvanog šifrovanog zapisa.';
      if (secVaultHash) secVaultHash.textContent = 'Trezor je prazan';
      return;
    }

    if (vaultBadge) {
      vaultBadge.textContent = isVaultUnlocked ? 'Otključan' : 'Zaključan (AES-GCM)';
      vaultBadge.className = isVaultUnlocked ? 'status-badge status-badge--ok' : 'status-badge status-badge--warn';
    }
    if (vaultHashEl) {
      vaultHashEl.textContent = `SHA-256: ${env.sha256}`;
    }
    if (secVaultHash) {
      secVaultHash.textContent = `${env.sha256.slice(0, 24)}… (AES-256-GCM)`;
    }
  }

  async function refreshConfigHash() {
    const setupJson = JSON.stringify(getSerializableSetup());
    const hash = await computeSha256Hex(setupJson);
    if (secConfigHash) {
      secConfigHash.textContent = hash;
    }
  }

  function refreshModeUI(cfg) {
    if (secModeBadge) {
      secModeBadge.textContent = cfg.demoMode ? 'STATIČNI DEMO REŽIM' : 'PUNI API REŽIM';
      secModeBadge.className = cfg.demoMode
        ? 'status-badge status-badge--warn'
        : 'status-badge status-badge--ok';
    }
    if (secModeDesc) {
      secModeDesc.textContent = cfg.demoMode
        ? 'Aplikacija radi bez aktivnog servera (statični preview). Rezervacije se ne šalju van pregledača, a Web Crypto Rider Trezor šifruje podešavanje lokalno.'
        : 'Povezan je FastAPI + SQLite backend. Svaka rezervacija prolazi CSRF, 16 KB limit, rate-limit i dobija HMAC-SHA256 potpis.';
    }
  }

  if (btnVaultSave) {
    btnVaultSave.addEventListener('click', async () => {
      if (!window.crypto || !window.crypto.subtle) {
        setVaultMessage('Web Crypto API zahteva bezbedan HTTPS ili localhost kontekst.', 'err');
        return;
      }
      const pin = vaultPinInput ? vaultPinInput.value : '';
      if (pin.length < 6) {
        setVaultMessage('Unesite PIN ili lozinku od najmanje 6 znakova.', 'err');
        if (vaultPinInput) vaultPinInput.focus();
        return;
      }

      try {
        const salt = window.crypto.getRandomValues(new Uint8Array(16));
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const key = await deriveAesKey(pin, salt);
        const payload = JSON.stringify(getSerializableSetup());
        const hashHex = await computeSha256Hex(payload);
        const encrypted = await window.crypto.subtle.encrypt(
          { name: 'AES-GCM', iv },
          key,
          new TextEncoder().encode(payload)
        );

        const envelope = {
          v: 1,
          alg: 'AES-256-GCM',
          kdf: 'PBKDF2-SHA256',
          iter: PBKDF2_ITERATIONS,
          salt: bytesToBase64(salt),
          iv: bytesToBase64(iv),
          ct: bytesToBase64(new Uint8Array(encrypted)),
          sha256: hashHex,
          savedAt: new Date().toISOString(),
        };

        window.localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(envelope));
        if (vaultPinInput) vaultPinInput.value = '';
        refreshVaultStatus(false);
        setVaultMessage('Konfiguracija je uspešno šifrovana (AES-256-GCM) i sačuvana lokalno.', 'ok');
      } catch (_err) {
        setVaultMessage('Greška pri šifrovanju konfiguracije.', 'err');
      }
    });
  }

  if (btnVaultUnlock) {
    btnVaultUnlock.addEventListener('click', async () => {
      const env = readStoredEnvelope();
      if (!env) {
        setVaultMessage('Trezor je prazan — prvo šifrujte i sačuvajte konfiguraciju.', 'err');
        return;
      }
      if (!window.crypto || !window.crypto.subtle) {
        setVaultMessage('Web Crypto API nije dostupan u ovom kontekstu.', 'err');
        return;
      }
      const pin = vaultPinInput ? vaultPinInput.value : '';
      if (pin.length < 6) {
        setVaultMessage('Unesite ispravan PIN (min. 6 znakova) za otključavanje trezora.', 'err');
        if (vaultPinInput) vaultPinInput.focus();
        return;
      }

      try {
        const salt = base64ToBytes(env.salt);
        const iv = base64ToBytes(env.iv);
        const ct = base64ToBytes(env.ct);
        const key = await deriveAesKey(pin, salt);
        const decryptedBuf = await window.crypto.subtle.decrypt(
          { name: 'AES-GCM', iv },
          key,
          ct
        );
        const plaintext = new TextDecoder().decode(decryptedBuf);
        const actualHash = await computeSha256Hex(plaintext);
        if (actualHash !== env.sha256) {
          setVaultMessage('Provera integriteta (SHA-256) nije uspela.', 'err');
          return;
        }

        const parsed = JSON.parse(plaintext);
        // Stroga validacija dekriptovanog sadrzaja pre primene na stanje
        if (
          !validateFinish(parsed.finish).valid ||
          !validateRidingMode(parsed.riding_mode).valid ||
          !validateSurface(parsed.surface).valid ||
          !validateIntRange(parsed.rider_mass_kg, RANGES.rider_mass_kg.min, RANGES.rider_mass_kg.max, 'masa').valid ||
          !validateIntRange(parsed.preload_mm, RANGES.preload_mm.min, RANGES.preload_mm.max, 'preload').valid ||
          !validateIntRange(parsed.rebound_clicks, RANGES.rebound_clicks.min, RANGES.rebound_clicks.max, 'rebound').valid ||
          !validateIntRange(parsed.rear_sprocket, RANGES.rear_sprocket.min, RANGES.rear_sprocket.max, 'lančanik').valid
        ) {
          setVaultMessage('Dekriptovani zapis ne zadovoljava validaciona pravila.', 'err');
          return;
        }

        setState({
          finish: parsed.finish,
          ridingMode: parsed.riding_mode,
          surface: parsed.surface,
          riderMassKg: parsed.rider_mass_kg,
          preloadMm: parsed.preload_mm,
          reboundClicks: parsed.rebound_clicks,
          rearSprocket: parsed.rear_sprocket,
        });
        if (vaultPinInput) vaultPinInput.value = '';
        refreshVaultStatus(true);
        setVaultMessage('Trezor otključan — vaša sačuvana konfiguracija i šasija su učitani.', 'ok');
      } catch (_err) {
        setVaultMessage('Pogrešan PIN ili oštećen zapis — AES-GCM dekripcija odbijena.', 'err');
      }
    });
  }

  if (btnVaultClear) {
    btnVaultClear.addEventListener('click', () => {
      window.localStorage.removeItem(VAULT_STORAGE_KEY);
      if (vaultPinInput) vaultPinInput.value = '';
      refreshVaultStatus(false);
      setVaultMessage('Lokalni Rider Trezor je trajno obrisan iz ovog pregledača.', 'ok');
    });
  }

  // === XSS Sanitizacija Sandbox (bezbedan prikaz iskljucivo preko textContent!) ===
  if (secXssInput && !secXssInput.value) {
    secXssInput.value = '<img src=x onerror=alert(1)>';
  }
  function runXssDemo() {
    if (!secXssInput || !secXssOutput) return;
    const raw = secXssInput.value;
    const escaped = sanitizeTextForHtml(raw);
    secXssOutput.textContent = escaped || '(prazan bezbedan izlaz)';
  }

  if (btnTestXss) {
    btnTestXss.addEventListener('click', runXssDemo);
  }
  runXssDemo();

  // === Otvaranje / Zatvaranje Stit & Integritet fioke ===
  let lastTrigger = null;

  function openDrawer(triggerEl) {
    if (!drawerBackdrop || !drawerEl) return;
    lastTrigger = triggerEl || document.activeElement;
    drawerBackdrop.hidden = false;
    document.body.classList.add('has-modal-open');
    setState({ activeModal: 'security-drawer' });
    if (btnOpenDrawer) btnOpenDrawer.setAttribute('aria-expanded', 'true');
    updateRateLimiterDisplay();
    refreshConfigHash();
    refreshVaultStatus();
    if (typeof openFocusTrap === 'function') {
      openFocusTrap(drawerEl, btnCloseDrawer);
    } else if (btnCloseDrawer) {
      btnCloseDrawer.focus();
    }
  }

  function closeDrawer() {
    if (!drawerBackdrop || drawerBackdrop.hidden) return;
    drawerBackdrop.hidden = true;
    document.body.classList.remove('has-modal-open');
    setState({ activeModal: null });
    if (btnOpenDrawer) btnOpenDrawer.setAttribute('aria-expanded', 'false');
    if (typeof closeFocusTrap === 'function') {
      closeFocusTrap(lastTrigger);
    } else if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
  }

  if (btnOpenDrawer) {
    btnOpenDrawer.addEventListener('click', () => openDrawer(btnOpenDrawer));
  }
  if (btnFooterDrawer) {
    btnFooterDrawer.addEventListener('click', () => openDrawer(btnFooterDrawer));
  }
  if (btnCloseDrawer) {
    btnCloseDrawer.addEventListener('click', closeDrawer);
  }
  if (drawerBackdrop) {
    drawerBackdrop.addEventListener('click', (ev) => {
      if (ev.target === drawerBackdrop) closeDrawer();
    });
  }
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && getState().activeModal === 'security-drawer') {
      closeDrawer();
    }
  });

  subscribe((nextState) => {
    refreshModeUI(nextState);
    refreshConfigHash();
  });

  refreshModeUI(getState());
  refreshVaultStatus(false);
  refreshConfigHash();
  updateRateLimiterDisplay();
}
