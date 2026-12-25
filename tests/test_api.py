"""Funkcionalni testovi API endpointa, fizike SOKO R-01 i SQLite/HMAC toka."""

from __future__ import annotations

import json
import math
from pathlib import Path
import time

from app.database import get_booking_by_code
from app.physics import GRAVITY_M_S2


def test_health_endpoint(client) -> None:
    resp = client.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["service"] == "soko-r01-api"
    assert body["mode"] == "api"
    assert body["db_ready"] is True


def test_telemetry_physics_accuracy_track_mode(client, valid_telemetry_payload) -> None:
    resp = client.post("/api/telemetry/simulate", json=valid_telemetry_payload)
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True

    metrics = body["metrics"]
    # SOKO R-01 referentne vrednosti: 214 KS, 122 Nm, 176 kg suva masa
    assert metrics["peak_hp"] == 214.0
    assert metrics["peak_nm"] == 122.0
    assert metrics["dry_mass_kg"] == 176.0
    assert metrics["total_mass_kg"] == 194.0 + 82.0

    # Tačnost jednačine ugla nagiba: atan(v^2 / (g * r))
    v_ms = 110.0 / 3.6
    expected_lat_g = (v_ms * v_ms) / (120.0 * GRAVITY_M_S2)
    expected_lean = math.degrees(math.atan(expected_lat_g))
    assert math.isclose(metrics["lean_angle_deg"], expected_lean, abs_tol=0.02)
    assert math.isclose(metrics["lateral_g"], expected_lat_g, abs_tol=0.002)

    # Kamov krug za dry-asphalt (mu = 1.05, longitudinal_g = 0)
    expected_grip = expected_lat_g / 1.05
    assert math.isclose(metrics["grip_ratio"], expected_grip, abs_tol=0.002)
    assert metrics["traction_alert"] == "nominal"

    # Realistični opsezi performansi i vešanja
    assert 2.4 <= metrics["zero_to_100_s"] <= 4.0
    assert 5.5 <= metrics["zero_to_200_s"] <= 9.5
    assert 285.0 <= metrics["top_speed_kmh"] <= 325.0
    assert 8.0 <= metrics["static_sag_mm"] <= 16.0
    assert 26.0 <= metrics["rider_sag_mm"] <= 38.0
    assert metrics["suspension_balance"] == "optimal"

    # Dyno kriva sadrži tačke od 2000 do 14500 o/min uključujući 10500 i 13500
    dyno = body["dyno_curve"]
    rpms = [pt["rpm"] for pt in dyno]
    assert rpms[0] == 2000
    assert rpms[-1] == 14500
    assert 10500 in rpms
    assert 13500 in rpms
    at_10500 = next(pt for pt in dyno if pt["rpm"] == 10500)
    at_13500 = next(pt for pt in dyno if pt["rpm"] == 13500)
    assert at_10500["nm"] == 122.0
    assert math.isclose(at_13500["hp"], 214.0, abs_tol=0.05)


def test_telemetry_riding_modes_and_traction_limit(client, valid_telemetry_payload) -> None:
    rain_resp = client.post(
        "/api/telemetry/simulate",
        json={**valid_telemetry_payload, "riding_mode": "rain"},
    )
    track_resp = client.post(
        "/api/telemetry/simulate",
        json={**valid_telemetry_payload, "riding_mode": "track"},
    )
    assert rain_resp.status_code == 200
    assert track_resp.status_code == 200
    assert rain_resp.json()["metrics"]["peak_hp"] < track_resp.json()["metrics"]["peak_hp"]
    assert rain_resp.json()["metrics"]["top_speed_kmh"] < track_resp.json()["metrics"]["top_speed_kmh"]

    # Visoka brzina u oštroj krivini na vlažnom asfaltu mora aktivirati limit alarm
    limit_resp = client.post(
        "/api/telemetry/simulate",
        json={
            **valid_telemetry_payload,
            "surface": "wet-asphalt",
            "corner_speed_kmh": 135,
            "corner_radius_m": 90,
        },
    )
    assert limit_resp.status_code == 200
    assert limit_resp.json()["metrics"]["grip_ratio"] >= 0.98
    assert limit_resp.json()["metrics"]["traction_alert"] == "limit"


