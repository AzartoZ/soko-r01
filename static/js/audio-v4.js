/**
 * SOKO R-01 — Proceduralni Web Audio API 90° V4 sintetizator motora.
 * Inicijalizuje AudioContext iskljucivo na korisnicki klik.
 * Kombinuje neravnomerni V4 redosled paljenja, rezonancu usisne kutije (airbox)
 * i stohasticko pucketanje izduva pri naglom oduzimanju gasa (deceleration pops).
 */

export class V4AudioSynth {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.exhaustFilter = null;
    this.airboxFilter = null;
    this.airboxGain = null;
    this.oscBankA = null;
    this.oscBankB = null;
    this.oscSub = null;
    this.oscWhine = null;
    this.noiseBuffer = null;
    this.volume = 0.55;
    this.enabled = false;
  }

  _buildSaturationCurve(amount = 18) {
    const samples = 256;
    const curve = new Float32Array(samples);
    for (let i = 0; i < samples; i += 1) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  _createNoiseBuffer(ctx) {
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  async toggle() {
    if (this.enabled) {
      this.stop();
      return false;
    }
    return this.start();
  }

  async start() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return false;
    }

    if (!this.ctx) {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.noiseBuffer = this._createNoiseBuffer(ctx);

      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.0001;

      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.ratio.value = 4;

      const shaper = ctx.createWaveShaper();
      shaper.curve = this._buildSaturationCurve(16);
      shaper.oversample = '2x';

      this.exhaustFilter = ctx.createBiquadFilter();
      this.exhaustFilter.type = 'lowpass';
      this.exhaustFilter.frequency.value = 320;
      this.exhaustFilter.Q.value = 2.4;

      const engineBus = ctx.createGain();
      engineBus.gain.value = 0.36;

      // Bank A: osnovni V4 puls paljenja
      this.oscBankA = ctx.createOscillator();
      this.oscBankA.type = 'sawtooth';
      this.oscBankA.frequency.value = 48;
      const gainA = ctx.createGain();
      gainA.gain.value = 0.55;

      // Bank B: pomerena 90° V4 druga banka (1.5x neravnomerni harmonik)
      this.oscBankB = ctx.createOscillator();
      this.oscBankB.type = 'sawtooth';
      this.oscBankB.frequency.value = 72;
      const gainB = ctx.createGain();
      gainB.gain.value = 0.38;

      // Sub-osnovna dubina bloka
      this.oscSub = ctx.createOscillator();
      this.oscSub.type = 'triangle';
      this.oscSub.frequency.value = 24;
      const gainSub = ctx.createGain();
      gainSub.gain.value = 0.45;

      // Mehanicki zvuk razvodnih zupcanika na visokim obrtajima
      this.oscWhine = ctx.createOscillator();
      this.oscWhine.type = 'sine';
      this.oscWhine.frequency.value = 144;
      const gainWhine = ctx.createGain();
      gainWhine.gain.value = 0.07;

      // Usisna kutija (airbox bandpass sum)
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      noiseSrc.loop = true;

      this.airboxFilter = ctx.createBiquadFilter();
      this.airboxFilter.type = 'bandpass';
      this.airboxFilter.frequency.value = 420;
      this.airboxFilter.Q.value = 1.8;

      this.airboxGain = ctx.createGain();
      this.airboxGain.gain.value = 0.04;

      this.oscBankA.connect(gainA).connect(engineBus);
      this.oscBankB.connect(gainB).connect(engineBus);
      this.oscSub.connect(gainSub).connect(engineBus);
      this.oscWhine.connect(gainWhine).connect(engineBus);

      engineBus.connect(shaper).connect(this.exhaustFilter).connect(compressor);
      noiseSrc.connect(this.airboxFilter).connect(this.airboxGain).connect(compressor);
      compressor.connect(this.masterGain).connect(ctx.destination);

      this.oscBankA.start();
      this.oscBankB.start();
      this.oscSub.start();
      this.oscWhine.start();
      noiseSrc.start();
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    this.enabled = true;
    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(this.volume * 0.45, now, 0.06);
    return true;
  }

  stop() {
    this.enabled = false;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(0.0001, now, 0.05);
    }
  }

  setVolume(normVal) {
    this.volume = Math.max(0, Math.min(1, Number(normVal) || 0));
    if (this.enabled && this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.setTargetAtTime(this.volume * 0.45, now, 0.04);
    }
  }

  update({ rpm, throttle, limiterCut, popTriggered }) {
    if (!this.enabled || !this.ctx) {
      return;
    }

    const now = this.ctx.currentTime;
    const fBase = Math.max(22, (rpm / 60) * 1.0);
    const rpmNorm = Math.max(0, Math.min(1, (rpm - 1450) / (14800 - 1450)));

    this.oscBankA.frequency.setTargetAtTime(fBase, now, 0.025);
    this.oscBankB.frequency.setTargetAtTime(fBase * 1.495, now, 0.025);
    this.oscSub.frequency.setTargetAtTime(fBase * 0.5, now, 0.025);
    this.oscWhine.frequency.setTargetAtTime(fBase * 3.0, now, 0.025);

    const cutoff = 260 + rpmNorm * 1400 + throttle * 950;
    this.exhaustFilter.frequency.setTargetAtTime(cutoff, now, 0.03);

    const airboxFreq = 320 + rpmNorm * 1150 + throttle * 650;
    this.airboxFilter.frequency.setTargetAtTime(airboxFreq, now, 0.03);
    this.airboxGain.gain.setTargetAtTime(0.02 + throttle * 0.16 + rpmNorm * 0.07, now, 0.04);

    if (limiterCut) {
      // Kratki elektronski prekid paljenja na limiteru
      this.masterGain.gain.setValueAtTime(this.volume * 0.1, now);
      this.masterGain.gain.setTargetAtTime(this.volume * 0.45, now + 0.035, 0.02);
    }

    if (popTriggered) {
      this.triggerExhaustPop();
    }
  }

  triggerExhaustPop() {
    if (!this.enabled || !this.ctx || !this.noiseBuffer || !this.masterGain) {
      return;
    }
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 240 + Math.random() * 280;
    filter.Q.value = 2.6;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(0.55, now + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    src.connect(filter).connect(env).connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.085);
  }
}
