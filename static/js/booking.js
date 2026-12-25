/**
 * SOKO R-01 — Dual-Mode rezervacija (FastAPI API + HMAC-SHA256 / Statični Demo fallback)
 * Automatski proverava ./api/health i sinhronizuje aktivnu konfiguraciju motocikla.
 */

import {
  getState,
  setState,
  subscribe,
  FINISH_LABELS,
  MODE_LABELS,
  SESSION_LABELS,
} from './config-store.js';
import {
  NOTES_MAX_LENGTH,
  validateBookingPayload,
  validateBookingCode,
  validateSignatureHex,
} from './validation.js';
import {
  computeSha256Hex,
  bookingRateLimiter,
  updateRateLimiterDisplay,
} from './security-vault.js';

/**
 * Detektuje da li je live FastAPI server aktivan bez bucnih konzolnih gresaka.
 */
export async function detectRuntimeMode() {
  const protocol = window.location.protocol;
  const host = window.location.hostname.toLowerCase();
  if (protocol === 'file:' || host.endsWith('.github.io')) {
    setState({ demoMode: true, apiVersion: null });
    return false;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch('./api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = await res.json();
      if (data && data.ok === true && data.mode === 'api') {
        setState({ demoMode: false, apiVersion: data.version || '1.0.0' });
        return true;
      }
    }
  } catch (_err) {
    // Ocekivano u staticnom okruzenju bez backend servera
  } finally {
    window.clearTimeout(timer);
  }

  setState({ demoMode: true, apiVersion: null });
  return false;
}

