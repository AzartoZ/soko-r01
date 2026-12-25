"""Stroga server-side validacija i sanitizacija za SOKO R-01.

Sva pravila su 100% usklađena sa kanonskim ugovorom u `shared/validation-cases.json`.
"""

from __future__ import annotations

from datetime import date
import html
import math
import re
from typing import Any

ALLOWED_FINISHES: tuple[str, ...] = (
    "titanium-alabaster",
    "carbon-night",
    "copper-track",
)
ALLOWED_RIDING_MODES: tuple[str, ...] = ("rain", "street", "track")
ALLOWED_SESSION_TYPES: tuple[str, ...] = (
    "test-ride",
    "studio-presentation",
    "chassis-consultation",
)
ALLOWED_SURFACES: tuple[str, ...] = (
    "dry-asphalt",
    "wet-asphalt",
    "track-slick",
)

PHONE_MIN_DIGITS = 6
PHONE_MAX_DIGITS = 15
EMAIL_MAX_LENGTH = 254
NAME_MIN_LENGTH = 2
NAME_MAX_LENGTH = 80
NOTES_MAX_LENGTH = 400

RIDER_MASS_MIN = 55
RIDER_MASS_MAX = 125
PRELOAD_MIN = 0
PRELOAD_MAX = 15
REBOUND_MIN = 1
REBOUND_MAX = 20
REAR_SPROCKET_MIN = 40
REAR_SPROCKET_MAX = 45
CORNER_SPEED_MIN = 20.0
CORNER_SPEED_MAX = 310.0
CORNER_RADIUS_MIN = 15.0
CORNER_RADIUS_MAX = 600.0
LONGITUDINAL_G_MIN = -1.5
LONGITUDINAL_G_MAX = 1.5

_PHONE_CHARS_RE = re.compile(r"^\+?[0-9\s().-]+$")
_EMAIL_RE = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$"
)
_ENCODED_CRLF_RE = re.compile(r"%0[da]", re.IGNORECASE)
_DANGEROUS_HTML_RE = re.compile(
    r"<\s*/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta)\b|"
    r"javascript\s*:|vbscript\s*:|data\s*:\s*text/html|"
    r"\bon[a-z]+\s*=",
    re.IGNORECASE,
)
_BOOKING_CODE_RE = re.compile(r"^SOKO-\d{8}-[A-Z0-9]{6}$")
_HEX_64_RE = re.compile(r"^[0-9a-f]{64}$")
_NAME_EXTRA_CHARS = frozenset({" ", "-", "'", ".", "’"})


def has_crlf_or_control(value: str) -> bool:
    """Vraća True ako tekst sadrži CR/LF, %0d/%0a ili ASCII kontrolne znake."""
    if "\r" in value or "\n" in value:
        return True
    if _ENCODED_CRLF_RE.search(value):
        return True
    return any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value)


def has_script_or_html_injection(value: str) -> bool:
    """Detektuje uobičajene HTML/XSS obrasce u korisničkom unosu."""
    return bool(_DANGEROUS_HTML_RE.search(value))


def sanitize_text_for_html(value: str) -> str:
    """Uklanja kontrolne znake i vrši strogo HTML escape-ovanje za bezbedan prikaz/outbox."""
    cleaned = "".join(ch for ch in value if ord(ch) >= 0x20 and ord(ch) != 0x7F)
    return html.escape(cleaned.strip(), quote=True)


def validate_phone(value: Any) -> tuple[bool, str, str]:
    """Validira telefon: samo cifre i znaci formatiranja, ukupno 6–15 cifara."""
    if not isinstance(value, str):
        return False, "", "Broj telefona mora biti tekstualna vrednost."
    if has_crlf_or_control(value):
        return False, "", "Broj telefona sadrži nedozvoljene kontrolne znake."

    trimmed = value.strip()
    if not trimmed:
        return False, "", "Broj telefona je obavezan."
    if not _PHONE_CHARS_RE.match(trimmed):
        return False, "", "Broj telefona sme sadržati samo cifre i znakove + ( ) - ."
    if trimmed.count("+") > 1 or ("+" in trimmed and not trimmed.startswith("+")):
        return False, "", "Znak + je dozvoljen isključivo na početku broja telefona."

    digits = re.sub(r"\D", "", trimmed)
    if len(digits) < PHONE_MIN_DIGITS or len(digits) > PHONE_MAX_DIGITS:
        return (
            False,
            "",
            f"Broj telefona mora sadržati između {PHONE_MIN_DIGITS} i {PHONE_MAX_DIGITS} cifara.",
        )

    normalized = f"+{digits}" if trimmed.startswith("+") else digits
    return True, normalized, ""


