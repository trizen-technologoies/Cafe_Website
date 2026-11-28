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

// On a screen narrower than the film, which part of the picture to keep in view, as a fraction
// of the film's width, frame by frame.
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
    this.depth = { x: 0, y: 0, tx: 0, ty: 0 };
    gsap.set(this.frame, { xPercent: -50, yPercent: -50, scale: finePointer && !reducedMotion ? 1.03 : 1 });
    // Measured on resize only: reading it every frame would make the browser lay out the page each time.
    const measure = () => (this.frameWidth = this.frame.offsetWidth);
    measure();
    addEventListener('resize', measure);
    if (finePointer && !reducedMotion) {
      this.root.addEventListener('pointermove', (event) => {
        this.depth.tx = (event.clientX / innerWidth - 0.5) * -12;
        this.depth.ty = (event.clientY / innerHeight - 0.5) * -8;
      });
    }
    this.bindUi();
    gsap.ticker.add(() => this.tick());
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
  tick() {
    const now = performance.now();
    if (Math.abs(this.target - this.lastTarget) > 1e-4) {
      this.lastTarget = this.target;
      this.movedAt = now;
      this.position = this.target;
    } else if (now - this.movedAt > 90) {
      const whole = Math.round(this.target);
      this.position += (whole - this.position) * 0.3;
      if (Math.abs(whole - this.position) < 0.02) this.position = whole;
    }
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
   * On a screen narrower than the film, keep the shot's subject in view; with a mouse, let the
   * pointer steer the shot a little, as if turning your head.
   */
  follow(frame) {
    const width = this.frameWidth;
    const spare = width - innerWidth;
    const x = spare > 1 ? clamp((0.5 - focusAt(frame)) * width, -spare / 2, spare / 2) : 0;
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
