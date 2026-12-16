(() => {
  'use strict';

  const STORAGE_KEY = 'christmas-snow-paused';
  const WISHES = [
    '今年写下的每个节点，都会在明年连成光。✨',
    '愿你的代码少点报错，冬天常有热可可。☕',
    '把未竟的复盘留在今年，轻装赴下一程。🎄',
    '炉火很暖，不必赶路，慢慢读完这一篇。🕯️',
    '岁末安暖，愿你想要的合并请求都一次通过。🎁',
    '雪落无声，认真生活的人自带微光。❄️'
  ];

  function readPausedPreference() {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function init() {
    const tools = document.querySelector('.christmas-tree-tools');
    if (!tools || tools.dataset.initialized) return;
    tools.dataset.initialized = 'true';

    const backToTop = tools.querySelector('.back-to-top');
    const toggle = tools.querySelector('.christmas-gift-toggle');
    const panel = tools.querySelector('.christmas-gift-panel');
    const reply = tools.querySelector('.christmas-reply');
    const sparkles = tools.querySelector('.christmas-sparkles');
    const snowButton = tools.querySelector('[data-christmas-action="snow"]');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const forcedColors = window.matchMedia('(forced-colors: active)');
    const hover = window.matchMedia('(hover: hover) and (pointer: fine)');
    let closeTimer;
    let effectTimer;
    let hopTimer;
    let lastWishIndex = -1;
    let snowPaused = readPausedPreference();

    function syncSnowButton() {
      if (!snowButton) return;
      const disabledByA11y = reducedMotion.matches || forcedColors.matches;
      const paused = snowPaused || disabledByA11y;
      snowButton.textContent = paused ? '❄️ 开启飘雪' : '❄️ 暂停飘雪';
      snowButton.setAttribute('aria-pressed', String(paused));
    }

    function clearEffects() {
      clearTimeout(effectTimer);
      clearTimeout(hopTimer);
      sparkles.replaceChildren();
      tools.classList.remove('is-celebrating');
      backToTop.classList.remove('is-jumping');
    }

    function setOpen(open) {
      clearTimeout(closeTimer);
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
    }

    function scheduleClose() {
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!tools.contains(document.activeElement)) setOpen(false);
      }, 240);
    }

    function syncVisibility() {
      const visible = backToTop.classList.contains('back-to-top-on');
      if (tools.classList.contains('is-visible') === visible) return;
      tools.classList.toggle('is-visible', visible);
      if (!visible) {
        setOpen(false);
        clearEffects();
      }
    }

    function pickWish() {
      let next = Math.floor(Math.random() * WISHES.length);
      if (WISHES.length > 1 && next === lastWishIndex) {
        next = (next + 1) % WISHES.length;
      }
      lastWishIndex = next;
      return WISHES[next];
    }

    new MutationObserver(syncVisibility).observe(backToTop, {
      attributes: true,
      attributeFilter: ['class']
    });
    syncVisibility();
    syncSnowButton();

    backToTop.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch' && hover.matches) setOpen(true);
    });
    tools.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    tools.addEventListener('pointerleave', scheduleClose);
    panel.addEventListener('pointerenter', () => clearTimeout(closeTimer));
    tools.addEventListener('focusin', () => {
      clearTimeout(closeTimer);
      if (panel.contains(document.activeElement)) setOpen(true);
    });
    tools.addEventListener('focusout', scheduleClose);

    toggle.addEventListener('click', () => setOpen(panel.hidden));
    document.addEventListener('pointerdown', event => {
      if (!tools.contains(event.target)) setOpen(false);
    }, { passive: true });
    tools.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || panel.hidden) return;
      event.preventDefault();
      toggle.focus();
      setOpen(false);
    });

    backToTop.addEventListener('click', event => {
      setOpen(false);
      clearEffects();
      if (reducedMotion.matches || forcedColors.matches) {
        event.stopImmediatePropagation();
        window.scrollTo({ top: 0, behavior: 'instant' });
        return;
      }
      backToTop.classList.add('is-jumping');
      hopTimer = setTimeout(() => backToTop.classList.remove('is-jumping'), 460);
    }, { capture: true });

    panel.addEventListener('click', event => {
      const action = event.target.closest('[data-christmas-action]');
      if (!action) return;
      clearEffects();

      if (action.dataset.christmasAction === 'snow') {
        if (reducedMotion.matches || forcedColors.matches) {
          reply.textContent = '已按系统偏好保持静态模式。';
          syncSnowButton();
          return;
        }
        snowPaused = !snowPaused;
        window.dispatchEvent(new CustomEvent('christmas:snow-toggle', {
          detail: { paused: snowPaused }
        }));
        syncSnowButton();
        reply.textContent = snowPaused ? '已暂停飘雪，静享冬夜。🕯️' : '雪又轻轻落下来了。❄️';
        return;
      }

      reply.textContent = pickWish();
      if (reducedMotion.matches || forcedColors.matches || document.hidden) return;

      tools.classList.add('is-celebrating');
      const icons = ['✨', '❄️', '🎁', '⭐', '🎄'];
      for (let i = 0; i < 5; i++) {
        const spark = document.createElement('i');
        spark.textContent = icons[i % icons.length];
        spark.style.setProperty('--spark-x', `${18 + i * 24}px`);
        spark.style.setProperty('--spark-y', `${-56 - Math.sin((i + 1) / 6 * Math.PI) * 78}px`);
        spark.style.setProperty('--spark-turn', `${i % 2 ? -28 : 36}deg`);
        spark.style.animationDelay = `${i * 25}ms`;
        sparkles.appendChild(spark);
      }
      const bounds = backToTop.getBoundingClientRect();
      window.dispatchEvent(new CustomEvent('christmas:snow-burst', {
        detail: { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
      }));
      effectTimer = setTimeout(clearEffects, 1100);
    });

    window.addEventListener('christmas:snow-state', event => {
      if (event && event.detail && typeof event.detail.userPaused === 'boolean') {
        snowPaused = event.detail.userPaused;
        syncSnowButton();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        setOpen(false);
        clearEffects();
      }
    });
    for (const media of [reducedMotion, forcedColors]) {
      media.addEventListener('change', () => {
        clearEffects();
        syncSnowButton();
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
