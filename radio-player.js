/* ==================================================
   DopeMusicCN · 24小时说唱电台 (Webamp + 5 US 24/7 Hip-Hop Stations)
   - Default skin: 明亮清晰 (MacOSXAqua)
   - Right-docked vertical stack (Station Console above Webamp)
   - Persists open/playing/station/skin state across tab switches & reloads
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
    { id: 'aqua', name: '明亮清晰 (Aqua)', url: './assets/skins/MacOSXAqua1-5.wsz' },
    { id: 'topaz', name: '黑金高对比 (Topaz)', url: './assets/skins/TopazAmp1-2.wsz' },
    { id: 'zaxon', name: '极简暗黑 (Zaxon)', url: './assets/skins/ZaxonRemake1-0.wsz' },
  ];

  const STATE_STORAGE_KEY = 'dopemusic_radio_state_v2';

  function loadPersistedState() {
    try {
      const raw = localStorage.getItem(STATE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function savePersistedState(patch) {
    try {
      const prev = loadPersistedState();
      localStorage.setItem(STATE_STORAGE_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch {
      // ignore storage errors
    }
  }

  function getStationById(id) {
    return STATIONS.find((s) => s.id === id) || STATIONS[0];
  }

  function getSkinById(id) {
    return SKINS.find((s) => s.id === id) || SKINS[0];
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

  const savedInit = loadPersistedState();
  let webampInstance = null;
  let webampOpen = false;
  let loadingBundle = false;
  let activeStationId = getStationById(savedInit.stationId).id;
  let activeSkinId = getSkinById(savedInit.skinId).id;
  let stationPanelEl = null;
  let mobileDockEl = null;
  let mobileAudioEl = null;
  let mobileStationIdx = Math.max(0, STATIONS.findIndex((s) => s.id === activeStationId));
  let pendingGestureResume = false;

  function setTriggerState(active, loading = false) {
    const btn = document.getElementById('radioToggleBtn');
    if (!btn) return;
    btn.classList.toggle('is-active', Boolean(active));
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.disabled = Boolean(loading);
    const label = btn.querySelector('.radio-btn-label');
    if (label) {
      label.textContent = loading ? '加载中…' : '24小时说唱电台';
    }
  }

  function updateStationPanelUI() {
    if (!stationPanelEl) return;
    const st = getStationById(activeStationId);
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

  function bindOneShotGestureResume(resumeFn) {
    if (pendingGestureResume) return;
    pendingGestureResume = true;
    const handler = () => {
      pendingGestureResume = false;
      window.removeEventListener('pointerdown', handler, true);
      window.removeEventListener('keydown', handler, true);
      resumeFn();
    };
    window.addEventListener('pointerdown', handler, true);
    window.addEventListener('keydown', handler, true);
  }

  function switchWebampStation(stationId) {
    const idx = STATIONS.findIndex((s) => s.id === stationId);
    if (idx === -1) return;
    activeStationId = stationId;
    savePersistedState({ stationId: activeStationId, open: true, playing: true });
    updateStationPanelUI();

    if (webampInstance) {
      const ordered = [...STATIONS.slice(idx), ...STATIONS.slice(0, idx)].map(buildTrackObj);
      try {
        webampInstance.setTracksToPlay(ordered);
      } catch {
        // ignore
      }
    }
  }

  function switchWebampSkin(skinId) {
    const skin = getSkinById(skinId);
    activeSkinId = skin.id;
    savePersistedState({ skinId: activeSkinId });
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
    panel.setAttribute('aria-label', '24小时说唱电台');
    panel.innerHTML = `
      <div class="radio-panel-head">
        <div class="radio-now-wrap">
          <span class="radio-live-pill"><span class="live-dot" aria-hidden="true"></span>24小时说唱电台</span>
          <div class="radio-now-text">
            <div class="radio-now-name"></div>
            <div class="radio-now-tag"></div>
          </div>
        </div>
        <div class="radio-panel-actions">
          <select class="radio-skin-select" title="切换播放器皮肤" aria-label="切换播放器皮肤">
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
      savePersistedState({ open: false, playing: false });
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
    dock.setAttribute('aria-label', '24小时说唱电台');
    dock.innerHTML = `
      <div class="mobile-radio-top">
        <span class="mobile-radio-badge"><span class="live-dot" aria-hidden="true"></span>24小时说唱电台</span>
        <button type="button" class="mobile-radio-close" aria-label="关闭电台">×</button>
      </div>
      <div class="mobile-radio-controls">
        <button type="button" class="mobile-radio-play" aria-label="播放/暂停">▶</button>
        <select class="mobile-radio-select" aria-label="选择电台">
          ${STATIONS.map((s, idx) => `<option value="${idx}" ${idx === mobileStationIdx ? 'selected' : ''}>${s.shortName} · ${s.tag}</option>`).join('')}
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
      activeStationId = st.id;
      savePersistedState({ open: true, playing: true, stationId: st.id });
      mobileAudioEl.src = getStationStreamUrl(st);
      mobileAudioEl
        .play()
        .then(() => {
          playBtn.textContent = '❚❚';
        })
        .catch(() => {
          playBtn.textContent = '▶';
          bindOneShotGestureResume(() => {
            if (!dock.classList.contains('is-hidden') && mobileAudioEl.paused) {
              mobileAudioEl.play().then(() => {
                playBtn.textContent = '❚❚';
              }).catch(() => {});
            }
          });
        });
    };

    playBtn.addEventListener('click', () => {
      if (mobileAudioEl.paused) {
        if (!mobileAudioEl.src) {
          playStation(mobileStationIdx);
        } else {
          mobileAudioEl.play().then(() => {
            playBtn.textContent = '❚❚';
            savePersistedState({ playing: true });
          }).catch(() => {});
        }
      } else {
        mobileAudioEl.pause();
        playBtn.textContent = '▶';
        savePersistedState({ playing: false });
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
      savePersistedState({ open: false, playing: false });
      setTriggerState(false);
    });

    mobileDockEl = dock;
    return dock;
  }

  function openMobileDock(shouldAutoPlay = true) {
    const dock = ensureMobileDock();
    dock.classList.remove('is-hidden');
    setTriggerState(true);
    savePersistedState({ open: true, stationId: STATIONS[mobileStationIdx]?.id || STATIONS[0].id });
    if (shouldAutoPlay) {
      const st = STATIONS[mobileStationIdx] || STATIONS[0];
      mobileAudioEl.src = getStationStreamUrl(st);
      const playBtn = dock.querySelector('.mobile-radio-play');
      mobileAudioEl.play().then(() => {
        if (playBtn) playBtn.textContent = '❚❚';
        savePersistedState({ playing: true });
      }).catch(() => {
        bindOneShotGestureResume(() => {
          if (!dock.classList.contains('is-hidden') && mobileAudioEl.paused) {
            mobileAudioEl.play().then(() => {
              if (playBtn) playBtn.textContent = '❚❚';
            }).catch(() => {});
          }
        });
      });
    }
  }

  function toggleMobileDock() {
    const dock = ensureMobileDock();
    const willShow = dock.classList.contains('is-hidden');
    if (willShow) {
      openMobileDock(true);
    } else {
      mobileAudioEl.pause();
      dock.classList.add('is-hidden');
      savePersistedState({ open: false, playing: false });
      setTriggerState(false);
    }
  }

  async function openRadioPlayer({ autoPlay = true } = {}) {
    if (loadingBundle) return;

    if (window.innerWidth < 640) {
      openMobileDock(autoPlay);
      return;
    }

    if (webampInstance) {
      const panel = ensureStationPanel();
      webampInstance.reopen();
      webampOpen = true;
      panel.classList.remove('is-hidden');
      savePersistedState({ open: true });
      setTriggerState(true);
      if (autoPlay) {
        try {
          webampInstance.play();
          savePersistedState({ playing: true });
        } catch {
          // ignore
        }
      }
      return;
    }

    loadingBundle = true;
    setTriggerState(false, true);
    try {
      const Webamp = await loadWebampScript();
      if (!Webamp || (typeof Webamp.browserIsSupported === 'function' && !Webamp.browserIsSupported())) {
        loadingBundle = false;
        openMobileDock(autoPlay);
        return;
      }

      let mount = document.getElementById('webampMount');
      if (!mount) {
        mount = document.createElement('div');
        mount.id = 'webampMount';
        mount.className = 'webamp-mount';
        document.body.appendChild(mount);
      }

      const startIdx = Math.max(0, STATIONS.findIndex((s) => s.id === activeStationId));
      const initialTracks = [...STATIONS.slice(startIdx), ...STATIONS.slice(0, startIdx)].map(buildTrackObj);
      const initialSkin = getSkinById(activeSkinId);
      activeSkinId = initialSkin.id;

      // Show bottom-right 24小时说唱电台 card first so we can measure its exact height
      const panel = ensureStationPanel();
      panel.classList.remove('is-hidden');
      updateStationPanelUI();

      // Stack all 3 Winamp windows vertically (Main -> Equalizer -> Playlist, each 275x116)
      // fixed directly above the bottom-right 24小时说唱电台 card.
      const panelHeight = panel.offsetHeight || 226;
      const posX = Math.max(16, window.innerWidth - 291);
      const stackBottom = window.innerHeight - 16 - panelHeight - 8;
      const winH = 116;
      const mainY = Math.max(72, stackBottom - winH * 3);
      const eqY = mainY + winH;
      const plY = eqY + winH;

      webampInstance = new Webamp({
        initialTracks,
        initialSkin: { url: initialSkin.url },
        availableSkins: SKINS.map((s) => ({ url: s.url, name: s.name })),
        zIndex: 1200,
        __initialWindowLayout: {
          main: { position: { x: posX, y: mainY } },
          equalizer: { position: { x: posX, y: eqY } },
          playlist: { position: { x: posX, y: plY }, size: [0, 0] },
        },
      });

      webampInstance.onClose(() => {
        webampOpen = false;
        if (stationPanelEl) stationPanelEl.classList.add('is-hidden');
        savePersistedState({ open: false, playing: false });
        setTriggerState(false);
      });

      if (typeof webampInstance.onTrackDidChange === 'function') {
        webampInstance.onTrackDidChange((track) => {
          if (!track || !track.url) return;
          const matched = STATIONS.find((s) => track.url.includes(`station=${s.id}`) || track.url === s.directUrl);
          if (matched) {
            activeStationId = matched.id;
            savePersistedState({ stationId: activeStationId });
            updateStationPanelUI();
          }
        });
      }

      await webampInstance.renderWhenReady(mount);
      webampOpen = true;
      savePersistedState({ open: true, stationId: activeStationId, skinId: activeSkinId });
      setTriggerState(true, false);

      if (autoPlay) {
        savePersistedState({ playing: true });
        try {
          webampInstance.play();
        } catch {
          // ignore
        }
        // If browser autoplay policy blocked sound after a hard reload, seamlessly resume on first user interaction
        bindOneShotGestureResume(() => {
          if (webampInstance && webampOpen) {
            try {
              webampInstance.play();
            } catch {
              // ignore
            }
          }
        });
      }
    } catch (err) {
      console.warn('[DopeRadio] Webamp init failed, falling back to mobile dock:', err);
      openMobileDock(autoPlay);
    } finally {
      loadingBundle = false;
      setTriggerState(webampOpen || (mobileDockEl && !mobileDockEl.classList.contains('is-hidden')), false);
    }
  }

  async function toggleRadioPlayer() {
    if (loadingBundle) return;
    if (window.innerWidth < 640) {
      toggleMobileDock();
      return;
    }
    if (webampInstance && webampOpen) {
      webampInstance.close();
      webampOpen = false;
      if (stationPanelEl) stationPanelEl.classList.add('is-hidden');
      savePersistedState({ open: false, playing: false });
      setTriggerState(false);
      return;
    }
    await openRadioPlayer({ autoPlay: true });
  }

  const radioBtn = document.getElementById('radioToggleBtn');
  if (radioBtn) {
    radioBtn.addEventListener('click', toggleRadioPlayer);
  }

  // Restore open & playing radio player seamlessly after page navigation or refresh
  if (savedInit.open) {
    window.setTimeout(() => {
      openRadioPlayer({ autoPlay: savedInit.playing !== false });
    }, 120);
  }
})();
