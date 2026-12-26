/* ==================================================
   DopeMusicCN · Webamp (Winamp 2.9) + US 24/7 Hip-Hop Radio
   Lazy-loads self-hosted Webamp bundle on first user click.
   ================================================== */
(function initDopeRadioPlayer() {
  const USE_RADIO_PROXY =
    typeof window !== 'undefined' &&
    /^https?:$/i.test(window.location.protocol) &&
    !window.location.hostname.endsWith('github.io');

  const STATIONS = [
    {
      id: 'hot108',
      artist: 'US 24/7 Hip-Hop',
      title: 'Hot 108 JAMZ (#1 Hip-Hop)',
      directUrl: 'http://sc.hot108.com:4000/',
    },
    {
      id: '181beat',
      artist: 'US 24/7 Hip-Hop',
      title: '181.FM The Beat (Hip-Hop / R&B)',
      directUrl: 'https://listen.181fm.com/181-beat_128k.mp3',
    },
    {
      id: '181oldschool',
      artist: 'US 24/7 Hip-Hop',
      title: '181.FM Old School (90s/00s Rap)',
      directUrl: 'https://listen.181fm.com/181-oldschool_128k.mp3',
    },
    {
      id: 'powerhitz',
      artist: 'US 24/7 Hip-Hop',
      title: 'PowerHitz 1Power (Top Hip-Hop)',
      directUrl: 'https://live.powerhitz.com/1power',
    },
    {
      id: 'muzichub',
      artist: 'US 24/7 Hip-Hop',
      title: 'Hip Hop Muzic Hub (Underground)',
      directUrl: 'https://c11.radioboss.fm:8187/stream',
    },
  ];

  function getStationStreamUrl(station) {
    if (USE_RADIO_PROXY) {
      return `${window.location.origin}/api/radio?station=${encodeURIComponent(station.id)}`;
    }
    return station.directUrl;
  }

  let webampInstance = null;
  let webampOpen = false;
  let loadingBundle = false;
  let mobileDockEl = null;
  let mobileAudioEl = null;
  let mobileStationIdx = 0;

  function setTriggerState(active, loading = false) {
    const btn = document.getElementById('radioToggleBtn');
    if (!btn) return;
    btn.classList.toggle('is-active', Boolean(active));
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.disabled = Boolean(loading);
    const label = btn.querySelector('.radio-btn-label');
    if (label) {
      label.textContent = loading ? '加载中…' : '电台';
    }
  }

  function loadWebampScript() {
    if (typeof window.Webamp === 'function') {
      return Promise.resolve(window.Webamp);
    }
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-webamp-bundle="1"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(window.Webamp), { once: true });
        existing.addEventListener('error', reject, { once: true });
        return;
      }
      const script = document.createElement('script');
      script.src = './assets/vendor/webamp.bundle.min.js';
      script.async = true;
      script.dataset.webampBundle = '1';
      script.onload = () => {
        if (typeof window.Webamp === 'function') resolve(window.Webamp);
        else reject(new Error('Webamp global not found'));
      };
      script.onerror = () => reject(new Error('Failed to load Webamp bundle'));
      document.head.appendChild(script);
    });
  }

  function ensureMobileDock() {
    if (mobileDockEl) return mobileDockEl;
    const dock = document.createElement('div');
    dock.id = 'mobileRadioDock';
    dock.className = 'mobile-radio-dock is-hidden';
    dock.setAttribute('role', 'region');
    dock.setAttribute('aria-label', '美国 24 小时说唱电台');
    dock.innerHTML = `
      <div class="mobile-radio-top">
        <span class="mobile-radio-badge"><span class="live-dot" aria-hidden="true"></span>24H 说唱电台</span>
        <button type="button" class="mobile-radio-close" aria-label="关闭电台">×</button>
      </div>
      <div class="mobile-radio-controls">
        <button type="button" class="mobile-radio-play" aria-label="播放/暂停">▶</button>
        <select class="mobile-radio-select" aria-label="选择电台">
          ${STATIONS.map((s, idx) => `<option value="${idx}">${s.title}</option>`).join('')}
        </select>
      </div>
    `;
    document.body.appendChild(dock);

    mobileAudioEl = document.createElement('audio');
    mobileAudioEl.preload = 'none';
    mobileAudioEl.crossOrigin = 'anonymous';
    dock.appendChild(mobileAudioEl);

    const playBtn = dock.querySelector('.mobile-radio-play');
    const selectEl = dock.querySelector('.mobile-radio-select');
    const closeBtn = dock.querySelector('.mobile-radio-close');

    const playStation = (idx) => {
      mobileStationIdx = idx;
      const st = STATIONS[idx] || STATIONS[0];
      mobileAudioEl.src = getStationStreamUrl(st);
      mobileAudioEl.play().then(() => {
        playBtn.textContent = '❚❚';
      }).catch(() => {
        playBtn.textContent = '▶';
      });
    };

    playBtn.addEventListener('click', () => {
      if (mobileAudioEl.paused) {
        if (!mobileAudioEl.src) {
          playStation(mobileStationIdx);
        } else {
          mobileAudioEl.play().then(() => {
            playBtn.textContent = '❚❚';
          }).catch(() => {});
        }
      } else {
        mobileAudioEl.pause();
        playBtn.textContent = '▶';
      }
    });

    selectEl.addEventListener('change', () => {
      playStation(Number(selectEl.value) || 0);
    });

    closeBtn.addEventListener('click', () => {
      mobileAudioEl.pause();
      mobileAudioEl.removeAttribute('src');
      mobileAudioEl.load();
      playBtn.textContent = '▶';
      dock.classList.add('is-hidden');
      setTriggerState(false);
    });

    mobileDockEl = dock;
    return dock;
  }

  function toggleMobileDock() {
    const dock = ensureMobileDock();
    const willShow = dock.classList.contains('is-hidden');
    if (willShow) {
      dock.classList.remove('is-hidden');
      setTriggerState(true);
      const st = STATIONS[mobileStationIdx] || STATIONS[0];
      mobileAudioEl.src = getStationStreamUrl(st);
      const playBtn = dock.querySelector('.mobile-radio-play');
      mobileAudioEl.play().then(() => {
        if (playBtn) playBtn.textContent = '❚❚';
      }).catch(() => {});
    } else {
      mobileAudioEl.pause();
      dock.classList.add('is-hidden');
      setTriggerState(false);
    }
  }

  async function toggleRadioPlayer() {
    if (loadingBundle) return;

    // On narrow mobile screens, use the compact mobile radio dock for clean UX
    if (window.innerWidth < 640) {
      toggleMobileDock();
      return;
    }

    if (webampInstance) {
      if (webampOpen) {
        webampInstance.close();
        webampOpen = false;
        setTriggerState(false);
      } else {
        webampInstance.reopen();
        webampOpen = true;
        setTriggerState(true);
      }
      return;
    }

    loadingBundle = true;
    setTriggerState(false, true);
    try {
      const Webamp = await loadWebampScript();
      if (!Webamp || (typeof Webamp.browserIsSupported === 'function' && !Webamp.browserIsSupported())) {
        loadingBundle = false;
        toggleMobileDock();
        return;
      }

      let mount = document.getElementById('webampMount');
      if (!mount) {
        mount = document.createElement('div');
        mount.id = 'webampMount';
        mount.className = 'webamp-mount';
        document.body.appendChild(mount);
      }

      const initialTracks = STATIONS.map((s) => ({
        metaData: {
          artist: s.artist,
          title: s.title,
        },
        url: getStationStreamUrl(s),
        duration: 0,
      }));

      const posX = Math.max(16, window.innerWidth - 300);
      const mainY = Math.max(84, window.innerHeight - 360);

      webampInstance = new Webamp({
        initialTracks,
        zIndex: 1200,
        __initialWindowLayout: {
          main: { position: { x: posX, y: mainY } },
          equalizer: { position: { x: posX, y: mainY + 116 }, closed: true },
          playlist: { position: { x: posX, y: mainY + 116 }, size: [0, 0] },
        },
      });

      webampInstance.onClose(() => {
        webampOpen = false;
        setTriggerState(false);
      });

      await webampInstance.renderWhenReady(mount);
      webampOpen = true;
      setTriggerState(true, false);

      // Auto-start playback right on user click gesture
      try {
        webampInstance.play();
      } catch {
        // User can press play inside Winamp if browser blocks autoplay
      }
    } catch (err) {
      console.warn('[DopeRadio] Webamp init failed, falling back to mobile dock:', err);
      toggleMobileDock();
    } finally {
      loadingBundle = false;
      setTriggerState(webampOpen || (mobileDockEl && !mobileDockEl.classList.contains('is-hidden')), false);
    }
  }

  const radioBtn = document.getElementById('radioToggleBtn');
  if (radioBtn) {
    radioBtn.addEventListener('click', toggleRadioPlayer);
  }
})();
