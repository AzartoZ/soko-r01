"""Referentni fizički i telemetrijski model motocikla SOKO R-01 (998 cc, 90° V4).

Konstante i jednačine su usklađene sa tehničkom arhitekturom i klijentskim
modulom dinamike kako bi rezultati dinamometra, nagiba i šasije bili identični.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any

# Referentni parametri SOKO R-01 (998 cc, 90° V4)
DISPLACEMENT_CC = 998
IDLE_RPM = 1450
REDLINE_RPM = 14500
LIMITER_RPM = 14800

DRY_MASS_KG = 176.0
WET_MASS_KG = 194.0

PRIMARY_RATIO = 1.714
GEAR_RATIOS: tuple[float, ...] = (2.533, 2.000, 1.667, 1.444, 1.304, 1.208)
FRONT_SPROCKET = 16
DRIVETRAIN_EFFICIENCY = 0.91
WHEEL_RADIUS_M = 0.318  # 200/55 ZR17

AIR_DENSITY_KG_M3 = 1.225
CDA_M2 = 0.34
ROLLING_RESISTANCE_COEFF = 0.015
GRAVITY_M_S2 = 9.81
WATTS_PER_METRIC_HP = 735.49875  # 1 KS = 735.49875 W
ANTI_WHEELIE_MAX_G = 1.15
QUICKSHIFTER_CUT_S = 0.06

# Referentna bazna kriva obrtnog momenta T_base(rpm) u režimu Staza:
# Vrh obrtnog momenta: 122.0 Nm @ 10.500 o/min
# Vrh snage: 214.0 KS (157.4 kW) @ 13.500 o/min
BASE_TORQUE_TABLE: tuple[tuple[int, float], ...] = (
    (1450, 56.0),
    (2000, 62.0),
    (3000, 71.0),
    (4000, 81.0),
    (5000, 90.0),
    (6000, 98.5),
    (7000, 106.0),
    (8000, 112.5),
    (9000, 117.5),
    (10000, 121.0),
    (10500, 122.0),
    (11500, 120.0),
    (12500, 116.5),
    (13500, 111.3354),
    (14000, 106.5),
    (14500, 100.0),
    (14800, 94.0),
)


@dataclass(frozen=True)
class RidingModeProfile:
    torque_factor: float
    tc_mu: float
    label_sr: str


RIDING_MODES: dict[str, RidingModeProfile] = {
    "rain": RidingModeProfile(torque_factor=0.72, tc_mu=0.72, label_sr="Kiša"),
    "street": RidingModeProfile(torque_factor=0.90, tc_mu=0.96, label_sr="Ulica"),
    "track": RidingModeProfile(torque_factor=1.00, tc_mu=1.22, label_sr="Staza"),
}

SURFACE_MU: dict[str, float] = {
    "dry-asphalt": 1.05,
    "wet-asphalt": 0.68,
    "track-slick": 1.32,
}


def base_torque_nm(rpm: float) -> float:
    """Linearna interpolacija baznog obrtnog momenta T_base(rpm) za 90° V4 agregat."""
    if rpm <= BASE_TORQUE_TABLE[0][0]:
        return BASE_TORQUE_TABLE[0][1]
    if rpm >= BASE_TORQUE_TABLE[-1][0]:
        return BASE_TORQUE_TABLE[-1][1]

    for idx in range(len(BASE_TORQUE_TABLE) - 1):
        rpm_lo, nm_lo = BASE_TORQUE_TABLE[idx]
        rpm_hi, nm_hi = BASE_TORQUE_TABLE[idx + 1]
        if rpm_lo <= rpm <= rpm_hi:
            t = (rpm - rpm_lo) / (rpm_hi - rpm_lo)
            return nm_lo + t * (nm_hi - nm_lo)

    return BASE_TORQUE_TABLE[-1][1]


def effective_torque_nm(rpm: float, riding_mode: str) -> float:
    """Obrtni moment na radilici skaliran aktivnim režimom vožnje."""
    profile = RIDING_MODES[riding_mode]
    return base_torque_nm(rpm) * profile.torque_factor


def power_kw(rpm: float, torque_nm: float) -> float:
    """Snaga u kW iz broja obrtaja i obrtnog momenta."""
    omega = (2.0 * math.pi * rpm) / 60.0
    return (torque_nm * omega) / 1000.0


def power_metric_hp(rpm: float, torque_nm: float) -> float:
    """Snaga u metričkim konjskim snagama (KS)."""
    return (power_kw(rpm, torque_nm) * 1000.0) / WATTS_PER_METRIC_HP


def generate_dyno_curve(riding_mode: str) -> list[dict[str, float | int]]:
    """Generiše seriju tačaka dinamometra od 2.000 do 14.500 o/min u koraku od 500 o/min."""
    points: list[dict[str, float | int]] = []
    for rpm in range(2000, REDLINE_RPM + 1, 500):
        nm = effective_torque_nm(rpm, riding_mode)
        kw = power_kw(rpm, nm)
        hp = power_metric_hp(rpm, nm)
        points.append(
            {
                "rpm": rpm,
                "nm": round(nm, 2),
                "kw": round(kw, 2),
                "hp": round(hp, 2),
            }
        )
    return points


def compute_cornering_metrics(
    corner_speed_kmh: float,
    corner_radius_m: float,
    surface: str,
    longitudinal_g: float = 0.0,
) -> dict[str, Any]:
    """Proračun ugla nagiba, bočne G-sile i Kamovog kruga trenja."""
    v_ms = corner_speed_kmh / 3.6
    a_lat = (v_ms * v_ms) / corner_radius_m
    lateral_g = a_lat / GRAVITY_M_S2
    lean_angle_deg = math.degrees(math.atan(lateral_g))

    mu = SURFACE_MU[surface]
    a_long = longitudinal_g * GRAVITY_M_S2
    combined_accel = math.hypot(a_lat, a_long)
    grip_ratio = combined_accel / (mu * GRAVITY_M_S2)

    if grip_ratio >= 0.98:
        traction_alert = "limit"
    elif grip_ratio >= 0.85:
        traction_alert = "caution"
    else:
        traction_alert = "nominal"

    return {
        "lean_angle_deg": round(lean_angle_deg, 2),
        "lateral_g": round(lateral_g, 3),
        "grip_ratio": round(grip_ratio, 3),
        "surface_mu": mu,
        "traction_alert": traction_alert,
    }


def compute_suspension_metrics(
    rider_mass_kg: int,
    preload_mm: int,
    rebound_clicks: int,
) -> dict[str, Any]:
    """Proračun statičkog i radnog saga vešanja i ocena prigušenja povrata."""
    static_sag = max(4.0, min(22.0, 18.0 - (0.85 * preload_mm)))
    rider_compression = (rider_mass_kg * 0.62 * GRAVITY_M_S2) / 24.5
    rider_sag = static_sag + rider_compression

    if rider_sag > 38.0:
        balance = "soft"
    elif rider_sag < 26.0:
        balance = "stiff"
    else:
        balance = "optimal"

    # Idealni klikovi prigušenja rastu blago sa masom vozača (referenca ~10 klikova za 80 kg)
    target_rebound = 10.0 + ((rider_mass_kg - 80.0) * 0.1)
    rebound_delta = rebound_clicks - target_rebound
    if rebound_delta < -3.0:
        rebound_assessment = "fast"
    elif rebound_delta > 3.0:
        rebound_assessment = "slow"
    else:
        rebound_assessment = "balanced"

    return {
        "static_sag_mm": round(static_sag, 2),
        "rider_sag_mm": round(rider_sag, 2),
        "suspension_balance": balance,
        "rebound_assessment": rebound_assessment,
    }


def _wheel_rpm_to_engine_rpm(v_ms: float, gear_index: int, final_ratio: float) -> float:
    wheel_omega = v_ms / WHEEL_RADIUS_M
    wheel_rpm = (wheel_omega * 60.0) / (2.0 * math.pi)
    return wheel_rpm * GEAR_RATIOS[gear_index] * PRIMARY_RATIO * final_ratio


def _engine_rpm_to_speed_ms(rpm: float, gear_index: int, final_ratio: float) -> float:
    total_ratio = GEAR_RATIOS[gear_index] * PRIMARY_RATIO * final_ratio
    wheel_rpm = rpm / total_ratio
    return (wheel_rpm / 60.0) * (2.0 * math.pi * WHEEL_RADIUS_M)


def compute_longitudinal_performance(
    riding_mode: str,
    rider_mass_kg: int,
    rear_sprocket: int,
    surface: str,
) -> dict[str, float]:
    """Numerička simulacija ubrzanja 0–100 km/h, 0–200 km/h i maksimalne brzine."""
    profile = RIDING_MODES[riding_mode]
    mu_surface = SURFACE_MU[surface]
    final_ratio = rear_sprocket / FRONT_SPROCKET
    total_mass = WET_MASS_KG + float(rider_mass_kg)

    # Maksimalna uzdužna sila ograničena podlogom, TC pragom i anti-wheelie geometrijom
    effective_traction_mu = min(profile.tc_mu, mu_surface, ANTI_WHEELIE_MAX_G)
    f_traction_limit = effective_traction_mu * total_mass * GRAVITY_M_S2
    f_roll = ROLLING_RESISTANCE_COEFF * total_mass * GRAVITY_M_S2

    dt = 0.02
    max_time = 35.0
    shift_rpm = 14300.0
    launch_clutch_rpm = 6500.0

    t = 0.0
    v = 0.0
    gear = 0
    shift_cut_remaining = 0.0
    t_100: float | None = None
    t_200: float | None = None

    while t < max_time:
        f_aero = 0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * v * v

        if shift_cut_remaining > 0.0:
            f_applied = 0.0
            shift_cut_remaining = max(0.0, shift_cut_remaining - dt)
        else:
            raw_rpm = _wheel_rpm_to_engine_rpm(v, gear, final_ratio)
            if gear < len(GEAR_RATIOS) - 1 and raw_rpm >= shift_rpm:
                gear += 1
                shift_cut_remaining = QUICKSHIFTER_CUT_S
                f_applied = 0.0
            else:
                rpm = max(launch_clutch_rpm if gear == 0 else IDLE_RPM, raw_rpm)
                if rpm >= LIMITER_RPM:
                    f_applied = 0.0
                else:
                    tq = effective_torque_nm(rpm, riding_mode)
                    total_ratio = GEAR_RATIOS[gear] * PRIMARY_RATIO * final_ratio
                    f_drive = (tq * total_ratio * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS_M
                    f_applied = min(f_drive, f_traction_limit)

        accel = (f_applied - f_aero - f_roll) / total_mass
        v = max(0.0, v + accel * dt)
        t += dt

        speed_kmh = v * 3.6
        if t_100 is None and speed_kmh >= 100.0:
            t_100 = t
        if t_200 is None and speed_kmh >= 200.0:
            t_200 = t
        if t_200 is not None and t > t_200 + 2.0:
            break

    # Ravnotežna maksimalna brzina u 6. stepenu prenosa (aero + kotrljanje vs. pogon i limiter)
    gearing_top_v = _engine_rpm_to_speed_ms(LIMITER_RPM, len(GEAR_RATIOS) - 1, final_ratio)
    lo_v = 10.0
    hi_v = gearing_top_v
    total_ratio_top = GEAR_RATIOS[-1] * PRIMARY_RATIO * final_ratio

    for _ in range(40):
        mid_v = 0.5 * (lo_v + hi_v)
        rpm_mid = _wheel_rpm_to_engine_rpm(mid_v, len(GEAR_RATIOS) - 1, final_ratio)
        tq_mid = effective_torque_nm(rpm_mid, riding_mode)
        f_drive_mid = (tq_mid * total_ratio_top * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS_M
        f_resist_mid = (0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * mid_v * mid_v) + f_roll
        if f_drive_mid >= f_resist_mid:
            lo_v = mid_v
        else:
            hi_v = mid_v

    top_speed_kmh = min(lo_v, gearing_top_v) * 3.6

    return {
        "zero_to_100_s": round(t_100 if t_100 is not None else max_time, 2),
        "zero_to_200_s": round(t_200 if t_200 is not None else max_time, 2),
        "top_speed_kmh": round(top_speed_kmh, 1),
    }


def simulate_telemetry(params: dict[str, Any]) -> dict[str, Any]:
    """Izvršava kompletan serverski proračun za `POST /api/telemetry/simulate`."""
    riding_mode = params["riding_mode"]
    rider_mass_kg = params["rider_mass_kg"]
    preload_mm = params["preload_mm"]
    rebound_clicks = params["rebound_clicks"]
    rear_sprocket = params["rear_sprocket"]
    surface = params["surface"]
    corner_speed_kmh = params["corner_speed_kmh"]
    corner_radius_m = params["corner_radius_m"]
    longitudinal_g = params.get("longitudinal_g", 0.0)

    dyno_curve = generate_dyno_curve(riding_mode)
    peak_hp = max(float(pt["hp"]) for pt in dyno_curve)
    peak_kw = max(float(pt["kw"]) for pt in dyno_curve)
    peak_nm = max(float(pt["nm"]) for pt in dyno_curve)

    cornering = compute_cornering_metrics(
        corner_speed_kmh=corner_speed_kmh,
        corner_radius_m=corner_radius_m,
        surface=surface,
        longitudinal_g=longitudinal_g,
    )
    suspension = compute_suspension_metrics(
        rider_mass_kg=rider_mass_kg,
        preload_mm=preload_mm,
        rebound_clicks=rebound_clicks,
    )
    longitudinal = compute_longitudinal_performance(
        riding_mode=riding_mode,
        rider_mass_kg=rider_mass_kg,
        rear_sprocket=rear_sprocket,
        surface=surface,
    )

    metrics = {
        "peak_hp": round(peak_hp, 1),
        "peak_kw": round(peak_kw, 1),
        "peak_nm": round(peak_nm, 1),
        "dry_mass_kg": DRY_MASS_KG,
        "total_mass_kg": round(WET_MASS_KG + rider_mass_kg, 1),
        **longitudinal,
        **suspension,
        **cornering,
    }
    return {
        "metrics": metrics,
        "dyno_curve": dyno_curve,
    }
