/* ============================================================
   app.mjs — 场景编排 / 音频 / 吹气 / 手势 / 拍照
   ============================================================ */

import {
  HandEngine, makeFistOpen, makeSwipe, makeSwipBack, makePinch, makePalmFlip
} from './gesture.mjs?v=20261127-7';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const state = {
  scene: 0,
  videoStream: null,
  audioStream: null,
  analyser: null,
  micRaf: null,
  engine: null,
  detector: null,
  blown: false,
  memoryIndex: 0,
  shots: 0,
  musicOn: false,
  musicTimer: null,
  giftOpen: false,
  letterOpen: false,
  counting: false
};

const MEMORIES = [
  { cap: '变熟络的瞬间', img: './assets/memory-01.jpg' },
  { cap: '一起散步的瞬间', img: './assets/memory-02.jpg' },
  { cap: '一起看了各种演出', img: './assets/memory-03.jpg' },
  { cap: '一起上课', img: './assets/memory-04.jpg' },
  { cap: '一起表演', img: './assets/memory-05.jpg' }
];

/* 预加载：翻页时照片必须立刻出现，不能等网络 */
const MEM_PRELOAD = MEMORIES.map((m) => {
  if (!m.img) return null;
  const i = new Image();
  i.decoding = 'sync';
  i.src = m.img;
  return i;
});

/* ---------------- audio ---------------- */
const AudioCtx = window.AudioContext || window.webkitAudioContext;
const audio = { ctx: null, master: null };

function actx() {
  if (!AudioCtx) return null;
  if (!audio.ctx) {
    audio.ctx = new AudioCtx();
    audio.master = audio.ctx.createGain();
    audio.master.gain.value = 0.5;
    audio.master.connect(audio.ctx.destination);
  }
  if (audio.ctx.state === 'suspended') audio.ctx.resume().catch(() => {});
  return audio.ctx;
}

function blip(freq = 660, dur = 0.12, type = 'triangle', gain = 0.12) {
  const ctx = actx();
  if (!ctx) return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(audio.master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noiseBurst(dur = 0.25, gain = 0.1, freq = 1600) {
  const ctx = actx();
  if (!ctx) return;
  const n = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.value = freq;
  f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(f).connect(g).connect(audio.master);
  src.start();
}

const sfx = {
  pop: () => { blip(520, 0.09, 'square', 0.1); setTimeout(() => blip(880, 0.1, 'square', 0.08), 60); },
  slide: () => { noiseBurst(0.28, 0.06, 2600); blip(700, 0.09, 'sine', 0.05); },
  sparkle: () => { [880, 1046, 1320, 1568].forEach((f, i) => setTimeout(() => blip(f, 0.16, 'triangle', 0.05), i * 70)); },
  shutter: () => { noiseBurst(0.08, 0.16, 4200); setTimeout(() => noiseBurst(0.12, 0.1, 2400), 90); },
  open: () => { blip(300, 0.25, 'sine', 0.12); setTimeout(() => blip(600, 0.2, 'triangle', 0.08), 110); }
};

const SCALE = [0, 2, 4, 7, 9, 12, 9, 7, 4, 2];

/* ---------- 钢琴伴奏（原创合成，慢速叙事民谣 + 七和弦分解） ---------- */
const MUSIC = { timer: null, nextTime: 0, step: 0, bus: null };
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
const BPM = 68;
const EIGHTH = 60 / BPM / 2;

// I – V/vii – vi7 – IV7 （C 大调，最常见的抒情走向）
const BARS = [
  { bass: 48, notes: [60, 64, 67, 71] }, // Cmaj7
  { bass: 47, notes: [55, 59, 62, 67] }, // G/B
  { bass: 45, notes: [57, 60, 64, 67] }, // Am7
  { bass: 41, notes: [53, 57, 60, 64] }  // Fmaj7
];
const PATTERN = [0, 2, 1, 3, 2, 1, 3, 2];

function pianoBus() {
  const ctx = audio.ctx;
  if (!ctx || MUSIC.bus) return;
  const bus = ctx.createGain();
  bus.gain.value = 0.85;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 4200;
  const delay = ctx.createDelay(1);
  delay.delayTime.value = 0.21;
  const fb = ctx.createGain();
  fb.gain.value = 0.2;
  const wet = ctx.createGain();
  wet.gain.value = 0.3;

  bus.connect(lp);
  lp.connect(audio.master);
  lp.connect(delay);
  delay.connect(fb);
  fb.connect(delay);
  delay.connect(wet);
  wet.connect(audio.master);
  MUSIC.bus = bus;
}

function pianoNote(freq, time, dur, vel = 0.16) {
  const ctx = audio.ctx;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, time);
  g.gain.exponentialRampToValueAtTime(vel, time + 0.014);
  g.gain.exponentialRampToValueAtTime(vel * 0.34, time + 0.2);
  g.gain.exponentialRampToValueAtTime(0.0001, time + dur);

  const o1 = ctx.createOscillator();
  o1.type = 'sine';
  o1.frequency.value = freq;
  const o2 = ctx.createOscillator();
  o2.type = 'triangle';
  o2.frequency.value = freq * 2.002;
  const g2 = ctx.createGain();
  g2.gain.value = 0.34;
  const o3 = ctx.createOscillator();
  o3.type = 'sine';
  o3.frequency.value = freq * 3.004;
  const g3 = ctx.createGain();
  g3.gain.value = 0.1;

  o1.connect(g);
  o2.connect(g2);
  g2.connect(g);
  o3.connect(g3);
  g3.connect(g);
  g.connect(MUSIC.bus);

  const stop = time + dur + 0.15;
  o1.start(time); o1.stop(stop);
  o2.start(time); o2.stop(stop);
  o3.start(time); o3.stop(stop);
}

function scheduleMusic() {
  const ctx = audio.ctx;
  if (!ctx) return;
  pianoBus();
  while (MUSIC.nextTime < ctx.currentTime + 0.7) {
    const bar = BARS[Math.floor(MUSIC.step / 8) % BARS.length];
    const idx = MUSIC.step % 8;
    const t = MUSIC.nextTime;

    // 左手：每小节的第 1、3 拍，加八度
    if (idx === 0 || idx === 4) {
      pianoNote(midi(bar.bass), t, 2.4, 0.17);
      pianoNote(midi(bar.bass + 12), t + 0.01, 2.0, 0.09);
    }
    // 右手：分解和弦
    const note = bar.notes[PATTERN[idx]];
    pianoNote(midi(note + 12), t + 0.012, 1.6, idx % 2 === 0 ? 0.115 : 0.085);

    MUSIC.nextTime += EIGHTH;
    MUSIC.step++;
  }
}

function startMusic() {
  const ctx = actx();
  if (!ctx) return;
  pianoBus();
  MUSIC.nextTime = ctx.currentTime + 0.08;
  MUSIC.step = 0;
  scheduleMusic();
  MUSIC.timer = setInterval(scheduleMusic, 120);
}
function stopMusic() {
  if (MUSIC.timer) clearInterval(MUSIC.timer);
  MUSIC.timer = null;
}

/* ---------------- small ui ---------------- */
let toastTimer = null;
function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function pad(n) { return String(n).padStart(2, '0'); }

function timeStr() {
  const d = new Date();
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}

function confetti(count = 26) {
  const box = $('#confetti');
  const colors = ['#ff8fd0', '#b58cff', '#7fe4ff', '#fff3b0', '#ff5fb2', '#ffffff'];
  for (let i = 0; i < count; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + 'vw';
    p.style.top = '-4vh';
    p.style.background = colors[(Math.random() * colors.length) | 0];
    p.style.width = 5 + Math.random() * 7 + 'px';
    p.style.height = 5 + Math.random() * 9 + 'px';
    p.style.animationDuration = 2.2 + Math.random() * 1.8 + 's';
    p.style.animationDelay = Math.random() * 0.5 + 's';
    p.style.borderRadius = Math.random() > 0.5 ? '50%' : '2px';
    box.appendChild(p);
    setTimeout(() => p.remove(), 4800);
  }
}

/* ---------------- speech ---------------- */
let speechPrimed = false;

/* iOS 上必须先用一次「真实的用户手势」把语音解锁，否则后面全是静音 */
function primeSpeech() {
  if (!('speechSynthesis' in window) || speechPrimed) return;
  try {
    const ss = window.speechSynthesis;
    ss.getVoices();
    ss.onvoiceschanged = () => { try { ss.getVoices(); } catch (e) {} };
    const u = new SpeechSynthesisUtterance('hey');
    u.lang = 'en-US';
    u.volume = 0.04;
    u.rate = 1.4;
    ss.speak(u);
    speechPrimed = true;
    setTimeout(() => { try { ss.resume(); } catch (e) {} }, 150);
  } catch (e) { /* ignore */ }
}

function pickVoice(lang) {
  try {
    const vs = window.speechSynthesis.getVoices() || [];
    return vs.find((v) => v.lang === lang)
      || vs.find((v) => v.lang && v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()))
      || null;
  } catch (e) { return null; }
}

