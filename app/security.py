"""Bezbednosni sloj aplikacije SOKO R-01 („Štit & Integritet“).

Uključuje:
- ASGI middleware za stroga HTTP bezbednosna zaglavlja (CSP, HSTS, COOP, XFO, itd.)
- ASGI zaštitu maksimalne veličine tela zahteva (16 KB -> 413 Payload Too Large)
- Klizni (sliding-window) rate limiter u memoriji sa Retry-After i X-RateLimit-Remaining
- Origin/Referer CSRF proveru za mutirajuće /api/* zahteve
- Anti-bot proveru (honeypot polje + minimalno vreme popunjavanja forme)
- HMAC-SHA256 potpisivanje digitalnih propusnica i constant-time verifikaciju
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from datetime import datetime
import hashlib
import hmac
import json
import math
import os
import secrets
import threading
import time
from typing import Any
from urllib.parse import urlparse

from fastapi import Request

MAX_BODY_BYTES = 16 * 1024  # 16 KB

CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' https://fonts.googleapis.com; "
    "font-src 'self' https://fonts.gstatic.com; "
    "img-src 'self' data:; "
    "media-src 'self'; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)

SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"content-security-policy", CSP_POLICY.encode("ascii")),
    (b"strict-transport-security", b"max-age=63072000; includeSubDomains; preload"),
    (b"x-content-type-options", b"nosniff"),
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=(), payment=(), usb=()"),
    (b"cross-origin-opener-policy", b"same-origin"),
    (b"x-frame-options", b"DENY"),
)

_BOOKING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_EPHEMERAL_LOCK = threading.Lock()
_EPHEMERAL_SECRET: str | None = None


def get_env_mode() -> str:
    return os.getenv("SOKO_ENV", "development").strip().lower()


def get_hmac_secret() -> str:
    """Čita HMAC tajni ključ iz okruženja; u dev/test generiše efemerni ključ po procesu."""
    secret = (
        os.getenv("BOOKING_HMAC_SECRET", "").strip()
        or os.getenv("SOKO_SIGNING_SECRET", "").strip()
    )
    if secret:
        if get_env_mode() == "production" and len(secret) < 32:
            raise RuntimeError(
                "BOOKING_HMAC_SECRET / SOKO_SIGNING_SECRET mora imati najmanje 32 znaka u produkciji."
            )
        return secret

    if get_env_mode() == "production":
        raise RuntimeError(
            "BOOKING_HMAC_SECRET / SOKO_SIGNING_SECRET mora biti podešen u produkcionom okruženju."
        )

    global _EPHEMERAL_SECRET
    with _EPHEMERAL_LOCK:
        if _EPHEMERAL_SECRET is None:
            _EPHEMERAL_SECRET = secrets.token_hex(32)
        return _EPHEMERAL_SECRET


def generate_booking_code(created_dt: datetime) -> str:
    """Generiše jedinstveni nepredvidivi kod rezervacije (SOKO-YYYYMMDD-XXXXXX)."""
    suffix = "".join(secrets.choice(_BOOKING_CODE_ALPHABET) for _ in range(6))
    return f"SOKO-{created_dt.strftime('%Y%m%d')}-{suffix}"


def compute_payload_sha256(canonical_record: dict[str, Any]) -> str:
    """Računa deterministički SHA-256 otisak kanonskog zapisa rezervacije."""
    encoded = json.dumps(
        canonical_record,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def sign_booking_pass(
    booking_code: str,
    created_at_utc: str,
    payload_sha256: str,
    secret: str | None = None,
) -> str:
    """Potpisuje digitalnu propusnicu algoritmom HMAC-SHA256."""
    key = (secret if secret is not None else get_hmac_secret()).encode("utf-8")
    message = f"{booking_code}|{created_at_utc}|{payload_sha256}".encode("utf-8")
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def verify_booking_signature(
    booking_code: str,
    created_at_utc: str,
    payload_sha256: str,
    provided_signature: str,
    secret: str | None = None,
) -> bool:
    """Verifikuje HMAC-SHA256 potpis poređenjem u konstantnom vremenu."""
    if not isinstance(provided_signature, str) or len(provided_signature) != 64:
        return False
    expected = sign_booking_pass(
        booking_code=booking_code,
        created_at_utc=created_at_utc,
        payload_sha256=payload_sha256,
        secret=secret,
    )
    return hmac.compare_digest(expected, provided_signature)


class SecurityHeadersMiddleware:
    """Čist ASGI middleware koji postavlja obavezni skup HTTP bezbednosnih zaglavlja."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")

        async def send_with_headers(message: dict[str, Any]) -> None:
            if message.get("type") == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {name.lower() for name, _ in headers}
                for key, value in SECURITY_HEADERS:
                    if key not in existing:
                        headers.append((key, value))
                if path.startswith("/api/") and b"cache-control" not in existing:
                    headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_headers)


