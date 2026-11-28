/* ============================================================
   gesture.mjs — 摄像头 + 手部关键点 → 手势特征
   模型与 wasm 全部来自 vendor/mediapipe（本地，无 CDN）
   ============================================================ */

const W = window;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz * 0.15);
};

const TIPS = [4, 8, 12, 16, 20];
const PIPS = [3, 6, 10, 14, 18];
const MCPS = [2, 5, 9, 13, 17];

export class HandEngine {
  constructor({ video, onFrame, onStatus }) {
    this.video = video;
    this.onFrame = onFrame || (() => {});
    this.onStatus = onStatus || (() => {});
    this.hands = null;
    this.overlay = null;
    this.busy = false;
    this.last = 0;
    this.running = false;
    this.frames = 0;
    this.ready = false;
    // 推理用的低分辨率画布（手机更快）
    this.sensorCanvas = document.createElement('canvas');
    this.sensorCanvas.width = 256;
    this.sensorCanvas.height = 192;
    this.sensorCtx = this.sensorCanvas.getContext('2d');
  }

  pause() { this.paused = true; }
  resume() { this.paused = false; }

  setVideo(video) {
    if (video && this.video !== video) this.video = video;
  }

  setOverlay(canvas) {
    this.overlay = canvas;
    if (canvas) {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(2, Math.round(r.width * dpr));
      canvas.height = Math.max(2, Math.round(r.height * dpr));
    }
  }

  async start() {
    if (this.running) return true;
    if (!W.Hands) {
      this.onStatus({ state: 'unsupported', message: '手势引擎未加载' });
      return false;
    }
    this.running = true;
    this.onStatus({ state: 'loading', message: '正在加载手势模型…' });

    const hands = new W.Hands({
      locateFile: (file) => new URL(`../vendor/mediapipe/${file}`, import.meta.url).href
    });

    hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 0,          // 轻量模型，手机更稳
      minDetectionConfidence: 0.5,
      minTrackingConfidence: 0.45,
      selfieMode: true             // 与我们镜像显示的画面一致
    });

    hands.onResults((results) => this._results(results));

    try {
      await hands.initialize();
    } catch (err) {
      // 部分版本没有 initialize，交给 send() 惰性初始化
      if (!String(err && err.message).includes('not a function')) {
        console.warn('hands.initialize', err);
      }
    }

    this.hands = hands;
    this.onStatus({ state: 'ready', message: '手势模型就绪' });
    hands.setOptions && null;
    this._loop();
    return true;
  }

  stop() {
    this.running = false;
  }

  _loop() {
    if (!this.running) return;
    const tick = async (ts) => {
      if (!this.running) return;
      requestAnimationFrame(tick);
      if (this.busy) return;
      if (this.paused) return;
      if (ts - this.last < 70) return;              // ~14fps，够用且省电
      const v = this.video;
      if (!v || v.readyState < 2 || !v.videoWidth) return;

      // 缩到 320 宽再推理：手机 CPU 压力小很多，帧率更稳
      const cw = 256;
      const ch = Math.round((cw * v.videoHeight) / v.videoWidth) || 240;
      if (this.sensorCanvas.width !== cw || this.sensorCanvas.height !== ch) {
        this.sensorCanvas.width = cw;
        this.sensorCanvas.height = ch;
      }
      this.sensorCtx.drawImage(v, 0, 0, cw, ch);

      this.last = ts;
      this.busy = true;
      try {
        await this.hands.send({ image: this.sensorCanvas });
      } catch (err) {
        console.warn('hands.send', err);
        this.onStatus({ state: 'error', message: String(err && err.message ? err.message : err) });
      } finally {
        this.busy = false;
      }
    };
    requestAnimationFrame(tick);
  }

  _results(results) {
    const lm = results?.multiHandLandmarks?.[0];
    const handLabel = results?.multiHandedness?.[0]?.label ?? null;
    this.frames++;

    if (!lm) {
      this._draw(null);
      this.onFrame({ hasHand: false, ts: performance.now() });
      return;
    }

    const wrist = lm[0];
    const handSize = Math.max(0.001, dist(wrist, lm[9]));

    // 五根手指是否伸直（拇指单独用拇指尖到小指根的距离判断）
    const ext = TIPS.map((tip, i) => {
      if (i === 0) return dist(lm[4], lm[17]) / handSize > 1.02;
      return dist(wrist, lm[tip]) > dist(wrist, lm[PIPS[i]]) * (i === 3 ? 1.06 : 1.1);
    });

    const features = {
      hasHand: true,
      ts: performance.now(),
      lm,
      handLabel,
      handSize,
      ext,
      openCount: ext.slice(1).filter(Boolean).length,
      indexOnly: ext[1] && !ext[2] && !ext[3] && !ext[4],
      pinch: dist(lm[4], lm[8]) / handSize,
      indexTip: lm[8],
      sideSign: Math.sign(lm[17].x - lm[5].x) || 1,
      palmUp: lm[5].z < lm[17].z + 0.02
    };

    this._draw(lm);
    this.onFrame(features);
  }

  _draw(lm) {
    const c = this.overlay;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!lm) return;

    const w = c.width;
    const h = c.height;
    const P = (p) => ({ x: p.x * w, y: p.y * h });

    ctx.lineWidth = Math.max(2, w * 0.006);
    ctx.strokeStyle = 'rgba(255, 95, 178, .9)';
    ctx.shadowColor = 'rgba(255, 95, 178, .8)';
    ctx.shadowBlur = w * 0.02;
    ctx.lineCap = 'round';

    const conns = W.HAND_CONNECTIONS || [];
    ctx.beginPath();
    for (const [a, b] of conns) {
      const pa = P(lm[a]);
      const pb = P(lm[b]);
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();

    ctx.shadowBlur = 0;
    for (let i = 0; i < lm.length; i++) {
      const p = P(lm[i]);
      const isTip = TIPS.includes(i);
      ctx.beginPath();
      ctx.arc(p.x, p.y, isTip ? w * 0.012 : w * 0.007, 0, Math.PI * 2);
      ctx.fillStyle = isTip ? '#fff' : 'rgba(255, 255, 255, .75)';
      ctx.fill();
      if (isTip) {
        ctx.lineWidth = Math.max(1.5, w * 0.003);
        ctx.strokeStyle = 'rgba(42, 26, 62, .55)';
        ctx.stroke();
      }
    }
  }
}

