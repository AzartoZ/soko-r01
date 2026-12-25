/**
 * SOKO R-01 — Interaktivni 360° 3D V4 Studijski Turntable kontroler.
 * Podržava glatku auto-rotaciju, ručno 360° skrolovanje klizačem i prevlačenjem,
 * 4 brza ugla kamere, izbor brzine i prefers-reduced-motion zaštitu.
 */

const ANGLE_LABELS = [
  { maxDeg: 45, label: 'Suvo kvačilo & 3/4 desni bok' },
  { maxDeg: 135, label: 'Prednje titanijumske izduvne grane' },
  { maxDeg: 225, label: '16T pogonski lančanik & levi bok' },
  { maxDeg: 315, label: 'Usisni levci & karbonski ram' },
  { maxDeg: 361, label: 'Suvo kvačilo & 3/4 desni bok' },
];

function describeAngle(deg) {
  const norm = ((deg % 360) + 360) % 360;
  for (const item of ANGLE_LABELS) {
    if (norm < item.maxDeg) return item.label;
  }
  return ANGLE_LABELS[0].label;
}

export function initStudio3d() {
  const video = document.getElementById('v4-turntable-video');
  const stage = document.getElementById('studio3d-stage');
  const btnPlay = document.getElementById('btn-studio3d-play');
  const slider = document.getElementById('studio3d-angle-slider');
  const angleReadout = document.getElementById('studio3d-angle-readout');
  const viewCaption = document.getElementById('studio3d-view-caption');
  const modePill = document.getElementById('studio3d-mode-pill');
  const presetBtns = Array.from(document.querySelectorAll('[data-studio3d-deg]'));
  const speedBtns = Array.from(document.querySelectorAll('[data-studio3d-speed]'));

  if (!video || !stage) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let userPaused = reducedMotion;
  let isScrubbing = false;
  let pointerStartX = 0;
  let pointerStartDeg = 0;
  let currentDeg = 0;

  function getDuration() {
    return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 4.0;
  }

  function renderAngleUI(deg) {
    const norm = Math.round(((deg % 360) + 360) % 360);
    currentDeg = norm;
    if (slider) {
      slider.value = String(norm);
    }
    if (angleReadout) {
      angleReadout.textContent = `${String(norm).padStart(3, '0')}°`;
    }
    if (viewCaption) {
      viewCaption.textContent = describeAngle(norm);
    }
    for (const btn of presetBtns) {
      const targetDeg = parseInt(btn.getAttribute('data-studio3d-deg') || '0', 10);
      const diff = Math.min(Math.abs(norm - targetDeg), 360 - Math.abs(norm - targetDeg));
      btn.setAttribute('aria-pressed', diff <= 22 ? 'true' : 'false');
    }
  }

  function renderPlayState() {
    const playing = !video.paused && !video.ended;
    if (btnPlay) {
      btnPlay.textContent = playing ? 'Pauziraj rotaciju' : 'Pokreni 360° rotaciju';
      btnPlay.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }
    if (modePill) {
      if (isScrubbing) {
        modePill.textContent = 'RUČNA 360° INSPEKCIJA';
      } else if (playing) {
        modePill.textContent = '360° AUTO-ROTACIJA';
      } else {
        modePill.textContent = reducedMotion ? 'STATIČAN PRIKAZ (REDUCED MOTION)' : 'PAUZIRANO · PREVUCITE ZA ROTACIJU';
      }
    }
  }

  function seekToAngle(deg) {
    const norm = ((deg % 360) + 360) % 360;
    const duration = getDuration();
    const targetTime = (norm / 360) * duration;
    if (video.readyState >= 1) {
      try {
        video.currentTime = Math.min(Math.max(0, targetTime), Math.max(0, duration - 0.02));
      } catch (_err) {
        // Ignoriši ako metadata još nije učitana
      }
    }
    renderAngleUI(norm);
  }

  function startPlayback() {
    userPaused = false;
    const playPromise = video.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        renderPlayState();
      });
    }
    renderPlayState();
  }

  function pausePlayback(markUserPaused = true) {
    if (markUserPaused) userPaused = true;
    video.pause();
    renderPlayState();
  }

  if (btnPlay) {
    btnPlay.addEventListener('click', () => {
      if (video.paused) {
        startPlayback();
      } else {
        pausePlayback(true);
      }
    });
  }

  if (slider) {
    slider.addEventListener('input', () => {
      const parsed = parseInt(slider.value, 10);
      const deg = Number.isNaN(parsed) ? 0 : parsed;
      isScrubbing = true;
      pausePlayback(true);
      seekToAngle(deg);
      renderPlayState();
    });
    slider.addEventListener('change', () => {
      isScrubbing = false;
      renderPlayState();
    });
  }

  for (const btn of presetBtns) {
    btn.addEventListener('click', () => {
      const parsed = parseInt(btn.getAttribute('data-studio3d-deg') || '0', 10);
      const deg = Number.isNaN(parsed) ? 0 : parsed;
      pausePlayback(true);
      seekToAngle(deg);
    });
  }

  for (const btn of speedBtns) {
    btn.addEventListener('click', () => {
      const parsed = parseFloat(btn.getAttribute('data-studio3d-speed') || '1');
      const rate = Number.isNaN(parsed) ? 1 : parsed;
      video.playbackRate = rate;
      for (const other of speedBtns) {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      }
    });
  }

  // Direktno prevlačenje mišem / dodirom po 3D bini
  stage.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    isScrubbing = true;
    pointerStartX = ev.clientX;
    pointerStartDeg = currentDeg;
    stage.classList.add('is-dragging');
    stage.setPointerCapture(ev.pointerId);
    pausePlayback(true);
  });

  stage.addEventListener('pointermove', (ev) => {
    if (!isScrubbing) return;
    const width = Math.max(240, stage.clientWidth || 640);
    const deltaDeg = ((ev.clientX - pointerStartX) / width) * 360;
    seekToAngle(pointerStartDeg + deltaDeg);
  });

  function endDrag(ev) {
    if (!isScrubbing) return;
    isScrubbing = false;
    stage.classList.remove('is-dragging');
    if (ev && typeof ev.pointerId === 'number' && stage.hasPointerCapture(ev.pointerId)) {
      stage.releasePointerCapture(ev.pointerId);
    }
    renderPlayState();
  }

  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  // Tastaturna navigacija 360° (REG-003)
  stage.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowRight') {
      ev.preventDefault();
      pausePlayback(true);
      seekToAngle(currentDeg + 15);
    } else if (ev.key === 'ArrowLeft') {
      ev.preventDefault();
      pausePlayback(true);
      seekToAngle(currentDeg - 15);
    } else if (ev.key === ' ' || ev.key === 'Enter') {
      ev.preventDefault();
      if (video.paused) {
        startPlayback();
      } else {
        pausePlayback(true);
      }
    }
  });

  video.addEventListener('timeupdate', () => {
    if (isScrubbing) return;
    const duration = getDuration();
    const deg = (video.currentTime / duration) * 360;
    renderAngleUI(deg);
  });

  video.addEventListener('play', renderPlayState);
  video.addEventListener('pause', renderPlayState);
  video.addEventListener('loadedmetadata', () => {
    renderAngleUI(currentDeg);
  });

  // Automatska rotacija samo dok je sekcija u vidnom polju (štedi GPU/bateriju)
  if (!reducedMotion && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !userPaused) {
            startPlayback();
          } else if (!entry.isIntersecting && !video.paused) {
            video.pause();
            renderPlayState();
          }
        }
      },
      { threshold: 0.35 }
    );
    observer.observe(stage);
  }

  renderAngleUI(0);
  renderPlayState();
}
