(() => {
  'use strict';

  // Lightweight zero-dependency <snow-fall> Web Component (inspired by @zachleat/snow-fall).
  // Supports responsive flake counts, prefers-reduced-motion, forced-colors, print hiding,
  // tab-visibility pausing, and a runtime toggle event for the Christmas tree widget.
  const STORAGE_KEY = 'christmas-snow-paused';

  function readPausedPreference() {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writePausedPreference(paused) {
    try {
      if (paused) {
        window.localStorage.setItem(STORAGE_KEY, '1');
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage failures in private browsing.
    }
  }

  class SnowFall extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;

      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.forcedColors = window.matchMedia('(forced-colors: active)');
      this.mobileMedia = window.matchMedia('(max-width: 767px)');
      this.userPaused = readPausedPreference();

      const shadow = this.attachShadow({ mode: 'open' });
      const desktopCount = Math.max(8, Math.min(80, Number(this.getAttribute('count')) || 38));
      const mobileCount = Math.max(6, Math.min(36, Number(this.getAttribute('mobile-count')) || 16));
      const count = this.mobileMedia.matches ? mobileCount : desktopCount;

      const style = document.createElement('style');
      const flakes = [];
      const keyframes = [];

      for (let i = 0; i < count; i++) {
        const startX = (Math.random() * 100).toFixed(2);
        const drift = (Math.random() * 14 - 7).toFixed(2);
        const endX = (Number(startX) + Number(drift)).toFixed(2);
        const midX = (Number(startX) + Number(drift) * 0.55).toFixed(2);
        const duration = (11 + Math.random() * 13).toFixed(2);
        const delay = (-Math.random() * Number(duration)).toFixed(2);
        const size = (2.4 + Math.random() * 3.8).toFixed(2);
        const opacity = (0.28 + Math.random() * 0.48).toFixed(2);
        const warmTint = i % 7 === 0;

        keyframes.push(`
          @keyframes sf-fall-${i} {
            0% {
              transform: translate3d(${startX}vw, -12px, 0);
            }
            50% {
              transform: translate3d(${midX}vw, 50vh, 0);
            }
            100% {
              transform: translate3d(${endX}vw, calc(100vh + 16px), 0);
            }
          }
          .sf-flake:nth-child(${i + 1}) {
            width: ${size}px;
            height: ${size}px;
            opacity: ${opacity};
            background: ${warmTint ? '#f6dfa4' : '#f3f7f5'};
            box-shadow: 0 0 ${warmTint ? '8px rgba(242, 198, 109, .55)' : '6px rgba(243, 247, 245, .45)'};
            animation: sf-fall-${i} ${duration}s linear ${delay}s infinite;
          }
        `);
        flakes.push('<span class="sf-flake"></span>');
      }

      style.textContent = `
        :host {
          display: block;
          inset: 0;
          overflow: hidden;
          pointer-events: none;
          position: fixed;
          user-select: none;
          z-index: 2;
          contain: strict;
        }
        :host([data-paused='true']) {
          display: none;
        }
        :host([data-hidden='true']) .sf-flake {
          animation-play-state: paused;
        }
        .sf-flake {
          border-radius: 50%;
          left: 0;
          position: absolute;
          top: 0;
          will-change: transform;
        }
        ${keyframes.join('')}
        @media (prefers-reduced-motion: reduce), (forced-colors: active), print {
          :host {
            display: none !important;
          }
        }
      `;

      const container = document.createElement('div');
      container.setAttribute('aria-hidden', 'true');
      container.innerHTML = flakes.join('');
      shadow.append(style, container);

      this.syncState();

      this._onVisibility = () => {
        this.toggleAttribute('data-hidden', document.hidden);
      };
      this._onToggle = event => {
        const requested = event && event.detail && typeof event.detail.paused === 'boolean'
          ? event.detail.paused
          : !this.userPaused;
        this.setPaused(requested);
      };
      this._onMediaChange = () => this.syncState();

      document.addEventListener('visibilitychange', this._onVisibility);
      window.addEventListener('christmas:snow-toggle', this._onToggle);
      this.reducedMotion.addEventListener('change', this._onMediaChange);
      this.forcedColors.addEventListener('change', this._onMediaChange);
    }

    disconnectedCallback() {
      if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility);
      if (this._onToggle) window.removeEventListener('christmas:snow-toggle', this._onToggle);
      if (this._onMediaChange) {
        this.reducedMotion.removeEventListener('change', this._onMediaChange);
        this.forcedColors.removeEventListener('change', this._onMediaChange);
      }
    }

    setPaused(paused) {
      this.userPaused = Boolean(paused);
      writePausedPreference(this.userPaused);
      this.syncState();
      window.dispatchEvent(new CustomEvent('christmas:snow-state', {
        detail: { paused: this.isEffectivelyPaused(), userPaused: this.userPaused }
      }));
    }

    isEffectivelyPaused() {
      return this.userPaused || this.reducedMotion.matches || this.forcedColors.matches;
    }

    syncState() {
      this.setAttribute('data-paused', String(this.isEffectivelyPaused()));
      this.toggleAttribute('data-hidden', document.hidden);
    }
  }

  if (!customElements.get('snow-fall')) {
    customElements.define('snow-fall', SnowFall);
  }
})();
