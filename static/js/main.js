/**
 * SOKO R-01 — Glavna inicijalizacija aplikacije:
 * Navigacija, mobilni drawer, Hero konfigurator (3 obrade + 6 X-Ray tacaka),
 * Makro galerija sa tastaturnim lightboxom, CTA sinhronizacija,
 * predaja fokusa, suptilni scroll reveal i dinamicka godina.
 */

import { getState, setState, subscribe, FINISH_LABELS } from './config-store.js';
import { initTelemetryLab } from './telemetry-lab.js';
import { initStudio3d } from './studio-3d.js';
import { initSecurityVault } from './security-vault.js';
import { initBooking, detectRuntimeMode } from './booking.js';

const XRAY_HOTSPOTS = Object.freeze([
  {
    id: 1,
    title: 'Prednje vešanje & radijalne kočnice',
    metric: 'USD Ø43 mm · Monoblok radijalna klešta',
    desc: 'Potpuno podesiva obrnuta USD prednja viljuška sa odvojenom kontrolom kompresije i povrata, uparena sa radijalnim monoblok kočionim kleštima za preciznu modulaciju pred sam ulazak u krivinu.',
  },
  {
    id: 2,
    title: 'Karbonska aero krilca',
    metric: 'CdA 0,34 m² · Stabilizacija prednjeg točka',
    desc: 'Integrisani aerodinamički profili oblikovani u vazdušnom tunelu potiskuju prednji točak pri ubrzanjima iznad 180 km/h bez narušavanja agilnosti pri promeni pravca.',
  },
  {
    id: 3,
    title: '90° V4 agregat & titanijumski izduv',
    metric: '998 cc · 214 KS @ 13.500 · 122 Nm @ 10.500',
    desc: 'Kompaktni 90° V4 agregat sa neravnomernim redosledom paljenja i laganim titanijumskim izduvnim sistemom. Elektronski limiter postavljen je na 14.800 o/min uz 6-stepeni dvosmerni quickshifter.',
  },
  {
    id: 4,
    title: 'TFT kokpit & CNC trostruka stezaljka',
    metric: '6-osni IMU · 3 mape snage (Kiša / Ulica / Staza)',
    desc: 'CNC glodana aluminijumska trostruka stezaljka nosi minimalistički TFT telemetrijski ekran visokog kontrasta sa direktnim izborom mapa isporuke snage i praga kontrole proklizavanja.',
  },
  {
    id: 5,
    title: 'Jednostrana viljuška & završni prenos',
    metric: 'Finalni prenos 16 / 42T (40T–45T) · 200/55 ZR17',
    desc: 'Kruta aluminijumska jednostrana zadnja viljuška omogućava brzu izmenu zadnjeg lančanika (40T–45T) radi prilagođavanja odnosa ubrzanja i maksimalne brzine konkretnoj stazi.',
  },
  {
    id: 6,
    title: 'Lebdeći karbonski rep',
    metric: 'Suva masa 176 kg · Samonoseći karbonski podram',
    desc: 'Samonoseća konstrukcija zadnjeg dela od ugljeničnih vlakana eliminiše dodatni metalni ram, snižava težište i doprinosi ukupnoj suvoj masi motocikla od svega 176 kg.',
  },
]);

const GALLERY_ITEMS = Object.freeze([
  {
    src: './static/media/detail-v4-engine.webp',
    alt: 'Makro prikaz 90° V4 agregata i titanijumskog izduvnog sistema motocikla SOKO R-01',
    title: '90° V4 agregat & titanijumski izduv',
    tag: '998 cc · 214 KS @ 13.500 o/min · 122 Nm',
    desc: 'Precizno liveno kućište i titanijumske izduvne grane otporne na termička opterećenja do 890 °C.',
  },
  {
    src: './static/media/detail-cockpit-tft.webp',
    alt: 'Pogled vozača na CNC trostruku stezaljku i minimalistički TFT telemetrijski kokpit SOKO R-01',
    title: 'CNC trostruka stezaljka & TFT telemetrija',
    tag: '6-osni IMU · Režimi Kiša / Ulica / Staza',
    desc: 'Minimalistički instrument klaster sa trenutnim prikazom stepena prenosa, nagiba i statusa kontrole proklizavanja.',
  },
  {
    src: './static/media/detail-aero-brake.webp',
    alt: 'Detalj karbonskog aerodinamičkog krilca, bronzane USD viljuške i radijalnih kočionih klešta',
    title: 'Karbonska aero krilca & kočioni sklop',
    tag: 'CdA 0,34 m² · USD vešanje · Monoblok klešta',
    desc: 'Usmerivači vazduha od ugljeničnih vlakana i hlađeni radijalni kočioni sistem visokog inicijalnog zagriza.',
  },
]);

// === Pristupacni Focus Trap pomocnik ===
let activeTrapContainer = null;
let activeTrapKeydown = null;

function getFocusable(container) {
  return Array.from(
    container.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.hasAttribute('hidden') && el.offsetParent !== null);
}

