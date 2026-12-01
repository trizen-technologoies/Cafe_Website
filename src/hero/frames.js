import { smallScreen } from '../lib/motion.js';

/**
 * The opening film as a sequence of pictures, one per frame, drawn to a canvas at whatever point
 * the scroll has reached. Unlike seeking a video, showing a picture is instant in either direction,
 * so scrubbing stays smooth. Between two frames the canvas blends them by how far the scroll is
 * from one to the next, so slow scrolling glides instead of ticking from frame to frame (never
 * across a cut, where a blend would show two shots at once).
 *
 * Pictures arrive where they are needed first: the frames just ahead of the current one, then the
 * rest coarse to fine (every 32nd frame, then every 16th, and so on), so the whole film can be
 * scrubbed roughly almost at once and fills in as it loads. They are kept as compressed file data,
 * and only the frames around the current one are decoded, ahead of time and off the main thread
 * (decoding from file data does that; decoding from an <img> would block the page each time).
 *
 * Four sets of pictures, all from the 4K film (see scripts/prepare_media.py): full 4K for screens
 * that can show it, 1920 for other computers, smaller for small landscape screens, and for a phone
 * held upright an upright strip that follows the subject. Each decoded 4K frame takes 33 MB, so far
 * fewer of those are held ready at once.
 */
const SETS = {
  '-4k': { ahead: 8, behind: 3, keep: 12 }, // 3840x2160: about 400 MB decoded at most
  '': { ahead: 16, behind: 8, keep: 26 }, // 1920x1080: about 215 MB
  '-sm': { ahead: 20, behind: 8, keep: 36 }, // 1280x720: about 130 MB
  '-tall': { ahead: 16, behind: 6, keep: 24 }, // 972x1620: about 150 MB
};

/**
 * Which set of pictures suits this screen: the largest it can actually show. The film covers the
 * screen, so it is drawn at least as wide as the screen and at least as wide as a 16:9 picture as
 * tall as the screen; past about 2200 screen pixels of that, the 4K set shows more than 1920 can.
 */
export function filmSize() {
  if (smallScreen()) return innerWidth < innerHeight ? '-tall' : '-sm';
  const across = Math.max(innerWidth, (innerHeight * 16) / 9) * devicePixelRatio;
  return across > 2200 ? '-4k' : '';
}

export class FilmFrames {
  constructor(canvas, plan) {
    this.canvas = canvas;
    this.count = plan.frames;
    this.cuts = new Set(plan.cuts);
    this.size = filmSize();
    const [width, height] = plan.sizes[this.size];
    canvas.width = width;
    canvas.height = height;
    this.aspect = width / height;
    this.set = SETS[this.size];
    this.context = canvas.getContext('2d', { alpha: false });
    this.files = new Array(this.count).fill(null); // each frame's picture, still compressed
    this.decoded = new Map(); // frame -> ImageBitmap, ready to draw
    this.decoding = new Set();
    this.around = 0;
    this.direction = 1;
    this.drawn = '';
    this.order = coarseToFine(this.count);
    this.cursor = 0;
    this.requested = new Array(this.count).fill(false);
    // Enough to open on: the first two seconds of film, and every 8th frame after that.
    this.first = [...new Set([...Array(48).keys(), ...this.order.slice(0, Math.ceil(this.count / 8) + 1)])];
    this.loaded = 0;
    this.load();
  }

  url(frame) {
    return `media/hero/frames${this.size}/${String(frame).padStart(4, '0')}.webp`;
  }

  /** Fetches every picture, a few at a time, those needed soonest first. */
  load() {
    const fetchOne = async () => {
      for (let frame = this.nextToFetch(); frame >= 0; frame = this.nextToFetch()) {
        this.requested[frame] = true;
        try {
          const response = await fetch(this.url(frame));
          if (!response.ok) continue;
          this.files[frame] = await response.blob();
          this.loaded += 1;
          if (Math.abs(frame - this.around) < 24) this.prepare();
        } catch {
          // A frame that fails to arrive is covered by its neighbours.
        }
      }
    };
    for (let i = 0; i < 6; i++) fetchOne();
  }

