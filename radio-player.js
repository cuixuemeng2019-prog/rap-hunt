/* ==================================================
   DopeMusicCN · Webamp (Winamp 2.9) + US 24/7 Hip-Hop Radio
   High-contrast skins + companion station switcher panel
   ================================================== */
(function initDopeRadioPlayer() {
  const USE_RADIO_PROXY =
    typeof window !== 'undefined' &&
    /^https?:$/i.test(window.location.protocol) &&
    !window.location.hostname.endsWith('github.io');

  const STATIONS = [
    {
      id: 'hot108',
      shortName: 'Hot 108 JAMZ',
      tag: '美国 #1 热门 Hip-Hop',
      artist: 'US 24/7 Hip-Hop',
      title: 'Hot 108 JAMZ (#1 Hip-Hop)',
      directUrl: 'http://sc.hot108.com:4000/',
    },
    {
      id: '181beat',
      shortName: '181.FM The Beat',
      tag: '潮流新锐 / R&B',
      artist: 'US 24/7 Hip-Hop',
      title: '181.FM The Beat (Hip-Hop / R&B)',
      directUrl: 'https://listen.181fm.com/181-beat_128k.mp3',
    },
    {
      id: '181oldschool',
      shortName: '181.FM Old School',
      tag: '90s/00s 黄金年代',
      artist: 'US 24/7 Hip-Hop',
      title: '181.FM Old School (90s/00s Rap)',
      directUrl: 'https://listen.181fm.com/181-oldschool_128k.mp3',
    },
    {
      id: 'powerhitz',
      shortName: 'PowerHitz 1Power',
      tag: '全美榜单热单',
      artist: 'US 24/7 Hip-Hop',
      title: 'PowerHitz 1Power (Top Hip-Hop)',
      directUrl: 'https://live.powerhitz.com/1power',
    },
    {
      id: 'muzichub',
      shortName: 'Hip Hop Muzic Hub',
      tag: '独立与地下说唱',
      artist: 'US 24/7 Hip-Hop',
      title: 'Hip Hop Muzic Hub (Underground)',
      directUrl: 'https://c11.radioboss.fm:8187/stream',
    },
  ];

  const SKINS = [
    { id: 'topaz', name: '黑金高对比 (Topaz)', url: './assets/skins/TopazAmp1-2.wsz' },
    { id: 'zaxon', name: '极简暗黑 (Zaxon)', url: './assets/skins/ZaxonRemake1-0.wsz' },
    { id: 'aqua', name: '明亮清晰 (Aqua)', url: './assets/skins/MacOSXAqua1-5.wsz' },
  ];

  const SKIN_STORAGE_KEY = 'dopemusic_webamp_skin';

  function getSavedSkin() {
    try {
      const saved = localStorage.getItem(SKIN_STORAGE_KEY);
      const found = SKINS.find((s) => s.id === saved);
      if (found) return found;
    } catch {
      // ignore
    }
    return SKINS[0];
  }

  function getStationStreamUrl(station) {
    if (USE_RADIO_PROXY) {
      return `${window.location.origin}/api/radio?station=${encodeURIComponent(station.id)}`;
    }
    return station.directUrl;
  }

  function buildTrackObj(station) {
    return {
      metaData: {
        artist: station.artist,
        title: station.title,
      },
      url: getStationStreamUrl(station),
      duration: 0,
    };
  }

  let webampInstance = null;
  let webampOpen = false;
  let loadingBundle = false;
  let activeStationId = STATIONS[0].id;
  let activeSkinId = getSavedSkin().id;
  let stationPanelEl = null;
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

  function updateStationPanelUI() {
    if (!stationPanelEl) return;
    const st = STATIONS.find((s) => s.id === activeStationId) || STATIONS[0];
    const nameEl = stationPanelEl.querySelector('.radio-now-name');
    const tagEl = stationPanelEl.querySelector('.radio-now-tag');
    if (nameEl) nameEl.textContent = st.shortName;
    if (tagEl) tagEl.textContent = st.tag;

    stationPanelEl.querySelectorAll('.radio-station-chip').forEach((chip) => {
      const isCurrent = chip.dataset.stationId === st.id;
      chip.classList.toggle('is-active', isCurrent);
      chip.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    });

    const skinSel = stationPanelEl.querySelector('.radio-skin-select');
    if (skinSel && skinSel.value !== activeSkinId) {
      skinSel.value = activeSkinId;
    }
  }

  function switchWebampStation(stationId) {
    const idx = STATIONS.findIndex((s) => s.id === stationId);
    if (idx === -1) return;
    activeStationId = stationId;
    updateStationPanelUI();

    if (webampInstance) {
      // Put selected station first so Webamp starts playing it immediately while keeping all 5 in playlist
      const ordered = [...STATIONS.slice(idx), ...STATIONS.slice(0, idx)].map(buildTrackObj);
      try {
        webampInstance.setTracksToPlay(ordered);
      } catch {
        // ignore
      }
    }
  }

  function switchWebampSkin(skinId) {
    const skin = SKINS.find((s) => s.id === skinId);
    if (!skin) return;
    activeSkinId = skin.id;
    try {
      localStorage.setItem(SKIN_STORAGE_KEY, skin.id);
    } catch {
      // ignore
    }
    updateStationPanelUI();
    if (webampInstance && typeof webampInstance.setSkinFromUrl === 'function') {
      try {
        webampInstance.setSkinFromUrl(skin.url);
      } catch {
        // ignore
      }
    }
  }

  function ensureStationPanel() {
    if (stationPanelEl) return stationPanelEl;
    const panel = document.createElement('aside');
    panel.id = 'radioStationPanel';
    panel.className = 'radio-station-panel is-hidden';
    panel.setAttribute('aria-label', '美国 24 小时说唱电台控制台');
    panel.innerHTML = `
      <div class="radio-panel-head">
        <div class="radio-now-wrap">
          <span class="radio-live-pill"><span class="live-dot" aria-hidden="true"></span>ON AIR</span>
          <div class="radio-now-text">
            <div class="radio-now-name"></div>
            <div class="radio-now-tag"></div>
          </div>
        </div>
        <div class="radio-panel-actions">
          <select class="radio-skin-select" title="切换 Winamp 皮肤" aria-label="切换播放器皮肤">
            ${SKINS.map((sk) => `<option value="${sk.id}">${sk.name}</option>`).join('')}
          </select>
          <button type="button" class="radio-panel-close" title="关闭电台" aria-label="关闭电台">×</button>
        </div>
      </div>
      <div class="radio-station-list" role="group" aria-label="切换电台频道">
        ${STATIONS.map(
          (s) => `
          <button type="button" class="radio-station-chip" data-station-id="${s.id}" aria-pressed="false">
            <span class="radio-chip-title">${s.shortName}</span>
            <span class="radio-chip-sub">${s.tag}</span>
          </button>`
        ).join('')}
      </div>
    `;
    document.body.appendChild(panel);

    panel.querySelectorAll('.radio-station-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchWebampStation(btn.dataset.stationId);
      });
    });

    panel.querySelector('.radio-skin-select')?.addEventListener('change', (e) => {
      switchWebampSkin(e.target.value);
    });

    panel.querySelector('.radio-panel-close')?.addEventListener('click', () => {
      if (webampInstance && webampOpen) {
        webampInstance.close();
      }
      webampOpen = false;
      panel.classList.add('is-hidden');
      setTriggerState(false);
    });

    stationPanelEl = panel;
    updateStationPanelUI();
    return panel;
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
          ${STATIONS.map((s, idx) => `<option value="${idx}">${s.shortName} · ${s.tag}</option>`).join('')}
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

    if (window.innerWidth < 640) {
      toggleMobileDock();
      return;
    }

    if (webampInstance) {
      const panel = ensureStationPanel();
      if (webampOpen) {
        webampInstance.close();
        webampOpen = false;
        panel.classList.add('is-hidden');
        setTriggerState(false);
      } else {
        webampInstance.reopen();
        webampOpen = true;
        panel.classList.remove('is-hidden');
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

      const initialTracks = STATIONS.map(buildTrackObj);
      const initialSkin = getSavedSkin();
      activeSkinId = initialSkin.id;

      // Position Webamp main window neatly at bottom-right; companion station panel sits right above it
      const posX = Math.max(16, window.innerWidth - 295);
      const mainY = Math.max(84, window.innerHeight - 134);

      webampInstance = new Webamp({
        initialTracks,
        initialSkin: { url: initialSkin.url },
        availableSkins: SKINS.map((s) => ({ url: s.url, name: s.name })),
        zIndex: 1200,
        __initialWindowLayout: {
          main: { position: { x: posX, y: mainY } },
          equalizer: { position: { x: posX - 275, y: mainY }, closed: true },
          playlist: { position: { x: posX, y: Math.max(84, mainY - 116) }, closed: true },
        },
      });

      webampInstance.onClose(() => {
        webampOpen = false;
        if (stationPanelEl) stationPanelEl.classList.add('is-hidden');
        setTriggerState(false);
      });

      if (typeof webampInstance.onTrackDidChange === 'function') {
        webampInstance.onTrackDidChange((track) => {
          if (!track || !track.url) return;
          const matched = STATIONS.find((s) => track.url.includes(`station=${s.id}`) || track.url === s.directUrl);
          if (matched) {
            activeStationId = matched.id;
            updateStationPanelUI();
          }
        });
      }

      await webampInstance.renderWhenReady(mount);
      webampOpen = true;
      const panel = ensureStationPanel();
      panel.classList.remove('is-hidden');
      updateStationPanelUI();
      setTriggerState(true, false);

      try {
        webampInstance.play();
      } catch {
        // User can click play inside Winamp if browser blocks autoplay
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