function openFocusTrap(container, initialFocusEl) {
  closeFocusTrap(null);
  activeTrapContainer = container;
  activeTrapKeydown = (ev) => {
    if (ev.key !== 'Tab' || !activeTrapContainer) return;
    const items = getFocusable(activeTrapContainer);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  };
  document.addEventListener('keydown', activeTrapKeydown);
  const target = initialFocusEl || getFocusable(container)[0];
  if (target && typeof target.focus === 'function') {
    window.requestAnimationFrame(() => target.focus());
  }
}

function closeFocusTrap(returnFocusEl) {
  if (activeTrapKeydown) {
    document.removeEventListener('keydown', activeTrapKeydown);
    activeTrapKeydown = null;
  }
  activeTrapContainer = null;
  if (returnFocusEl && typeof returnFocusEl.focus === 'function') {
    returnFocusEl.focus();
  }
}

function initDynamicYear() {
  const yearEl = document.getElementById('current-year');
  if (yearEl) {
    yearEl.textContent = String(new Date().getFullYear());
  }
}

function initMobileMenu() {
  const btnOpen = document.getElementById('btn-mobile-menu');
  const backdrop = document.getElementById('mobile-nav-backdrop');
  const drawer = document.getElementById('mobile-nav');
  const btnClose = document.getElementById('btn-mobile-close');
  if (!btnOpen || !backdrop || !drawer) return;

  function openMenu() {
    backdrop.hidden = false;
    document.body.classList.add('has-modal-open');
    btnOpen.setAttribute('aria-expanded', 'true');
    setState({ activeModal: 'mobile-nav' });
    openFocusTrap(drawer, btnClose);
  }

  function closeMenu() {
    if (backdrop.hidden) return;
    backdrop.hidden = true;
    document.body.classList.remove('has-modal-open');
    btnOpen.setAttribute('aria-expanded', 'false');
    setState({ activeModal: null });
    closeFocusTrap(btnOpen);
  }

  btnOpen.addEventListener('click', openMenu);
  if (btnClose) btnClose.addEventListener('click', closeMenu);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) closeMenu();
  });

  drawer.querySelectorAll('a[href]').forEach((link) => {
    link.addEventListener('click', closeMenu);
  });

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && getState().activeModal === 'mobile-nav') {
      closeMenu();
    }
  });
}

function initAtelierConfigurator() {
  const stage = document.getElementById('atelier-stage');
  const stageBadge = document.getElementById('stage-finish-badge');
  const finishButtons = Array.from(document.querySelectorAll('[data-finish-btn]'));

  function syncFinishUI(cfg) {
    if (stage) {
      stage.setAttribute('data-stage-finish', cfg.finish);
    }
    const info = FINISH_LABELS[cfg.finish] || FINISH_LABELS['titanium-alabaster'];
    if (stageBadge) {
      stageBadge.textContent = `${info.code} // ${info.name.toUpperCase()}`;
    }
    for (const btn of finishButtons) {
      const val = btn.getAttribute('data-finish-btn');
      btn.setAttribute('aria-pressed', val === cfg.finish ? 'true' : 'false');
    }
  }

  for (const btn of finishButtons) {
    btn.addEventListener('click', () => {
      const finish = btn.getAttribute('data-finish-btn');
      if (finish) setState({ finish });
    });
  }

  subscribe((nextState) => syncFinishUI(nextState));
  syncFinishUI(getState());

  // 6 kalibrisanih X-Ray tacaka
  const pins = Array.from(document.querySelectorAll('[data-xray-id]'));
  const counterEl = document.getElementById('xray-counter');
  const titleEl = document.getElementById('xray-title');
  const metricEl = document.getElementById('xray-metric');
  const descEl = document.getElementById('xray-desc');
  const btnPrev = document.getElementById('btn-xray-prev');
  const btnNext = document.getElementById('btn-xray-next');

  let activeIdx = 2; // Podrazumevano fokus na #3 (90° V4 agregat)

  function renderHotspot(idx) {
    activeIdx = (idx + XRAY_HOTSPOTS.length) % XRAY_HOTSPOTS.length;
    const spot = XRAY_HOTSPOTS[activeIdx];
    if (counterEl) counterEl.textContent = `X-RAY TAČKA ${spot.id} / ${XRAY_HOTSPOTS.length}`;
    if (titleEl) titleEl.textContent = spot.title;
    if (metricEl) metricEl.textContent = spot.metric;
    if (descEl) descEl.textContent = spot.desc;

    for (const pin of pins) {
      const pid = parseInt(pin.getAttribute('data-xray-id') || '0', 10);
      pin.setAttribute('aria-pressed', pid === spot.id ? 'true' : 'false');
    }
  }

  for (const pin of pins) {
    pin.addEventListener('click', () => {
      const pid = parseInt(pin.getAttribute('data-xray-id') || '1', 10);
      renderHotspot(pid - 1);
    });
    pin.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        renderHotspot(activeIdx + 1);
        if (pins[activeIdx]) pins[activeIdx].focus();
      } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        renderHotspot(activeIdx - 1);
        if (pins[activeIdx]) pins[activeIdx].focus();
      }
    });
  }

  if (btnPrev) btnPrev.addEventListener('click', () => renderHotspot(activeIdx - 1));
  if (btnNext) btnNext.addEventListener('click', () => renderHotspot(activeIdx + 1));

  renderHotspot(activeIdx);
}