function say(text, lang = 'en-US') {
  if (!('speechSynthesis' in window)) return false;
  try {
    const ss = window.speechSynthesis;
    ss.resume?.();
    if (ss.speaking) ss.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = 0.92;
    u.pitch = 1.15;
    u.volume = 1;
    const v = pickVoice(lang);
    if (v) u.voice = v;
    ss.speak(u);
    setTimeout(() => {
      try {
        if (!ss.speaking && !ss.pending) {
          state.speechDead = true;
          toast('🔊 点一下屏幕就能听到声音');
        }
      } catch (e) { /* ignore */ }
    }, 800);
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------------- cover fx ---------------- */
function burstHearts(n = 12, glyphs = ['💗', '💖', '💕', '♡', '💘']) {
  const box = $('#hearts');
  if (!box) return;
  for (let i = 0; i < n; i++) {
    const el = document.createElement('i');
    el.textContent = glyphs[i % glyphs.length];
    el.style.left = 8 + Math.random() * 84 + '%';
    el.style.setProperty('--dx', Math.random() * 90 - 45 + 'px');
    el.style.animationDelay = Math.random() * 0.4 + 's';
    el.style.fontSize = 16 + Math.random() * 26 + 'px';
    box.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }
}

function burstBalloons(n = 5) {
  const box = $('#balloons');
  if (!box) return;
  for (let i = 0; i < n; i++) {
    const el = document.createElement('div');
    el.className = 'balloon';
    el.style.left = 10 + Math.random() * 78 + '%';
    el.style.animationDelay = Math.random() * 0.5 + 's';
    el.style.setProperty('--hue', 318 + Math.random() * 34);
    box.appendChild(el);
    setTimeout(() => el.remove(), 4600);
  }
}

let coverShots = 0;

/* 封面捏合的四句话，循环播放 */
const COVER_LINES = [
  { text: 'hi 奕宸baby', speak: '嗨，奕宸 baby', lang: 'zh-CN', fx: 'wave' },
  { text: "i'm zhangxuanhan", speak: 'I am Zhang Xuanhan.', lang: 'en-US', fx: 'wave' },
  { text: 'i love you', speak: 'I love you', lang: 'en-US', fx: 'hearts' },
  { text: 'happy birthday', speak: 'Happy birthday', lang: 'en-US', fx: 'balloons' }
];

function celebrate() {
  const line = COVER_LINES[coverShots % COVER_LINES.length];
  state.lastLine = line;
  state.coverStarted = true;
  coverShots++;

  sfx.sparkle();
  if (line.fx === 'wave') burstHearts(9, ['👋', '✨', '💗', '🌟']);
  else if (line.fx === 'hearts') burstHearts(14);
  else { burstHearts(8); burstBalloons(6); }

  const cap = $('#loveCaption');
  if (cap) {
    cap.textContent = line.text;
    cap.classList.toggle('small', line.text.length > 12);
    cap.classList.add('show');
    setTimeout(() => cap.classList.remove('show'), 4200);
  }

  const spoken = say(line.speak, line.lang || 'en-US');
  if (!spoken) toast(line.text);

  const hint = $('#coverHint');
  if (hint) {
    hint.innerHTML = `<span class="glyph">💗</span><span>想继续听就 <b>再捏一下</b> · 听够了点下面的 <b>进入</b></span>`;
    hint.classList.add('is-good');
  }
  const skip = $('#coverSkip');
  if (skip) skip.hidden = false;
}

function startCoverGesture() {
  const cam = $('#coverCam');
  if (!state.videoStream) {
    if (cam) cam.hidden = true;
    return;
  }
  if (cam) {
    cam.hidden = false;
    cam.classList.add('is-live');
  }
  const eng = ensureEngine();
  eng.setOverlay($('canvas', cam || $('#coverCam')));
  state.detector = makePinch(() => celebrate());
  state.activeHint = $('#coverHint');
}

/* 摄像头只有一个，切幕时把它搬到当前幕的取景框里（不再反复开关流） */
function syncVideos() {
  placeCam();
  $$('.cam-panel').forEach((p) => {
    const scene = p.closest('.scene');
    const on = !scene || scene.classList.contains('is-active');
    p.classList.toggle('is-live', !!state.videoStream && on);
  });
}

/* ---------------- media ---------------- */
async function initMedia() {
  try {
    state.videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false
    });
    camVideo.srcObject = state.videoStream;
    document.body.appendChild(camVideo);
    camVideo.play?.().catch(() => {});
    syncVideos();
    $$('.cam-panel').forEach((p) => p.classList.add('is-live'));
  } catch (err) {
    console.warn('camera', err);
    $$('.cam-panel').forEach((p) => p.classList.remove('is-live'));
    toast('摄像头未开启，可以先点下面的兜底按钮玩');
  }

  try {
    state.audioStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
    });
  } catch (err) {
    console.warn('mic', err);
    toast('麦克风未开启，蜡烛可以用按钮吹灭');
  }
}

