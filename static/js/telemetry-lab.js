/**
 * SOKO R-01 — Telemetrijska laboratorija:
 * 1) Tamni Karbon V4 Akusticni Dinamometar + 6-stepeni Quickshifter + Web Audio
 * 2) Laboratorija Nagiba (SVG silueta), Kamov krug trenja, Rider Setup Tuner i HiDPI Canvas Dyno
 */

import { getState, setState, subscribe, MODE_LABELS } from './config-store.js';
import {
  IDLE_RPM,
  REDLINE_RPM,
  LIMITER_RPM,
  createDynoEngineState,
  stepDynoEngine,
  generateDynoCurve,
  computeCorneringMetrics,
  computeSuspensionMetrics,
  computeLongitudinalPerformance,
} from './moto-physics.js';
import { V4AudioSynth } from './audio-v4.js';

const TACH_CIRCUMFERENCE = 471.24; // 240 deg arc on r=112.5
const TACH_MAX_RPM = 15000;
const SHIFT_THRESHOLDS = [9500, 10200, 10800, 11400, 12000, 12500, 13000, 13500, 14000, 14350];

const BALANCE_SR = {
  soft: 'Meko (povećaj preload)',
  optimal: 'Optimalno',
  stiff: 'Tvrdo (smanji preload)',
};

const TRACTION_MESSAGES = {
  nominal: 'Nominalna rezerva prijanjanja — stabilan prolazak kroz krivinu.',
  caution: 'Oprez: približavanje granici prijanjanja pneumatika (85–97%).',
  limit: 'UPOZORENJE: prekoračena granica prijanjanja za izabranu podlogu!',
};

function isTypingTarget(el) {
  if (!el) return false;
  if (el.id === 'dyno-throttle') return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  );
}