def test_telemetry_bounds_rejection(client, valid_telemetry_payload) -> None:
    bad_payload = {
        **valid_telemetry_payload,
        "riding_mode": "invalid-mode",
        "rider_mass_kg": 250,
        "preload_mm": 25,
        "rebound_clicks": 0,
        "rear_sprocket": 50,
        "surface": "ice",
        "corner_speed_kmh": 500,
        "corner_radius_m": 2,
    }
    resp = client.post("/api/telemetry/simulate", json=bad_payload)
    assert resp.status_code == 422
    errors = resp.json()["errors"]
    for field in (
        "riding_mode",
        "rider_mass_kg",
        "preload_mm",
        "rebound_clicks",
        "rear_sprocket",
        "surface",
        "corner_speed_kmh",
        "corner_radius_m",
    ):
        assert field in errors


def test_full_booking_sqlite_outbox_and_hmac_verify_flow(
    client,
    isolated_app,
    valid_booking_payload,
) -> None:
    # 1. Kreiraj rezervaciju
    create_resp = client.post("/api/bookings", json=valid_booking_payload)
    assert create_resp.status_code == 201
    created = create_resp.json()
    assert created["ok"] is True
    booking_pass = created["pass"]
    booking_code = booking_pass["booking_code"]
    signature_hmac = booking_pass["signature_hmac"]

    assert booking_code.startswith("SOKO-")
    assert len(signature_hmac) == 64
    assert len(booking_pass["payload_sha256"]) == 64

    # 2. Proveri da je upisana u SQLite bazu
    db_row = get_booking_by_code(booking_code, db_path=isolated_app.state.db_path)
    assert db_row is not None
    assert db_row["full_name"] == "Milan Petrović"
    assert db_row["email"] == "milan.petrovic@example.com"
    assert db_row["phone_normalized"] == "+381641234567"
    assert db_row["signature_hmac"] == signature_hmac

    # 3. Proveri da je lokalni outbox zapis kreiran bez lažiranja From adrese
    outbox_file = Path(isolated_app.state.outbox_dir) / f"{booking_code}.json"
    assert outbox_file.is_file()
    outbox_data = json.loads(outbox_file.read_text(encoding="utf-8"))
    assert outbox_data["reply_to"] == "milan.petrovic@example.com"
    assert outbox_data["from"] != "milan.petrovic@example.com"

    # 4. Verifikuj validnu propusnicu preko POST /api/bookings/verify (bez curenja PII!)
    verify_resp = client.post(
        "/api/bookings/verify",
        json={
            "booking_code": booking_code,
            "signature_hmac": signature_hmac,
        },
    )
    assert verify_resp.status_code == 200
    verify_body = verify_resp.json()
    assert verify_body["ok"] is True
    assert verify_body["valid"] is True
    assert verify_body["booking_code"] == booking_code
    assert verify_body["finish"] == "titanium-alabaster"
    assert "email" not in verify_body
    assert "phone" not in verify_body
    assert "full_name" not in verify_body

    # 5. Izmenjeni potpis mora biti odbijen
    flipped_char = "0" if signature_hmac[-1] != "0" else "1"
    tampered_sig = signature_hmac[:-1] + flipped_char
    tampered_resp = client.post(
        "/api/bookings/verify",
        json={
            "booking_code": booking_code,
            "signature_hmac": tampered_sig,
        },
    )
    assert tampered_resp.status_code == 200
    assert tampered_resp.json()["valid"] is False
    assert tampered_resp.json()["reason"] == "invalid_or_unknown_pass"

    # 6. Nepostojeći kod vraća identičan generički odgovor (bez enumeracije)
    unknown_resp = client.post(
        "/api/bookings/verify",
        json={
            "booking_code": "SOKO-20261225-AAAAAA",
            "signature_hmac": signature_hmac,
        },
    )
    assert unknown_resp.status_code == 200
    assert unknown_resp.json()["valid"] is False
    assert unknown_resp.json()["reason"] == "invalid_or_unknown_pass"


def test_booking_supports_form_started_at_and_request_type_alias(
    client, valid_booking_payload
) -> None:
    payload = dict(valid_booking_payload)
    payload.pop("client_elapsed_ms")
    payload["form_started_at"] = time.time() - 5.0
    payload["request_type"] = payload.pop("session_type")

    resp = client.post("/api/bookings", json=payload)
    assert resp.status_code == 201
    assert resp.json()["pass"]["session_type"] == "studio-presentation"
