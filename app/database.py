"""SQLite (WAL) perzistencija i lokalni outbox zapis za SOKO R-01.

Svi SQL upiti su strogo parametrizovani (? placeholderi) bez ikakve konkatenacije.
"""

from __future__ import annotations

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
from typing import Any, Iterator

from app.validation import sanitize_text_for_html

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "soko_r01.db"
DEFAULT_OUTBOX_DIR = PROJECT_ROOT / "data" / "outbox"

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone_normalized TEXT NOT NULL,
    session_type TEXT NOT NULL,
    preferred_date TEXT NOT NULL,
    finish TEXT NOT NULL,
    riding_mode TEXT NOT NULL,
    rider_mass_kg INTEGER NOT NULL,
    preload_mm INTEGER NOT NULL,
    rebound_clicks INTEGER NOT NULL,
    rear_sprocket INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    payload_sha256 TEXT NOT NULL,
    signature_hmac TEXT NOT NULL,
    created_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bookings_created_at
    ON bookings (created_at_utc);
"""


def resolve_db_path(explicit_path: str | Path | None = None) -> Path:
    """Određuje putanju SQLite baze iz argumenta ili env promenljivih."""
    if explicit_path is not None:
        return Path(explicit_path)
    env_path = (
        os.getenv("DATABASE_PATH", "").strip()
        or os.getenv("SOKO_DB_PATH", "").strip()
    )
    if env_path:
        return Path(env_path)
    return DEFAULT_DB_PATH


def resolve_outbox_dir(explicit_dir: str | Path | None = None) -> Path:
    """Određuje folder za lokalni JSON outbox kada SMTP nije podešen."""
    if explicit_dir is not None:
        return Path(explicit_dir)
    env_dir = os.getenv("SOKO_OUTBOX_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    return DEFAULT_OUTBOX_DIR


@contextmanager
def get_connection(db_path: str | Path | None = None) -> Iterator[sqlite3.Connection]:
    """Otvara SQLite konekciju sa WAL režimom i foreign_keys ograničenjem."""
    target = resolve_db_path(db_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(target), timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA busy_timeout=5000;")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: str | Path | None = None) -> Path:
    """Inicijalizuje šemu SQLite baze i vraća njenu putanju."""
    target = resolve_db_path(db_path)
    with get_connection(target) as conn:
        conn.executescript(_SCHEMA_SQL)
    return target


def check_db_ready(db_path: str | Path | None = None) -> bool:
    """Proverava dostupnost SQLite baze jednostavnim parametrizovanim upitom."""
    try:
        with get_connection(db_path) as conn:
            row = conn.execute("SELECT 1 AS ready").fetchone()
            return bool(row and row["ready"] == 1)
    except sqlite3.Error:
        return False


def insert_booking(
    record: dict[str, Any],
    db_path: str | Path | None = None,
) -> int:
    """Upisuje validiranu rezervaciju parametrizovanim INSERT upitom."""
    sql = """
        INSERT INTO bookings (
            booking_code,
            full_name,
            email,
            phone_normalized,
            session_type,
            preferred_date,
            finish,
            riding_mode,
            rider_mass_kg,
            preload_mm,
            rebound_clicks,
            rear_sprocket,
            notes,
            payload_sha256,
            signature_hmac,
            created_at_utc
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """
    params = (
        record["booking_code"],
        record["full_name"],
        record["email"],
        record["phone_normalized"],
        record["session_type"],
        record["preferred_date"],
        record["finish"],
        record["riding_mode"],
        record["rider_mass_kg"],
        record["preload_mm"],
        record["rebound_clicks"],
        record["rear_sprocket"],
        record["notes"],
        record["payload_sha256"],
        record["signature_hmac"],
        record["created_at_utc"],
    )
    with get_connection(db_path) as conn:
        cursor = conn.execute(sql, params)
        return int(cursor.lastrowid or 0)


def get_booking_by_code(
    booking_code: str,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Dohvata zapis rezervacije po kodu isključivo parametrizovanim SELECT upitom."""
    sql = """
        SELECT
            booking_code,
            full_name,
            email,
            phone_normalized,
            session_type,
            preferred_date,
            finish,
            riding_mode,
            rider_mass_kg,
            preload_mm,
            rebound_clicks,
            rear_sprocket,
            notes,
            payload_sha256,
            signature_hmac,
            created_at_utc
        FROM bookings
        WHERE booking_code = ?
        LIMIT 1
    """
    with get_connection(db_path) as conn:
        row = conn.execute(sql, (booking_code,)).fetchone()
        return dict(row) if row is not None else None


def write_outbox_record(
    record: dict[str, Any],
    outbox_dir: str | Path | None = None,
) -> Path | None:
    """Zapisuje lokalni JSON nacrt notifikacije kada SMTP nije konfigurisan.

    Nikada ne lažira From zaglavlje: korisnikov validirani email čuva se u Reply-To.
    """
    if os.getenv("SMTP_HOST", "").strip():
        return None

    target_dir = resolve_outbox_dir(outbox_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    safe_code = record["booking_code"]
    out_file = target_dir / f"{safe_code}.json"

    envelope = {
        "delivery_mode": "local_outbox",
        "booking_code": safe_code,
        "created_at_utc": record["created_at_utc"],
        "from": os.getenv("MAIL_FROM", "noreply@soko-atelier.local"),
        "reply_to": record["email"],
        "subject": f"SOKO R-01 rezervacija [{safe_code}]",
        "summary_html_safe": {
            "full_name": sanitize_text_for_html(record["full_name"]),
            "session_type": record["session_type"],
            "preferred_date": record["preferred_date"],
            "finish": record["finish"],
            "riding_mode": record["riding_mode"],
            "rider_mass_kg": record["rider_mass_kg"],
            "preload_mm": record["preload_mm"],
            "rebound_clicks": record["rebound_clicks"],
            "rear_sprocket": record["rear_sprocket"],
            "notes": sanitize_text_for_html(record["notes"]),
        },
        "payload_sha256": record["payload_sha256"],
    }
    out_file.write_text(
        json.dumps(envelope, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return out_file