/* 手势状态小胶囊（诊断用，能直接看出模型有没有加载、有没有看到手） */
function setHandStatus(text, good) {
  let el = document.getElementById('handStatus');
  if (!el) {
    el = document.createElement('div');
    el.id = 'handStatus';
    el.className = 'hand-status';
    document.body.appendChild(el);
  }
  const t = text || '';
  if (el.textContent !== t) el.textContent = t;
  if (el.hidden !== !t) el.hidden = !t;
  if (el.classList.contains('is-good') !== !!good) el.classList.toggle('is-good', !!good);
}
/* ---------------- 全局唯一的摄像头元素（跟着当前幕走） ---------------- */
const camVideo = document.createElement('video');
camVideo.id = 'cam';
camVideo.className = 'cam-video cam-live';
camVideo.playsInline = true;
camVideo.muted = true;
camVideo.autoplay = true;
camVideo.setAttribute('playsinline', '');
camVideo.setAttribute('muted', '');

function placeCam() {
  const scene = document.querySelector('.scene.is-active');
  const panel = scene ? scene.querySelector('.cam-panel') : null;
  const target = panel || $('#camHolder');
  if (target && camVideo.parentElement !== target) {
    target.appendChild(camVideo);
    camVideo.play?.().catch(() => {});
  }
}

function activeSceneVideo() { return camVideo; }
/* ---------------- hand engine ---------------- */
function ensureEngine() {
  if (state.engine) return state.engine;
  state.engine = new HandEngine({
    video: camVideo,
    onFrame: onHandFrame,
    onStatus: (s) => {
      if (s.state === 'loading') setHandStatus('⏳ 手势模型加载中');
      else if (s.state === 'ready') { state.engineReady = true; setHandStatus('✅ 模型就绪'); }
      else if (s.state === 'unsupported') setHandStatus('⚠️ 手势引擎不可用');
      else if (s.state === 'error') setHandStatus('⚠️ ' + s.message);
    }
  });
  state.engine.start();
  return state.engine;
}

let __lastHandAt = 0;
function onHandFrame(f) {
  if (!f.hasHand) {
    if (state.engineReady && performance.now() - __lastHandAt > 1800) {
      setHandStatus('👀 看不到手 · 靠近点/亮点');
    }
  } else {
    __lastHandAt = performance.now();
    setHandStatus('✋ 看到手了', true);
  }

  if (!state.detector) return;
  if (performance.now() < (state.armAt || 0)) return;   // 刚进这一幕，先静默一下
  state.detector.frame(f, f.ts);
  const hint = state.activeHint;
  if (hint) hint.classList.toggle('is-good', !!f.hasHand);
}



