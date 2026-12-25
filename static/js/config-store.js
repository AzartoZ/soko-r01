/**
 * SOKO R-01 — Jedinstveni izvor istine (Config Store)
 * Odrzava sinhronizovano stanje konfiguracije motocikla, sasije i rezima rada
 * kroz Atelje, Dinamometar, Laboratoriju sasije, Rezervaciju i Bezbednosni inspektor.
 */

export const FINISH_LABELS = Object.freeze({
  'titanium-alabaster': { name: 'Titanijum Alabaster', code: 'TA-01' },
  'carbon-night': { name: 'Karbon Noć', code: 'KN-02' },
  'copper-track': { name: 'Bakar Staza', code: 'BS-03' },
});

export const MODE_LABELS = Object.freeze({
  rain: 'Kiša',
  street: 'Ulica',
  track: 'Staza',
});

export const SURFACE_LABELS = Object.freeze({
  'dry-asphalt': 'Suv asfalt',
  'wet-asphalt': 'Vlažan asfalt',
  'track-slick': 'Staza slick',
});

export const SESSION_LABELS = Object.freeze({
  'studio-presentation': 'Studijska prezentacija',
  'test-ride': 'Test vožnja na poligonu',
  'chassis-consultation': 'Konsultacija za podešavanje šasije',
});

const state = {
  finish: 'titanium-alabaster',
  ridingMode: 'street',
  riderMassKg: 82,
  preloadMm: 7,
  reboundClicks: 10,
  rearSprocket: 42,
  surface: 'dry-asphalt',
  cornerSpeedKmh: 110,
  cornerRadiusM: 120,
  demoMode: true,
  apiVersion: null,
  activeModal: null,
};

/** @type {Set<(nextState: typeof state, changedKeys: string[]) => void>} */
const listeners = new Set();

export function getState() {
  return { ...state };
}

export function setState(patch) {
  if (!patch || typeof patch !== 'object') {
    return getState();
  }
  const changed = [];
  for (const [key, value] of Object.entries(patch)) {
    if (Object.prototype.hasOwnProperty.call(state, key) && state[key] !== value) {
      state[key] = value;
      changed.push(key);
    }
  }
  if (changed.length > 0) {
    const snapshot = getState();
    for (const listener of listeners) {
      try {
        listener(snapshot, changed);
      } catch (_err) {
        // Izoluj pojedinacne pretplatnike da jedan ne prekine sinhronizaciju
      }
    }
  }
  return getState();
}

export function subscribe(listener) {
  if (typeof listener !== 'function') {
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Deterministicki objekat konfiguracije motocikla za SHA-256 otisak i Rider Trezor.
 */
export function getSerializableSetup() {
  return {
    finish: state.finish,
    preload_mm: state.preloadMm,
    rear_sprocket: state.rearSprocket,
    rebound_clicks: state.reboundClicks,
    rider_mass_kg: state.riderMassKg,
    riding_mode: state.ridingMode,
    surface: state.surface,
  };
}