  /** The frames just ahead of where you are (and a few behind) first, then the rest coarse to fine. */
  nextToFetch() {
    for (let d = 0; d <= 48; d++) {
      for (const frame of d <= 6 ? [this.around + d * this.direction, this.around - d * this.direction] : [this.around + d * this.direction]) {
        if (frame >= 0 && frame < this.count && !this.requested[frame]) return frame;
      }
    }
    while (this.cursor < this.order.length && this.requested[this.order[this.cursor]]) this.cursor += 1;
    return this.cursor < this.order.length ? this.order[this.cursor] : -1;
  }

  /** How much of the opening set has arrived, from 0 to 1. */
  progress() {
    return this.first.filter((frame) => this.files[frame]).length / this.first.length;
  }

  /** Draws the film at a frame position, which may fall between two frames. */
  show(position) {
    position = Math.min(this.count - 1, Math.max(0, position));
    let a = Math.floor(position);
    let b = Math.min(a + 1, this.count - 1);
    let mix = position - a;
    if (this.cuts.has(b)) {
      // Across a cut, show whichever shot is nearer, never both.
      if (mix >= 0.5) a = b;
      mix = 0;
    }
    const near = Math.round(position);
    if (near !== this.around) this.direction = Math.sign(near - this.around) || this.direction;
    this.around = near;
    this.prepare();

    const first = this.picture(a);
    const second = mix > 0.02 ? this.picture(b) : null;
    if (!first) return;
    const key = `${first.frame}|${second ? second.frame : ''}|${second ? mix.toFixed(2) : ''}`;
    if (key === this.drawn) return;
    this.drawn = key;
    const { context: c, canvas } = this;
    c.globalAlpha = 1;
    c.drawImage(first.source, 0, 0, canvas.width, canvas.height);
    if (second && second.frame !== first.frame) {
      c.globalAlpha = mix;
      c.drawImage(second.source, 0, 0, canvas.width, canvas.height);
      c.globalAlpha = 1;
    }
  }

  /**
   * The best picture to show for a frame: the frame itself if it is decoded, else the nearest
   * decoded one in the same shot (rather than stall the page decoding it on the spot). The right
   * one is drawn as soon as its decode finishes, a few milliseconds later.
   */
  picture(frame) {
    if (this.decoded.has(frame)) return { frame, source: this.decoded.get(frame) };
    let best = null;
    for (const [f, source] of this.decoded) {
      if (this.acrossCut(frame, f)) continue;
      if (!best || Math.abs(f - frame) < Math.abs(best.frame - frame)) best = { frame: f, source };
    }
    return best;
  }

  acrossCut(a, b) {
    const [low, high] = a < b ? [a, b] : [b, a];
    for (const cut of this.cuts) if (cut > low && cut <= high) return true;
    return false;
  }

  /** Decodes the frames just ahead (and a few behind) in the background, and lets go of the rest. */
  prepare() {
    const { ahead, behind } = this.set;
    const wanted = [];
    for (let d = 0; d <= ahead; d++) {
      wanted.push(this.around + d * this.direction);
      if (d && d <= behind) wanted.push(this.around - d * this.direction);
    }
    for (const frame of wanted) {
      if (frame < 0 || frame >= this.count || this.decoded.has(frame) || this.decoding.has(frame)) continue;
      const file = this.files[frame];
      if (!file || this.decoding.size >= 4) continue;
      this.decoding.add(frame);
      createImageBitmap(file)
        .then((bitmap) => {
          this.decoding.delete(frame);
          this.decoded.set(frame, bitmap);
          this.trim();
          if (Math.abs(frame - this.around) <= 2) this.drawn = ''; // a better picture is now ready
          this.prepare();
        })
        .catch(() => this.decoding.delete(frame));
    }
  }

  trim() {
    if (this.decoded.size <= this.set.keep) return;
    const far = [...this.decoded.keys()].sort((x, y) => Math.abs(y - this.around) - Math.abs(x - this.around));
    for (const frame of far.slice(0, this.decoded.size - this.set.keep)) {
      this.decoded.get(frame).close();
      this.decoded.delete(frame);
    }
  }
}

/** 0, then every 32nd frame, then the ones between those, halving the step each time, then the last. */
function coarseToFine(count) {
  const order = [];
  const seen = new Set();
  for (let step = 32; step >= 1; step /= 2) {
    for (let frame = 0; frame < count; frame += step) {
      if (!seen.has(frame)) {
        seen.add(frame);
        order.push(frame);
      }
    }
    if (step === 32 && !seen.has(count - 1)) {
      seen.add(count - 1);
      order.push(count - 1);
    }
  }
  return order;
}