/* ---------------- scenes ---------------- */
const scenes = {
  0: {
    enter: () => {},
    leave: () => { state.detector = null; }
  },

  1: {
    enter: async () => {
      state.activeHint = $('#micHint');
      state.detector = null;
      state.blown = false;
      // 如果之前没拿到麦克风，这里再试一次
      if (!state.audioStream) {
        try {
          state.audioStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }
          });
          $('#micHint').innerHTML = '<span class="glyph">🎤</span><span>对着麦克风 <b>轻轻吹一口气</b>，蜡烛就会灭掉</span>';
        } catch (e) { /* 保持兜底提示 */ }
      }
      startMic();
    },
    leave: () => {
      if (state.micRaf) cancelAnimationFrame(state.micRaf);
      state.micRaf = null;
    }
  },

  2: {
    enter: () => {
      $('#giftState').textContent = 'waiting for hand…';
      const eng = ensureEngine();
      eng.setOverlay($('canvas', $('#giftCam')));
      state.detector = makeFistOpen(() => openGift('gesture'));
      state.activeHint = $('#giftHint');
    },
    leave: () => {}
  },

  3: {
    enter: () => {
      $('#memState').textContent = 'waiting for hand…';
      const eng = ensureEngine();
      eng.setOverlay($('canvas', $('#memCam')));
      // 只保留「从左往右」翻下一页；回翻只用按钮，避免误触
      state.detector = makeSwipe(() => flipMemory(1));
      state.activeHint = $('#memHint');
      renderMemory();
    },
    leave: () => {}
  },

  4: {
    enter: () => {
      $('#photoState').textContent = 'waiting for hand…';
      $('#photoDate').textContent = '12.28 · ' + timeStr();
      const note = $('#photoHintNote');
      if (note && !$('#envPhoto')?.src) note.textContent = '拍到的照片会贴到下一幕的信封上';
      const eng = ensureEngine();
      eng.setOverlay($('#photoOverlay'));
      state.detector = makePinch(() => {
        if (!state.counting && !$('#shotCard').classList.contains('show')) shoot();
      });
      state.activeHint = $('#photoHint');
    },
    leave: () => {}
  },

  5: {
    enter: () => {
      $('#letterState').textContent = 'waiting for hand…';
      const hasPhoto = !!$('#envPhoto')?.src;
      const envHint = $('#envPhotoHint');
      if (envHint) envHint.hidden = hasPhoto;
      const backBtn = $('#backToPhoto');
      if (backBtn) backBtn.hidden = hasPhoto;
      $('#letterHint').innerHTML = hasPhoto
        ? '<span class="glyph">🖐</span><span>刚才拍的照片已经贴在信封上 · 把手心 <b>朝下翻成朝上</b> 打开信</span>'
        : '<span class="glyph">🖐</span><span>把手掌 <b>手心朝下</b>，再 <b>翻成朝上</b> —— 信封会打开</span>';
      const eng = ensureEngine();
      eng.setOverlay($('canvas', $('#letterCam')));
      state.detector = makePalmFlip(() => openLetter('gesture'));
      state.activeHint = $('#letterHint');
    },
    leave: () => {}
  }
};

function updateDots(n) {
  const box = $('#dots');
  if (!box.children.length) {
    for (let i = 0; i < 6; i++) box.appendChild(document.createElement('i'));
  }
  Array.from(box.children).forEach((d, i) => d.classList.toggle('on', i === n));
}

function go(n) {
  if (n < 0 || n > 5 || n === state.scene) return;
  const cur = scenes[state.scene];
  try { cur && cur.leave && cur.leave(); } catch (e) { console.warn(e); }
  const curEl = document.getElementById('scene' + state.scene);
  const nextEl = document.getElementById('scene' + n);
  if (curEl) {
    curEl.classList.remove('is-active');
    curEl.classList.add('is-leaving');
    setTimeout(() => curEl.classList.remove('is-leaving'), 360);
  }
  state.scene = n;
  nextEl.classList.add('is-active');
  syncVideos();
  updateDots(n);
  try { scenes[n] && scenes[n].enter && scenes[n].enter(); } catch (e) { console.warn(e); }
  state.armAt = performance.now() + 800;
  placeCam();
  if (state.engine) { if (state.detector) state.engine.resume(); else state.engine.pause(); }
  setHandStatus('');
}

/* ---------------- scene 1: blow ---------------- */
function startMic() {
  if (!state.audioStream) {
    $('#micHint').innerHTML = '<span class="glyph">🔇</span><span>麦克风没有开启，用下面的按钮吹灭吧</span>';
    return;
  }
  const ctx = actx();
  if (!ctx) return;
  const src = ctx.createMediaStreamSource(state.audioStream);
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  an.smoothingTimeConstant = 0.2;
  src.connect(an);
  state.analyser = an;

  const buf = new Float32Array(an.fftSize);
  const freq = new Float32Array(an.frequencyBinCount);
  const binHz = ctx.sampleRate / an.fftSize;
  let baseline = 0.004;
  let score = 0;

  // 某个频段的平均能量
  const band = (f0, f1) => {
    const s = Math.max(0, Math.round(f0 / binHz));
    const e = Math.min(freq.length - 1, Math.round(f1 / binHz));
    let sum = 0;
    let n = 0;
    for (let i = s; i <= e; i++) { sum += Math.pow(10, freq[i] / 10); n++; }
    return n ? sum / n : 0;
  };

  const tick = () => {
    if (state.scene !== 1) { state.micRaf = null; return; }
    state.micRaf = requestAnimationFrame(tick);

    an.getFloatTimeDomainData(buf);
    an.getFloatFrequencyData(freq);

    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);

    // 自适应底噪
    baseline = baseline * 0.99 + rms * 0.01;
    const th = Math.max(0.005, baseline * 1.3);

    // 吹气 = 宽带噪声（过零率高）；说话 = 有基频的乐音（过零率低）
    let zc = 0;
    for (let i = 1; i < buf.length; i++) {
      if ((buf[i] >= 0) !== (buf[i - 1] >= 0)) zc++;
    }
    const zcr = zc / buf.length;

    const hiss = band(2800, 7000);
    const voice = band(200, 900);
    const noiseLike = zcr > 0.085 || hiss > voice * 0.55;

    if (rms > th && noiseLike) score = Math.min(100, score + 11);
    else if (rms > th) score = Math.max(0, score - 5);   // 够响但在说话 → 回退
    else score = Math.max(0, score - 2);

    const meter = $('#micMeter');
    if (meter) meter.style.width = Math.round(score) + '%';
    const hintEl = $('#micHint');
    if (hintEl && !state.blown) hintEl.classList.toggle('is-good', rms > th && noiseLike);
    if (state.blown) return;

    if (score >= 100) blowOut();
  };
  state.micRaf = requestAnimationFrame(tick);
}

