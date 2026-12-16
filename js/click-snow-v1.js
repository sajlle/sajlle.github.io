(() => {
  'use strict';

  // Christmas snow & golden star click burst based on the site's Canvas particle engine.
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forcedColors = window.matchMedia('(forced-colors: active)');
  if (motionPreference.matches || forcedColors.matches) return;

  if (window.__clickFxInited__) return;
  window.__clickFxInited__ = true;

  const CONFIG = {
    zIndex: 9999,
    desktopCount: 10,
    mobileCount: 6,
    ringDuration: 16,
    particleLifeMin: 40,
    particleLifeMax: 58,
    glowRadius: { mobile: 16, desktop: 24 },
    palette: ['#f3f7f5', '#dceef2', '#f2c66d', '#f6dfa4', '#e56a62']
  };

  let canvas = null;
  let ctx = null;
  let dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  let width = window.innerWidth;
  let height = window.innerHeight;
  let rafId = null;
  let lastFrame = 0;
  let lastBurst = -Infinity;
  let pendingPointer = null;

  const particles = [];
  const rings = [];

  function isMobile() {
    return window.innerWidth < 768;
  }

  function random(min, max) {
    return Math.random() * (max - min) + min;
  }

  function ensureCanvas() {
    if (canvas) return Boolean(ctx);

    canvas = document.createElement('canvas');
    canvas.id = 'click-particles-canvas';
    canvas.style.position = 'fixed';
    canvas.style.left = '0';
    canvas.style.top = '0';
    canvas.style.width = '100vw';
    canvas.style.height = '100vh';
    canvas.style.pointerEvents = 'none';
    canvas.style.userSelect = 'none';
    canvas.style.zIndex = String(CONFIG.zIndex);
    canvas.setAttribute('aria-hidden', 'true');

    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      canvas.remove();
      canvas = null;
      return false;
    }

    resizeCanvas();
    return true;
  }

  function resizeCanvas() {
    width = window.innerWidth;
    height = window.innerHeight;
    if (!canvas || !ctx) return;

    clearEffects();
    dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  class Ring {
    constructor(x, y) {
      this.x = x;
      this.y = y;
      this.age = 0;
      this.life = CONFIG.ringDuration;
      this.radius = 6;
      this.maxRadius = (isMobile() ? CONFIG.glowRadius.mobile : CONFIG.glowRadius.desktop) + 6;
      this.alpha = 0.52;
    }

    update(delta = 1) {
      this.age += delta;
      const progress = Math.min(1, this.age / this.life);
      this.radius = 6 + (this.maxRadius - 6) * progress;
      this.alpha = 0.52 * (1 - progress);
    }

    draw(context) {
      context.save();
      context.globalAlpha = Math.max(this.alpha, 0);
      context.beginPath();
      context.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
      context.lineWidth = 1.6;
      context.strokeStyle = '#f2c66d';
      context.shadowBlur = 10;
      context.shadowColor = '#f2c66d';
      context.stroke();
      context.restore();
    }

    alive() {
      return this.age < this.life;
    }
  }

  class SnowSparkParticle {
    constructor(x, y, angle, speed, color, kind) {
      this.x = x;
      this.y = y;
      this.vx = Math.cos(angle) * speed;
      this.vy = Math.sin(angle) * speed;
      this.color = color;
      this.kind = kind; // 'flake' | 'star'
      this.age = 0;
      this.life = random(CONFIG.particleLifeMin, CONFIG.particleLifeMax);
      this.baseSize = kind === 'flake'
        ? random(isMobile() ? 4.4 : 5.2, isMobile() ? 6.4 : 7.8)
        : random(isMobile() ? 3.2 : 3.8, isMobile() ? 4.8 : 5.8);
      this.size = this.baseSize;
      this.rotation = random(0, Math.PI * 2);
      this.spin = random(-0.045, 0.045);
      this.swayPhase = random(0, Math.PI * 2);
      this.alpha = 1;
    }

    update(delta = 1) {
      this.age += delta;
      const progress = Math.min(1, this.age / this.life);
      const drag = Math.pow(0.965, delta);
      this.vx *= drag;
      this.vy = this.vy * drag + 0.032 * delta;
      this.x += (this.vx + Math.sin(this.age * 0.14 + this.swayPhase) * 0.22) * delta;
      this.y += this.vy * delta;
      this.rotation += this.spin * delta;
      this.size = this.baseSize * (1 - progress * 0.35);
      this.alpha = Math.min(1, progress / 0.12) * Math.pow(1 - progress, 0.8);
    }

    drawSnowflake(context) {
      const r = this.size;
      context.strokeStyle = this.color;
      context.lineWidth = Math.max(1, r * 0.17);
      context.lineCap = 'round';
      context.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        context.moveTo(0, 0);
        context.lineTo(cos * r, sin * r);
        // Tiny crystalline side twigs
        const branchStart = r * 0.56;
        const branchLen = r * 0.28;
        const bx = cos * branchStart;
        const by = sin * branchStart;
        context.moveTo(bx, by);
        context.lineTo(bx + Math.cos(a + 0.65) * branchLen, by + Math.sin(a + 0.65) * branchLen);
        context.moveTo(bx, by);
        context.lineTo(bx + Math.cos(a - 0.65) * branchLen, by + Math.sin(a - 0.65) * branchLen);
      }
      context.stroke();
    }

    drawSparkStar(context) {
      const outer = this.size;
      const inner = this.size * 0.34;
      context.fillStyle = this.color;
      context.beginPath();
      for (let i = 0; i < 8; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (Math.PI / 4) * i - Math.PI / 2;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      }
      context.closePath();
      context.fill();
    }

    draw(context) {
      context.save();
      context.translate(this.x, this.y);
      context.rotate(this.rotation);
      context.globalAlpha = Math.max(0, this.alpha);
      context.shadowBlur = this.kind === 'star' ? 10 : 6;
      context.shadowColor = this.color;
      if (this.kind === 'flake') {
        this.drawSnowflake(context);
      } else {
        this.drawSparkStar(context);
      }
      context.restore();
    }

    alive() {
      return this.age < this.life;
    }
  }

  function renderGlow(x, y) {
    const radius = isMobile() ? CONFIG.glowRadius.mobile : CONFIG.glowRadius.desktop;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, 'rgba(242, 198, 109, 0.14)');
    gradient.addColorStop(1, 'rgba(242, 198, 109, 0)');
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function spawnBurst(x, y, upward = false) {
    const now = performance.now();
    if (now - lastBurst < 70 || !ensureCanvas()) return;
    lastBurst = now;

    const count = isMobile() ? CONFIG.mobileCount : CONFIG.desktopCount;
    if (rings.length >= 6) rings.shift();
    rings.push(new Ring(x, y));

    if (particles.length + count > 56) {
      particles.splice(0, particles.length + count - 56);
    }

    for (let i = 0; i < count; i++) {
      const angle = (upward
        ? -Math.PI / 2 + (Math.PI / 2 * (i + 0.5)) / count
        : (Math.PI * 2 * i) / count) + random(-0.18, 0.18);
      const speed = random(isMobile() ? 1.4 : 1.7, isMobile() ? 2.9 : 3.7);
      const isFlake = i % 2 === 0;
      const color = isFlake
        ? CONFIG.palette[i % 4 === 0 ? 0 : 1]
        : CONFIG.palette[i === count - 1 ? 4 : (i % 4 === 1 ? 2 : 3)];
      particles.push(new SnowSparkParticle(x, y, angle, speed, color, isFlake ? 'flake' : 'star'));
    }

    startLoop();
  }

  function loop(now) {
    rafId = requestAnimationFrame(loop);
    const delta = Math.min(3, Math.max(0, (now - lastFrame) / (1000 / 60)));
    lastFrame = now;
    ctx.clearRect(0, 0, width, height);

    for (let i = rings.length - 1; i >= 0; i--) {
      const ring = rings[i];
      ring.update(delta);
      renderGlow(ring.x, ring.y);
      ring.draw(ctx);
      if (!ring.alive()) rings.splice(i, 1);
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.update(delta);
      p.draw(ctx);
      if (!p.alive()) particles.splice(i, 1);
    }

    if (rings.length === 0 && particles.length === 0) {
      stopLoop();
    }
  }

  function startLoop() {
    if (rafId) return;
    lastFrame = performance.now();
    rafId = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (!rafId) return;
    cancelAnimationFrame(rafId);
    rafId = null;
    lastFrame = 0;
    if (ctx) ctx.clearRect(0, 0, width, height);
  }

  function clearEffects() {
    particles.length = 0;
    rings.length = 0;
    pendingPointer = null;
    stopLoop();
  }

  function shouldIgnoreTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    return Boolean(target.closest(
      'a, button, input, textarea, select, option, label, summary, audio, video, iframe, [role="button"], [contenteditable]:not([contenteditable="false"]), .menu-item, .site-nav-toggle, .search-popup'
    ));
  }

  function handlePointerDown(e) {
    pendingPointer = null;
    if (e.isPrimary === false) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    if (shouldIgnoreTarget(e.target)) return;
    pendingPointer = { id: e.pointerId, x: e.clientX, y: e.clientY, time: performance.now() };
  }

  function handlePointerUp(e) {
    const start = pendingPointer;
    pendingPointer = null;
    if (!start || start.id !== e.pointerId || e.isPrimary === false) return;
    if (motionPreference.matches || forcedColors.matches || document.hidden) return;
    if (shouldIgnoreTarget(e.target)) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 7) return;
    if (performance.now() - start.time > 650) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;

    const x = e.clientX;
    const y = e.clientY;
    if (x < 2 || y < 2 || x > width - 2 || y > height - 2) return;

    spawnBurst(x, y);
  }

  function init() {
    window.addEventListener('resize', resizeCanvas, { passive: true });
    document.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('pointerup', handlePointerUp, { passive: true });
    window.addEventListener('christmas:snow-burst', event => {
      if (motionPreference.matches || forcedColors.matches || document.hidden) return;
      const { x, y } = event.detail || {};
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      spawnBurst(x, y, true);
    });
    document.addEventListener('pointercancel', () => { pendingPointer = null; }, { passive: true });
    window.addEventListener('blur', () => { pendingPointer = null; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) clearEffects(); });
    for (const media of [motionPreference, forcedColors]) {
      if (typeof media.addEventListener === 'function') media.addEventListener('change', clearEffects);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