/* ---------- 手势检测器 ---------- */

/** 握拳 → 张开：拆礼物 */
export function makeFistOpen(onFire) {
  let mode = 'idle';
  let held = 0;
  let cooldown = 0;
  return {
    reset() { mode = 'idle'; held = 0; },
    frame(f, now) {
      if (now < cooldown) return null;
      if (!f.hasHand) { mode = 'idle'; held = 0; return null; }
      const open4 = f.openCount;
      if (mode === 'idle') {
        if (open4 <= 2) { held++; if (held >= 3) { mode = 'fist'; held = 0; } }
        else held = 0;
        return null;
      }
      if (mode === 'fist') {
        if (open4 >= 3) {
          mode = 'idle'; held = 0;
          cooldown = now + 1400;
          onFire();
          return 'fired';
        }
        if (open4 > 2) { mode = 'idle'; held = 0; }
      }
      return null;
    }
  };
}

/** 食指从左往右滑：需要「指向手势」+ 水平位移，避免整只手晃动误触 */
export function makeSwipe(onFire) {
  let minX = null;
  let baseY = null;
  let t0 = 0;
  let lastX = null;
  let lastT = 0;
  let cooldown = 0;

  const reset = () => { minX = null; baseY = null; lastX = null; };
  const fire = (now) => { reset(); cooldown = now + 1000; onFire(); return 'fired'; };

  return {
    reset,
    frame(f, now) {
      if (now < cooldown) return null;
      if (!f.hasHand) { reset(); return null; }

      // 只要食指伸出就算指向（手机上手指姿态识别不稳，放宽）
      const pointing = f.ext[1];
      if (!pointing) { reset(); return null; }

      const x = f.indexTip.x;
      const y = f.indexTip.y;

      if (minX === null) {
        minX = x; baseY = y; t0 = now; lastX = x; lastT = now;
        return null;
      }

      // 上下抖太多就不算「横滑」
      if (Math.abs(y - baseY) > 0.16) { minX = x; baseY = y; t0 = now; lastX = x; lastT = now; return null; }

      // 快速一甩：0.35 秒内横移 8%
      if (x - lastX > 0.07 && now - lastT < 380) return fire(now);

      // 稳定右移：1.6 秒内横移 12%
      if (x - minX >= 0.09 && now - t0 <= 1800) return fire(now);

      if (x < minX) { minX = x; t0 = now; }

      lastX = x;
      lastT = now;
      return null;
    }
  };
}

/* 从右往左滑：回翻 */
export function makeSwipBack(onFire) {
  let startX = null;
  let startT = 0;
  let cooldown = 0;
  return {
    reset() { startX = null; },
    frame(f, now) {
      if (now < cooldown) return null;
      if (!f.hasHand) { startX = null; return null; }
      const x = f.indexTip.x;
      if (startX === null) { startX = x; startT = now; return null; }
      const dx = x - startX;
      const dt = now - startT;
      if (dx <= -0.11 && dt <= 1500) {
        startX = null;
        cooldown = now + 700;
        onFire();
        return 'fired';
      }
      if (dx > 0.06 || dt > 2000) { startX = x; startT = now; }
      return null;
    }
  };
}

/** 拇指食指捏合：快门（放宽到 0.55，捏到位 1 帧即触发） */
export function makePinch(onFire) {
  let pinched = false;
  let cooldown = 0;
  let tight = 0;
  return {
    reset() { pinched = false; tight = 0; },
    frame(f, now) {
      if (!f.hasHand) { pinched = false; tight = 0; return null; }
      if (f.pinch < 0.52) tight++; else tight = 0;

      if (now < cooldown) {
        if (f.pinch > 0.8) pinched = false;
        return null;
      }
      if (!pinched && tight >= 2) {
        pinched = true;
        cooldown = now + 1400;
        tight = 0;
        onFire();
        return 'fired';
      }
      if (f.pinch > 0.8) pinched = false;
      return null;
    }
  };
}

/** 手心朝下 → 朝上（手背/掌心翻转）：拆信 */
export function makePalmFlip(onFire) {
  let sign = null;
  let signT = 0;
  let streak = 0;
  let cooldown = 0;
  return {
    reset() { sign = null; streak = 0; },
    frame(f, now) {
      if (!f.hasHand) { sign = null; streak = 0; return null; }
      if (sign === null) { sign = f.sideSign; signT = now; return null; }
      if (f.sideSign === sign) { streak = 0; return null; }

      streak++;
      if (streak < 3) return null;
      if (now - signT < 1600 && now > cooldown) {
        sign = f.sideSign;
        signT = now;
        streak = 0;
        cooldown = now + 1800;
        onFire();
        return 'fired';
      }
      sign = f.sideSign;
      signT = now;
      streak = 0;
      return null;
    }
  };
}