function blowOut() {
  if (state.blown) return;
  state.blown = true;
  $('#cake').classList.add('is-blown');
  $('#wishText').classList.add('show');
  $('#toGift').hidden = false;
  $('#micHint').innerHTML = '<span class="glyph">🌬️</span><span>愿望收到啦 · <b>WISH SAVED</b></span>';
  $('#micHint').classList.add('is-good');
  sfx.sparkle();
  confetti(34);
  toast('愿望已保存到本地（真的，只在这台手机上）');
}

/* ---------------- scene 2: gift ---------------- */
function openGift(source) {
  if (state.giftOpen) return;
  state.giftOpen = true;
  $('#gift').classList.add('is-open');
  $('#giftReveal').classList.add('show');
  $('#toMemory').hidden = false;
  $('#giftState').textContent = source === 'gesture' ? 'opened by hand ✋' : 'opened by tap';
  $('#giftHint').innerHTML = '<span class="glyph">🎁</span><span>拆开啦 · 这个东西<b>下一次再给你</b></span>';
  $('#giftHint').classList.add('is-good');
  sfx.open();
  confetti(30);
}

/* ---------------- scene 3: memory ---------------- */
function renderMemory(dir = 0) {
  const i = state.memoryIndex;
  const entry = MEMORIES[i] || {};
  const card = $('#polaroid');
  const img = $('#phImg');
  const label = $('#phLabel');

  if (entry.img) {
    const cached = MEM_PRELOAD[i];
    const url = (cached && cached.src) || entry.img;
    if (img.getAttribute('src') !== url) img.src = url;
    img.hidden = false;
    if (label) label.hidden = true;
  } else {
    img.hidden = true;
    img.removeAttribute('src');
    if (label) {
      label.hidden = false;
      label.textContent = 'PHOTO ' + pad(i + 1) + '\n（等你补这张）';
    }
  }

  $('#phCap').textContent = entry.cap || '';
  $('#memPage').textContent = `MEMORY ${pad(i + 1)} / ${pad(MEMORIES.length)}`;
  if (dir !== 0) {
    card.classList.remove('slide-next', 'slide-prev');
    void card.offsetWidth;
    card.classList.add(dir > 0 ? 'slide-next' : 'slide-prev');
  }
}

function flipMemory(dir) {
  const next = state.memoryIndex + dir;
  if (next < 0 || next >= MEMORIES.length) {
    toast(dir > 0 ? '已经是最后一张了 · 点下一步继续' : '这是第一张');
    return;
  }
  state.memoryIndex = next;
  renderMemory(dir);
  $('#memState').textContent = dir > 0 ? 'swiped → next' : 'swiped ← prev';
  sfx.slide();
}

/* ---------------- scene 4: photo ---------------- */
function shoot() {
  if (state.counting) return;
  state.counting = true;
  const cd = $('#countdown');
  let n = 3;
  cd.textContent = String(n);
  cd.classList.add('show');
  blip(880, 0.1, 'square', 0.07);

  const step = () => {
    n -= 1;
    if (n > 0) {
      cd.textContent = String(n);
      blip(880, 0.1, 'square', 0.07);
      setTimeout(step, 800);
      return;
    }
    cd.classList.remove('show');
    state.counting = false;
    capture();
  };
  setTimeout(step, 800);
}

const stickerImgs = { hat: null, cake: null, girl: null };
async function loadStickers() {
  if (stickerImgs.hat && stickerImgs.cake) return stickerImgs;
  const load = (src) => new Promise((res) => {
    const i = new Image();
    let done = false;
    const finish = (val) => { if (!done) { done = true; res(val); } };
    i.onload = () => finish(i);
    i.onerror = () => finish(null);
    i.src = src;
    setTimeout(() => finish(i.complete ? i : null), 900);
  });
  const [hat, cake, girl] = await Promise.all([
    load('./assets/hat.png'),
    load('./assets/cake.png'),
    load('./assets/sticker-girl.webp')
  ]);
  stickerImgs.hat = hat;
  stickerImgs.cake = cake;
  stickerImgs.girl = girl;
  return stickerImgs;
}

