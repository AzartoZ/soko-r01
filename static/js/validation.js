/**
 * SOKO R-01 — Klijentska validacija i sanitizacija
 * 100% usaglasena sa deljenim ugovorom u shared/validation-cases.json i server-side pravilima.
 */

export const ALLOWED_FINISHES = Object.freeze([
  'titanium-alabaster',
  'carbon-night',
  'copper-track',
]);

export const ALLOWED_RIDING_MODES = Object.freeze(['rain', 'street', 'track']);

export const ALLOWED_SESSION_TYPES = Object.freeze([
  'test-ride',
  'studio-presentation',
  'chassis-consultation',
]);

export const ALLOWED_SURFACES = Object.freeze([
  'dry-asphalt',
  'wet-asphalt',
  'track-slick',
]);

export const PHONE_MIN_DIGITS = 6;
export const PHONE_MAX_DIGITS = 15;
export const EMAIL_MAX_LENGTH = 254;
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 80;
export const NOTES_MAX_LENGTH = 400;

export const RANGES = Object.freeze({
  rider_mass_kg: { min: 55, max: 125 },
  preload_mm: { min: 0, max: 15 },
  rebound_clicks: { min: 1, max: 20 },
  rear_sprocket: { min: 40, max: 45 },
});

const PHONE_CHARS_RE = /^\+?[0-9\s().-]+$/;
const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const ENCODED_CRLF_RE = /%0[da]/i;
const DANGEROUS_HTML_RE =
  /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta)\b|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|\bon[a-z]+\s*=/i;
const BOOKING_CODE_RE = /^SOKO-\d{8}-[A-Z0-9]{6}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const UNICODE_LETTER_RE = /^\p{L}$/u;
const NAME_EXTRA_CHARS = new Set([' ', '-', "'", '.', '’']);

export function hasCrlfOrControl(value) {
  if (typeof value !== 'string') {
    return true;
  }
  if (value.includes('\r') || value.includes('\n')) {
    return true;
  }
  if (ENCODED_CRLF_RE.test(value)) {
    return true;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function hasScriptOrHtmlInjection(value) {
  if (typeof value !== 'string') {
    return false;
  }
  return DANGEROUS_HTML_RE.test(value);
}

export function sanitizeTextForHtml(value) {
  if (typeof value !== 'string') {
    return '';
  }
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += value[i];
    }
  }
  return cleaned
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

export function validatePhone(value) {
  if (typeof value !== 'string') {
    return { valid: false, normalized: '', error: 'Broj telefona mora biti tekstualna vrednost.' };
  }
  if (hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: 'Broj telefona sadrži nedozvoljene kontrolne znake.' };
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', error: 'Broj telefona je obavezan.' };
  }
  if (!PHONE_CHARS_RE.test(trimmed)) {
    return { valid: false, normalized: '', error: 'Broj telefona sme sadržati samo cifre i znakove + ( ) - .' };
  }
  const plusMatches = trimmed.match(/\+/g);
  if (plusMatches && (plusMatches.length > 1 || !trimmed.startsWith('+'))) {
    return { valid: false, normalized: '', error: 'Znak + je dozvoljen isključivo na početku broja telefona.' };
  }

  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < PHONE_MIN_DIGITS || digits.length > PHONE_MAX_DIGITS) {
    return {
      valid: false,
      normalized: '',
      error: `Broj telefona mora sadržati između ${PHONE_MIN_DIGITS} i ${PHONE_MAX_DIGITS} cifara.`,
    };
  }

  const normalized = trimmed.startsWith('+') ? `+${digits}` : digits;
  return { valid: true, normalized, error: '' };
}

