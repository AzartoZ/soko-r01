"""Bezbednosni testovi („Štit & Integritet“): headeri, limiti, anti-bot, CSRF, injekcije."""

from __future__ import annotations

import time

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.security import MAX_BODY_BYTES, SlidingWindowRateLimiter, get_hmac_secret

REQUIRED_SECURITY_HEADERS = {
    "content-security-policy",
    "strict-transport-security",
    "x-content-type-options",
    "referrer-policy",
    "permissions-policy",
    "cross-origin-opener-policy",
    "x-frame-options",
}


def test_security_headers_present_on_api_and_static_routes(client) -> None:
    for path in ("/api/health", "/shared/validation-cases.json", "/"):
        resp = client.get(path)
        header_keys = {k.lower() for k in resp.headers.keys()}
        assert REQUIRED_SECURITY_HEADERS.issubset(header_keys)
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["x-frame-options"] == "DENY"
        assert resp.headers["cross-origin-opener-policy"] == "same-origin"
        assert "script-src 'self'" in resp.headers["content-security-policy"]
        assert "unsafe-inline" not in resp.headers["content-security-policy"]
        assert "frame-ancestors 'none'" in resp.headers["content-security-policy"]

    api_resp = client.get("/api/health")
    assert api_resp.headers.get("cache-control") == "no-store"


def test_honeypot_rejection(client, valid_booking_payload) -> None:
    payload = {**valid_booking_payload, "website": "https://spam-bot.example"}
    resp = client.post("/api/bookings", json=payload)
    assert resp.status_code == 400
    assert resp.json()["ok"] is False
    assert "pass" not in resp.json()


def test_too_fast_bot_submit_rejected_elapsed_ms(client, valid_booking_payload) -> None:
    payload = {**valid_booking_payload, "client_elapsed_ms": 400}
    resp = client.post("/api/bookings", json=payload)
    assert resp.status_code == 400
    assert resp.json()["ok"] is False


def test_too_fast_bot_submit_rejected_form_started_at(client, valid_booking_payload) -> None:
    payload = dict(valid_booking_payload)
    payload.pop("client_elapsed_ms")
    payload["form_started_at"] = time.time() - 0.5
    resp = client.post("/api/bookings", json=payload)
    assert resp.status_code == 400
    assert resp.json()["ok"] is False


def test_xss_sqli_and_crlf_payloads_rejected(client, valid_booking_payload) -> None:
    xss_payload = {
        **valid_booking_payload,
        "notes": "<script>alert('xss')</script>",
    }
    resp_xss = client.post("/api/bookings", json=xss_payload)
    assert resp_xss.status_code == 422
    assert "notes" in resp_xss.json()["errors"]

    crlf_payload = {
        **valid_booking_payload,
        "email": "milan@example.com\r\nBcc: attacker@example.com",
    }
    resp_crlf = client.post("/api/bookings", json=crlf_payload)
    assert resp_crlf.status_code == 422
    assert "email" in resp_crlf.json()["errors"]

    sqli_name_payload = {
        **valid_booking_payload,
        "full_name": "Milan'; DROP TABLE bookings; --",
    }
    resp_sqli = client.post("/api/bookings", json=sqli_name_payload)
    assert resp_sqli.status_code == 422
    assert "full_name" in resp_sqli.json()["errors"]

    # SQLi pokušaj u verify endpointu ne ruši bazu i vraća generički valid=False
    sqli_verify = client.post(
        "/api/bookings/verify",
        json={
            "booking_code": "' OR '1'='1",
            "signature_hmac": "a" * 64,
        },
    )
    assert sqli_verify.status_code == 200
    assert sqli_verify.json()["valid"] is False
    # Proveri da je baza potpuno netaknuta
    assert client.get("/api/health").json()["db_ready"] is True


def test_payload_larger_than_16kb_returns_413_with_security_headers(
    client, valid_booking_payload
) -> None:
    oversized = {
        **valid_booking_payload,
        "notes": "A" * (MAX_BODY_BYTES + 512),
    }
    resp = client.post("/api/bookings", json=oversized)
    assert resp.status_code == 413
    assert resp.json()["ok"] is False
    assert resp.headers["x-frame-options"] == "DENY"
    assert resp.headers["x-content-type-options"] == "nosniff"


