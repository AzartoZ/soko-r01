/**
 * SOKO R-01 — Real-time fizika pogona (998 cc, 90° V4), aerodinamike, nagiba i sasije.
 * Konstante i jednacine su identicne referentnom serverskom modelu.
 */

export const DISPLACEMENT_CC = 998;
export const IDLE_RPM = 1450;
export const REDLINE_RPM = 14500;
export const LIMITER_RPM = 14800;

export const DRY_MASS_KG = 176.0;
export const WET_MASS_KG = 194.0;

export const PRIMARY_RATIO = 1.714;
export const GEAR_RATIOS = Object.freeze([2.533, 2.0, 1.667, 1.444, 1.304, 1.208]);
export const FRONT_SPROCKET = 16;
export const DRIVETRAIN_EFFICIENCY = 0.91;
export const WHEEL_RADIUS_M = 0.318; // 200/55 ZR17

export const AIR_DENSITY_KG_M3 = 1.225;
export const CDA_M2 = 0.34;
export const ROLLING_RESISTANCE_COEFF = 0.015;
export const GRAVITY_M_S2 = 9.81;
export const WATTS_PER_METRIC_HP = 735.49875;
export const ANTI_WHEELIE_MAX_G = 1.15;
export const QUICKSHIFTER_CUT_S = 0.06;

export const BASE_TORQUE_TABLE = Object.freeze([
  [1450, 56.0],
  [2000, 62.0],
  [3000, 71.0],
  [4000, 81.0],
  [5000, 90.0],
  [6000, 98.5],
  [7000, 106.0],
  [8000, 112.5],
  [9000, 117.5],
  [10000, 121.0],
  [10500, 122.0],
  [11500, 120.0],
  [12500, 116.5],
  [13500, 111.3354],
  [14000, 106.5],
  [14500, 100.0],
  [14800, 94.0],
]);

export const RIDING_MODES = Object.freeze({
  rain: { torqueFactor: 0.72, tcMu: 0.72, throttleExpo: 1.45, labelSr: 'Kiša' },
  street: { torqueFactor: 0.9, tcMu: 0.96, throttleExpo: 1.15, labelSr: 'Ulica' },
  track: { torqueFactor: 1.0, tcMu: 1.22, throttleExpo: 0.92, labelSr: 'Staza' },
});

export const SURFACE_MU = Object.freeze({
  'dry-asphalt': 1.05,
  'wet-asphalt': 0.68,
  'track-slick': 1.32,
});

export function baseTorqueNm(rpm) {
  if (rpm <= BASE_TORQUE_TABLE[0][0]) return BASE_TORQUE_TABLE[0][1];
  const last = BASE_TORQUE_TABLE[BASE_TORQUE_TABLE.length - 1];
  if (rpm >= last[0]) return last[1];

  for (let i = 0; i < BASE_TORQUE_TABLE.length - 1; i += 1) {
    const [rpmLo, nmLo] = BASE_TORQUE_TABLE[i];
    const [rpmHi, nmHi] = BASE_TORQUE_TABLE[i + 1];
    if (rpm >= rpmLo && rpm <= rpmHi) {
      const t = (rpm - rpmLo) / (rpmHi - rpmLo);
      return nmLo + t * (nmHi - nmLo);
    }
  }
  return last[1];
}

export function effectiveTorqueNm(rpm, ridingMode) {
  const profile = RIDING_MODES[ridingMode] || RIDING_MODES.street;
  return baseTorqueNm(rpm) * profile.torqueFactor;
}

export function powerKw(rpm, torqueNm) {
  const omega = (2 * Math.PI * rpm) / 60;
  return (torqueNm * omega) / 1000;
}

export function powerMetricHp(rpm, torqueNm) {
  return (powerKw(rpm, torqueNm) * 1000) / WATTS_PER_METRIC_HP;
}

export function generateDynoCurve(ridingMode) {
  const points = [];
  for (let rpm = 2000; rpm <= REDLINE_RPM; rpm += 500) {
    const nm = effectiveTorqueNm(rpm, ridingMode);
    const kw = powerKw(rpm, nm);
    const hp = powerMetricHp(rpm, nm);
    points.push({
      rpm,
      nm: Number(nm.toFixed(2)),
      kw: Number(kw.toFixed(2)),
      hp: Number(hp.toFixed(2)),
    });
  }
  return points;
}