export function initTelemetryLab() {
  const dynoSection = document.getElementById('dinamometar');
  const chassisSection = document.getElementById('sasija');
  if (!dynoSection && !chassisSection) {
    return;
  }

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reducedMotionQuery.matches;
  if (typeof reducedMotionQuery.addEventListener === 'function') {
    reducedMotionQuery.addEventListener('change', (ev) => {
      reducedMotion = ev.matches;
    });
  }

  const audio = new V4AudioSynth();
  const engine = createDynoEngineState();
  const controls = {
    throttle: 0,
    sliderThrottle: 0,
    keyThrottle: false,
    braking: false,
  };

  // === DOM elementi Dinamometra ===
  const tachArcFill = document.getElementById('tach-arc-fill');
  const tachNeedleGroup = document.getElementById('tach-needle-group');
  const tachGearText = document.getElementById('tach-gear-text');
  const tachRpmText = document.getElementById('tach-rpm-text');
  const shiftLeds = Array.from(document.querySelectorAll('.shift-led'));
  const tcPill = document.getElementById('dyno-tc-pill');
  const exhaustValEl = document.getElementById('dyno-exhaust-val');
  const exhaustBarFill = document.getElementById('exhaust-bar-fill');

  const kpiSpeed = document.getElementById('dyno-speed');
  const kpiHp = document.getElementById('dyno-hp');
  const kpiNm = document.getElementById('dyno-nm');
  const kpiTemp = document.getElementById('dyno-temp');

  const throttleInput = document.getElementById('dyno-throttle');
  const throttlePctEl = document.getElementById('dyno-throttle-pct');
  const btnGearDown = document.getElementById('btn-gear-down');
  const btnGearUp = document.getElementById('btn-gear-up');
  const btnBrake = document.getElementById('btn-dyno-brake');
  const btnReset = document.getElementById('btn-dyno-reset');
  const btnAudioToggle = document.getElementById('btn-audio-toggle');
  const audioVolInput = document.getElementById('dyno-audio-vol');
  const modeButtons = Array.from(document.querySelectorAll('[data-mode-btn]'));

  // === DOM elementi Laboratorije nagiba & Sasije ===
  const surfaceButtons = Array.from(document.querySelectorAll('[data-surface-btn]'));
  const cornerSpeedInput = document.getElementById('corner-speed-range');
  const cornerRadiusInput = document.getElementById('corner-radius-range');
  const cornerSpeedVal = document.getElementById('corner-speed-val');
  const cornerRadiusVal = document.getElementById('corner-radius-val');

  const leanBikeGroup = document.getElementById('lean-bike-group');
  const leanAngleReadout = document.getElementById('lean-angle-readout');
  const lateralGReadout = document.getElementById('lateral-g-readout');
  const kammVectorLine = document.getElementById('kamm-vector-line');
  const kammVectorDot = document.getElementById('kamm-vector-dot');
  const kammGripReadout = document.getElementById('kamm-grip-readout');
  const tractionBanner = document.getElementById('traction-alert-banner');

  const massInput = document.getElementById('setup-mass');
  const preloadInput = document.getElementById('setup-preload');
  const reboundInput = document.getElementById('setup-rebound');
  const sprocketInput = document.getElementById('setup-sprocket');
  const massValEl = document.getElementById('setup-mass-val');
  const preloadValEl = document.getElementById('setup-preload-val');
  const reboundValEl = document.getElementById('setup-rebound-val');
  const sprocketValEl = document.getElementById('setup-sprocket-val');

  const kpi0100 = document.getElementById('kpi-0-100');
  const kpi0200 = document.getElementById('kpi-0-200');
  const kpiVmax = document.getElementById('kpi-vmax');
  const kpiSag = document.getElementById('kpi-sag');
  const kpiSagBalance = document.getElementById('kpi-sag-balance');

  const dynoCanvas = document.getElementById('dyno-chart');
  const dynoPeakLabel = document.getElementById('dyno-peak-label');
  const btnVerifyPhysics = document.getElementById('btn-verify-physics');
  const serverVerifyMsg = document.getElementById('server-verify-msg');

  // === Quickshifter akcije ===
  function shiftUp() {
    if (engine.gear < 6) {
      engine.gear += 1;
      engine.shiftCutTimer = 0.06;
    }
  }

  function shiftDown() {
    if (engine.gear > 0) {
      engine.gear -= 1;
      engine.shiftCutTimer = 0.04;
      if (engine.rpm > 6500 && audio.enabled) {
        audio.triggerExhaustPop();
      }
    }
  }

  function resetDyno() {
    engine.gear = 0;
    engine.speedMs = 0;
    engine.rpm = IDLE_RPM;
    engine.throttle = 0;
    controls.sliderThrottle = 0;
    controls.keyThrottle = false;
    controls.braking = false;
    if (throttleInput) {
      throttleInput.value = '0';
    }
    if (throttlePctEl) {
      throttlePctEl.textContent = '0%';
    }
  }

  // === Vezivanje dogadjaja Dinamometra ===
  if (throttleInput) {
    throttleInput.addEventListener('input', () => {
      const pct = Number(throttleInput.value) || 0;
      controls.sliderThrottle = pct / 100;
      if (throttlePctEl) {
        throttlePctEl.textContent = `${pct}%`;
      }
    });
  }

  if (btnGearUp) btnGearUp.addEventListener('click', shiftUp);
  if (btnGearDown) btnGearDown.addEventListener('click', shiftDown);
  if (btnReset) btnReset.addEventListener('click', resetDyno);

  if (btnBrake) {
    const startBrake = () => {
      controls.braking = true;
    };
    const endBrake = () => {
      controls.braking = false;
    };
    btnBrake.addEventListener('pointerdown', startBrake);
    btnBrake.addEventListener('pointerup', endBrake);
    btnBrake.addEventListener('pointerleave', endBrake);
    btnBrake.addEventListener('pointercancel', endBrake);
    btnBrake.addEventListener('click', () => {
      // Kratak klik na tastaturi smanjuje brzinu i gasi gas
      controls.sliderThrottle = 0;
      if (throttleInput) throttleInput.value = '0';
      if (throttlePctEl) throttlePctEl.textContent = '0%';
      engine.speedMs = Math.max(0, engine.speedMs - 8);
    });
  }

  if (btnAudioToggle) {
    btnAudioToggle.addEventListener('click', async () => {
      const active = await audio.toggle();
      btnAudioToggle.setAttribute('aria-pressed', active ? 'true' : 'false');
      btnAudioToggle.textContent = active ? 'Utišaj V4 zvuk' : 'Uključi V4 zvuk';
    });
  }

  if (audioVolInput) {
    audioVolInput.addEventListener('input', () => {
      audio.setVolume((Number(audioVolInput.value) || 0) / 100);
    });
  }

  for (const btn of modeButtons) {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-mode-btn');
      if (mode) {
        setState({ ridingMode: mode });
      }
    });
  }

  // Tastaturne precice sa zastitom fokusa u formama i dijalozima
  window.addEventListener('keydown', (ev) => {
    const cfg = getState();
    if (cfg.activeModal !== null) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (isTypingTarget(ev.target)) return;

    const key = ev.key.toLowerCase();
    if (key === 'w') {
      controls.keyThrottle = true;
    } else if (key === 'e' && !ev.repeat) {
      shiftUp();
    } else if (key === 'q' && !ev.repeat) {
      shiftDown();
    } else if (ev.code === 'Space') {
      const target = ev.target;
      const insideDyno = dynoSection && target instanceof Node && dynoSection.contains(target);
      const isInteractiveOutside =
        !insideDyno &&
        target instanceof HTMLElement &&
        (target.tagName === 'BUTTON' || target.tagName === 'A');
      if (isInteractiveOutside) return;
      if (insideDyno) {
        ev.preventDefault();
        controls.braking = true;
      }
    }
  });

  window.addEventListener('keyup', (ev) => {
    const key = ev.key.toLowerCase();
    if (key === 'w') {
      controls.keyThrottle = false;
      if (throttlePctEl) {
        throttlePctEl.textContent = `${Math.round(controls.sliderThrottle * 100)}%`;
      }
    } else if (ev.code === 'Space') {
      controls.braking = false;
    }
  });

  window.addEventListener('blur', () => {
    controls.keyThrottle = false;
    controls.braking = false;
    if (throttlePctEl) {
      throttlePctEl.textContent = `${Math.round(controls.sliderThrottle * 100)}%`;
    }
  });

  // === Azuriranje Laboratorije Nagiba i Kamovog kruga ===
  function renderCorneringLab(cfg) {
    const metrics = computeCorneringMetrics({
      cornerSpeedKmh: cfg.cornerSpeedKmh,
      cornerRadiusM: cfg.cornerRadiusM,
      surface: cfg.surface,
      longitudinalG: 0,
    });

    if (cornerSpeedVal) cornerSpeedVal.textContent = `${cfg.cornerSpeedKmh} km/h`;
    if (cornerRadiusVal) cornerRadiusVal.textContent = `${cfg.cornerRadiusM} m`;
    if (leanAngleReadout) leanAngleReadout.textContent = `${metrics.lean_angle_deg.toFixed(1)}°`;
    if (lateralGReadout) lateralGReadout.textContent = `${metrics.lateral_g.toFixed(2)} G`;
    if (kammGripReadout) {
      const pct = Math.round(metrics.grip_ratio * 100);
      kammGripReadout.textContent = `${pct}% (μ ${metrics.surface_mu.toFixed(2)})`;
    }

    // Bezbedno ogranicenje vizuelne rotacije motocikla na max 62 deg
    const visualLean = Math.min(62, metrics.lean_angle_deg);
    if (leanBikeGroup) {
      leanBikeGroup.setAttribute('transform', `rotate(${visualLean.toFixed(1)} 110 148)`);
    }

    // Kamov krug: centar (100, 100), poluprecnik 100% granice = 74px
    const clampedRatio = Math.min(1.12, metrics.grip_ratio);
    const dotX = 100 + clampedRatio * 74;
    const dotY = 100;
    if (kammVectorLine) {
      kammVectorLine.setAttribute('x2', dotX.toFixed(1));
      kammVectorLine.setAttribute('y2', dotY.toFixed(1));
      kammVectorLine.classList.toggle('is-caution', metrics.traction_alert === 'caution');
      kammVectorLine.classList.toggle('is-limit', metrics.traction_alert === 'limit');
    }
    if (kammVectorDot) {
      kammVectorDot.setAttribute('cx', dotX.toFixed(1));
      kammVectorDot.setAttribute('cy', dotY.toFixed(1));
      kammVectorDot.classList.toggle('is-caution', metrics.traction_alert === 'caution');
      kammVectorDot.classList.toggle('is-limit', metrics.traction_alert === 'limit');
    }

    if (tractionBanner) {
      tractionBanner.setAttribute('data-state', metrics.traction_alert);
      tractionBanner.textContent = TRACTION_MESSAGES[metrics.traction_alert] || TRACTION_MESSAGES.nominal;
    }

    for (const btn of surfaceButtons) {
      const val = btn.getAttribute('data-surface-btn');
      btn.setAttribute('aria-pressed', val === cfg.surface ? 'true' : 'false');
    }
  }

  // === Canvas 2D HiDPI Dyno HP/Nm Grafik ===
  function drawDynoChart(cfg) {
    if (!dynoCanvas) return;
    const ctx = dynoCanvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssWidth = dynoCanvas.clientWidth || 600;
    const cssHeight = Math.round((cssWidth * 260) / 600);
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(cssHeight * dpr);

    if (dynoCanvas.width !== targetW || dynoCanvas.height !== targetH) {
      dynoCanvas.width = targetW;
      dynoCanvas.height = targetH;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const pad = { top: 20, right: 42, bottom: 32, left: 42 };
    const plotW = cssWidth - pad.left - pad.right;
    const plotH = cssHeight - pad.top - pad.bottom;

    // Pozadina grafika
    ctx.fillStyle = '#F4F2ED';
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    // Mreza
    ctx.strokeStyle = '#D6D0C4';
    ctx.lineWidth = 1;
    const hSteps = 4;
    for (let i = 0; i <= hSteps; i += 1) {
      const y = pad.top + (plotH * i) / hSteps;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();

      const hpTick = Math.round(240 - (240 * i) / hSteps);
      ctx.fillStyle = '#4A515E';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`${hpTick}`, pad.left - 6, y + 3);

      const nmTick = Math.round(140 - (140 * i) / hSteps);
      ctx.textAlign = 'left';
      ctx.fillText(`${nmTick}`, pad.left + plotW + 6, y + 3);
    }

    const rpmTicks = [2000, 5000, 8000, 11000, 14500];
    ctx.textAlign = 'center';
    for (const r of rpmTicks) {
      const x = pad.left + ((r - 2000) / (REDLINE_RPM - 2000)) * plotW;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, pad.top + plotH);
      ctx.stroke();
      ctx.fillStyle = '#4A515E';
      ctx.fillText(`${(r / 1000).toFixed(r === 14500 ? 1 : 0)}k`, x, cssHeight - 10);
    }

    const curve = generateDynoCurve(cfg.ridingMode);
    let peakHp = 0;
    let peakNm = 0;

    // Kriva obrtnog momenta (Nm — tirkizna)
    ctx.beginPath();
    ctx.strokeStyle = '#0B6E6D';
    ctx.lineWidth = 2.5;
    curve.forEach((pt, idx) => {
      if (pt.nm > peakNm) peakNm = pt.nm;
      const x = pad.left + ((pt.rpm - 2000) / (REDLINE_RPM - 2000)) * plotW;
      const y = pad.top + plotH - (pt.nm / 140) * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Kriva snage (KS — bakar)
    ctx.beginPath();
    ctx.strokeStyle = '#C84B1F';
    ctx.lineWidth = 2.8;
    curve.forEach((pt, idx) => {
      if (pt.hp > peakHp) peakHp = pt.hp;
      const x = pad.left + ((pt.rpm - 2000) / (REDLINE_RPM - 2000)) * plotW;
      const y = pad.top + plotH - (pt.hp / 240) * plotH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    ctx.restore();

    const modeName = MODE_LABELS[cfg.ridingMode] || cfg.ridingMode;
    if (dynoPeakLabel) {
      dynoPeakLabel.textContent = `Režim ${modeName}: ${peakHp.toFixed(1)} KS / ${peakNm.toFixed(1)} Nm`;
    }
    dynoCanvas.setAttribute(
      'aria-label',
      `Dyno grafik za režim ${modeName}: maksimum ${peakHp.toFixed(1)} KS i ${peakNm.toFixed(1)} Nm.`
    );
  }

  // === Rider Setup Tuner proracun ===
  function renderSetupTuner(cfg) {
    if (massValEl) massValEl.textContent = `${cfg.riderMassKg} kg`;
    if (preloadValEl) preloadValEl.textContent = `${cfg.preloadMm} mm`;
    if (reboundValEl) reboundValEl.textContent = `${cfg.reboundClicks} klik.`;
    if (sprocketValEl) sprocketValEl.textContent = `16 / ${cfg.rearSprocket}T`;

    if (massInput && Number(massInput.value) !== cfg.riderMassKg) massInput.value = String(cfg.riderMassKg);
    if (preloadInput && Number(preloadInput.value) !== cfg.preloadMm) preloadInput.value = String(cfg.preloadMm);
    if (reboundInput && Number(reboundInput.value) !== cfg.reboundClicks) reboundInput.value = String(cfg.reboundClicks);
    if (sprocketInput && Number(sprocketInput.value) !== cfg.rearSprocket) sprocketInput.value = String(cfg.rearSprocket);

    const susp = computeSuspensionMetrics({
      riderMassKg: cfg.riderMassKg,
      preloadMm: cfg.preloadMm,
      reboundClicks: cfg.reboundClicks,
    });
    const perf = computeLongitudinalPerformance({
      ridingMode: cfg.ridingMode,
      riderMassKg: cfg.riderMassKg,
      rearSprocket: cfg.rearSprocket,
      surface: cfg.surface,
    });

    if (kpi0100) kpi0100.textContent = `${perf.zero_to_100_s.toFixed(2)} s`;
    if (kpi0200) kpi0200.textContent = `${perf.zero_to_200_s.toFixed(2)} s`;
    if (kpiVmax) kpiVmax.textContent = `${perf.top_speed_kmh.toFixed(1)} km/h`;
    if (kpiSag) kpiSag.textContent = `${susp.static_sag_mm.toFixed(1)} / ${susp.rider_sag_mm.toFixed(1)} mm`;
    if (kpiSagBalance) kpiSagBalance.textContent = BALANCE_SR[susp.suspension_balance] || 'Optimalno';

    drawDynoChart(cfg);
  }

  // === Vezivanje kontrola Laboratorije ===
  for (const btn of surfaceButtons) {
    btn.addEventListener('click', () => {
      const surface = btn.getAttribute('data-surface-btn');
      if (surface) setState({ surface });
    });
  }

  if (cornerSpeedInput) {
    cornerSpeedInput.addEventListener('input', () => {
      setState({ cornerSpeedKmh: Number(cornerSpeedInput.value) || 110 });
    });
  }

  if (cornerRadiusInput) {
    cornerRadiusInput.addEventListener('input', () => {
      setState({ cornerRadiusM: Number(cornerRadiusInput.value) || 120 });
    });
  }

  if (massInput) {
    massInput.addEventListener('input', () => {
      const parsed = parseInt(massInput.value, 10);
      setState({ riderMassKg: Number.isNaN(parsed) ? 82 : parsed });
    });
  }

  if (preloadInput) {
    preloadInput.addEventListener('input', () => {
      const parsed = parseInt(preloadInput.value, 10);
      setState({ preloadMm: Number.isNaN(parsed) ? 7 : parsed });
    });
  }

  if (reboundInput) {
    reboundInput.addEventListener('input', () => {
      const parsed = parseInt(reboundInput.value, 10);
      setState({ reboundClicks: Number.isNaN(parsed) ? 10 : parsed });
    });
  }

  if (sprocketInput) {
    sprocketInput.addEventListener('input', () => {
      const parsed = parseInt(sprocketInput.value, 10);
      setState({ rearSprocket: Number.isNaN(parsed) ? 42 : parsed });
    });
  }

  // Opciona serverska verifikacija proračuna (samo u Live API režimu)
  if (btnVerifyPhysics) {
    btnVerifyPhysics.addEventListener('click', async () => {
      const cfg = getState();
      if (cfg.demoMode) return;
      btnVerifyPhysics.disabled = true;
      btnVerifyPhysics.classList.add('is-loading');
      if (serverVerifyMsg) serverVerifyMsg.textContent = 'Proveravam na serveru...';

      try {
        const res = await fetch('./api/telemetry/simulate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            riding_mode: cfg.ridingMode,
            rider_mass_kg: cfg.riderMassKg,
            preload_mm: cfg.preloadMm,
            rebound_clicks: cfg.reboundClicks,
            rear_sprocket: cfg.rearSprocket,
            surface: cfg.surface,
            corner_speed_kmh: cfg.cornerSpeedKmh,
            corner_radius_m: cfg.cornerRadiusM,
          }),
        });
        const data = await res.json();
        if (res.ok && data.ok && data.metrics) {
          if (serverVerifyMsg) {
            serverVerifyMsg.textContent = `Server potvrđeno: ${data.metrics.peak_hp} KS · 0–100 ${data.metrics.zero_to_100_s}s · nagib ${data.metrics.lean_angle_deg}°`;
          }
        } else if (serverVerifyMsg) {
          serverVerifyMsg.textContent = 'Server nije potvrdio zahtev.';
        }
      } catch (_err) {
        if (serverVerifyMsg) {
          serverVerifyMsg.textContent = 'Server trenutno nije dostupan.';
        }
      } finally {
        btnVerifyPhysics.disabled = false;
        btnVerifyPhysics.classList.remove('is-loading');
      }
    });
  }

  // Sinhronizacija svih sekcija pri promeni stanja
  function syncFromStore(cfg) {
    for (const btn of modeButtons) {
      const val = btn.getAttribute('data-mode-btn');
      btn.setAttribute('aria-pressed', val === cfg.ridingMode ? 'true' : 'false');
    }
    renderCorneringLab(cfg);
    renderSetupTuner(cfg);
    if (btnVerifyPhysics) {
      btnVerifyPhysics.hidden = cfg.demoMode;
    }
  }

  subscribe((nextState) => syncFromStore(nextState));
  syncFromStore(getState());

  window.addEventListener('resize', () => {
    drawDynoChart(getState());
  });

  // === Real-time petlja V4 Dinamometra ===
  let lastTs = performance.now();
  let lastDomUpdateTs = 0;

  function tick(now) {
    const dt = (now - lastTs) / 1000;
    lastTs = now;

    controls.throttle = controls.keyThrottle ? 1 : controls.sliderThrottle;
    const cfg = getState();
    const out = stepDynoEngine(engine, controls, cfg, dt);
    audio.update(out);

    const minUiInterval = reducedMotion ? 160 : 16;
    if (now - lastDomUpdateTs >= minUiInterval) {
      lastDomUpdateTs = now;

      const rpmClamped = Math.max(0, Math.min(TACH_MAX_RPM, out.rpm));
      const rpmRatio = rpmClamped / TACH_MAX_RPM;

      if (tachArcFill) {
        const dashOffset = TACH_CIRCUMFERENCE * (1 - rpmRatio);
        tachArcFill.setAttribute('stroke-dashoffset', dashOffset.toFixed(1));
      }
      if (tachNeedleGroup) {
        const angleDeg = -120 + rpmRatio * 240;
        tachNeedleGroup.setAttribute('transform', `rotate(${angleDeg.toFixed(1)} 150 150)`);
      }
      if (tachGearText) {
        tachGearText.textContent = out.gear === 0 ? 'N' : String(out.gear);
      }
      if (tachRpmText) {
        tachRpmText.textContent = Math.round(out.rpm).toLocaleString('sr-RS');
      }

      const flashCycle = !reducedMotion && out.rpm >= 14150 && Math.floor(now / 90) % 2 === 0;
      shiftLeds.forEach((led, idx) => {
        const lit = out.rpm >= SHIFT_THRESHOLDS[idx];
        led.classList.toggle('is-lit', lit);
        led.classList.toggle('is-flash', lit && idx >= 8 && flashCycle);
      });

      if (tcPill) {
        tcPill.classList.toggle('is-active', out.tcActive);
        tcPill.textContent = out.tcActive ? 'TC INTERVENCIJA' : 'TC SPREMAN';
      }

      if (exhaustValEl) {
        exhaustValEl.textContent = `${Math.round(out.exhaustTempC)} °C`;
      }
      if (exhaustBarFill) {
        const tempRatio = Math.max(0.05, Math.min(1, (out.exhaustTempC - 180) / (890 - 180)));
        exhaustBarFill.setAttribute('width', (tempRatio * 200).toFixed(1));
      }

      if (kpiSpeed) kpiSpeed.textContent = `${Math.round(out.speedKmh)}`;
      if (kpiHp) kpiHp.textContent = `${out.hp.toFixed(1)}`;
      if (kpiNm) kpiNm.textContent = `${out.torqueNm.toFixed(1)}`;
      if (kpiTemp) kpiTemp.textContent = `${Math.round(out.exhaustTempC)}°`;

      if (throttlePctEl) {
        throttlePctEl.textContent = `${Math.round(controls.throttle * 100)}%`;
      }
    }

    window.requestAnimationFrame(tick);
  }

  window.requestAnimationFrame(tick);
}