def test_rate_limit_exhaustion_returns_429_and_headers(
    tmp_path, valid_booking_payload
) -> None:
    tight_limiter = SlidingWindowRateLimiter(
        window_seconds=60,
        bucket_limits={"bookings": 3, "telemetry": 3, "verify": 3},
    )
    app = create_app(
        db_path=tmp_path / "rl.db",
        outbox_dir=tmp_path / "outbox",
        rate_limiter=tight_limiter,
        hmac_secret="unit-test-rate-limit-hmac-secret-at-least-32-chars",
    )
    with TestClient(app) as limited_client:
        for idx in range(3):
            resp = limited_client.post("/api/bookings", json=valid_booking_payload)
            assert resp.status_code == 201
            assert int(resp.headers["x-ratelimit-remaining"]) == 2 - idx

        blocked = limited_client.post("/api/bookings", json=valid_booking_payload)
        assert blocked.status_code == 429
        assert blocked.json()["ok"] is False
        assert blocked.headers["x-ratelimit-remaining"] == "0"
        assert int(blocked.headers["retry-after"]) >= 1


def test_disallowed_http_method_returns_405(client) -> None:
    resp_get_bookings = client.get("/api/bookings")
    assert resp_get_bookings.status_code == 405
    assert resp_get_bookings.json()["ok"] is False

    resp_delete_health = client.delete("/api/health")
    assert resp_delete_health.status_code == 405


def test_bad_origin_and_referer_return_403(client, valid_booking_payload) -> None:
    bad_origin = client.post(
        "/api/bookings",
        json=valid_booking_payload,
        headers={"Origin": "https://evil-attacker.example"},
    )
    assert bad_origin.status_code == 403
    assert bad_origin.json()["ok"] is False

    bad_referer = client.post(
        "/api/bookings",
        json=valid_booking_payload,
        headers={"Referer": "https://evil-attacker.example/form.html"},
    )
    assert bad_referer.status_code == 403

    # Same-origin (testserver) prolazi uredno
    same_origin = client.post(
        "/api/bookings",
        json=valid_booking_payload,
        headers={"Origin": "http://testserver"},
    )
    assert same_origin.status_code == 201


def test_unsupported_content_type_returns_415(client) -> None:
    resp = client.post(
        "/api/bookings",
        content="full_name=Milan",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    assert resp.status_code == 415
    assert resp.json()["ok"] is False


def test_path_traversal_blocked_on_static_and_shared(client) -> None:
    for path in (
        "/static/../app/main.py",
        "/static/..%2fapp%2fmain.py",
        "/shared/../pyproject.toml",
    ):
        resp = client.get(path)
        assert resp.status_code == 404


def test_production_env_requires_hmac_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SOKO_ENV", "production")
    monkeypatch.delenv("BOOKING_HMAC_SECRET", raising=False)
    monkeypatch.delenv("SOKO_SIGNING_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        get_hmac_secret()


def test_unhandled_500_never_leaks_stack_trace(
    tmp_path, monkeypatch: pytest.MonkeyPatch, valid_booking_payload
) -> None:
    app = create_app(
        db_path=tmp_path / "err.db",
        outbox_dir=tmp_path / "outbox",
        hmac_secret="unit-test-500-hmac-secret-at-least-32-characters",
    )

    def _boom(*args, **kwargs):
        raise RuntimeError("SECRET_SQL_INTERNAL_DETAIL_DO_NOT_LEAK")

    monkeypatch.setattr("app.main.insert_booking", _boom)

    with TestClient(app, raise_server_exceptions=False) as err_client:
        resp = err_client.post("/api/bookings", json=valid_booking_payload)
        assert resp.status_code == 500
        body = resp.json()
        assert body["ok"] is False
        assert "SECRET_SQL_INTERNAL_DETAIL_DO_NOT_LEAK" not in resp.text
        assert "Traceback" not in resp.text
        assert resp.headers["x-frame-options"] == "DENY"


def test_webp_and_static_assets_serve_exact_mime_with_nosniff(client) -> None:
    resp = client.get("/static/media/hero-soko-r01.webp")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("image/webp")
    assert resp.headers["x-content-type-options"] == "nosniff"

    js_resp = client.get("/static/js/main.js")
    assert js_resp.status_code == 200
    assert "javascript" in js_resp.headers["content-type"]
    assert js_resp.headers["x-content-type-options"] == "nosniff"

    for media_path, expected_mime in (
        ("/static/media/soko-v4-turntable.mp4", "video/mp4"),
        ("/static/media/soko-v4-turntable.webm", "video/webm"),
        ("/static/media/soko-v4-poster.webp", "image/webp"),
    ):
        m_resp = client.get(media_path)
        assert m_resp.status_code == 200
        assert m_resp.headers["content-type"].startswith(expected_mime)
        assert m_resp.headers["x-content-type-options"] == "nosniff"
        assert "media-src 'self'" in m_resp.headers["content-security-policy"]
