# SOKO R-01 — Akustični & Telemetrijski Moto Atelier

https://azartoz.github.io/soko-r01/#rezervacija

Interaktivna web aplikacija i serverska platforma za **SOKO R-01** (`998 cc`, `90° V4`, `214 KS @ 13.500 o/min`, `122 Nm @ 10.500 o/min`, `176 kg` suva masa).

## Arhitektura i ključni moduli

- **Frontend (`static/`):** Semantički HTML5, modularni CSS3 (design tokeni i `latin-ext` tipografija) i Vanilla ES moduli bez eksternih runtime biblioteka (konfigurator završnih obrada, proceduralni Web Audio 90° V4 sintetizator, laboratorija nagiba i šasije, Web Crypto Rider Trezor i bezbednosni inspektor).
- **Backend (`app/`):** FastAPI ASGI servis sa SQLite WAL perzistencijom, serverskim fizičkim proračunom, deljenom validacijom i višeslojnom bezbednošću:
  - `app/main.py` — API rute (`GET /api/health`, `POST /api/telemetry/simulate`, `POST /api/bookings`, `POST /api/bookings/verify`) i bezbedno serviranje statičnih fajlova.
  - `app/physics.py` — Referentni proračun dinamike SOKO R-01 (kriva obrtnog momenta i snage, 6-stepeni prenos, aero i otpor kotrljanja, Kamov krug trenja, statički/radni sag, `0–100`, `0–200`, maksimalna brzina).
  - `app/validation.py` — Stroga server-side validacija i sanitizacija usklađena sa `shared/validation-cases.json`.
  - `app/security.py` — HTTP bezbednosni headeri (`CSP`, `HSTS`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `COOP`, `X-Frame-Options: DENY`), ograničenje tela od `16 KB`, klizni rate limiter, Origin/CSRF zaštita, anti-bot provera i `HMAC-SHA256` potpisivanje digitalnih propusnica.
  - `app/database.py` — Parametrizovani SQLite WAL upiti i lokalni sanitizovani JSON outbox zapis kada SMTP nije konfigurisan.
- **Deljeni ugovor (`shared/validation-cases.json`):** Kanonski skup pozitivnih i negativnih slučajeva validacije za klijentski i serverski sloj (uključujući pravilo telefona 6–15 cifara, odbijanje `'12-345'`, CRLF header injection zaštitu i allowlist liste).

## Automatizovani testovi (in-process ASGI)

Svi API, validacioni, fizički i bezbednosni testovi izvršavaju se deterministički *in-process* putem FastAPI `TestClient` alata bez pokretanja lokalnog HTTP servera:

```powershell
uv sync --python 3.12 --extra dev
uv run --python 3.12 pytest -v
```

Test suita u `tests/` pokriva:
- sve slučajeve iz `shared/validation-cases.json` (`tests/test_shared_validation.py`),
- tačnost fizičkih jednačina, dyno krive, rezervacije, SQLite upis, lokalni outbox i HMAC-SHA256 verifikaciju (`tests/test_api.py`),
- HTTP bezbednosne headere, `413 Payload Too Large`, `429 Too Many Requests`, `403` Origin/CSRF, `405` nedozvoljenu metodu, honeypot, minimalno vreme popunjavanja, XSS/SQLi/CRLF otpornost i generičke `500` odgovore bez curenja stack trace-a (`tests/test_security.py`).

## Konfiguracija okruženja i produkcioni deploy

1. Kopiraj `.env.example` u `.env` (fajl `.env` je isključen u `.gitignore`) i popuni obavezne produkcione vrednosti (`SOKO_ENV=production`, `BOOKING_HMAC_SECRET` od najmanje 32 znaka, `DATABASE_PATH`, `SOKO_ALLOWED_ORIGINS`, `PUBLIC_SITE_URL`).
2. Za statični preview na **GitHub Pages** aplikacija automatski detektuje odsustvo API servera i prelazi u transparentni Demo režim sa lokalno šifrovanim Web Crypto Rider Trezorom.
3. Za produkcioni edge/hosting uključene su gotove konfiguracije HTTP bezbednosnih zaglavlja u `_headers` (Cloudflare Pages / Netlify) i `vercel.json` (Vercel), kao i GitHub Actions CI u `.github/workflows/ci.yml`.
4. **DNS i email napomena:** Prilikom povezivanja sopstvenog domena menjaju se isključivo `A`/`AAAA`/`CNAME` zapisi za web domen — postojeći `MX`, `SPF`, `DKIM` i `DMARC` zapisi se nikada ne brišu niti menjaju bez prethodnog backupa.