export function initBooking() {
  const form = document.getElementById('booking-form');
  if (!form) return;

  const fullNameInput = document.getElementById('booking-fullname');
  const emailInput = document.getElementById('booking-email');
  const phoneInput = document.getElementById('booking-phone');
  const sessionInput = document.getElementById('booking-session');
  const dateInput = document.getElementById('booking-date');
  const notesInput = document.getElementById('booking-notes');
  const notesCounter = document.getElementById('booking-notes-counter');
  const consentInput = document.getElementById('booking-consent');
  const honeypotInput = document.getElementById('booking-website');
  const submitBtn = document.getElementById('booking-submit-btn');
  const statusBox = document.getElementById('booking-form-status');

  const modeBanner = document.getElementById('booking-mode-banner');
  const modeBannerText = document.getElementById('booking-mode-text');
  const btnFillDemo = document.getElementById('btn-fill-demo');
  const shieldPill = document.getElementById('open-security-drawer');

  // Traka zive sinhronizacije konfiguracije
  const syncFinishEl = document.getElementById('sync-finish');
  const syncModeEl = document.getElementById('sync-mode');
  const syncMassEl = document.getElementById('sync-mass');
  const syncPreloadEl = document.getElementById('sync-preload');
  const syncReboundEl = document.getElementById('sync-rebound');
  const syncSprocketEl = document.getElementById('sync-sprocket');

  // Digitalna propusnica i verifikator
  const passBadge = document.getElementById('pass-status-badge');
  const passEmpty = document.getElementById('pass-empty-note');
  const passCard = document.getElementById('pass-card');
  const passCodeEl = document.getElementById('pass-code');
  const passTimeEl = document.getElementById('pass-time');
  const passConfigEl = document.getElementById('pass-config');
  const passShaEl = document.getElementById('pass-sha');
  const passSigEl = document.getElementById('pass-sig');
  const btnCopySig = document.getElementById('btn-copy-sig');

  const verifyForm = document.getElementById('verify-pass-form');
  const verifyCodeInput = document.getElementById('verify-code');
  const verifySigInput = document.getElementById('verify-sig');
  const verifyResultEl = document.getElementById('verify-result');

  let formStartedAtMs = Date.now();
  let lastIssuedPass = null;

  const fieldErrorMap = {
    full_name: { input: fullNameInput, err: document.getElementById('err-fullname') },
    email: { input: emailInput, err: document.getElementById('err-email') },
    phone: { input: phoneInput, err: document.getElementById('err-phone') },
    session_type: { input: sessionInput, err: document.getElementById('err-session') },
    preferred_date: { input: dateInput, err: document.getElementById('err-date') },
    notes: { input: notesInput, err: document.getElementById('err-notes') },
    consent: { input: consentInput, err: document.getElementById('err-consent') },
  };

  function clearFieldErrors() {
    for (const item of Object.values(fieldErrorMap)) {
      if (item.input) item.input.removeAttribute('aria-invalid');
      if (item.err) item.err.textContent = '';
    }
  }

  function showFieldErrors(errors) {
    let firstInvalid = null;
    for (const [key, msg] of Object.entries(errors)) {
      const target = fieldErrorMap[key];
      if (!target) continue;
      if (target.input) {
        target.input.setAttribute('aria-invalid', 'true');
        if (!firstInvalid) firstInvalid = target.input;
      }
      if (target.err) {
        target.err.textContent = msg;
      }
    }
    if (firstInvalid && typeof firstInvalid.focus === 'function') {
      firstInvalid.focus();
    }
  }

  function setFormStatus(message, type) {
    if (!statusBox) return;
    if (!message) {
      statusBox.hidden = true;
      statusBox.textContent = '';
      statusBox.className = 'form-status';
      return;
    }
    statusBox.hidden = false;
    statusBox.textContent = message;
    statusBox.className =
      type === 'error' ? 'form-status form-status--error' : 'form-status form-status--success';
  }

  function syncSummaryBar(cfg) {
    const fin = FINISH_LABELS[cfg.finish] ? FINISH_LABELS[cfg.finish].name : cfg.finish;
    const mode = MODE_LABELS[cfg.ridingMode] || cfg.ridingMode;
    if (syncFinishEl) syncFinishEl.textContent = fin;
    if (syncModeEl) syncModeEl.textContent = mode;
    if (syncMassEl) syncMassEl.textContent = `${cfg.riderMassKg} kg`;
    if (syncPreloadEl) syncPreloadEl.textContent = `${cfg.preloadMm} mm`;
    if (syncReboundEl) syncReboundEl.textContent = `${cfg.reboundClicks}`;
    if (syncSprocketEl) syncSprocketEl.textContent = `${cfg.rearSprocket}T`;
  }

  function syncModeUI(cfg) {
    if (shieldPill) {
      shieldPill.setAttribute('data-mode', cfg.demoMode ? 'demo' : 'api');
    }
    if (modeBanner) {
      modeBanner.setAttribute('data-mode', cfg.demoMode ? 'demo' : 'api');
    }
    if (modeBannerText) {
      modeBannerText.textContent = cfg.demoMode
        ? 'Simulacioni demo režim — podaci se ne šalju na eksterni server; ne unosite stvarne lične podatke. Validacija, SHA-256 demo propusnica i lokalni Web Crypto Rider Trezor rade u pregledaču.'
        : 'Povezan bezbedan API server — svaka rezervacija se čuva u SQLite bazi i izdaje kriptografski potpisana HMAC-SHA256 digitalna propusnica.';
    }
    if (btnFillDemo) {
      btnFillDemo.hidden = !cfg.demoMode;
    }
    if (submitBtn) {
      submitBtn.textContent = cfg.demoMode
        ? 'Generiši demo propusnicu'
        : 'Pošalji rezervaciju';
    }
  }

  function renderIssuedPass(passData, isDemo) {
    lastIssuedPass = { ...passData, isDemo };
    if (passEmpty) passEmpty.hidden = true;
    if (passCard) passCard.hidden = false;
    if (passBadge) {
      passBadge.textContent = isDemo ? 'Lokalni SHA-256 (Demo)' : 'HMAC-SHA256 Potpisano';
      passBadge.className = isDemo
        ? 'status-badge status-badge--warn'
        : 'status-badge status-badge--ok';
    }
    if (passCodeEl) passCodeEl.textContent = passData.booking_code;
    if (passTimeEl) passTimeEl.textContent = passData.created_at_utc;
    if (passConfigEl) {
      const fin = FINISH_LABELS[passData.finish]?.name || passData.finish;
      const mode = MODE_LABELS[passData.riding_mode] || passData.riding_mode;
      const ses = SESSION_LABELS[passData.session_type] || passData.session_type;
      passConfigEl.textContent = `${fin} · ${mode} · ${ses}`;
    }
    if (passShaEl) passShaEl.textContent = passData.payload_sha256;
    if (passSigEl) passSigEl.textContent = passData.signature_hmac;

    if (verifyCodeInput) verifyCodeInput.value = passData.booking_code;
    if (verifySigInput) verifySigInput.value = passData.signature_hmac;
  }

  if (notesInput && notesCounter) {
    const updateCounter = () => {
      notesCounter.textContent = `${notesInput.value.length} / ${NOTES_MAX_LENGTH}`;
    };
    notesInput.addEventListener('input', updateCounter);
    updateCounter();
  }

  if (btnFillDemo) {
    btnFillDemo.addEventListener('click', () => {
      if (fullNameInput) fullNameInput.value = 'Demo Vozač';
      if (emailInput) emailInput.value = 'demo.vozac@example.com';
      if (phoneInput) phoneInput.value = '+381 60 123 4567';
      if (sessionInput) sessionInput.value = 'studio-presentation';
      if (dateInput) dateInput.value = '2027-04-15';
      if (notesInput) {
        notesInput.value = 'Demonstracioni unos: želim proveru podešavanja šasije i lančanika.';
        if (notesCounter) {
          notesCounter.textContent = `${notesInput.value.length} / ${NOTES_MAX_LENGTH}`;
        }
      }
      if (consentInput) consentInput.checked = true;
      clearFieldErrors();
      setFormStatus('', '');
    });
  }

  if (btnCopySig) {
    btnCopySig.addEventListener('click', async () => {
      if (!lastIssuedPass) return;
      try {
        await navigator.clipboard.writeText(lastIssuedPass.signature_hmac);
        btnCopySig.textContent = 'Kopirano';
        window.setTimeout(() => {
          btnCopySig.textContent = 'Kopiraj potpis';
        }, 1600);
      } catch (_err) {
        btnCopySig.textContent = 'Nije podržano';
      }
    });
  }

  // Slanje forme rezervacije
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    clearFieldErrors();
    setFormStatus('', '');

    // Honeypot provera na klijentu
    if (honeypotInput && honeypotInput.value.trim() !== '') {
      setFormStatus('Zahtev nije mogao biti obrađen.', 'error');
      return;
    }

    const rate = bookingRateLimiter.consume();
    updateRateLimiterDisplay();
    if (!rate.allowed) {
      setFormStatus(
        `Prekoračen je lokalni limit zahteva. Pokušajte ponovo za ${rate.retryAfterSec} s.`,
        'error'
      );
      return;
    }

    const cfg = getState();
    const rawPayload = {
      full_name: fullNameInput ? fullNameInput.value : '',
      email: emailInput ? emailInput.value : '',
      phone: phoneInput ? phoneInput.value : '',
      session_type: sessionInput ? sessionInput.value : 'studio-presentation',
      preferred_date: dateInput ? dateInput.value : '',
      finish: cfg.finish,
      riding_mode: cfg.ridingMode,
      rider_mass_kg: cfg.riderMassKg,
      preload_mm: cfg.preloadMm,
      rebound_clicks: cfg.reboundClicks,
      rear_sprocket: cfg.rearSprocket,
      notes: notesInput ? notesInput.value : '',
      consent: Boolean(consentInput && consentInput.checked),
      website: honeypotInput ? honeypotInput.value : '',
      client_elapsed_ms: Math.max(0, Date.now() - formStartedAtMs),
      form_started_at: formStartedAtMs / 1000,
    };

    const validation = validateBookingPayload(rawPayload);
    if (!validation.valid) {
      showFieldErrors(validation.errors);
      setFormStatus('Proverite označena polja u formularu i ispravite greške.', 'error');
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('is-loading');
    }

    try {
      if (cfg.demoMode) {
        // Transparentni Demo rezim — lokalni SHA-256 bez slanja podataka na server
        const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
        const dateCompact = nowIso.slice(0, 10).replace(/-/g, '');
        const canonical = JSON.stringify({
          finish: validation.cleaned.finish,
          preload_mm: validation.cleaned.preload_mm,
          rear_sprocket: validation.cleaned.rear_sprocket,
          rebound_clicks: validation.cleaned.rebound_clicks,
          rider_mass_kg: validation.cleaned.rider_mass_kg,
          riding_mode: validation.cleaned.riding_mode,
          session_type: validation.cleaned.session_type,
          timestamp: nowIso,
        });
        const payloadSha = await computeSha256Hex(canonical);
        const codeSuffix = payloadSha.slice(0, 6).toUpperCase();
        const bookingCode = `SOKO-${dateCompact}-${codeSuffix}`;
        const demoSig = await computeSha256Hex(`DEMO|${bookingCode}|${nowIso}|${payloadSha}`);

        renderIssuedPass(
          {
            booking_code: bookingCode,
            created_at_utc: nowIso,
            finish: validation.cleaned.finish,
            riding_mode: validation.cleaned.riding_mode,
            session_type: validation.cleaned.session_type,
            payload_sha256: payloadSha,
            signature_hmac: demoSig,
          },
          true
        );

        setFormStatus(
          'Validacija uspešna (Statični Demo režim): izdata je lokalna SHA-256 demo propusnica. Podaci nisu napustili pregledač.',
          'success'
        );
        formStartedAtMs = Date.now();
      } else {
        // Puni API rezim
        const res = await fetch('./api/bookings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(rawPayload),
        });
        const data = await res.json().catch(() => ({}));

        if (res.status === 201 && data.ok && data.pass) {
          renderIssuedPass(data.pass, false);
          setFormStatus(
            data.message || 'Rezervacija je uspešno zabeležena i potpisana (HMAC-SHA256).',
            'success'
          );
          formStartedAtMs = Date.now();
        } else if (res.status === 422 && data.errors) {
          showFieldErrors(data.errors);
          setFormStatus('Server je odbio unos — proverite označena polja.', 'error');
        } else if (res.status === 429) {
          setFormStatus('Previše zahteva u kratkom roku. Sačekajte trenutak pa pokušajte ponovo.', 'error');
        } else {
          setFormStatus(
            data.error || 'Došlo je do greške pri obradi rezervacije. Pokušajte ponovo.',
            'error'
          );
        }
      }
    } catch (_err) {
      setFormStatus('Mrežna greška pri komunikaciji sa serverom.', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove('is-loading');
      }
    }
  });

  // Verifikacija digitalne propusnice
  if (verifyForm) {
    verifyForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const code = verifyCodeInput ? verifyCodeInput.value.trim() : '';
      const sig = verifySigInput ? verifySigInput.value.trim() : '';

      if (!validateBookingCode(code) || !validateSignatureHex(sig)) {
        if (verifyResultEl) {
          verifyResultEl.textContent =
            'ODBIJENO: Kod mora biti u formatu SOKO-GGGGMMDD-XXXXXX, a potpis 64 hex znaka.';
          verifyResultEl.className = 'vault-msg is-err';
        }
        return;
      }

      const cfg = getState();
      if (cfg.demoMode) {
        const match =
          lastIssuedPass &&
          lastIssuedPass.booking_code === code &&
          lastIssuedPass.signature_hmac === sig;
        if (verifyResultEl) {
          verifyResultEl.textContent = match
            ? 'POTVRĐENO (Lokalni Demo SHA-256 otisak odgovara izdatoj propusnici).'
            : 'ODBIJENO: Propusnica ne odgovara aktivnom lokalnom demo zapisu.';
          verifyResultEl.className = match ? 'vault-msg is-ok' : 'vault-msg is-err';
        }
        return;
      }

      try {
        const res = await fetch('./api/bookings/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ booking_code: code, signature_hmac: sig }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.valid === true) {
          if (verifyResultEl) {
            const fin = FINISH_LABELS[data.finish]?.name || data.finish;
            const mode = MODE_LABELS[data.riding_mode] || data.riding_mode;
            verifyResultEl.textContent = `POTVRĐENO (Validan HMAC-SHA256): ${data.booking_code} · ${fin} · ${mode}`;
            verifyResultEl.className = 'vault-msg is-ok';
          }
        } else if (verifyResultEl) {
          verifyResultEl.textContent = 'ODBIJENO: Nevažeća ili nepoznata digitalna propusnica.';
          verifyResultEl.className = 'vault-msg is-err';
        }
      } catch (_err) {
        if (verifyResultEl) {
          verifyResultEl.textContent = 'Greška pri proveri propusnice na serveru.';
          verifyResultEl.className = 'vault-msg is-err';
        }
      }
    });
  }

  subscribe((nextState) => {
    syncSummaryBar(nextState);
    syncModeUI(nextState);
  });

  syncSummaryBar(getState());
  syncModeUI(getState());
}
