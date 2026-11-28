import { SplitText, claimScroll, finePointer, gsap, reducedMotion, scrollToTarget, smallScreen, wait } from '../lib/motion.js';
import { Film } from './film.js';
import { londonHour } from './ink.js';

/** The part of the day in London, for the host's greeting. */
function partOfDay() {
  const hour = londonHour();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

// The words that arrive at each stop of the film, placed where they leave that shot's subject
// clear. A portrait screen shows only the middle of the film, so some move again there.
const COPY = [
  { kicker: 'Morrow · London', title: 'There’s a corner<br /><em>that glows warmer.</em>', size: 'cover' },
  { title: 'Come in out<br /><em>of the rain.</em>' },
  () => ({ kicker: 'We’ve been expecting you', title: `Good<br /><em>${partOfDay()}.</em>`, size: 'small' }),
  { kicker: 'Since 2014', title: 'Roasted four<br /><em>streets away.</em>', place: 'top', size: 'small' },
  { title: 'Poured slowly,<br /><em>by hand.</em>', align: 'right', size: 'small', portrait: { align: 'left' } },
  { title: 'Your table<br /><em>is ready.</em>', place: 'top', actions: true },
];

// On a screen narrower than the film, which part of the picture to keep in view, as a fraction
// of the film's width, frame by frame (the film cuts at 82, 192, 231 and 288).
const FOCUS = [
  [0, 0.5], [81, 0.47],
  [82, 0.56], [150, 0.56], [191, 0.47],
  [192, 0.55], [230, 0.55],
  [231, 0.58], [287, 0.58],
  [288, 0.5], [357, 0.5],
];

function focusAt(frame) {
  if (frame <= FOCUS[0][0]) return FOCUS[0][1];
  for (let i = 1; i < FOCUS.length; i++) {
    const [f1, v1] = FOCUS[i];
    if (frame <= f1) {
      const [f0, v0] = FOCUS[i - 1];
      return f1 - f0 > 1 ? v0 + ((v1 - v0) * (frame - f0)) / (f1 - f0) : v1;
    }
  }
  return FOCUS.at(-1)[1];
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * The opening: one screen, and a film that moves on one part at a time. Each flick of the wheel,
 * swipe or arrow key plays the film at normal speed to its next stop, where its words appear;
 * flicking back plays it backwards to the previous stop. Flicks while a part is playing are
 * ignored. After the last stop, the next flick carries on down the page.
 */
export class Hero {
  constructor(root, plan) {
    this.root = root;
    this.plan = plan;
    this.frame = root.querySelector('[data-frame]');
    this.poster = root.querySelector('[data-poster]');
    this.copy = root.querySelector('[data-copy]');
    this.film = reducedMotion ? null : new Film(root.querySelector('[data-videos]'), plan);
    this.size = this.film ? this.film.size : smallScreen() ? '-sm' : '';
    this.index = 0;
    this.shown = -1;
    this.busy = false;
    this.started = false;
    this.engaged = false;
    this.releasing = false;
    this.lastWheel = 0;
    this.depth = { x: 0, y: 0, tx: 0, ty: 0 };
    gsap.set(this.frame, { xPercent: -50, yPercent: -50, scale: finePointer && !reducedMotion ? 1.03 : 1 });
    // Measured on resize only: reading it every frame would make the browser lay out the page each time.
    const measure = () => (this.frameWidth = this.frame.offsetWidth);
    measure();
    addEventListener('resize', measure);
    this.bindInput();
    this.bindUi();
    gsap.ticker.add(() => this.follow());
  }

  /* ---------- Arrival ---------- */

  /** Shows the loader until the film can play, then opens on the first stop. */
  async intro(element) {
    const bar = element.querySelector('[data-intro-bar]');
    const word = element.querySelector('[data-intro-word]');
    const letters = SplitText.create(word, { type: 'chars' }).chars;
    gsap.from(letters, { opacity: 0, filter: 'blur(14px)', yPercent: 30, duration: 1.6, stagger: 0.07, ease: 'power2.out' });

    const started = performance.now();
    await new Promise((resolve) => {
      const check = () => {
        const loaded = this.film ? this.film.progress() : 1;
        const elapsed = performance.now() - started;
        gsap.to(bar, { scaleX: Math.max(Math.min(loaded / 0.4, 1), Math.min(elapsed / 7000, 0.9)), duration: 0.4, overwrite: true });
        const playable = !this.film || this.film.forward.readyState >= 3;
        if ((playable && (loaded > 0.4 || elapsed > 3500)) || elapsed > 10000) resolve();
        else setTimeout(check, 120);
      };
      check();
    });
    await wait(Math.max(0, 1900 - (performance.now() - started)));

    gsap
      .timeline()
      .to(bar, { scaleX: 1, duration: 0.3 })
      .to(letters, { opacity: 0, filter: 'blur(18px)', yPercent: -20, duration: 1.1, stagger: { each: 0.05, from: 'center' }, ease: 'power2.in' })
      .to(element.querySelectorAll('.intro__note, .intro__bar'), { opacity: 0, duration: 0.5 }, '<')
      .to(element, { opacity: 0, duration: 1.4, ease: 'power2.inOut' }, '-=0.6')
      .set(element, { display: 'none' });
    await wait(1300);
    this.started = true;
    document.documentElement.classList.remove('is-loading');
    this.setWords(0);
    this.onScroll();
  }

  /* ---------- Taking the scroll ---------- */

  bindInput() {
    // While the opening is on screen it has the wheel and touch to itself; so it does while gliding
    // away from it, and for the rest of the flick that started the glide, so they can't cut it short.
    claimScroll(() => this.engaged || this.releasing || (this.trailing && performance.now() - this.lastWheel <= 220));
    addEventListener('scroll', () => this.onScroll(), { passive: true });
    addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    addEventListener('touchstart', (event) => this.onTouchStart(event), { passive: true });
    addEventListener('touchmove', (event) => this.onTouchMove(event), { passive: false });
    addEventListener('keydown', (event) => this.onKey(event));
    if (finePointer && !reducedMotion) {
      this.root.addEventListener('pointermove', (event) => {
        this.depth.tx = (event.clientX / innerWidth - 0.5) * -12;
        this.depth.ty = (event.clientY / innerHeight - 0.5) * -8;
      });
    }
  }

  /** The opening has the input whenever the page is scrolled right to the top. */
  onScroll() {
    if (!this.started) return;
    if (scrollY > 2) {
      this.engaged = false;
    } else if (!this.engaged && !this.releasing) {
      this.engaged = true;
      // The scroll that brought you back up here doesn't also count as a step back.
      this.gestureUsed = true;
      this.touchUsed = true;
    }
  }

  ownsEvent(event) {
    return this.engaged && !event.target.closest?.('[data-sheet]');
  }

  onWheel(event) {
    const now = performance.now();
    const fresh = now - this.lastWheel > 220; // a pause in the wheel starts a new gesture
    this.lastWheel = now;
    // The flick that left the opening, and the glide after it, don't scroll the page any further.
    if (this.releasing || (this.trailing && !fresh)) {
      event.preventDefault();
      return;
    }
    this.trailing = false;
    if (!this.ownsEvent(event) || event.ctrlKey) return;
    event.preventDefault();
    if (fresh) this.gestureUsed = false;
    if (this.gestureUsed || Math.abs(event.deltaY) < 3) return;
    // One step per gesture, and a gesture that starts while a part is playing is ignored whole.
    this.gestureUsed = true;
    this.step(Math.sign(event.deltaY));
  }

  onTouchStart(event) {
    this.touchY = event.touches[0].clientY;
    this.touchUsed = false;
  }

  onTouchMove(event) {
    if (this.releasing) {
      event.preventDefault();
      return;
    }
    if (!this.ownsEvent(event)) return;
    event.preventDefault();
    if (this.touchUsed) return;
    const distance = this.touchY - event.touches[0].clientY;
    if (Math.abs(distance) < 36) return;
    this.touchUsed = true;
    this.step(Math.sign(distance));
  }

  onKey(event) {
    if (!this.engaged || event.target.closest?.('input, select, textarea, a, button, [data-sheet]')) return;
    const space = event.key === ' ';
    const forward = event.key === 'ArrowDown' || event.key === 'PageDown' || (space && !event.shiftKey);
    const back = event.key === 'ArrowUp' || event.key === 'PageUp' || (space && event.shiftKey);
    if (event.key === 'End') {
      event.preventDefault();
      this.release('#menu');
      return;
    }
    if (!forward && !back) return;
    event.preventDefault();
    if (!event.repeat) this.step(forward ? 1 : -1);
  }

  /* ---------- Moving through the film ---------- */

  async step(direction) {
    if (this.busy || !this.started) return;
    const last = this.plan.stops.length - 1;
    if (direction > 0 && this.index === last) {
      this.release('#menu');
      return;
    }
    if (direction < 0 && this.index === 0) return;
    this.busy = true;
    const to = this.index + direction;
    this.hideCopy();
    if (this.film) await this.film.step(direction);
    else await this.showPoster(to);
    this.index = to;
    this.setWords(to);
    this.busy = false;
  }

  /** Leaves the opening for a place further down the page. */
  release(target) {
    this.engaged = false;
    this.releasing = true;
    this.trailing = true;
    const done = () => {
      clearTimeout(this.releaseTimer);
      this.releasing = false;
    };
    // If something else cuts the glide short, its end never comes: let go regardless.
    this.releaseTimer = setTimeout(done, 2400);
    scrollToTarget(target, { duration: 1.6, onComplete: done });
  }

  /** Without motion, each stop is a still that fades in over the last. */
  showPoster(index) {
    const next = this.poster.cloneNode();
    next.src = `media/hero/rest-${index}${this.size}.webp`;
    this.frame.insertBefore(next, this.poster.nextSibling);
    return new Promise((resolve) => {
      gsap.fromTo(next, { opacity: 0 }, {
        opacity: 1,
        duration: 0.6,
        onComplete: () => {
          this.poster.src = next.src;
          next.remove();
          resolve();
        },
      });
    });
  }

  /**
   * Every frame: on a screen narrower than the film, keep the shot's subject in view; with a mouse,
   * let the pointer steer the shot a little, as if turning your head.
   */
  follow() {
    const width = this.frameWidth;
    const spare = width - innerWidth;
    let x = 0;
    if (spare > 1) {
      const frame = this.film ? this.film.frame : this.plan.stops[this.index];
      x = clamp((0.5 - focusAt(frame)) * width, -spare / 2, spare / 2);
    }
    const d = this.depth;
    d.x += (d.tx - d.x) * 0.05;
    d.y += (d.ty - d.y) * 0.05;
    const nx = Math.round((x + d.x) * 10) / 10;
    const ny = Math.round(d.y * 10) / 10;
    if (nx !== this.lastX || ny !== this.lastY) {
      this.lastX = nx;
      this.lastY = ny;
      gsap.set(this.frame, { x: nx, y: ny });
    }
  }

  /* ---------- Words ---------- */

  setWords(index) {
    if (index === this.shown) return;
    this.shown = index;
    const copy = typeof COPY[index] === 'function' ? COPY[index]() : COPY[index];
    if (!copy) this.hideCopy();
    else this.showCopy(innerWidth < innerHeight && copy.portrait ? { ...copy, ...copy.portrait } : copy);
  }

  showCopy({ kicker, title, place = 'bottom', align = 'left', size = 'large', actions = false }) {
    this.copyTween?.kill();
    Object.assign(this.copy.dataset, { place, align, size });
    this.copy.innerHTML =
      `${kicker ? `<p class="hero__kicker"><i></i><span>${kicker}</span></p>` : ''}<h2 class="hero__title">${title}</h2>` +
      (actions
        ? `<div class="hero__actions"><a class="button button--light" href="#menu" data-hero-go><span>See the menu</span></a>` +
          `<a class="link link--light" href="#reserve" data-hero-go>Book a table</a></div>`
        : '');
    const heading = this.copy.querySelector('.hero__title');
    const lines = SplitText.create(heading, { type: 'lines', mask: 'lines', linesClass: 'line' }).lines;
    // Centred words hang from the middle of the screen (GSAP owns this element's transform).
    gsap.set(this.copy, { autoAlpha: 1, y: 0, xPercent: align === 'center' ? -50 : 0 });
    this.copyTween = gsap.timeline({ delay: 0.05 });
    if (kicker) {
      this.copyTween
        .from(this.copy.querySelector('.hero__kicker i'), { scaleX: 0, duration: 1.1, ease: 'power3.inOut' }, 0)
        .from(this.copy.querySelector('.hero__kicker span'), { opacity: 0, x: -12, duration: 0.9 }, 0.3);
    }
    this.copyTween.from(lines, { yPercent: 140, duration: 1.2, stagger: 0.1, ease: 'power4.out' }, 0.05);
    if (actions) this.copyTween.from(this.copy.querySelector('.hero__actions'), { autoAlpha: 0, y: 14, duration: 0.8 }, 0.6);
  }

  hideCopy() {
    this.copyTween?.kill();
    this.shown = -1;
    this.copyTween = gsap.to(this.copy, { autoAlpha: 0, y: -12, duration: 0.35, ease: 'power2.in' });
  }

  /* ---------- Buttons ---------- */

  bindUi() {
    this.root.querySelector('[data-skip-hero]').addEventListener('click', () => this.release('#menu'));
    this.copy.addEventListener('click', (event) => {
      const link = event.target.closest('[data-hero-go]');
      if (!link) return;
      event.preventDefault();
      this.release(link.getAttribute('href'));
    });
  }
}
