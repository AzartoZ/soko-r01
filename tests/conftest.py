"""Zajedničke pytest fixture funkcije za izolovano in-process ASGI testiranje."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.security import SlidingWindowRateLimiter


@pytest.fixture()
def isolated_app(tmp_path: Path):
    """Kreira izolovanu FastAPI instancu sa privremenom SQLite bazom i outbox folderom."""
    db_file = tmp_path / "soko_test.db"
    outbox_dir = tmp_path / "outbox"
    limiter = SlidingWindowRateLimiter(
        window_seconds=60,
        bucket_limits={"bookings": 10, "telemetry": 30, "verify": 20},
    )
    return create_app(
        db_path=db_file,
        outbox_dir=outbox_dir,
        rate_limiter=limiter,
        hmac_secret="test-ephemeral-secret-for-soko-r01-unit-suite-32bytes",
    )


@pytest.fixture()
def client(isolated_app) -> TestClient:
    """In-process FastAPI TestClient bez pokretanja lokalnog HTTP servera."""
    with TestClient(isolated_app) as test_client:
        yield test_client


@pytest.fixture()
def valid_booking_payload() -> dict[str, Any]:
    """Validan primer zahteva za rezervaciju test vožnje / prezentacije."""
    return {
        "full_name": "Milan Petrović",
        "email": "milan.petrovic@example.com",
        "phone": "+381 64 123 4567",
        "session_type": "studio-presentation",
        "preferred_date": "2027-03-15",
        "finish": "titanium-alabaster",
        "riding_mode": "street",
        "rider_mass_kg": 82,
        "preload_mm": 7,
        "rebound_clicks": 10,
        "rear_sprocket": 42,
        "notes": "Zanima me podešavanje zadnjeg lančanika 43T.",
        "consent": True,
        "website": "",
        "client_elapsed_ms": 6500,
    }


@pytest.fixture()
def valid_telemetry_payload() -> dict[str, Any]:
    """Validan primer zahteva za simulaciju telemetrije i šasije."""
    return {
        "riding_mode": "track",
        "rider_mass_kg": 82,
        "preload_mm": 7,
        "rebound_clicks": 10,
        "rear_sprocket": 42,
        "surface": "dry-asphalt",
        "corner_speed_kmh": 110,
        "corner_radius_m": 120,
    }