def validate_email(value: Any) -> tuple[bool, str, str]:
    """Validira email adresu (bez belina, max 254 znaka, bez CRLF injekcije)."""
    if not isinstance(value, str):
        return False, "", "Email adresa mora biti tekstualna vrednost."
    if has_crlf_or_control(value):
        return False, "", "Email adresa sadrži nedozvoljene kontrolne znake."
    if not value:
        return False, "", "Email adresa je obavezna."
    if any(ch.isspace() for ch in value):
        return False, "", "Email adresa ne sme sadržati razmake."
    if len(value) > EMAIL_MAX_LENGTH:
        return False, "", f"Email adresa ne sme imati više od {EMAIL_MAX_LENGTH} znakova."
    if ".." in value:
        return False, "", "Email adresa nije u validnom formatu."
    if not _EMAIL_RE.match(value):
        return False, "", "Unesite ispravnu email adresu (npr. ime@domen.rs)."

    local_part, domain_part = value.split("@", 1)
    if (
        len(local_part) > 64
        or local_part.startswith(".")
        or local_part.endswith(".")
        or len(domain_part.rsplit(".", 1)[-1]) < 2
    ):
        return False, "", "Unesite ispravnu email adresu (npr. ime@domen.rs)."

    return True, value.lower(), ""


def validate_full_name(value: Any) -> tuple[bool, str, str]:
    """Validira ime i prezime (2–80 znakova, latin-ext/ćirilica, bez HTML/CRLF)."""
    if not isinstance(value, str):
        return False, "", "Ime i prezime mora biti tekstualna vrednost."
    if has_crlf_or_control(value):
        return False, "", "Ime i prezime sadrži nedozvoljene kontrolne znake."

    trimmed = " ".join(value.strip().split())
    if len(trimmed) < NAME_MIN_LENGTH or len(trimmed) > NAME_MAX_LENGTH:
        return (
            False,
            "",
            f"Ime i prezime mora imati između {NAME_MIN_LENGTH} i {NAME_MAX_LENGTH} znakova.",
        )

    letter_count = 0
    for ch in trimmed:
        if ch.isalpha():
            letter_count += 1
        elif ch not in _NAME_EXTRA_CHARS:
            return (
                False,
                "",
                "Ime i prezime sme sadržati samo slova, razmake, crtice i apostrofe.",
            )

    if letter_count < 2:
        return False, "", "Ime i prezime mora sadržati najmanje dva slova."

    return True, trimmed, ""


def validate_allowlist(
    value: Any,
    allowed: tuple[str, ...],
    field_label: str,
) -> tuple[bool, str, str]:
    """Proverava strogu pripadnost vrednosti dozvoljenoj listi."""
    if not isinstance(value, str) or has_crlf_or_control(value):
        return False, "", f"Polje '{field_label}' nije validno."
    if value not in allowed:
        return False, "", f"Izabrana vrednost za '{field_label}' nije podržana."
    return True, value, ""


def validate_finish(value: Any) -> tuple[bool, str, str]:
    return validate_allowlist(value, ALLOWED_FINISHES, "završna obrada")


def validate_riding_mode(value: Any) -> tuple[bool, str, str]:
    return validate_allowlist(value, ALLOWED_RIDING_MODES, "režim vožnje")


def validate_session_type(value: Any) -> tuple[bool, str, str]:
    return validate_allowlist(value, ALLOWED_SESSION_TYPES, "tip termina")


def validate_surface(value: Any) -> tuple[bool, str, str]:
    return validate_allowlist(value, ALLOWED_SURFACES, "podloga")


def validate_preferred_date(value: Any) -> tuple[bool, str, str]:
    """Validira opcioni ISO datum (YYYY-MM-DD)."""
    if value is None or value == "":
        return True, "", ""
    if not isinstance(value, str) or has_crlf_or_control(value):
        return False, "", "Željeni datum mora biti u formatu GGGG-MM-DD."

    trimmed = value.strip()
    if len(trimmed) != 10:
        return False, "", "Željeni datum mora biti u formatu GGGG-MM-DD."
    try:
        parsed = date.fromisoformat(trimmed)
    except ValueError:
        return False, "", "Unesite važeći datum u formatu GGGG-MM-DD."

    if parsed.year < 2025 or parsed.year > 2035:
        return False, "", "Izabrani datum je van dozvoljenog opsega."
    return True, trimmed, ""