function drawStickers(ctx, W, H) {
  const { hat, cake } = stickerImgs;
  if (hat) {
    const w = W * 0.34;
    const h = w * ((hat.naturalHeight || 1) / (hat.naturalWidth || 1));
    ctx.save();
    ctx.translate(W * 0.5, H * 0.055);
    ctx.rotate(-6 * Math.PI / 180);
    ctx.drawImage(hat, -w / 2, 0, w, h);
    ctx.restore();
  }
  if (cake) {
    const w = W * 0.30;
    const h = w * ((cake.naturalHeight || 1) / (cake.naturalWidth || 1));
    ctx.save();
    ctx.translate(W * 0.045, H * 0.94 - h);
    ctx.rotate(5 * Math.PI / 180);
    ctx.drawImage(cake, 0, 0, w, h);
    ctx.restore();
  }
}

async function capture() {
  if (state.capturing) return;
  const v = $('#scene4 video');
  if (!v || !v.videoWidth) {
    toast('摄像头还没准备好');
    return;
  }
  state.capturing = true;
  try {
    await captureSafe(v);
  } catch (err) {
    console.warn('capture failed', err);
    toast('拍照失败：' + (err && err.message ? err.message : '未知原因'));
  } finally {
    state.capturing = false;
  }
}

/* 稳妥版拍照：先保证有一张裸照片，再尝试加贴纸/白边，任何一步失败都退回裸照片 */
async function captureSafe(v) {
  sfx.shutter();
  const flash = $('#flash');
  if (flash) {
    flash.classList.add('fire');
    setTimeout(() => flash.classList.remove('fire'), 600);
  }

  const W = 900;
  const H = Math.round((W * v.videoHeight) / (v.videoWidth || 1)) || 1200;

  // 1) 裸照片（镜像后就够了）
  const photo = document.createElement('canvas');
  photo.width = W;
  photo.height = H;
  const px = photo.getContext('2d');

  // 视频帧有时还没准备好，重试几次，避免「拍出空白 / 直接报错」
  let drew = false;
  for (let attempt = 0; attempt < 4 && !drew; attempt++) {
    try {
      if (v.readyState >= 2 && v.videoWidth) {
        px.save();
        px.translate(W, 0);
        px.scale(-1, 1);
        px.drawImage(v, 0, 0, W, H);
        px.restore();
        drew = true;
      }
    } catch (e) {
      console.warn('draw frame retry', attempt, e);
    }
    if (!drew) await new Promise((r) => setTimeout(r, 140));
  }
  if (!drew) throw new Error('视频画面还没准备好，请再点一次快门');

  let plain = null;
  try { plain = photo.toDataURL('image/jpeg', 0.9); } catch (e) { plain = null; }
  if (!plain) throw new Error('画布无法导出');

  // 2) 美化版（贴纸 + 水印 + 白边 + 文案），失败就退回裸照片
  let url = plain;
  try {
    await loadStickers();
    const deco = document.createElement('canvas');
    deco.width = W;
    deco.height = H;
    const dx = deco.getContext('2d');
    dx.drawImage(photo, 0, 0);
    drawStickersSafe(dx, W, H);

    const n = pad(++state.shots);
    dx.font = `${Math.round(W * 0.028)}px 'Silk', monospace`;
    dx.fillStyle = 'rgba(255,255,255,.94)';
    dx.shadowColor = 'rgba(42,26,62,.75)';
    dx.shadowBlur = 10;
    dx.fillText('12.28  ' + timeStr(), W * 0.05, H * 0.945);
    dx.fillText('MOMENT ' + n, W * 0.05, H * 0.98);
    dx.shadowBlur = 0;

    const pad2 = 52;
    const capH = 110;
    const out = document.createElement('canvas');
    out.width = W + pad2 * 2;
    out.height = H + pad2 + capH;
    const ox = out.getContext('2d');
    ox.fillStyle = '#fffafd';
    ox.fillRect(0, 0, out.width, out.height);
    ox.drawImage(deco, pad2, pad2);
    ox.fillStyle = '#4a3563';
    ox.textAlign = 'center';
    ox.font = `${Math.round(W * 0.05)}px 'Hand', monospace`;
    ox.fillText('a moment to keep.', out.width / 2, H + pad2 + capH * 0.66);

    // 把人物贴纸也叠到这张相纸上（右下角，白边贴纸感）
    const girl = stickerImgs.girl;
    if (girl && girl.complete && girl.naturalWidth) {
      const gw = W * 0.26;
      const gh = gw * (girl.naturalHeight / girl.naturalWidth);
      const gx = out.width - gw - 26;
      const gy = out.height - gh - 20;
      ox.save();
      ox.translate(gx + gw / 2, gy + gh / 2);
      ox.rotate((7 * Math.PI) / 180);
      ox.shadowColor = 'rgba(42,26,62,.35)';
      ox.shadowBlur = 14;
      ox.drawImage(girl, -gw / 2, -gh / 2, gw, gh);
      ox.restore();
    }

    url = out.toDataURL('image/jpeg', 0.9);
  } catch (e) {
    console.warn('decorate failed, use plain photo', e);
    url = plain;
  }

  $('#shotImg').src = url;
  const save = $('#saveBtn');
  if (save) { save.href = url; save.hidden = false; }
  $('#shotCard').classList.add('show');

  setEnvelopePhoto(url);

  const shutter = $('#shutterBtn');
  if (shutter) shutter.textContent = '◉ 再拍一张';
  toast('✅ 照片已贴到信封上');

  $('#photoState').textContent = 'captured ✳';
  $('#photoHint').innerHTML = '<span class="glyph">📸</span><span>拍好啦 · 已经<b>贴到信封上</b>了</span>';
  $('#photoHint').classList.add('is-good');
  const note = $('#photoHintNote');
  if (note) note.textContent = '照片已贴到下一幕的信封上 · 还能再拍一张';
  confetti(16);
}