export function validateEmail(value) {
  if (typeof value !== 'string') {
    return { valid: false, normalized: '', error: 'Email adresa mora biti tekstualna vrednost.' };
  }
  if (hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: 'Email adresa sadrži nedozvoljene kontrolne znake.' };
  }
  if (!value) {
    return { valid: false, normalized: '', error: 'Email adresa je obavezna.' };
  }
  if (/\s/.test(value)) {
    return { valid: false, normalized: '', error: 'Email adresa ne sme sadržati razmake.' };
  }
  if (value.length > EMAIL_MAX_LENGTH) {
    return {
      valid: false,
      normalized: '',
      error: `Email adresa ne sme imati više od ${EMAIL_MAX_LENGTH} znakova.`,
    };
  }
  if (value.includes('..') || !EMAIL_RE.test(value)) {
    return { valid: false, normalized: '', error: 'Unesite ispravnu email adresu (npr. ime@domen.rs).' };
  }

  const atIndex = value.indexOf('@');
  const localPart = value.slice(0, atIndex);
  const domainPart = value.slice(atIndex + 1);
  const tld = domainPart.slice(domainPart.lastIndexOf('.') + 1);

  if (
    localPart.length > 64 ||
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    tld.length < 2
  ) {
    return { valid: false, normalized: '', error: 'Unesite ispravnu email adresu (npr. ime@domen.rs).' };
  }

  return { valid: true, normalized: value.toLowerCase(), error: '' };
}

export function validateFullName(value) {
  if (typeof value !== 'string') {
    return { valid: false, normalized: '', error: 'Ime i prezime mora biti tekstualna vrednost.' };
  }
  if (hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: 'Ime i prezime sadrži nedozvoljene kontrolne znake.' };
  }

  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed.length < NAME_MIN_LENGTH || trimmed.length > NAME_MAX_LENGTH) {
    return {
      valid: false,
      normalized: '',
      error: `Ime i prezime mora imati između ${NAME_MIN_LENGTH} i ${NAME_MAX_LENGTH} znakova.`,
    };
  }

  let letterCount = 0;
  for (const ch of trimmed) {
    if (UNICODE_LETTER_RE.test(ch)) {
      letterCount += 1;
    } else if (!NAME_EXTRA_CHARS.has(ch)) {
      return {
        valid: false,
        normalized: '',
        error: 'Ime i prezime sme sadržati samo slova, razmake, crtice i apostrofe.',
      };
    }
  }

  if (letterCount < 2) {
    return { valid: false, normalized: '', error: 'Ime i prezime mora sadržati najmanje dva slova.' };
  }

  return { valid: true, normalized: trimmed, error: '' };
}

function validateAllowlist(value, allowed, label) {
  if (typeof value !== 'string' || hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: `Polje '${label}' nije validno.` };
  }
  if (!allowed.includes(value)) {
    return { valid: false, normalized: '', error: `Izabrana vrednost za '${label}' nije podržana.` };
  }
  return { valid: true, normalized: value, error: '' };
}

export function validateFinish(value) {
  return validateAllowlist(value, ALLOWED_FINISHES, 'završna obrada');
}

export function validateRidingMode(value) {
  return validateAllowlist(value, ALLOWED_RIDING_MODES, 'režim vožnje');
}

export function validateSessionType(value) {
  return validateAllowlist(value, ALLOWED_SESSION_TYPES, 'tip termina');
}

export function validateSurface(value) {
  return validateAllowlist(value, ALLOWED_SURFACES, 'podloga');
}

export function validatePreferredDate(value) {
  if (value === null || value === undefined || value === '') {
    return { valid: true, normalized: '', error: '' };
  }
  if (typeof value !== 'string' || hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: 'Željeni datum mora biti u formatu GGGG-MM-DD.' };
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { valid: false, normalized: '', error: 'Željeni datum mora biti u formatu GGGG-MM-DD.' };
  }
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    Number.isNaN(dt.getTime()) ||
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return { valid: false, normalized: '', error: 'Unesite važeći datum u formatu GGGG-MM-DD.' };
  }
  if (y < 2025 || y > 2035) {
    return { valid: false, normalized: '', error: 'Izabrani datum je van dozvoljenog opsega.' };
  }
  return { valid: true, normalized: trimmed, error: '' };
}

export function validateNotes(value) {
  if (value === null || value === undefined || value === '') {
    return { valid: true, normalized: '', error: '' };
  }
  if (typeof value !== 'string') {
    return { valid: false, normalized: '', error: 'Napomena mora biti tekstualna vrednost.' };
  }
  if (hasCrlfOrControl(value)) {
    return { valid: false, normalized: '', error: 'Napomena sadrži nedozvoljene kontrolne znake.' };
  }
  if (hasScriptOrHtmlInjection(value)) {
    return { valid: false, normalized: '', error: 'Napomena sadrži nedozvoljene HTML ili skript obrasce.' };
  }
  const trimmed = value.trim();
  if (trimmed.length > NOTES_MAX_LENGTH) {
    return {
      valid: false,
      normalized: '',
      error: `Napomena ne sme imati više od ${NOTES_MAX_LENGTH} znakova.`,
    };
  }
  return { valid: true, normalized: trimmed, error: '' };
}