export function computeCorneringMetrics({
  cornerSpeedKmh,
  cornerRadiusM,
  surface,
  longitudinalG = 0,
}) {
  const vMs = cornerSpeedKmh / 3.6;
  const aLat = (vMs * vMs) / cornerRadiusM;
  const lateralG = aLat / GRAVITY_M_S2;
  const leanAngleDeg = (Math.atan(lateralG) * 180) / Math.PI;

  const mu = SURFACE_MU[surface] ?? SURFACE_MU['dry-asphalt'];
  const aLong = longitudinalG * GRAVITY_M_S2;
  const combinedAccel = Math.hypot(aLat, aLong);
  const gripRatio = combinedAccel / (mu * GRAVITY_M_S2);

  let tractionAlert = 'nominal';
  if (gripRatio >= 0.98) {
    tractionAlert = 'limit';
  } else if (gripRatio >= 0.85) {
    tractionAlert = 'caution';
  }

  return {
    lean_angle_deg: Number(leanAngleDeg.toFixed(2)),
    lateral_g: Number(lateralG.toFixed(3)),
    grip_ratio: Number(gripRatio.toFixed(3)),
    surface_mu: mu,
    traction_alert: tractionAlert,
  };
}

export function computeSuspensionMetrics({ riderMassKg, preloadMm, reboundClicks }) {
  const staticSag = Math.max(4.0, Math.min(22.0, 18.0 - 0.85 * preloadMm));
  const riderCompression = (riderMassKg * 0.62 * GRAVITY_M_S2) / 24.5;
  const riderSag = staticSag + riderCompression;

  let balance = 'optimal';
  if (riderSag > 38.0) {
    balance = 'soft';
  } else if (riderSag < 26.0) {
    balance = 'stiff';
  }

  const targetRebound = 10.0 + (riderMassKg - 80.0) * 0.1;
  const reboundDelta = reboundClicks - targetRebound;
  let reboundAssessment = 'balanced';
  if (reboundDelta < -3.0) {
    reboundAssessment = 'fast';
  } else if (reboundDelta > 3.0) {
    reboundAssessment = 'slow';
  }

  return {
    static_sag_mm: Number(staticSag.toFixed(2)),
    rider_sag_mm: Number(riderSag.toFixed(2)),
    suspension_balance: balance,
    rebound_assessment: reboundAssessment,
  };
}

export function wheelSpeedToEngineRpm(vMs, gearIndex, finalRatio) {
  const wheelOmega = vMs / WHEEL_RADIUS_M;
  const wheelRpm = (wheelOmega * 60) / (2 * Math.PI);
  return wheelRpm * GEAR_RATIOS[gearIndex] * PRIMARY_RATIO * finalRatio;
}

export function engineRpmToSpeedMs(rpm, gearIndex, finalRatio) {
  const totalRatio = GEAR_RATIOS[gearIndex] * PRIMARY_RATIO * finalRatio;
  const wheelRpm = rpm / totalRatio;
  return (wheelRpm / 60) * (2 * Math.PI * WHEEL_RADIUS_M);
}

