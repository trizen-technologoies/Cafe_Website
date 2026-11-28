import { gsap, reducedMotion } from '../lib/motion.js';

const DPR = Math.min(devicePixelRatio || 1, 1.5);

/** Shared resize and visibility handling for the canvas effects. */
class CanvasEffect {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.level = 0;
    this.visible = true;
    this.pointer = { x: 0, y: 0 };
    this.resize();
    addEventListener('resize', () => this.resize());
    new IntersectionObserver(([entry]) => (this.visible = entry.isIntersecting)).observe(canvas);
    gsap.ticker.add((time, delta) => this.tick(time, Math.min(delta, 50) / 1000));
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    this.width = w;
    this.height = h;
    this.canvas.width = Math.round(w * DPR);
    this.canvas.height = Math.round(h * DPR);
    this.context.setTransform(DPR, 0, 0, DPR, 0, 0);
    this.seed?.();
  }

  /** Fades the effect to a strength between 0 and 1. */
  to(level, duration = 1.2) {
    return gsap.to(this, { level: reducedMotion ? 0 : level, duration, ease: 'sine.inOut', overwrite: true });
  }

  tick(time, step) {
    if (!this.visible || document.hidden) return;
    this.context.clearRect(0, 0, this.width, this.height);
    if (this.level > 0.01) this.draw(time, step);
  }
}

/** Fine London rain in front of the lens: thin streaks at several depths. */
export class Rain extends CanvasEffect {
  seed() {
    const count = Math.round(Math.min(340, (this.width * this.height) / 4200));
    this.drops = Array.from({ length: count }, () => this.drop(true));
  }

  drop(anywhere) {
    const depth = 0.25 + Math.random() ** 1.6 * 0.75;
    return {
      x: Math.random() * (this.width + 200) - 100,
      y: anywhere ? Math.random() * this.height : -40 - Math.random() * 200,
      depth,
      length: 10 + depth * 34,
      speed: 520 + depth * 980,
      order: Math.random(),
    };
  }

  draw(time, step) {
    const c = this.context;
    const wind = 0.12;
    c.lineCap = 'round';
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      d.y += d.speed * step;
      d.x += d.speed * step * wind;
      if (d.y - d.length > this.height) Object.assign(d, this.drop(false));
      if (d.order > this.level) continue;
      const shift = this.pointer.x * 18 * d.depth;
      const x = d.x + shift;
      c.strokeStyle = `rgba(214, 224, 236, ${0.05 + d.depth * 0.22})`;
      c.lineWidth = 0.6 + d.depth * 0.9;
      c.beginPath();
      c.moveTo(x, d.y);
      c.lineTo(x - d.length * wind, d.y - d.length);
      c.stroke();
    }
  }
}

/** A fine moving film grain over the whole site. */
export function filmGrain() {
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const image = context.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = Math.random() * 255;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const grain = document.createElement('div');
  grain.className = 'grain';
  grain.setAttribute('aria-hidden', 'true');
  grain.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;
  document.body.append(grain);
}