export function validateIntRange(value, minVal, maxVal, label) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return { valid: false, normalized: 0, error: `Polje '${label}' mora biti ceo broj.` };
  }
  if (value < minVal || value > maxVal) {
    return {
      valid: false,
      normalized: 0,
      error: `Polje '${label}' mora biti u opsegu od ${minVal} do ${maxVal}.`,
    };
  }
  return { valid: true, normalized: value, error: '' };
}

export function validateBookingCode(value) {
  return typeof value === 'string' && BOOKING_CODE_RE.test(value.trim());
}

export function validateSignatureHex(value) {
  return typeof value === 'string' && HEX_64_RE.test(value.trim());
}

export function validateField(fieldName, value) {
  switch (fieldName) {
    case 'phone':
      return validatePhone(value);
    case 'email':
      return validateEmail(value);
    case 'full_name':
      return validateFullName(value);
    case 'finish':
      return validateFinish(value);
    case 'riding_mode':
      return validateRidingMode(value);
    case 'session_type':
      return validateSessionType(value);
    case 'surface':
      return validateSurface(value);
    case 'preferred_date':
      return validatePreferredDate(value);
    case 'notes':
      return validateNotes(value);
    default:
      return { valid: false, normalized: '', error: 'Nepoznato polje.' };
  }
}

export function validateBookingPayload(payload) {
  const errors = {};

  const rName = validateFullName(payload.full_name);
  if (!rName.valid) errors.full_name = rName.error;

  const rEmail = validateEmail(payload.email);
  if (!rEmail.valid) errors.email = rEmail.error;

  const rPhone = validatePhone(payload.phone);
  if (!rPhone.valid) errors.phone = rPhone.error;

  const rSession = validateSessionType(payload.session_type);
  if (!rSession.valid) errors.session_type = rSession.error;

  const rDate = validatePreferredDate(payload.preferred_date ?? '');
  if (!rDate.valid) errors.preferred_date = rDate.error;

  const rFinish = validateFinish(payload.finish);
  if (!rFinish.valid) errors.finish = rFinish.error;

  const rMode = validateRidingMode(payload.riding_mode);
  if (!rMode.valid) errors.riding_mode = rMode.error;

  const rMass = validateIntRange(payload.rider_mass_kg, RANGES.rider_mass_kg.min, RANGES.rider_mass_kg.max, 'masa vozača');
  if (!rMass.valid) errors.rider_mass_kg = rMass.error;

  const rPreload = validateIntRange(payload.preload_mm, RANGES.preload_mm.min, RANGES.preload_mm.max, 'predopterećenje opruge');
  if (!rPreload.valid) errors.preload_mm = rPreload.error;

  const rRebound = validateIntRange(payload.rebound_clicks, RANGES.rebound_clicks.min, RANGES.rebound_clicks.max, 'prigušenje povrata');
  if (!rRebound.valid) errors.rebound_clicks = rRebound.error;

  const rSprocket = validateIntRange(payload.rear_sprocket, RANGES.rear_sprocket.min, RANGES.rear_sprocket.max, 'zadnji lančanik');
  if (!rSprocket.valid) errors.rear_sprocket = rSprocket.error;

  const rNotes = validateNotes(payload.notes ?? '');
  if (!rNotes.valid) errors.notes = rNotes.error;

  if (payload.consent !== true) {
    errors.consent = 'Potrebna je saglasnost sa politikom privatnosti.';
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, cleaned: null, errors };
  }

  return {
    valid: true,
    cleaned: {
      full_name: rName.normalized,
      email: rEmail.normalized,
      phone: payload.phone.trim(),
      phone_normalized: rPhone.normalized,
      session_type: rSession.normalized,
      preferred_date: rDate.normalized,
      finish: rFinish.normalized,
      riding_mode: rMode.normalized,
      rider_mass_kg: rMass.normalized,
      preload_mm: rPreload.normalized,
      rebound_clicks: rRebound.normalized,
      rear_sprocket: rSprocket.normalized,
      notes: rNotes.normalized,
      consent: true,
    },
    errors: {},
  };
}