export function computeLongitudinalPerformance({
  ridingMode,
  riderMassKg,
  rearSprocket,
  surface,
}) {
  const profile = RIDING_MODES[ridingMode] || RIDING_MODES.street;
  const muSurface = SURFACE_MU[surface] ?? SURFACE_MU['dry-asphalt'];
  const finalRatio = rearSprocket / FRONT_SPROCKET;
  const totalMass = WET_MASS_KG + Number(riderMassKg);

  const effectiveTractionMu = Math.min(profile.tcMu, muSurface, ANTI_WHEELIE_MAX_G);
  const fTractionLimit = effectiveTractionMu * totalMass * GRAVITY_M_S2;
  const fRoll = ROLLING_RESISTANCE_COEFF * totalMass * GRAVITY_M_S2;

  const dt = 0.02;
  const maxTime = 35.0;
  const shiftRpm = 14300.0;
  const launchClutchRpm = 6500.0;

  let t = 0.0;
  let v = 0.0;
  let gear = 0;
  let shiftCutRemaining = 0.0;
  let t100 = null;
  let t200 = null;

  while (t < maxTime) {
    const fAero = 0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * v * v;
    let fApplied = 0.0;

    if (shiftCutRemaining > 0.0) {
      fApplied = 0.0;
      shiftCutRemaining = Math.max(0.0, shiftCutRemaining - dt);
    } else {
      const rawRpm = wheelSpeedToEngineRpm(v, gear, finalRatio);
      if (gear < GEAR_RATIOS.length - 1 && rawRpm >= shiftRpm) {
        gear += 1;
        shiftCutRemaining = QUICKSHIFTER_CUT_S;
        fApplied = 0.0;
      } else {
        const rpm = Math.max(gear === 0 ? launchClutchRpm : IDLE_RPM, rawRpm);
        if (rpm >= LIMITER_RPM) {
          fApplied = 0.0;
        } else {
          const tq = effectiveTorqueNm(rpm, ridingMode);
          const totalRatio = GEAR_RATIOS[gear] * PRIMARY_RATIO * finalRatio;
          const fDrive = (tq * totalRatio * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS_M;
          fApplied = Math.min(fDrive, fTractionLimit);
        }
      }
    }

    const accel = (fApplied - fAero - fRoll) / totalMass;
    v = Math.max(0.0, v + accel * dt);
    t += dt;

    const speedKmh = v * 3.6;
    if (t100 === null && speedKmh >= 100.0) t100 = t;
    if (t200 === null && speedKmh >= 200.0) t200 = t;
    if (t200 !== null && t > t200 + 2.0) break;
  }

  const gearingTopV = engineRpmToSpeedMs(LIMITER_RPM, GEAR_RATIOS.length - 1, finalRatio);
  let loV = 10.0;
  let hiV = gearingTopV;
  const totalRatioTop = GEAR_RATIOS[GEAR_RATIOS.length - 1] * PRIMARY_RATIO * finalRatio;

  for (let i = 0; i < 40; i += 1) {
    const midV = 0.5 * (loV + hiV);
    const rpmMid = wheelSpeedToEngineRpm(midV, GEAR_RATIOS.length - 1, finalRatio);
    const tqMid = effectiveTorqueNm(rpmMid, ridingMode);
    const fDriveMid = (tqMid * totalRatioTop * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS_M;
    const fResistMid = 0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * midV * midV + fRoll;
    if (fDriveMid >= fResistMid) {
      loV = midV;
    } else {
      hiV = midV;
    }
  }

  const topSpeedKmh = Math.min(loV, gearingTopV) * 3.6;

  return {
    zero_to_100_s: Number((t100 !== null ? t100 : maxTime).toFixed(2)),
    zero_to_200_s: Number((t200 !== null ? t200 : maxTime).toFixed(2)),
    top_speed_kmh: Number(topSpeedKmh.toFixed(1)),
  };
}

/**
 * Stanje real-time V4 dinamometra (6-stepeni quickshifter + N ler).
 * gear: 0 = N (ler), 1..6 = stepen prenosa
 */
export function createDynoEngineState() {
  return {
    rpm: IDLE_RPM,
    speedMs: 0,
    gear: 1,
    throttle: 0,
    prevThrottle: 0,
    hp: 0,
    torqueNm: 0,
    exhaustTempC: 215,
    tcActive: false,
    limiterCut: false,
    shiftCutTimer: 0,
    popCooldown: 0,
  };
}

export function stepDynoEngine(engine, controls, config, dtRaw) {
  const dt = Math.min(0.05, Math.max(0.001, dtRaw));
  const profile = RIDING_MODES[config.ridingMode] || RIDING_MODES.street;
  const muSurface = SURFACE_MU[config.surface] ?? SURFACE_MU['dry-asphalt'];
  const finalRatio = config.rearSprocket / FRONT_SPROCKET;
  const totalMass = WET_MASS_KG + config.riderMassKg;

  const targetThrottle = controls.braking ? 0 : Math.max(0, Math.min(1, controls.throttle));
  const throttleDelta = targetThrottle - engine.throttle;
  engine.prevThrottle = engine.throttle;
  engine.throttle += throttleDelta * Math.min(1, dt * 14);

  const mappedThrottle = Math.pow(engine.throttle, profile.throttleExpo);
  let popTriggered = false;

  engine.popCooldown = Math.max(0, engine.popCooldown - dt);
  if (
    engine.prevThrottle - engine.throttle > 0.045 &&
    engine.throttle < 0.14 &&
    engine.rpm > 5800 &&
    engine.popCooldown <= 0
  ) {
    popTriggered = true;
    engine.popCooldown = 0.28 + Math.random() * 0.25;
  }

  engine.shiftCutTimer = Math.max(0, engine.shiftCutTimer - dt);
  engine.tcActive = false;
  engine.limiterCut = false;

  if (engine.gear === 0) {
    // Neutral (ler / slobodno turiranje)
    const freeAccelRpm = mappedThrottle * 24000 - (engine.rpm - IDLE_RPM) * 1.9;
    engine.rpm = Math.max(IDLE_RPM, Math.min(LIMITER_RPM, engine.rpm + freeAccelRpm * dt));
    if (engine.rpm >= LIMITER_RPM - 80 && mappedThrottle > 0.2) {
      engine.limiterCut = true;
      engine.rpm -= 320;
    }
    const fAero = 0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * engine.speedMs * engine.speedMs;
    const fRoll = ROLLING_RESISTANCE_COEFF * totalMass * GRAVITY_M_S2;
    const fBrake = controls.braking ? totalMass * GRAVITY_M_S2 * 0.95 : 0;
    engine.speedMs = Math.max(0, engine.speedMs - ((fAero + fRoll + fBrake) / totalMass) * dt);
    engine.torqueNm = effectiveTorqueNm(engine.rpm, config.ridingMode) * mappedThrottle * 0.25;
    engine.hp = powerMetricHp(engine.rpm, engine.torqueNm);
  } else {
    const gearIdx = engine.gear - 1;
    const totalRatio = GEAR_RATIOS[gearIdx] * PRIMARY_RATIO * finalRatio;
    const fAero = 0.5 * AIR_DENSITY_KG_M3 * CDA_M2 * engine.speedMs * engine.speedMs;
    const fRoll = ROLLING_RESISTANCE_COEFF * totalMass * GRAVITY_M_S2;
    const fBrake = controls.braking ? totalMass * GRAVITY_M_S2 * Math.min(muSurface, 1.05) : 0;

    let wheelRpmEngine = wheelSpeedToEngineRpm(engine.speedMs, gearIdx, finalRatio);
    const clutchSlip = engine.gear === 1 && engine.speedMs < 14 && mappedThrottle > 0.05;
    const activeRpm = clutchSlip
      ? Math.max(IDLE_RPM + mappedThrottle * 4600, wheelRpmEngine)
      : Math.max(IDLE_RPM, wheelRpmEngine);

    engine.rpm = Math.min(LIMITER_RPM + 120, activeRpm);

    let appliedTorque = 0;
    let fDrive = 0;

    if (engine.shiftCutTimer > 0) {
      appliedTorque = 0;
    } else if (engine.rpm >= LIMITER_RPM) {
      engine.limiterCut = true;
      appliedTorque = 0;
    } else if (mappedThrottle > 0.02) {
      const availTq = effectiveTorqueNm(engine.rpm, config.ridingMode);
      appliedTorque = availTq * mappedThrottle;
      fDrive = (appliedTorque * totalRatio * DRIVETRAIN_EFFICIENCY) / WHEEL_RADIUS_M;

      const tractionMu = Math.min(profile.tcMu, muSurface);
      const fTractionLimit = tractionMu * totalMass * GRAVITY_M_S2;
      if (fDrive > fTractionLimit) {
        engine.tcActive = true;
        const scale = fTractionLimit / fDrive;
        fDrive = fTractionLimit;
        appliedTorque *= scale;
      }
    } else {
      // Kochenje motorom (engine braking)
      const engineBrakeNm = -14 - (engine.rpm / REDLINE_RPM) * 28;
      fDrive = (engineBrakeNm * totalRatio) / WHEEL_RADIUS_M;
    }

    const netForce = fDrive - fAero - fRoll - fBrake;
    const accel = netForce / totalMass;
    engine.speedMs = Math.max(0, engine.speedMs + accel * dt);

    wheelRpmEngine = wheelSpeedToEngineRpm(engine.speedMs, gearIdx, finalRatio);
    if (!clutchSlip) {
      engine.rpm = Math.max(IDLE_RPM, Math.min(LIMITER_RPM, wheelRpmEngine));
    }

    engine.torqueNm = Math.max(0, appliedTorque);
    engine.hp = powerMetricHp(engine.rpm, engine.torqueNm);
  }

  // Termicki model izduva (180 C - 890 C)
  const loadFactor = Math.min(1, (engine.rpm / REDLINE_RPM) * 0.55 + mappedThrottle * 0.65);
  const coolingFactor = Math.min(0.35, (engine.speedMs * 3.6) / 600);
  const targetTemp = 195 + loadFactor * 710 - coolingFactor * 95;
  engine.exhaustTempC += (targetTemp - engine.exhaustTempC) * Math.min(1, dt * 1.4);
  engine.exhaustTempC = Math.max(180, Math.min(890, engine.exhaustTempC));

  return {
    rpm: engine.rpm,
    speedKmh: engine.speedMs * 3.6,
    gear: engine.gear,
    throttle: engine.throttle,
    hp: engine.hp,
    torqueNm: engine.torqueNm,
    exhaustTempC: engine.exhaustTempC,
    tcActive: engine.tcActive,
    limiterCut: engine.limiterCut,
    popTriggered,
  };
}
