import { SplitText, ScrollTrigger, finePointer, gsap, reducedMotion, scrollToTarget, wait } from '../lib/motion.js';
import { FilmFrames } from './frames.js';
import { londonHour } from './ink.js';

/** The part of the day in London, for the host's greeting. */
function partOfDay() {
  const hour = londonHour();
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

// The words over the film. Each line holds for a stretch of the film (`from` and `to` are frames;
// the film cuts at 82, 192, 231 and 288), so it stays on screen while you scroll through that part.
// Lines sit where they leave the shot's subject clear; a portrait screen shows only the middle of the
// film, so some move again there.
const COPY = [
  { from: 0, to: 38, kicker: 'Morrow · London', title: 'There’s a corner<br /><em>that glows warmer.</em>', size: 'cover' },
  { from: 44, to: 79, title: 'Come in out<br /><em>of the rain.</em>' },
  { from: 85, to: 188, title: () => `Good<br /><em>${partOfDay()}.</em>`, kicker: 'We’ve been expecting you', size: 'small' },
  { from: 194, to: 228, kicker: 'Since 2014', title: 'Roasted four<br /><em>streets away.</em>', place: 'top', size: 'small' },
  { from: 234, to: 285, title: 'By hand,<br /><em>slowly.</em>', place: 'top', align: 'right', size: 'small', portrait: { place: 'bottom', align: 'left' } },
  { from: 291, to: 357, title: 'Your table<br /><em>is ready.</em>', place: 'top', actions: true },
];

/**
 * Which part of the picture to keep in view on a screen narrower than the film, as a fraction of the
 * film's width. `points` (frame, fraction) come from film.json, where scripts/prepare_media.py also
 * uses them to cut the upright strip that phones get.
 */
function focusAt(points, frame) {
  if (frame <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [f1, v1] = points[i];
    if (frame <= f1) {
      const [f0, v0] = points[i - 1];
      return f1 - f0 > 1 ? v0 + ((v1 - v0) * (frame - f0)) / (f1 - f0) : v1;
    }
  }
  return points.at(-1)[1];
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * The opening: the film follows the scroll, forwards and backwards, over four screens of scrolling,
 * with the stage pinned in place (see .hero in main.css). After the last frame the page carries on.
 */
export class Hero {
  constructor(root, plan) {
    this.root = root;
    this.plan = plan;
    this.last = plan.frames - 1;
    this.frame = root.querySelector('[data-frame]');
    this.poster = root.querySelector('[data-poster]');
    this.copy = root.querySelector('[data-copy]');
    this.film = new FilmFrames(root.querySelector('[data-film]'), plan);
    this.poster.src = this.film.url(0);
    this.target = 0; // the frame the scroll asks for, with a fraction
    this.position = 0; // the frame on screen
    this.lastTarget = 0;
    this.movedAt = 0;
    this.shown = -2;
    this.started = false;
    // With a touch screen the scroll comes in uneven steps from the finger, so the film eases after
    // it rather than jumping with each one; the mouse wheel is already smoothed (see motion.js).
    this.glide = finePointer ? 0 : 0.085; // seconds
    // The film's frame takes the pictures' own shape, so they are drawn at their real size.
    root.style.setProperty('--film-aspect', this.film.aspect.toFixed(4));
    // Measured on resize only: reading it every frame would make the browser lay out the page each time.
    const measure = () => {
      this.frameWidth = this.frame.offsetWidth;
      this.frameHeight = this.frame.offsetHeight;
      this.placed = null;
    };
    measure();
    addEventListener('resize', measure);
    this.bindUi();
    gsap.ticker.add((time, delta) => this.tick(delta / 1000));
  }

  /* ---------- Arrival ---------- */

  /** Shows the loader until enough of the film has arrived, then opens on its first frame. */
  async intro(element) {
    const bar = element.querySelector('[data-intro-bar]');
    const word = element.querySelector('[data-intro-word]');
    const letters = SplitText.create(word, { type: 'chars' }).chars;
    gsap.from(letters, { opacity: 0, filter: 'blur(14px)', yPercent: 30, duration: 1.6, stagger: 0.07, ease: 'power2.out' });

    const started = performance.now();
    await new Promise((resolve) => {
      const check = () => {
        const loaded = this.film.progress();
        const elapsed = performance.now() - started;
        gsap.to(bar, { scaleX: Math.max(loaded, Math.min(elapsed / 8000, 0.9)), duration: 0.4, overwrite: true });
        if (loaded >= 1 || elapsed > 10000) resolve();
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
    ScrollTrigger.create({
      trigger: this.root,
      start: 'top top',
      end: 'bottom bottom',
      onUpdate: (self) => (this.target = self.progress * this.last),
      onRefresh: (self) => (this.target = self.progress * this.last),
    });
  }

  /* ---------- Following the scroll ---------- */

  /**
   * Every frame of the page: follow the scroll with the film, and once the scroll comes to rest,
   * settle onto the nearest whole frame, so the film never rests on a blend of two.
   */
  tick(delta) {
    const now = performance.now();
    if (Math.abs(this.target - this.lastTarget) > 1e-4) {
      this.lastTarget = this.target;
      this.movedAt = now;
    }
    // While the scroll moves, follow it (easing after it on touch); once it rests, settle on the
    // nearest whole frame.
    const moving = now - this.movedAt <= 90;
    const goal = moving ? this.target : Math.round(this.target);
    const ease = moving ? (this.glide ? 1 - Math.exp(-delta / this.glide) : 1) : 0.3;
    this.position += (goal - this.position) * ease;
    if (Math.abs(goal - this.position) < 0.02) this.position = goal;
    const line = this.lineAt(this.position);
    // Without motion, the film shows one still per line rather than moving.
    const frame = reducedMotion && line >= 0 ? COPY[line].to : this.position;
    this.film.show(frame);
    this.follow(frame);
    if (this.started) this.setWords(line);
  }

  lineAt(frame) {
    const at = Math.round(frame);
    return COPY.findIndex((line) => at >= line.from && at <= line.to);
  }

  /**
   * Centres the film, and on a screen narrower than the film keeps the shot's subject in view. Every
   * offset lands on a whole screen pixel, so the pictures are drawn crisp rather than between pixels.
   * (Phones held upright get a strip already centred on the subject, so it just stays centred.)
   */
  follow(frame) {
    const width = this.frameWidth;
    const spare = width - innerWidth;
    const focus = this.film.size === '-tall' ? 0.5 : focusAt(this.plan.focus, frame);
    const pan = spare > 1 ? clamp((0.5 - focus) * width, -spare / 2, spare / 2) : 0;
    const pixel = (value) => Math.round(value * devicePixelRatio) / devicePixelRatio;
    const x = pixel(-width / 2 + pan);
    const y = pixel(-this.frameHeight / 2);
    if (this.placed === `${x},${y}`) return;
    this.placed = `${x},${y}`;
    gsap.set(this.frame, { x, y });
  }

  /* ---------- Words ---------- */

  setWords(index) {
    if (index === this.shown) return;
    this.shown = index;
    const copy = COPY[index];
    if (!copy) {
      this.hideCopy();
      return;
    }
    const resolved = { ...copy, title: typeof copy.title === 'function' ? copy.title() : copy.title };
    this.showCopy(innerWidth < innerHeight && copy.portrait ? { ...resolved, ...copy.portrait } : resolved);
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
    this.copyTween = gsap.timeline();
    if (kicker) {
      this.copyTween
        .from(this.copy.querySelector('.hero__kicker i'), { scaleX: 0, duration: 0.9, ease: 'power3.inOut' }, 0)
        .from(this.copy.querySelector('.hero__kicker span'), { opacity: 0, x: -12, duration: 0.7 }, 0.2);
    }
    this.copyTween.from(lines, { yPercent: 140, duration: 0.9, stagger: 0.08, ease: 'power4.out' }, 0);
    if (actions) this.copyTween.from(this.copy.querySelector('.hero__actions'), { autoAlpha: 0, y: 14, duration: 0.7 }, 0.4);
  }

  hideCopy() {
    this.copyTween?.kill();
    this.copyTween = gsap.to(this.copy, { autoAlpha: 0, y: -12, duration: 0.3, ease: 'power2.in' });
  }

  /* ---------- Buttons ---------- */

  bindUi() {
    this.root.querySelector('[data-skip-hero]').addEventListener('click', () => scrollToTarget('#menu', { duration: 2 }));
    this.copy.addEventListener('click', (event) => {
      const link = event.target.closest('[data-hero-go]');
      if (!link) return;
      event.preventDefault();
      scrollToTarget(link.getAttribute('href'), { duration: 1.6 });
    });
  }
}