def validate_notes(value: Any) -> tuple[bool, str, str]:
    """Validira opcionu napomenu (do 400 znakova, bez CRLF i skript obrazaca)."""
    if value is None or value == "":
        return True, "", ""
    if not isinstance(value, str):
        return False, "", "Napomena mora biti tekstualna vrednost."
    if has_crlf_or_control(value):
        return False, "", "Napomena sadrži nedozvoljene kontrolne znake."
    if has_script_or_html_injection(value):
        return False, "", "Napomena sadrži nedozvoljene HTML ili skript obrasce."

    trimmed = value.strip()
    if len(trimmed) > NOTES_MAX_LENGTH:
        return False, "", f"Napomena ne sme imati više od {NOTES_MAX_LENGTH} znakova."
    return True, trimmed, ""


def validate_int_range(
    value: Any,
    min_val: int,
    max_val: int,
    field_label: str,
) -> tuple[bool, int, str]:
    """Strogo validira ceo broj (odbija bool i vrednosti van opsega)."""
    if isinstance(value, bool) or not isinstance(value, int):
        return False, 0, f"Polje '{field_label}' mora biti ceo broj."
    if value < min_val or value > max_val:
        return (
            False,
            0,
            f"Polje '{field_label}' mora biti u opsegu od {min_val} do {max_val}.",
        )
    return True, value, ""


