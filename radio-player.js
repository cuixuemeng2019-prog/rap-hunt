/* ==================================================
   DopeMusicCN · 24小时说唱电台 (Standalone Live Radio Card)
   Zero external dependencies · Uses /api/radio same-origin stream proxy
   ================================================== */
(function initDopeRadioCard() {
  const USE_RADIO_PROXY =
    typeof window !== 'undefined' &&
    /^https?:$/i.test(window.location.protocol) &&
    !window.location.hostname.endsWith('github.io');

  const STATIONS = [
    {
      id: 'hot108',
      shortName: 'Hot 108 JAMZ',
      tag: '美国 #1 热门 Hip-Hop',
      directUrl: 'http://sc.hot108.com:4000/',
    },
    {
      id: '181beat',
      shortName: '181.FM The Beat',
      tag: '潮流新锐 / R&B',
      directUrl: 'https://listen.181fm.com/181-beat_128k.mp3',
    },
    {
      id: '181oldschool',
      shortName: '181.FM Old School',
      tag: '90s/00s 黄金年代',
      directUrl: 'https://listen.181fm.com/181-oldschool_128k.mp3',
    },
    {
      id: 'powerhitz',
      shortName: 'PowerHitz 1Power',
      tag: '全美榜单热单',
      directUrl: 'https://live.powerhitz.com/1power',
    },
    {
      id: 'muzichub',
      shortName: 'Hip Hop Muzic Hub',
      tag: '独立与地下说唱',
      directUrl: 'https://c11.radioboss.fm:8187/stream',
    },
  ];

  const STATE_KEY = 'dopemusic_radio_card_v1';
  const SESSION_KEY = 'dopemusic_radio_session_v1';
  const NAV_RESUME_WINDOW_MS = 15000;
  const STALL_RECONNECT_MS = 8500;
  const TAB_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  function loadState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveState(patch) {
    try {
      const prev = loadState();
      localStorage.setItem(STATE_KEY, JSON.stringify({ ...prev, ...patch }));
    } catch {
      // ignore storage errors
    }
  }

  function loadSessionState() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveSessionState(patch) {
    try {
      const prev = loadSessionState();
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ ...prev, ...patch, updatedAt: Date.now() }));
    } catch {
      // ignore sessionStorage errors
    }
  }

  function getStation(id) {
    return STATIONS.find((s) => s.id === id) || STATIONS[0];
  }

  function getStreamUrl(station, { cacheBust = false } = {}) {
    if (USE_RADIO_PROXY) {
      const base = `${window.location.origin}/api/radio?station=${encodeURIComponent(station.id)}`;
      return cacheBust ? `${base}&_t=${Date.now()}` : base;
    }
    return station.directUrl;
  }

  const saved = loadState();
  const sessionSaved = loadSessionState();
  const shouldAutoResumeOnLoad =
    sessionSaved.playing === true &&
    typeof sessionSaved.resumableAt === 'number' &&
    Date.now() - sessionSaved.resumableAt >= 0 &&
    Date.now() - sessionSaved.resumableAt <= NAV_RESUME_WINDOW_MS;

  let isOpen = shouldAutoResumeOnLoad ? sessionSaved.open !== false : true;
  let isMinimized = shouldAutoResumeOnLoad ? Boolean(sessionSaved.minimized) : true;
  let isPlaying = false;
  let isBuffering = false;
  let shouldBePlaying = false;
  let intentionalPause = false;
  let activeStationId = getStation(shouldAutoResumeOnLoad ? sessionSaved.stationId || saved.stationId : saved.stationId).id;
  let volume = typeof saved.volume === 'number' && saved.volume >= 0 && saved.volume <= 1 ? saved.volume : 0.85;
  let isMuted = Boolean(saved.muted);
  let pendingGestureResume = false;
  let nowPlayingTrack =
    shouldAutoResumeOnLoad && sessionSaved.trackStationId === activeStationId ? String(sessionSaved.track || '') : '';
  let nowPlayingStationId = nowPlayingTrack ? activeStationId : '';
  let nowPlayingTimer = null;
  let stallWatchdogTimer = null;
  let unexpectedPauseTimer = null;
  let consecutiveFailCount = 0;
  let sameStationRetryCount = 0;
  let unexpectedPauseRetries = 0;
  let lastProgressAt = 0;
  let isUnloading = false;

  let cardEl = null;
  let audioEl = null;
  let radioChannel = null;

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      radioChannel = new BroadcastChannel('dopemusic_radio_sync_v1');
      radioChannel.addEventListener('message', (ev) => {
        const msg = ev && ev.data;
        if (!msg || msg.tabId === TAB_ID) return;
        if (msg.type === 'playing' && (isPlaying || isBuffering || shouldBePlaying)) {
          stopPlayback({ clearSrc: false, syncSession: true });
        }
      });
    }
  } catch {
    radioChannel = null;
  }

  function broadcastPlayingState() {
    if (!radioChannel) return;
    try {
      radioChannel.postMessage({ type: 'playing', tabId: TAB_ID, stationId: activeStationId });
    } catch {
      // ignore
    }
  }

  function getNextStationId(currentId) {
    const idx = STATIONS.findIndex((s) => s.id === currentId);
    return STATIONS[(idx + 1 + STATIONS.length) % STATIONS.length].id;
  }

  function getPrevStationId(currentId) {
    const idx = STATIONS.findIndex((s) => s.id === currentId);
    return STATIONS[(idx - 1 + STATIONS.length) % STATIONS.length].id;
  }

  function persistSessionSnapshot({ resumable = false } = {}) {
    saveSessionState({
      playing: Boolean(shouldBePlaying),
      stationId: activeStationId,
      open: isOpen,
      minimized: isMinimized,
      track: nowPlayingTrack,
      trackStationId: nowPlayingStationId,
      resumableAt: resumable && shouldBePlaying ? Date.now() : 0,
    });
  }

  function updateMediaSession(st) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    try {
      if (typeof MediaMetadata !== 'undefined') {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: nowPlayingTrack || st.shortName,
          artist: nowPlayingTrack ? st.shortName : st.tag,
          album: 'DopeMusicCN · 24小时说唱电台',
        });
      }
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    } catch {
      // ignore
    }
  }

  function registerMediaSessionHandlers() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const bind = (action, handler) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // unsupported action
      }
    };
    bind('play', () => {
      if (!isPlaying && !isBuffering) {
        isOpen = true;
        startPlayback(activeStationId, { forceReconnect: true });
      }
    });
    bind('pause', () => {
      stopPlayback({ clearSrc: false });
    });
    bind('stop', () => {
      stopPlayback({ clearSrc: true });
    });
    bind('nexttrack', () => {
      isOpen = true;
      startPlayback(getNextStationId(activeStationId), { forceReconnect: true });
    });
    bind('previoustrack', () => {
      isOpen = true;
      startPlayback(getPrevStationId(activeStationId), { forceReconnect: true });
    });
  }

  function clearStallWatchdog() {
    if (stallWatchdogTimer) {
      window.clearTimeout(stallWatchdogTimer);
      stallWatchdogTimer = null;
    }
  }

  function clearUnexpectedPauseTimer() {
    if (unexpectedPauseTimer) {
      window.clearTimeout(unexpectedPauseTimer);
      unexpectedPauseTimer = null;
    }
  }

  function armStallWatchdog() {
    clearStallWatchdog();
    if (!shouldBePlaying || isUnloading) return;
    const snapshotAt = lastProgressAt;
    stallWatchdogTimer = window.setTimeout(() => {
      stallWatchdogTimer = null;
      if (!shouldBePlaying || isUnloading || !audioEl) return;
      // Only reconnect if no playback progress happened during the stall window
      if (lastProgressAt === snapshotAt && (audioEl.paused || audioEl.readyState < 3)) {
        if (sameStationRetryCount < 2) {
          sameStationRetryCount += 1;
          updateUI('重连电台流…');
          startPlayback(activeStationId, { forceReconnect: true });
        } else if (consecutiveFailCount < STATIONS.length - 1) {
          sameStationRetryCount = 0;
          consecutiveFailCount += 1;
          updateUI('切换下一频道…');
          startPlayback(getNextStationId(activeStationId), { forceReconnect: true });
        }
      }
    }, STALL_RECONNECT_MS);
  }

  async function fetchNowPlaying(stationId) {
    if (!USE_RADIO_PROXY) return;
    const reqStation = stationId || activeStationId;
    try {
      const resp = await fetch(`${window.location.origin}/api/radio/now?station=${encodeURIComponent(reqStation)}`, {
        cache: 'no-store',
      });
      if (!resp.ok) return;
      const data = await resp.json();
      if (reqStation !== activeStationId) return;
      const nextTitle = String(data && data.title ? data.title : '').trim();
      nowPlayingStationId = reqStation;
      if (nextTitle !== nowPlayingTrack) {
        nowPlayingTrack = nextTitle;
        persistSessionSnapshot();
        updateMediaSession(getStation(activeStationId));
        updateUI();
      }
    } catch {
      // ignore transient metadata errors
    }
  }

  function startNowPlayingPolling(stationId) {
    stopNowPlayingPolling();
    if (!USE_RADIO_PROXY) return;
    fetchNowPlaying(stationId);
    nowPlayingTimer = window.setInterval(() => {
      if (isPlaying || isBuffering) {
        fetchNowPlaying(activeStationId);
      }
    }, 15000);
  }

  function stopNowPlayingPolling() {
    if (nowPlayingTimer) {
      window.clearInterval(nowPlayingTimer);
      nowPlayingTimer = null;
    }
  }

  function setHeaderBtnState(expanded, playing) {
    if (document.body) {
      document.body.classList.toggle('is-radio-playing', Boolean(playing));
    }
    const btn = document.getElementById('radioToggleBtn');
    if (!btn) return;
    btn.classList.toggle('is-active', Boolean(expanded || playing || shouldBePlaying));
    btn.classList.toggle('is-playing', Boolean(playing));
    btn.setAttribute('aria-pressed', expanded ? 'true' : 'false');
    btn.title = expanded ? '收起 24小时说唱电台' : '打开 24小时说唱电台';
  }

  function ensureAudio() {
    if (audioEl) return audioEl;
    audioEl = document.createElement('audio');
    audioEl.preload = 'none';
    audioEl.setAttribute('playsinline', '');
    audioEl.setAttribute('webkit-playsinline', '');
    audioEl.volume = isMuted ? 0 : volume;
    document.body.appendChild(audioEl);

    audioEl.addEventListener('timeupdate', () => {
      if (!audioEl.paused) {
        lastProgressAt = Date.now();
        clearStallWatchdog();
      }
    });

    audioEl.addEventListener('waiting', () => {
      if (!shouldBePlaying) return;
      isBuffering = true;
      armStallWatchdog();
      updateUI();
    });

    audioEl.addEventListener('stalled', () => {
      if (!shouldBePlaying) return;
      isBuffering = true;
      armStallWatchdog();
      updateUI();
    });

    audioEl.addEventListener('playing', () => {
      consecutiveFailCount = 0;
      sameStationRetryCount = 0;
      unexpectedPauseRetries = 0;
      lastProgressAt = Date.now();
      clearStallWatchdog();
      clearUnexpectedPauseTimer();
      isBuffering = false;
      isPlaying = true;
      shouldBePlaying = true;
      saveState({ playing: true, stationId: activeStationId });
      persistSessionSnapshot();
      updateMediaSession(getStation(activeStationId));
      broadcastPlayingState();
      startNowPlayingPolling(activeStationId);
      updateUI();
    });

    audioEl.addEventListener('pause', () => {
      clearStallWatchdog();
      isBuffering = false;
      isPlaying = false;
      stopNowPlayingPolling();
      updateMediaSession(getStation(activeStationId));

      if (intentionalPause || isUnloading) {
        intentionalPause = false;
        updateUI();
        return;
      }

      // Unexpected pause (e.g., browser background throttling / transient audio interruption)
      if (shouldBePlaying && isOpen && !audioEl.ended && unexpectedPauseRetries < 3) {
        unexpectedPauseRetries += 1;
        updateUI('恢复播放中…');
        clearUnexpectedPauseTimer();
        unexpectedPauseTimer = window.setTimeout(() => {
          unexpectedPauseTimer = null;
          if (!shouldBePlaying || !isOpen || isUnloading || !audioEl || !audioEl.paused) return;
          startPlayback(activeStationId, { forceReconnect: true, autoResume: true });
        }, 450 * unexpectedPauseRetries);
        return;
      }

      updateUI();
    });

    audioEl.addEventListener('ended', () => {
      clearStallWatchdog();
      isBuffering = false;
      isPlaying = false;
      stopNowPlayingPolling();
      if (!shouldBePlaying || !isOpen || isUnloading) {
        updateUI();
        return;
      }
      // Reconnect the SAME station first (handles proxy/stream idle EOF seamlessly)
      if (sameStationRetryCount < 2) {
        sameStationRetryCount += 1;
        updateUI('重连当前频道…');
        startPlayback(activeStationId, { forceReconnect: true });
      } else if (consecutiveFailCount < STATIONS.length - 1) {
        sameStationRetryCount = 0;
        consecutiveFailCount += 1;
        updateUI('切换下一频道…');
        startPlayback(getNextStationId(activeStationId), { forceReconnect: true });
      } else {
        consecutiveFailCount = 0;
        sameStationRetryCount = 0;
        updateUI('频道连接波动，点击重试');
      }
    });

    audioEl.addEventListener('error', () => {
      clearStallWatchdog();
      isBuffering = false;
      isPlaying = false;
      stopNowPlayingPolling();
      if (!shouldBePlaying || !isOpen || isUnloading || !audioEl.src) {
        updateUI();
        return;
      }
      if (sameStationRetryCount < 1) {
        sameStationRetryCount += 1;
        updateUI('重连电台流…');
        window.setTimeout(() => {
          if (shouldBePlaying && isOpen && !isUnloading) {
            startPlayback(activeStationId, { forceReconnect: true });
          }
        }, 600);
        return;
      }
      if (consecutiveFailCount < STATIONS.length - 1) {
        sameStationRetryCount = 0;
        consecutiveFailCount += 1;
        const nextId = getNextStationId(activeStationId);
        updateUI('切换下一频道…');
        startPlayback(nextId, { forceReconnect: true });
        return;
      }
      consecutiveFailCount = 0;
      sameStationRetryCount = 0;
      updateUI('频道连接波动，点击重试');
    });

    registerMediaSessionHandlers();
    return audioEl;
  }

  function bindOneShotGestureResume() {
    if (pendingGestureResume) return;
    pendingGestureResume = true;
    const cleanup = () => {
      pendingGestureResume = false;
      window.removeEventListener('pointerdown', resume, true);
      window.removeEventListener('touchstart', resume, true);
      window.removeEventListener('click', resume, true);
      window.removeEventListener('keydown', resume, true);
    };
    const resume = (ev) => {
      // Do not fight an explicit click on play/pause/close controls
      const target = ev && ev.target;
      if (target && typeof target.closest === 'function' && target.closest('#radioStationPanel, #radioToggleBtn')) {
        cleanup();
        return;
      }
      cleanup();
      if (shouldBePlaying && isOpen && !isPlaying && !isBuffering) {
        startPlayback(activeStationId, { forceReconnect: true });
      }
    };
    window.addEventListener('pointerdown', resume, true);
    window.addEventListener('touchstart', resume, true);
    window.addEventListener('click', resume, true);
    window.addEventListener('keydown', resume, true);
  }

  function startPlayback(stationId, { forceReconnect = false, autoResume = false } = {}) {
    const st = getStation(stationId);
    const stationChanged = activeStationId !== st.id;
    activeStationId = st.id;
    if (stationChanged || nowPlayingStationId !== st.id) {
      nowPlayingTrack = '';
      nowPlayingStationId = st.id;
    }
    const audio = ensureAudio();
    const needSwitch = forceReconnect || audio.dataset.stationId !== st.id || !audio.src;
    const nextUrl = getStreamUrl(st, { cacheBust: needSwitch });

    clearUnexpectedPauseTimer();
    intentionalPause = false;
    shouldBePlaying = true;
    isBuffering = true;
    saveState({ open: true, playing: true, stationId: st.id });
    persistSessionSnapshot();
    updateUI();

    if (needSwitch) {
      audio.dataset.stationId = st.id;
      audio.src = nextUrl;
      audio.load();
    }

    audio.volume = isMuted ? 0 : volume;
    armStallWatchdog();
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          consecutiveFailCount = 0;
          sameStationRetryCount = 0;
          unexpectedPauseRetries = 0;
          lastProgressAt = Date.now();
          clearStallWatchdog();
          isBuffering = false;
          isPlaying = true;
          updateMediaSession(st);
          broadcastPlayingState();
          startNowPlayingPolling(st.id);
          updateUI();
        })
        .catch((err) => {
          clearStallWatchdog();
          isBuffering = false;
          isPlaying = false;
          stopNowPlayingPolling();
          const isAutoplayBlocked = err && (err.name === 'NotAllowedError' || err.name === 'AbortError');
          if (autoResume && isAutoplayBlocked) {
            updateUI('切页已暂挂 · 轻触继续');
            bindOneShotGestureResume();
          } else {
            updateUI('点击播放按钮开始收听');
            bindOneShotGestureResume();
          }
        });
    }
  }

  function stopPlayback({ clearSrc = false, syncSession = true } = {}) {
    clearStallWatchdog();
    clearUnexpectedPauseTimer();
    stopNowPlayingPolling();
    consecutiveFailCount = 0;
    sameStationRetryCount = 0;
    unexpectedPauseRetries = 0;
    shouldBePlaying = false;
    intentionalPause = true;
    if (audioEl) {
      audioEl.pause();
      if (clearSrc) {
        audioEl.removeAttribute('src');
        delete audioEl.dataset.stationId;
        audioEl.load();
        nowPlayingTrack = '';
        nowPlayingStationId = '';
      }
    } else {
      intentionalPause = false;
    }
    isBuffering = false;
    isPlaying = false;
    saveState({ playing: false });
    if (syncSession) {
      persistSessionSnapshot({ resumable: false });
    }
    updateMediaSession(getStation(activeStationId));
    updateUI();
  }

  function updateUI(statusOverride = '') {
    setHeaderBtnState(isOpen && !isMinimized, isPlaying);
    if (!cardEl) return;

    const st = getStation(activeStationId);
    cardEl.classList.toggle('is-hidden', !isOpen);
    cardEl.classList.toggle('is-minimized', isMinimized);
    cardEl.classList.toggle('is-playing', isPlaying);
    cardEl.classList.toggle('is-buffering', isBuffering);

    const statusEl = cardEl.querySelector('.radio-live-text');
    if (statusEl) {
      if (statusOverride) {
        statusEl.textContent = statusOverride;
      } else if (isBuffering) {
        statusEl.textContent = '连接电台流…';
      } else if (isPlaying) {
        statusEl.textContent = 'LIVE · 正在直播';
      } else {
        statusEl.textContent = '24小时说唱电台';
      }
    }

    const nameEl = cardEl.querySelector('.radio-now-name');
    const tagEl = cardEl.querySelector('.radio-now-tag');
    if (nameEl) nameEl.textContent = st.shortName;
    if (tagEl) {
      const hasLiveTrack = Boolean((isPlaying || isBuffering) && nowPlayingTrack && nowPlayingStationId === st.id);
      const displayText = hasLiveTrack ? `♪ ${nowPlayingTrack}` : st.tag;
      tagEl.title = hasLiveTrack ? nowPlayingTrack : st.tag;
      tagEl.classList.toggle('is-live-track', hasLiveTrack);

      const useMarquee = hasLiveTrack && isMinimized && nowPlayingTrack.length > 18;
      tagEl.classList.toggle('is-marquee', useMarquee);
      if (useMarquee) {
        const currentRaw = tagEl.dataset.marqueeText || '';
        if (currentRaw !== displayText) {
          tagEl.dataset.marqueeText = displayText;
          tagEl.innerHTML = '';
          const track = document.createElement('span');
          track.className = 'radio-marquee-track';
          const s1 = document.createElement('span');
          s1.textContent = displayText;
          const s2 = document.createElement('span');
          s2.textContent = displayText;
          s2.setAttribute('aria-hidden', 'true');
          track.appendChild(s1);
          track.appendChild(s2);
          // Scale duration proportionally with title length for comfortable reading speed
          const secs = Math.max(10, Math.min(24, Math.round(displayText.length * 0.34)));
          track.style.animationDuration = `${secs}s`;
          tagEl.appendChild(track);
        }
      } else {
        delete tagEl.dataset.marqueeText;
        tagEl.textContent = displayText;
      }
    }

    const playBtn = cardEl.querySelector('.radio-play-btn');
    if (playBtn) {
      playBtn.setAttribute('aria-label', isPlaying ? '暂停播放' : '开始播放');
      playBtn.innerHTML = isBuffering
        ? '<span class="radio-spinner" aria-hidden="true"></span>'
        : isPlaying
        ? '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
    }

    const minBtn = cardEl.querySelector('.radio-panel-min');
    if (minBtn) {
      minBtn.textContent = isMinimized ? '□' : '—';
      minBtn.title = isMinimized ? '展开频道列表' : '收起为迷你条';
      minBtn.setAttribute('aria-label', minBtn.title);
    }

    const muteBtn = cardEl.querySelector('.radio-mute-btn');
    if (muteBtn) {
      const effectivelyMuted = isMuted || volume === 0;
      muteBtn.textContent = effectivelyMuted ? '🔇' : volume < 0.45 ? '🔉' : '🔊';
      muteBtn.title = effectivelyMuted ? '取消静音' : '静音';
    }

    const volSlider = cardEl.querySelector('.radio-vol-slider');
    if (volSlider) {
      volSlider.value = String(Math.round((isMuted ? 0 : volume) * 100));
    }

    cardEl.querySelectorAll('.radio-station-chip').forEach((chip) => {
      const current = chip.dataset.stationId === st.id;
      chip.classList.toggle('is-active', current);
      chip.setAttribute('aria-pressed', current ? 'true' : 'false');
    });
  }

  function ensureCard() {
    if (cardEl) return cardEl;
    const card = document.createElement('aside');
    card.id = 'radioStationPanel';
    card.className = 'radio-station-panel';
    card.setAttribute('aria-label', '24小时说唱电台');
    card.innerHTML = `
      <div class="radio-panel-head">
        <span class="radio-live-pill">
          <span class="live-dot" aria-hidden="true"></span>
          <span class="radio-live-text">24小时说唱电台</span>
        </span>
        <div class="radio-panel-actions">
          <button type="button" class="radio-panel-min" title="展开频道列表" aria-label="展开频道列表">□</button>
          <button type="button" class="radio-panel-close" title="关闭电台" aria-label="关闭电台">×</button>
        </div>
      </div>

      <div class="radio-player-bar">
        <button type="button" class="radio-play-btn" aria-label="开始播放"></button>
        <div class="radio-now-text">
          <div class="radio-now-name"></div>
          <div class="radio-now-tag"></div>
        </div>
        <div class="radio-eq-bars" aria-hidden="true">
          <span></span><span></span><span></span><span></span>
        </div>
      </div>

      <div class="radio-volume-row">
        <button type="button" class="radio-mute-btn" title="静音" aria-label="静音">🔊</button>
        <input type="range" class="radio-vol-slider" min="0" max="100" value="85" aria-label="音量" />
      </div>

      <div class="radio-station-list" role="group" aria-label="切换电台频道">
        ${STATIONS.map(
          (s) => `
          <button type="button" class="radio-station-chip" data-station-id="${s.id}" aria-pressed="false">
            <span class="radio-chip-left">
              <span class="radio-chip-dot" aria-hidden="true"></span>
              <span class="radio-chip-title">${s.shortName}</span>
            </span>
            <span class="radio-chip-sub">${s.tag}</span>
          </button>`
        ).join('')}
      </div>
    `;
    document.body.appendChild(card);

    card.querySelector('.radio-play-btn')?.addEventListener('click', () => {
      if (isPlaying || isBuffering) {
        stopPlayback({ clearSrc: false });
      } else {
        if (isMinimized) {
          isMinimized = false;
          saveState({ open: true, minimized: false });
        }
        startPlayback(activeStationId, { forceReconnect: true });
      }
    });

    const expandAndPlayIfMinimized = () => {
      if (isMinimized) {
        isOpen = true;
        isMinimized = false;
        saveState({ open: true, minimized: false });
        persistSessionSnapshot();
        updateUI();
        if (!isPlaying && !isBuffering) {
          startPlayback(activeStationId, { forceReconnect: true });
        }
      } else if (shouldBePlaying && !isPlaying && !isBuffering) {
        startPlayback(activeStationId, { forceReconnect: true });
      }
    };
    card.querySelector('.radio-now-text')?.addEventListener('click', expandAndPlayIfMinimized);
    card.querySelector('.radio-live-pill')?.addEventListener('click', expandAndPlayIfMinimized);

    card.querySelector('.radio-panel-min')?.addEventListener('click', () => {
      isMinimized = !isMinimized;
      saveState({ open: true, minimized: isMinimized });
      persistSessionSnapshot();
      updateUI();
    });

    card.querySelector('.radio-panel-close')?.addEventListener('click', () => {
      stopPlayback({ clearSrc: true });
      isOpen = false;
      isMinimized = false;
      saveState({ open: false, minimized: false, playing: false });
      persistSessionSnapshot({ resumable: false });
      updateUI();
    });

    card.querySelector('.radio-mute-btn')?.addEventListener('click', () => {
      isMuted = !isMuted;
      if (!isMuted && volume === 0) volume = 0.7;
      if (audioEl) audioEl.volume = isMuted ? 0 : volume;
      saveState({ muted: isMuted, volume });
      updateUI();
    });

    card.querySelector('.radio-vol-slider')?.addEventListener('input', (e) => {
      const val = Math.max(0, Math.min(100, Number(e.target.value) || 0)) / 100;
      volume = val;
      isMuted = val === 0;
      if (audioEl) audioEl.volume = val;
      saveState({ volume, muted: isMuted });
      updateUI();
    });

    card.querySelectorAll('.radio-station-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.stationId;
        if (nextId === activeStationId && isPlaying) return;
        startPlayback(nextId, { forceReconnect: true });
      });
    });

    cardEl = card;
    updateUI();
    return card;
  }

  function toggleCard() {
    ensureCard();
    if (!isOpen || isMinimized) {
      const wasClosed = !isOpen;
      isOpen = true;
      isMinimized = false;
      const startId = wasClosed ? STATIONS[0].id : activeStationId;
      saveState({ open: true, minimized: false, stationId: startId });
      persistSessionSnapshot();
      updateUI();
      if (!isPlaying && !isBuffering) {
        startPlayback(startId, { forceReconnect: true });
      }
    } else {
      isMinimized = true;
      saveState({ open: true, minimized: true });
      persistSessionSnapshot();
      updateUI();
    }
  }

  // Persist active playback state on same-tab page transitions so destination page resumes seamlessly
  function markNavigatingOut() {
    isUnloading = true;
    clearStallWatchdog();
    clearUnexpectedPauseTimer();
    if (shouldBePlaying || isPlaying || isBuffering) {
      shouldBePlaying = true;
      persistSessionSnapshot({ resumable: true });
    }
  }
  window.addEventListener('pagehide', markNavigatingOut);
  window.addEventListener('beforeunload', markNavigatingOut);

  // Recover seamlessly if returning from bfcache (browser Back/Forward) or background tab
  window.addEventListener('pageshow', (ev) => {
    isUnloading = false;
    if (ev && ev.persisted && shouldBePlaying && isOpen) {
      if (!audioEl || audioEl.paused || audioEl.ended) {
        startPlayback(activeStationId, { forceReconnect: true, autoResume: true });
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (isUnloading || !shouldBePlaying || !isOpen) return;
    if (document.visibilityState === 'visible') {
      if (audioEl && (audioEl.paused || audioEl.ended)) {
        unexpectedPauseRetries = 0;
        startPlayback(activeStationId, { forceReconnect: true, autoResume: true });
      } else if (isPlaying) {
        fetchNowPlaying(activeStationId);
      }
    } else {
      // Keep session snapshot fresh while playing in a background tab
      persistSessionSnapshot();
    }
  });

  const radioBtn = document.getElementById('radioToggleBtn');
  if (radioBtn) {
    radioBtn.addEventListener('click', toggleCard);
  }

  // On fresh visit: mount minimized without auto-playing.
  // On same-tab intra-site page switch while playing: auto-resume exact station & panel state.
  ensureCard();
  if (shouldAutoResumeOnLoad) {
    // Clear resumableAt immediately so a future unrelated reload won't replay stale state
    persistSessionSnapshot({ resumable: false });
    startPlayback(activeStationId, { forceReconnect: true, autoResume: true });
  }
})();