class MaxBodySizeMiddleware:
    """Čist ASGI middleware koji strogo ograničava veličinu tela zahteva na 16 KB."""

    def __init__(self, app: Any, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def _send_413(self, send: Any) -> None:
        payload = json.dumps(
            {
                "ok": False,
                "error": "Telo zahteva premašuje dozvoljeno ograničenje od 16 KB.",
            },
            ensure_ascii=False,
        ).encode("utf-8")
        await send(
            {
                "type": "http.response.start",
                "status": 413,
                "headers": [
                    (b"content-type", b"application/json; charset=utf-8"),
                    (b"content-length", str(len(payload)).encode("ascii")),
                ],
            }
        )
        await send({"type": "http.response.body", "body": payload, "more_body": False})

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        method = scope.get("method", "GET").upper()
        if method not in {"POST", "PUT", "PATCH"}:
            await self.app(scope, receive, send)
            return

        # Brza provera Content-Length zaglavlja pre čitanja tela
        for raw_key, raw_val in scope.get("headers", []):
            if raw_key.lower() == b"content-length":
                try:
                    declared_len = int(raw_val.decode("ascii").strip())
                except ValueError:
                    await self._send_413(send)
                    return
                if declared_len > self.max_bytes or declared_len < 0:
                    await self._send_413(send)
                    return

        # Stvarno čitanje tela (štiti i od chunked zahteva bez Content-Length)
        chunks: list[bytes] = []
        total = 0
        while True:
            message = await receive()
            if message.get("type") != "http.request":
                break
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > self.max_bytes:
                await self._send_413(send)
                return
            chunks.append(chunk)
            if not message.get("more_body", False):
                break

        full_body = b"".join(chunks)
        delivered = False

        async def replay_receive() -> dict[str, Any]:
            nonlocal delivered
            if not delivered:
                delivered = True
                return {
                    "type": "http.request",
                    "body": full_body,
                    "more_body": False,
                }
            return {"type": "http.disconnect"}

        await self.app(scope, replay_receive, send)


@dataclass(frozen=True)
class RateLimitResult:
    allowed: bool
    limit: int
    remaining: int
    retry_after_sec: int


class SlidingWindowRateLimiter:
    """Nitno bezbedan sliding-window rate limiter u memoriji."""

    def __init__(
        self,
        window_seconds: int = 60,
        bucket_limits: dict[str, int] | None = None,
    ) -> None:
        self.window_seconds = max(1, int(window_seconds))
        self.bucket_limits = dict(
            bucket_limits
            or {
                "bookings": 10,
                "verify": 20,
                "telemetry": 30,
            }
        )
        self._lock = threading.Lock()
        self._events: dict[tuple[str, str], deque[float]] = {}

    @classmethod
    def from_env(cls) -> SlidingWindowRateLimiter:
        window = _read_positive_int("SOKO_RATE_LIMIT_WINDOW_SEC", 60)
        bookings_max = _read_positive_int("SOKO_RATE_LIMIT_MAX", 10)
        telemetry_max = _read_positive_int("SOKO_TELEMETRY_RATE_LIMIT_MAX", 30)
        verify_max = _read_positive_int("SOKO_VERIFY_RATE_LIMIT_MAX", 20)
        return cls(
            window_seconds=window,
            bucket_limits={
                "bookings": bookings_max,
                "telemetry": telemetry_max,
                "verify": verify_max,
            },
        )

    def check(self, client_key: str, bucket: str) -> RateLimitResult:
        limit = self.bucket_limits.get(bucket, 10)
        now = time.monotonic()
        cutoff = now - self.window_seconds
        key = (client_key, bucket)

        with self._lock:
            queue = self._events.setdefault(key, deque())
            while queue and queue[0] <= cutoff:
                queue.popleft()

            if len(queue) >= limit:
                oldest = queue[0]
                retry_after = max(1, int(math.ceil(self.window_seconds - (now - oldest))))
                return RateLimitResult(
                    allowed=False,
                    limit=limit,
                    remaining=0,
                    retry_after_sec=retry_after,
                )

            queue.append(now)
            remaining = max(0, limit - len(queue))
            return RateLimitResult(
                allowed=True,
                limit=limit,
                remaining=remaining,
                retry_after_sec=0,
            )

    def reset(self) -> None:
        with self._lock:
            self._events.clear()


def _read_positive_int(env_name: str, default: int) -> int:
    raw = os.getenv(env_name, "").strip()
    if not raw:
        return default
    try:
        parsed = int(raw)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def get_min_form_seconds() -> float:
    raw = os.getenv("SOKO_MIN_FORM_SECONDS", "").strip()
    if not raw:
        return 2.5
    try:
        parsed = float(raw)
        return parsed if math.isfinite(parsed) and parsed >= 0.0 else 2.5
    except ValueError:
        return 2.5


def get_client_ip(request: Request) -> str:
    """Određuje identifikator klijenta za rate limiting (ne oslanja se slepo na falsifikovane headere)."""
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _extract_origin_netloc(header_value: str) -> tuple[str, str] | None:
    parsed = urlparse(header_value.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return parsed.scheme.lower(), parsed.netloc.lower()


def verify_origin_csrf(request: Request) -> bool:
    """Proverava Origin / Referer zaglavlja za mutirajuće zahteve na /api/*."""
    origin_hdr = request.headers.get("origin", "").strip()
    referer_hdr = request.headers.get("referer", "").strip()

    # Dozvoli zahteve bez Origin/Referer u non-browser / same-origin test pozivima
    if not origin_hdr and not referer_hdr:
        return True

    candidate = origin_hdr or referer_hdr
    parsed_origin = _extract_origin_netloc(candidate)
    if parsed_origin is None:
        return False

    scheme, netloc = parsed_origin
    normalized_origin = f"{scheme}://{netloc}"

    # Proveri eksplicitno dozvoljene origine iz env promenljive
    configured_raw = os.getenv("SOKO_ALLOWED_ORIGINS", "").strip()
    if configured_raw:
        allowed_set = {
            item.strip().rstrip("/").lower()
            for item in configured_raw.split(",")
            if item.strip()
        }
        if normalized_origin in allowed_set:
            return True

    # Same-origin provera u odnosu na Host zaglavlje zahteva
    host_hdr = request.headers.get("host", "").strip().lower()
    if host_hdr and netloc == host_hdr:
        return True

    return False


def check_antibot(payload: dict[str, Any], min_seconds: float | None = None) -> bool:
    """Proverava honeypot polje `website` i minimalno vreme popunjavanja forme.

    Podržava i `client_elapsed_ms` (trajanje u ms) i `form_started_at` (epoch s/ms).
    Vraća True ako zahtev prolazi anti-bot proveru, False ako deluje automatizovano.
    """
    honeypot = payload.get("website", "")
    if honeypot is None:
        honeypot = ""
    if not isinstance(honeypot, str) or honeypot.strip() != "":
        return False

    threshold_s = get_min_form_seconds() if min_seconds is None else min_seconds

    elapsed_ms = payload.get("client_elapsed_ms")
    if elapsed_ms is not None:
        if isinstance(elapsed_ms, bool) or not isinstance(elapsed_ms, (int, float)):
            return False
        if not math.isfinite(float(elapsed_ms)):
            return False
        # Mora biti bar prag u ms i ne sme biti negativno niti nerealno veliko (> 24h)
        return (threshold_s * 1000.0) <= float(elapsed_ms) <= 86_400_000.0

    started_at = payload.get("form_started_at")
    if started_at is not None:
        if isinstance(started_at, bool) or not isinstance(started_at, (int, float)):
            return False
        started_val = float(started_at)
        if not math.isfinite(started_val):
            return False
        # Ako je vrednost u milisekundama (> 1e11), pretvori u sekunde
        if started_val > 1e11:
            started_val /= 1000.0
        elapsed_s = time.time() - started_val
        return threshold_s <= elapsed_s <= 86_400.0

    return False