function initGalleryLightbox() {
  const lightbox = document.getElementById('gallery-lightbox');
  const dialog = document.getElementById('lightbox-dialog');
  const imgEl = document.getElementById('lightbox-img');
  const counterEl = document.getElementById('lightbox-counter');
  const titleEl = document.getElementById('lightbox-title');
  const tagEl = document.getElementById('lightbox-tag');
  const descEl = document.getElementById('lightbox-desc');
  const btnPrev = document.getElementById('lightbox-prev');
  const btnNext = document.getElementById('lightbox-next');
  const btnClose = document.getElementById('lightbox-close');
  const triggers = Array.from(document.querySelectorAll('[data-lightbox-index]'));

  if (!lightbox || !dialog || triggers.length === 0) return;

  let currentIdx = 0;
  let lastTrigger = null;

  function renderSlide(idx) {
    currentIdx = (idx + GALLERY_ITEMS.length) % GALLERY_ITEMS.length;
    const item = GALLERY_ITEMS[currentIdx];
    if (imgEl) {
      imgEl.src = item.src;
      imgEl.alt = item.alt;
    }
    if (counterEl) counterEl.textContent = `${currentIdx + 1} / ${GALLERY_ITEMS.length}`;
    if (titleEl) titleEl.textContent = item.title;
    if (tagEl) tagEl.textContent = item.tag;
    if (descEl) descEl.textContent = item.desc;
  }

  function openLightbox(idx, triggerEl) {
    lastTrigger = triggerEl || document.activeElement;
    renderSlide(idx);
    lightbox.hidden = false;
    document.body.classList.add('has-modal-open');
    setState({ activeModal: 'lightbox' });
    openFocusTrap(dialog, btnClose);
  }

  function closeLightbox() {
    if (lightbox.hidden) return;
    lightbox.hidden = true;
    document.body.classList.remove('has-modal-open');
    setState({ activeModal: null });
    closeFocusTrap(lastTrigger);
  }

  for (const btn of triggers) {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-lightbox-index') || '0', 10);
      openLightbox(idx, btn);
    });
  }

  if (btnPrev) btnPrev.addEventListener('click', () => renderSlide(currentIdx - 1));
  if (btnNext) btnNext.addEventListener('click', () => renderSlide(currentIdx + 1));
  if (btnClose) btnClose.addEventListener('click', closeLightbox);

  lightbox.addEventListener('click', (ev) => {
    if (ev.target === lightbox) closeLightbox();
  });

  window.addEventListener('keydown', (ev) => {
    if (getState().activeModal !== 'lightbox') return;
    if (ev.key === 'Escape') {
      closeLightbox();
    } else if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      renderSlide(currentIdx + 1);
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      renderSlide(currentIdx - 1);
    }
  });
}

function initCtaAndFocusSync() {
  // Svaki CTA za rezervaciju naglasava sinhronizovanu konfiguraciju i predaje fokus formi
  const syncBar = document.getElementById('booking-config-summary');
  const fullNameInput = document.getElementById('booking-fullname');
  const bookingCtas = Array.from(document.querySelectorAll('[data-sync-cta]'));

  for (const cta of bookingCtas) {
    cta.addEventListener('click', () => {
      if (syncBar) {
        syncBar.classList.remove('is-highlighted');
        window.requestAnimationFrame(() => {
          syncBar.classList.add('is-highlighted');
          window.setTimeout(() => syncBar.classList.remove('is-highlighted'), 700);
        });
      }
      if (fullNameInput) {
        window.setTimeout(() => {
          fullNameInput.focus({ preventScroll: true });
        }, 320);
      }
    });
  }

  // Hero CTA "Pokreni V4 dinamometar" predaje fokus rucici gasa
  const ctaDyno = document.getElementById('cta-start-dyno');
  const throttleInput = document.getElementById('dyno-throttle');
  if (ctaDyno && throttleInput) {
    ctaDyno.addEventListener('click', () => {
      window.setTimeout(() => {
        throttleInput.focus({ preventScroll: true });
      }, 320);
    });
  }
}

function initScrollReveals() {
  const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const items = Array.from(document.querySelectorAll('.reveal-item'));
  if (prefersReduced || items.length === 0 || !('IntersectionObserver' in window)) {
    return;
  }

  document.body.classList.add('js-reveal');
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.08, rootMargin: '0px 0px -30px 0px' }
  );

  for (const el of items) {
    observer.observe(el);
  }
}

async function bootstrap() {
  initDynamicYear();

  // Ako je otvorena stranica politike privatnosti, zavrsi cisto bez gresaka
  if (!document.getElementById('atelje')) {
    return;
  }

  initMobileMenu();
  initAtelierConfigurator();
  initGalleryLightbox();
  initCtaAndFocusSync();
  initScrollReveals();
  initStudio3d();
  initTelemetryLab();
  initSecurityVault({ openFocusTrap, closeFocusTrap });
  initBooking();

  await detectRuntimeMode();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