function drawStickersSafe(ctx, W, H) {
  const draw = (img, x, y, w, rot) => {
    if (!img || !img.complete || !img.naturalWidth) return;
    const h = w * (img.naturalHeight / img.naturalWidth);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.drawImage(img, 0, 0, w, h);
    ctx.restore();
  };
  draw(stickerImgs.hat, W * 0.5 - (W * 0.34) / 2, H * 0.055, W * 0.34, -6);
  draw(stickerImgs.cake, W * 0.045, H * 0.94 - W * 0.3, W * 0.30, 5);
}

async function captureInner(v) {
  sfx.shutter();
  const flash = $('#flash');
  flash.classList.add('fire');
  setTimeout(() => flash.classList.remove('fire'), 600);

  await loadStickers();

  const W = 900;
  const H = Math.round(W * v.videoHeight / v.videoWidth);
  const base = document.createElement('canvas');
  base.width = W;
  base.height = H;
  const bx = base.getContext('2d');
  bx.save();
  bx.translate(W, 0);
  bx.scale(-1, 1);
  bx.drawImage(v, 0, 0, W, H);
  bx.restore();

  // 生日帽 + 蛋糕贴纸
  drawStickers(bx, W, H);

  // Y2K 相机水印
  bx.font = `${Math.round(W * 0.028)}px 'Silk', monospace`;
  bx.fillStyle = 'rgba(255,255,255,.94)';
  bx.shadowColor = 'rgba(42,26,62,.75)';
  bx.shadowBlur = 10;
  bx.fillText('12.28  ' + timeStr(), W * 0.05, H * 0.945);
  bx.fillText('MOMENT ' + pad(++state.shots), W * 0.05, H * 0.98);
  bx.shadowBlur = 0;

  const pad = 52;
  const capH = 110;
  const out = document.createElement('canvas');
  out.width = W + pad * 2;
  out.height = H + pad + capH;
  const ox = out.getContext('2d');
  ox.fillStyle = '#fffafd';
  ox.fillRect(0, 0, out.width, out.height);
  ox.drawImage(base, pad, pad);
  ox.fillStyle = '#4a3563';
  ox.textAlign = 'center';
  ox.font = `${Math.round(W * 0.05)}px 'Hand', monospace`;
  ox.fillText('a moment to keep.', out.width / 2, H + pad + capH * 0.66);

  const url = (() => {
    try {
      return out.toDataURL('image/jpeg', 0.92);
    } catch (e) {
      // 万一画布被污染（比如贴纸加载异常），退回到「不带贴纸」的版本，保证一定能拍
      console.warn('compose failed, fallback', e);
      const plain = document.createElement('canvas');
      plain.width = W + pad * 2;
      plain.height = H + pad + capH;
      const px = plain.getContext('2d');
      px.fillStyle = '#fffafd';
      px.fillRect(0, 0, plain.width, plain.height);
      const photoOnly = document.createElement('canvas');
      photoOnly.width = W;
      photoOnly.height = H;
      const pc = photoOnly.getContext('2d');
      pc.save();
      pc.translate(W, 0);
      pc.scale(-1, 1);
      pc.drawImage(v, 0, 0, W, H);
      pc.restore();
      px.drawImage(photoOnly, pad, pad);
      return plain.toDataURL('image/jpeg', 0.92);
    }
  })();
  $('#shotImg').src = url;
  $('#saveBtn').href = url;
  $('#saveBtn').hidden = false;
  $('#shotCard').classList.add('show');

  // 拍到的照片贴到信封上（并记住，刷新也不丢）
  setEnvelopePhoto(url);

  const shutter = $('#shutterBtn');
  if (shutter) shutter.textContent = '◉ 再拍一张';
  toast('✅ 照片已贴到信封上');

  $('#photoState').textContent = 'captured ✳';
  $('#photoHint').innerHTML = '<span class="glyph">📸</span><span>拍好啦 · 已经<b>贴到信封上</b>了</span>';
  $('#photoHint').classList.add('is-good');
  const note = $('#photoHintNote');
  if (note) note.textContent = '照片已贴到下一幕的信封上 · 还能再拍一张';
  confetti(16);
}

/* ---------------- scene 5: letter ---------------- */
function setEnvelopePhoto(url) {
  const img = $('#envPhoto');
  const wrap = $('#envPhotoWrap');
  const hint = $('#envPhotoHint');
  if (img) img.src = url;
  if (wrap) wrap.hidden = false;
  if (hint) hint.hidden = true;
  try { sessionStorage.setItem('yichen-photo', url); } catch (e) { /* 空间不够就算了 */ }
}

function restoreEnvelopePhoto() {
  try {
    const saved = sessionStorage.getItem('yichen-photo');
    if (!saved) return;
    setEnvelopePhoto(saved);
    const shot = $('#shotImg');
    if (shot) shot.src = saved;
    const save = $('#saveBtn');
    if (save) { save.href = saved; save.hidden = false; }
  } catch (e) { /* ignore */ }
}
function openLetter(source) {
  if (state.letterOpen) return;
  state.letterOpen = true;
  $('#envelope').classList.add('is-open');
  $('#letterRead').classList.add('show');
  $('#restartEnd').hidden = false;
  $('#letterState').textContent = source === 'gesture' ? 'opened by hand ✋' : 'opened by tap';
  $('#letterHint').innerHTML = '<span class="glyph">💌</span><span>信封打开了</span>';
  $('#letterHint').classList.add('is-good');
  sfx.open();
  confetti(20);

  const lines = $$('#letterRead .line');
  lines.forEach((l, i) => setTimeout(() => l.classList.add('on'), 260 * i + 220));
}

