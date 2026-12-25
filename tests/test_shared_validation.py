"""Verifikacija deljenog validacionog ugovora `shared/validation-cases.json`."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

import pytest

from app.validation import (
    validate_email,
    validate_finish,
    validate_full_name,
    validate_notes,
    validate_phone,
    validate_riding_mode,
    validate_session_type,
    validate_surface,
)

CONTRACT_PATH = Path(__file__).resolve().parent.parent / "shared" / "validation-cases.json"
CONTRACT_DATA: dict[str, Any] = json.loads(CONTRACT_PATH.read_text(encoding="utf-8"))

VALIDATORS: dict[str, Callable[[Any], tuple[bool, str, str]]] = {
    "phone": validate_phone,
    "email": validate_email,
    "full_name": validate_full_name,
    "finish": validate_finish,
    "riding_mode": validate_riding_mode,
    "session_type": validate_session_type,
    "surface": validate_surface,
    "notes": validate_notes,
}


def _collect_cases() -> list[tuple[str, str, bool, str]]:
    collected: list[tuple[str, str, bool, str]] = []
    for field_name, field_spec in CONTRACT_DATA["fields"].items():
        for case in field_spec["cases"]:
            collected.append(
                (
                    field_name,
                    case["input"],
                    case["expected_valid"],
                    case["note"],
                )
            )
    return collected


ALL_CONTRACT_CASES = _collect_cases()


def test_contract_contains_critical_phone_12_345_case() -> None:
    """Deljeni ugovor mora eksplicitno sadržati slučaj '12-345' -> false."""
    phone_cases = CONTRACT_DATA["fields"]["phone"]["cases"]
    matching = [c for c in phone_cases if c["input"] == "12-345"]
    assert len(matching) == 1
    assert matching[0]["expected_valid"] is False


@pytest.mark.parametrize("field_name,raw_input,expected_valid,note", ALL_CONTRACT_CASES)
def test_shared_validation_contract_cases(
    field_name: str,
    raw_input: str,
    expected_valid: bool,
    note: str,
) -> None:
    """Svaki slučaj iz `shared/validation-cases.json` mora tačno odgovarati Python validatoru."""
    validator = VALIDATORS[field_name]
    is_valid, _, _ = validator(raw_input)
    assert is_valid is expected_valid, (
        f"Neusklađenost za polje '{field_name}' ulaz={raw_input!r} ({note}): "
        f"očekivano {expected_valid}, dobijeno {is_valid}"
    )


def test_booking_endpoint_rejects_12_345_phone(client, valid_booking_payload) -> None:
    """API endpoint `/api/bookings` mora odbiti telefon '12-345' statusom 422."""
    payload = {**valid_booking_payload, "phone": "12-345"}
    resp = client.post("/api/bookings", json=payload)
    assert resp.status_code == 422
    body = resp.json()
    assert body["ok"] is False
    assert "phone" in body["errors"]


def test_shared_contract_served_over_http(client) -> None:
    """Deljeni ugovor mora biti dostupan preko `/shared/validation-cases.json`."""
    resp = client.get("/shared/validation-cases.json")
    assert resp.status_code == 200
    data = resp.json()
    assert data["version"] == CONTRACT_DATA["version"]
    assert "phone" in data["fields"]