def validate_float_range(
    value: Any,
    min_val: float,
    max_val: float,
    field_label: str,
) -> tuple[bool, float, str]:
    """Strogo validira konačan realan broj (odbija bool, NaN, Inf)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False, 0.0, f"Polje '{field_label}' mora biti broj."
    num = float(value)
    if not math.isfinite(num):
        return False, 0.0, f"Polje '{field_label}' mora biti konačan broj."
    if num < min_val or num > max_val:
        return (
            False,
            0.0,
            f"Polje '{field_label}' mora biti u opsegu od {min_val:g} do {max_val:g}.",
        )
    return True, num, ""


def validate_booking_code(value: Any) -> bool:
    """Proverava kanonski format koda propusnice (SOKO-YYYYMMDD-XXXXXX)."""
    return isinstance(value, str) and bool(_BOOKING_CODE_RE.match(value))


def validate_signature_hex(value: Any) -> bool:
    """Proverava da li je HMAC potpis 64-znakovan heksadecimalni niz."""
    return isinstance(value, str) and bool(_HEX_64_RE.match(value))


def validate_booking_payload(
    payload: dict[str, Any],
) -> tuple[dict[str, Any] | None, dict[str, str]]:
    """Validira kompletan payload za `POST /api/bookings`."""
    errors: dict[str, str] = {}

    raw_name = payload.get("full_name", payload.get("name"))
    ok_name, full_name, err_name = validate_full_name(raw_name)
    if not ok_name:
        errors["full_name"] = err_name

    ok_email, email, err_email = validate_email(payload.get("email"))
    if not ok_email:
        errors["email"] = err_email

    ok_phone, phone_normalized, err_phone = validate_phone(payload.get("phone"))
    if not ok_phone:
        errors["phone"] = err_phone

    raw_session = payload.get("session_type", payload.get("request_type"))
    ok_session, session_type, err_session = validate_session_type(raw_session)
    if not ok_session:
        errors["session_type"] = err_session

    ok_date, preferred_date, err_date = validate_preferred_date(
        payload.get("preferred_date", "")
    )
    if not ok_date:
        errors["preferred_date"] = err_date

    ok_finish, finish, err_finish = validate_finish(payload.get("finish"))
    if not ok_finish:
        errors["finish"] = err_finish

    ok_mode, riding_mode, err_mode = validate_riding_mode(payload.get("riding_mode"))
    if not ok_mode:
        errors["riding_mode"] = err_mode

    ok_mass, rider_mass_kg, err_mass = validate_int_range(
        payload.get("rider_mass_kg", 80),
        RIDER_MASS_MIN,
        RIDER_MASS_MAX,
        "masa vozača",
    )
    if not ok_mass:
        errors["rider_mass_kg"] = err_mass

    ok_preload, preload_mm, err_preload = validate_int_range(
        payload.get("preload_mm", 7),
        PRELOAD_MIN,
        PRELOAD_MAX,
        "predopterećenje opruge",
    )
    if not ok_preload:
        errors["preload_mm"] = err_preload

    ok_rebound, rebound_clicks, err_rebound = validate_int_range(
        payload.get("rebound_clicks", 10),
        REBOUND_MIN,
        REBOUND_MAX,
        "prigušenje povrata",
    )
    if not ok_rebound:
        errors["rebound_clicks"] = err_rebound

    ok_sprocket, rear_sprocket, err_sprocket = validate_int_range(
        payload.get("rear_sprocket", 42),
        REAR_SPROCKET_MIN,
        REAR_SPROCKET_MAX,
        "zadnji lančanik",
    )
    if not ok_sprocket:
        errors["rear_sprocket"] = err_sprocket

    ok_notes, notes, err_notes = validate_notes(payload.get("notes", ""))
    if not ok_notes:
        errors["notes"] = err_notes

    if payload.get("consent") is not True:
        errors["consent"] = "Potrebna je saglasnost sa politikom privatnosti."

    if errors:
        return None, errors

    cleaned = {
        "full_name": full_name,
        "email": email,
        "phone_normalized": phone_normalized,
        "session_type": session_type,
        "preferred_date": preferred_date,
        "finish": finish,
        "riding_mode": riding_mode,
        "rider_mass_kg": rider_mass_kg,
        "preload_mm": preload_mm,
        "rebound_clicks": rebound_clicks,
        "rear_sprocket": rear_sprocket,
        "notes": notes,
    }
    return cleaned, {}


def validate_telemetry_payload(
    payload: dict[str, Any],
) -> tuple[dict[str, Any] | None, dict[str, str]]:
    """Validira kompletan payload za `POST /api/telemetry/simulate`."""
    errors: dict[str, str] = {}

    ok_mode, riding_mode, err_mode = validate_riding_mode(payload.get("riding_mode"))
    if not ok_mode:
        errors["riding_mode"] = err_mode

    ok_mass, rider_mass_kg, err_mass = validate_int_range(
        payload.get("rider_mass_kg"),
        RIDER_MASS_MIN,
        RIDER_MASS_MAX,
        "masa vozača",
    )
    if not ok_mass:
        errors["rider_mass_kg"] = err_mass

    ok_preload, preload_mm, err_preload = validate_int_range(
        payload.get("preload_mm"),
        PRELOAD_MIN,
        PRELOAD_MAX,
        "predopterećenje opruge",
    )
    if not ok_preload:
        errors["preload_mm"] = err_preload

    ok_rebound, rebound_clicks, err_rebound = validate_int_range(
        payload.get("rebound_clicks"),
        REBOUND_MIN,
        REBOUND_MAX,
        "prigušenje povrata",
    )
    if not ok_rebound:
        errors["rebound_clicks"] = err_rebound

    ok_sprocket, rear_sprocket, err_sprocket = validate_int_range(
        payload.get("rear_sprocket"),
        REAR_SPROCKET_MIN,
        REAR_SPROCKET_MAX,
        "zadnji lančanik",
    )
    if not ok_sprocket:
        errors["rear_sprocket"] = err_sprocket

    ok_surface, surface, err_surface = validate_surface(payload.get("surface"))
    if not ok_surface:
        errors["surface"] = err_surface

    ok_speed, corner_speed_kmh, err_speed = validate_float_range(
        payload.get("corner_speed_kmh"),
        CORNER_SPEED_MIN,
        CORNER_SPEED_MAX,
        "brzina u krivini",
    )
    if not ok_speed:
        errors["corner_speed_kmh"] = err_speed

    ok_radius, corner_radius_m, err_radius = validate_float_range(
        payload.get("corner_radius_m"),
        CORNER_RADIUS_MIN,
        CORNER_RADIUS_MAX,
        "poluprečnik krivine",
    )
    if not ok_radius:
        errors["corner_radius_m"] = err_radius

    ok_long_g, longitudinal_g, err_long_g = validate_float_range(
        payload.get("longitudinal_g", 0.0),
        LONGITUDINAL_G_MIN,
        LONGITUDINAL_G_MAX,
        "uzdužno ubrzanje",
    )
    if not ok_long_g:
        errors["longitudinal_g"] = err_long_g

    if errors:
        return None, errors

    cleaned = {
        "riding_mode": riding_mode,
        "rider_mass_kg": rider_mass_kg,
        "preload_mm": preload_mm,
        "rebound_clicks": rebound_clicks,
        "rear_sprocket": rear_sprocket,
        "surface": surface,
        "corner_speed_kmh": corner_speed_kmh,
        "corner_radius_m": corner_radius_m,
        "longitudinal_g": longitudinal_g,
    }
    return cleaned, {}
