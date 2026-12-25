"""Glavna FastAPI ASGI aplikacija za SOKO R-01 — Akustični & Telemetrijski Moto Atelier."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import logging
import mimetypes
from pathlib import Path
from typing import Any, AsyncIterator

# Eksplicitna registracija MIME tipova za Windows / minimalne Linux kontejnere uz nosniff
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("video/webm", ".webm")

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import __version__
from app.database import (
    PROJECT_ROOT,
    check_db_ready,
    get_booking_by_code,
    init_db,
    insert_booking,
    resolve_db_path,
    resolve_outbox_dir,
    write_outbox_record,
)
from app.physics import simulate_telemetry
from app.security import (
    MAX_BODY_BYTES,
    SECURITY_HEADERS,
    MaxBodySizeMiddleware,
    RateLimitResult,
    SecurityHeadersMiddleware,
    SlidingWindowRateLimiter,
    check_antibot,
    compute_payload_sha256,
    generate_booking_code,
    get_client_ip,
    sign_booking_pass,
    verify_booking_signature,
    verify_origin_csrf,
)
from app.validation import (
    validate_booking_code,
    validate_booking_payload,
    validate_signature_hex,
    validate_telemetry_payload,
)

logger = logging.getLogger("soko_r01.api")


def _rate_limit_headers(result: RateLimitResult) -> dict[str, str]:
    headers = {
        "X-RateLimit-Limit": str(result.limit),
        "X-RateLimit-Remaining": str(result.remaining),
    }
    if not result.allowed:
        headers["Retry-After"] = str(result.retry_after_sec)
    return headers


def _safe_file_inside(base_dir: Path, relative_path: str) -> Path | None:
    """Bezbedno razrešava statični fajl unutar dozvoljenog direktorijuma (anti-path-traversal)."""
    if not relative_path or "\x00" in relative_path:
        return None
    try:
        resolved_base = base_dir.resolve()
        candidate = (resolved_base / relative_path).resolve()
        if not candidate.is_relative_to(resolved_base):
            return None
        if not candidate.is_file():
            return None
        return candidate
    except (OSError, ValueError):
        return None


def _resolve_root_page(filename: str, base_dir: Path) -> Path | None:
    """Traži statičnu stranicu prvo u korenu projekta, a zatim u `static/`."""
    for folder in (base_dir, base_dir / "static"):
        candidate = _safe_file_inside(folder, filename)
        if candidate is not None:
            return candidate
    return None


async def _parse_json_body(request: Request) -> tuple[dict[str, Any] | None, JSONResponse | None]:
    """Proverava Content-Type i parsira JSON objekat iz tela zahteva."""
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        return None, JSONResponse(
            status_code=415,
            content={
                "ok": False,
                "error": "Zahtev mora koristiti zaglavlje Content-Type: application/json.",
            },
        )

    raw_bytes = await request.body()
    if len(raw_bytes) > MAX_BODY_BYTES:
        return None, JSONResponse(
            status_code=413,
            content={
                "ok": False,
                "error": "Telo zahteva premašuje dozvoljeno ograničenje od 16 KB.",
            },
        )

    try:
        data = json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None, JSONResponse(
            status_code=400,
            content={"ok": False, "error": "Neispravan JSON format zahteva."},
        )

    if not isinstance(data, dict):
        return None, JSONResponse(
            status_code=400,
            content={"ok": False, "error": "Telo zahteva mora biti JSON objekat."},
        )

    return data, None


def create_app(
    *,
    db_path: str | Path | None = None,
    outbox_dir: str | Path | None = None,
    rate_limiter: SlidingWindowRateLimiter | None = None,
    hmac_secret: str | None = None,
    base_dir: Path | None = None,
) -> FastAPI:
    """Kreira izolovanu, potpuno konfigurisanu FastAPI ASGI aplikaciju."""
    resolved_base = (base_dir or PROJECT_ROOT).resolve()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        init_db(application.state.db_path)
        yield

    application = FastAPI(
        title="SOKO R-01 API",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )

    application.state.db_path = resolve_db_path(db_path)
    application.state.outbox_dir = resolve_outbox_dir(outbox_dir)
    application.state.rate_limiter = rate_limiter or SlidingWindowRateLimiter.from_env()
    application.state.hmac_secret = hmac_secret
    application.state.base_dir = resolved_base

    # Osiguraj da tabela postoji kada je prosleđena eksplicitna test/app baza
    if db_path is not None:
        init_db(application.state.db_path)

    # Redosled middleware slojeva: poslednji dodat je najspoljniji!
    application.add_middleware(MaxBodySizeMiddleware, max_bytes=MAX_BODY_BYTES)
    application.add_middleware(SecurityHeadersMiddleware)

    @application.exception_handler(StarletteHTTPException)
    async def http_exception_handler(
        request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        if request.url.path.startswith("/api/"):
            status_messages = {
                404: "Traženi API endpoint ne postoji.",
                405: "HTTP metoda nije dozvoljena za ovaj endpoint.",
            }
            message = status_messages.get(exc.status_code, "Zahtev nije moguće obraditi.")
            return JSONResponse(
                status_code=exc.status_code,
                content={"ok": False, "error": message},
                headers=exc.headers,
            )
        return JSONResponse(
            status_code=exc.status_code,
            content={"ok": False, "error": "Traženi resurs nije pronađen."},
            headers=exc.headers,
        )

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(
        request: Request, exc: Exception
    ) -> JSONResponse:
        # Loguj samo tip greške i putanju bez tajni, tela zahteva ili PII podataka
        logger.error(
            "Neočekivana serverska greška na %s %s: %s",
            request.method,
            request.url.path,
            type(exc).__name__,
        )
        sec_headers = {
            k.decode("ascii"): v.decode("ascii") for k, v in SECURITY_HEADERS
        }
        if request.url.path.startswith("/api/"):
            sec_headers["cache-control"] = "no-store"
        return JSONResponse(
            status_code=500,
            headers=sec_headers,
            content={
                "ok": False,
                "error": "Došlo je do interne greške na serveru. Pokušajte ponovo kasnije.",
            },
        )

    # ------------------------------------------------------------------
    # API Endpointi
    # ------------------------------------------------------------------

    @application.get("/api/health")
    async def api_health(request: Request) -> JSONResponse:
        ready = check_db_ready(request.app.state.db_path)
        return JSONResponse(
            status_code=200,
            content={
                "ok": True,
                "service": "soko-r01-api",
                "mode": "api",
                "version": __version__,
                "db_ready": ready,
            },
        )

    @application.post("/api/telemetry/simulate")
    async def api_telemetry_simulate(request: Request) -> JSONResponse:
        if not verify_origin_csrf(request):
            return JSONResponse(
                status_code=403,
                content={
                    "ok": False,
                    "error": "Zahtev je odbijen zbog neusklađenog izvora (Origin/CSRF).",
                },
            )

        rl: RateLimitResult = request.app.state.rate_limiter.check(
            get_client_ip(request), "telemetry"
        )
        rl_headers = _rate_limit_headers(rl)
        if not rl.allowed:
            return JSONResponse(
                status_code=429,
                headers=rl_headers,
                content={
                    "ok": False,
                    "error": "Prekoračeno ograničenje broja zahteva. Sačekajte kratko i pokušajte ponovo.",
                },
            )

        payload, parse_err = await _parse_json_body(request)
        if parse_err is not None:
            for k, v in rl_headers.items():
                parse_err.headers[k] = v
            return parse_err

        cleaned, errors = validate_telemetry_payload(payload or {})
        if errors or cleaned is None:
            return JSONResponse(
                status_code=422,
                headers=rl_headers,
                content={"ok": False, "errors": errors},
            )

        result = simulate_telemetry(cleaned)
        return JSONResponse(
            status_code=200,
            headers=rl_headers,
            content={"ok": True, **result},
        )

    @application.post("/api/bookings")
    async def api_create_booking(request: Request) -> JSONResponse:
        if not verify_origin_csrf(request):
            return JSONResponse(
                status_code=403,
                content={
                    "ok": False,
                    "error": "Zahtev je odbijen zbog neusklađenog izvora (Origin/CSRF).",
                },
            )

        rl: RateLimitResult = request.app.state.rate_limiter.check(
            get_client_ip(request), "bookings"
        )
        rl_headers = _rate_limit_headers(rl)
        if not rl.allowed:
            return JSONResponse(
                status_code=429,
                headers=rl_headers,
                content={
                    "ok": False,
                    "error": "Prekoračeno ograničenje broja rezervacija. Pokušajte ponovo za minut.",
                },
            )

        payload, parse_err = await _parse_json_body(request)
        if parse_err is not None:
            for k, v in rl_headers.items():
                parse_err.headers[k] = v
            return parse_err

        assert payload is not None
        if not check_antibot(payload):
            return JSONResponse(
                status_code=400,
                headers=rl_headers,
                content={
                    "ok": False,
                    "error": "Zahtev nije mogao biti obrađen. Osvežite stranicu i pokušajte ponovo.",
                },
            )

        cleaned, errors = validate_booking_payload(payload)
        if errors or cleaned is None:
            return JSONResponse(
                status_code=422,
                headers=rl_headers,
                content={"ok": False, "errors": errors},
            )

        now_utc = datetime.now(timezone.utc)
        created_at_utc = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")
        booking_code = generate_booking_code(now_utc)
        payload_sha256 = compute_payload_sha256(cleaned)
        signature_hmac = sign_booking_pass(
            booking_code=booking_code,
            created_at_utc=created_at_utc,
            payload_sha256=payload_sha256,
            secret=request.app.state.hmac_secret,
        )

        record = {
            **cleaned,
            "booking_code": booking_code,
            "payload_sha256": payload_sha256,
            "signature_hmac": signature_hmac,
            "created_at_utc": created_at_utc,
        }

        insert_booking(record, db_path=request.app.state.db_path)
        write_outbox_record(record, outbox_dir=request.app.state.outbox_dir)

        return JSONResponse(
            status_code=201,
            headers=rl_headers,
            content={
                "ok": True,
                "message": "Rezervacija je uspešno zabeležena i kriptografski potpisana.",
                "pass": {
                    "booking_code": booking_code,
                    "created_at_utc": created_at_utc,
                    "finish": record["finish"],
                    "riding_mode": record["riding_mode"],
                    "session_type": record["session_type"],
                    "payload_sha256": payload_sha256,
                    "signature_hmac": signature_hmac,
                },
            },
        )

    @application.post("/api/bookings/verify")
    async def api_verify_booking(request: Request) -> JSONResponse:
        if not verify_origin_csrf(request):
            return JSONResponse(
                status_code=403,
                content={
                    "ok": False,
                    "error": "Zahtev je odbijen zbog neusklađenog izvora (Origin/CSRF).",
                },
            )

        rl: RateLimitResult = request.app.state.rate_limiter.check(
            get_client_ip(request), "verify"
        )
        rl_headers = _rate_limit_headers(rl)
        if not rl.allowed:
            return JSONResponse(
                status_code=429,
                headers=rl_headers,
                content={
                    "ok": False,
                    "error": "Prekoračeno ograničenje broja provera. Pokušajte ponovo kasnije.",
                },
            )

        payload, parse_err = await _parse_json_body(request)
        if parse_err is not None:
            for k, v in rl_headers.items():
                parse_err.headers[k] = v
            return parse_err

        assert payload is not None
        booking_code = payload.get("booking_code")
        signature_hmac = payload.get("signature_hmac")

        invalid_response = JSONResponse(
            status_code=200,
            headers=rl_headers,
            content={
                "ok": True,
                "valid": False,
                "reason": "invalid_or_unknown_pass",
            },
        )

        if not validate_booking_code(booking_code) or not validate_signature_hex(
            signature_hmac
        ):
            return invalid_response

        record = get_booking_by_code(
            booking_code, db_path=request.app.state.db_path
        )
        if record is None:
            return invalid_response

        is_valid = verify_booking_signature(
            booking_code=record["booking_code"],
            created_at_utc=record["created_at_utc"],
            payload_sha256=record["payload_sha256"],
            provided_signature=signature_hmac,
            secret=request.app.state.hmac_secret,
        )
        if not is_valid:
            return invalid_response

        return JSONResponse(
            status_code=200,
            headers=rl_headers,
            content={
                "ok": True,
                "valid": True,
                "booking_code": record["booking_code"],
                "finish": record["finish"],
                "riding_mode": record["riding_mode"],
                "session_type": record["session_type"],
                "created_at_utc": record["created_at_utc"],
            },
        )

    # ------------------------------------------------------------------
    # Bezbedno serviranje statičnih stranica i resursa
    # ------------------------------------------------------------------

    @application.get("/", include_in_schema=False)
    @application.get("/index.html", include_in_schema=False)
    async def serve_index(request: Request) -> Response:
        target = _resolve_root_page("index.html", request.app.state.base_dir)
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Stranica index.html nije pronađena."},
            )
        return FileResponse(target, media_type="text/html; charset=utf-8")

    @application.get("/politika-privatnosti.html", include_in_schema=False)
    async def serve_privacy(request: Request) -> Response:
        target = _resolve_root_page(
            "politika-privatnosti.html", request.app.state.base_dir
        )
        if target is None:
            return JSONResponse(
                status_code=404,
                content={
                    "ok": False,
                    "error": "Stranica politika-privatnosti.html nije pronađena.",
                },
            )
        return FileResponse(target, media_type="text/html; charset=utf-8")

    @application.get("/robots.txt", include_in_schema=False)
    async def serve_robots(request: Request) -> Response:
        target = _resolve_root_page("robots.txt", request.app.state.base_dir)
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Fajl robots.txt nije pronađen."},
            )
        return FileResponse(target, media_type="text/plain; charset=utf-8")

    @application.get("/sitemap.xml", include_in_schema=False)
    async def serve_sitemap(request: Request) -> Response:
        target = _resolve_root_page("sitemap.xml", request.app.state.base_dir)
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Fajl sitemap.xml nije pronađen."},
            )
        return FileResponse(target, media_type="application/xml; charset=utf-8")

    @application.get("/static/{asset_path:path}", include_in_schema=False)
    async def serve_static_asset(asset_path: str, request: Request) -> Response:
        target = _safe_file_inside(request.app.state.base_dir / "static", asset_path)
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Traženi resurs nije pronađen."},
            )
        return FileResponse(target)

    @application.get("/shared/{asset_path:path}", include_in_schema=False)
    async def serve_shared_asset(asset_path: str, request: Request) -> Response:
        target = _safe_file_inside(request.app.state.base_dir / "shared", asset_path)
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Traženi deljeni resurs nije pronađen."},
            )
        return FileResponse(target)

    @application.get("/css/{asset_path:path}", include_in_schema=False)
    async def serve_css_alias(asset_path: str, request: Request) -> Response:
        target = _safe_file_inside(
            request.app.state.base_dir / "static" / "css", asset_path
        )
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Traženi stil nije pronađen."},
            )
        return FileResponse(target)

    @application.get("/js/{asset_path:path}", include_in_schema=False)
    async def serve_js_alias(asset_path: str, request: Request) -> Response:
        target = _safe_file_inside(
            request.app.state.base_dir / "static" / "js", asset_path
        )
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Traženi modul nije pronađen."},
            )
        return FileResponse(target)

    @application.get("/media/{asset_path:path}", include_in_schema=False)
    async def serve_media_alias(asset_path: str, request: Request) -> Response:
        target = _safe_file_inside(
            request.app.state.base_dir / "static" / "media", asset_path
        )
        if target is None:
            return JSONResponse(
                status_code=404,
                content={"ok": False, "error": "Traženi medijski resurs nije pronađen."},
            )
        return FileResponse(target)

    return application


app = create_app()