/* ---------------- wiring ---------------- */
function bind() {
  $('#clock').textContent = timeStr();
  setInterval(() => { const c = $('#clock'); if (c) c.textContent = timeStr(); }, 20000);

  $('#startBtn').addEventListener('click', async () => {
    actx();
    blip(520, 0.1, 'square', 0.08);
    primeSpeech();

    const btn = $('#startBtn');
    btn.disabled = true;
    btn.textContent = '正在开启摄像头…';

    await initMedia();

    btn.hidden = true;
    const skip = $('#coverSkip');
    if (skip) skip.hidden = false;
    const hint = $('#coverHint');
    if (hint) hint.hidden = false;

    startCoverGesture();

    if (!state.videoStream && hint) {
      hint.innerHTML = '<span class="glyph">📷</span><span>摄像头没开 · 点下面的 <b>直接进入</b></span>';
    }
  });

  $('#coverSkip')?.addEventListener('click', () => go(1));

  // 点封面：重播当前这句（点击是用户手势，iOS 上一定能出声）
  $('.cover')?.addEventListener('click', (e) => {
    if (state.scene !== 0 || !state.coverStarted) return;
    const line = state.lastLine;
    if (line) say(line.speak, line.lang || 'en-US');
  });

  $('#musicBtn').addEventListener('click', () => {
    state.musicOn = !state.musicOn;
    const b = $('#musicBtn');
    b.classList.toggle('is-on', state.musicOn);
    b.textContent = state.musicOn ? '♪ MUSIC ON' : '♪ MUSIC OFF';
    if (state.musicOn) { actx(); startMusic(); } else stopMusic();
  });

  $('#restartBtn').addEventListener('click', () => location.reload());

  $$('[data-prev]').forEach((b) => b.addEventListener('click', () => {
    go(Math.max(0, state.scene - 1));
  }));

  $('#blowFallback').addEventListener('click', blowOut);
  $('#toGift').addEventListener('click', () => go(2));

  $('#giftFallback').addEventListener('click', () => openGift('tap'));
  $('#gift').addEventListener('click', () => openGift('tap'));
  $('#toMemory').addEventListener('click', () => go(3));

  $('#memPrev').addEventListener('click', () => flipMemory(-1));
  $('#memNext').addEventListener('click', () => {
    if (state.memoryIndex >= MEMORIES.length - 1) go(4); else flipMemory(1);
  });

  $('#shutterBtn').addEventListener('click', shoot);
  $('#toLetter').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      // 没拍过就自动用当前画面拍一张，保证信封上一定有照片
      const hasPhoto = !!$('#envPhoto')?.src;
      const v = $('#scene4 video');
      if (!hasPhoto && v && v.videoWidth) {
        await capture();
      }
    } catch (err) {
      console.warn(err);
    } finally {
      btn.disabled = false;
      go(5);
    }
  });

  $('#letterFallback').addEventListener('click', () => openLetter('tap'));
  $('#backToPhoto')?.addEventListener('click', () => go(4));
  $('#envelope').addEventListener('click', () => openLetter('tap'));
  $('#restartEnd').addEventListener('click', () => location.reload());

  // 触屏兜底：回忆页左右滑
  let tx = 0;
  const pol = $('#polaroid');
  pol.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
  pol.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - tx;
    if (Math.abs(dx) > 48) flipMemory(dx < 0 ? 1 : -1);
  }, { passive: true });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopMusic();
    else if (state.musicOn) startMusic();
  });
}

updateDots(0);
bind();
restoreEnvelopePhoto();

// 调试/截图用：?s=3 直接跳到第 3 幕
const jump = new URLSearchParams(location.search).get('s');
if (jump !== null) {
  const n = Number(jump);
  if (Number.isInteger(n) && n >= 0 && n <= 5) setTimeout(() => go(n), 60);
}

// 便于调试
window.__yichen = { state, go, shoot, openGift, openLetter, flipMemory };

/* 自检：?selftest=1 直接往信封上贴一张测试照片，用来确认信封位置是否正常 */
if (new URLSearchParams(location.search).has('selftest')) {
  setTimeout(() => {
    const c = document.createElement('canvas');
    c.width = 420; c.height = 560;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 420, 560);
    g.addColorStop(0, '#ffd6f0');
    g.addColorStop(1, '#9fe6ff');
    x.fillStyle = g;
    x.fillRect(0, 0, 420, 560);
    x.fillStyle = '#2a1a3e';
    x.font = 'bold 40px sans-serif';
    x.textAlign = 'center';
    x.fillText('TEST PHOTO', 210, 280);
    setEnvelopePhoto(c.toDataURL('image/jpeg', 0.8));
    go(5);
  }, 400);
}

if (new URLSearchParams(location.search).has('debug')) {
  setTimeout(() => {
    const w = (sel) => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().width) : -1;
    };
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0 0 auto 0;z-index:9999;background:#000;color:#0f0;font:16px monospace;padding:8px;line-height:1.5;white-space:pre';
    box.textContent = [
      `innerWidth  ${innerWidth}`,
      `body        ${w('body')}`,
      `scene       ${w('.scene.is-active')}`,
      `stage       ${w('.stage')}`,
      `win         ${w('.win')}`,
      `scrollWidth ${document.documentElement.scrollWidth}`,
      `dpr         ${window.devicePixelRatio}`
    ].join('\n');
    document.body.appendChild(box);
  }, 900);
}
