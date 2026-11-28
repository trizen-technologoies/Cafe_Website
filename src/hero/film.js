import { smallScreen } from '../lib/motion.js';

/**
 * The opening film, played one part at a time. A step plays at normal speed from one stop to the
 * next and comes to rest exactly on the stop's frame. Stepping back plays a reversed copy of the
 * film, so going back is as smooth as going forward. The two copies are swapped only at a stop,
 * where both show the same picture (and each has a keyframe there, so the swap never waits).
 */
export class Film {
  constructor(holder, plan) {
    this.fps = plan.fps;
    this.frames = plan.frames;
    this.stops = plan.stops;
    this.index = 0;
    this.size = smallScreen() ? '-sm' : '';
    this.forward = this.make(`media/hero/film${this.size}.mp4`, 'auto');
    this.backward = this.make(`media/hero/film${this.size}-rev.mp4`, 'metadata');
    holder.append(this.forward, this.backward);
    this.active = this.forward;
    this.forward.classList.add('is-on');
    // Fetch the reversed copy once the forward one is well on its way.
    const fetchBackward = () => (this.backward.preload = 'auto');
    this.forward.addEventListener('canplaythrough', fetchBackward, { once: true });
    setTimeout(fetchBackward, 5000);
  }

  make(src, preload) {
    const video = document.createElement('video');
    video.className = 'hero__video';
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.preload = preload;
    video.src = src;
    return video;
  }

  /** How much of the forward film has downloaded, from 0 to 1. */
  progress() {
    const video = this.forward;
    if (!video.duration || !video.buffered.length) return 0;
    return video.buffered.end(video.buffered.length - 1) / video.duration;
  }

  /** The moment in a copy of the film at which a frame is on screen (the middle of the frame). */
  timeOf(frame, video) {
    const index = video === this.forward ? frame : this.frames - 1 - frame;
    return (index + 0.5) / this.fps;
  }

  /** The frame of the film on screen now, whichever copy is showing it. */
  get frame() {
    const index = Math.floor(this.active.currentTime * this.fps);
    return this.active === this.forward ? index : this.frames - 1 - index;
  }

  /** Plays to the next stop (1) or back to the previous one (-1). Resolves once it is at rest there. */
  async step(direction) {
    const from = this.index;
    const to = from + direction;
    if (to < 0 || to >= this.stops.length) return false;
    const video = direction > 0 ? this.forward : this.backward;
    await this.show(video, this.stops[from]);
    await this.playTo(video, this.timeOf(this.stops[to], video));
    this.index = to;
    return true;
  }

  /** Puts a copy of the film on screen at a frame, in place of the other copy if need be. */
  async show(video, frame) {
    const time = this.timeOf(frame, video);
    if (this.active === video && Math.abs(video.currentTime - time) < 0.5 / this.fps) return;
    await whenReady(video);
    await seek(video, time);
    if (video !== this.active) {
      const previous = this.active;
      video.classList.add('is-on');
      requestAnimationFrame(() => previous.classList.remove('is-on'));
      this.active = video;
    }
  }

  /** Plays at normal speed until just before `target`, then pauses and lands exactly on it. */
  playTo(video, target) {
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(safety);
        video.pause();
        seek(video, target).then(resolve);
      };
      // Pause on the frame before the stop, then step onto the stop itself: a forward move of one
      // frame, which never shows anything beyond it (each stop is a few frames before a cut).
      const watchFrames = 'requestVideoFrameCallback' in video;
      const early = (watchFrames ? 1.6 : 1) / this.fps;
      const check = (now, frame) => {
        if (finished) return;
        const time = frame ? frame.mediaTime : video.currentTime;
        if (time >= target - early || video.ended) finish();
        else if (watchFrames) video.requestVideoFrameCallback(check);
        else requestAnimationFrame(() => check());
      };
      // If playback stalls (a hidden tab, a slow connection), land on the stop regardless.
      const safety = setTimeout(finish, (target - video.currentTime) * 1000 + 4000);
      video.playbackRate = 1;
      video.play().then(
        () => (watchFrames ? video.requestVideoFrameCallback(check) : requestAnimationFrame(() => check())),
        finish, // playing refused (a power-saving mode, say): jump straight to the stop instead
      );
    });
  }
}

function whenReady(video) {
  if (video.readyState >= 2) return Promise.resolve();
  video.preload = 'auto';
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 6000);
    video.addEventListener('loadeddata', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function seek(video, time) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - time) < 1e-3 && !video.seeking) return resolve();
    const timer = setTimeout(resolve, 1500);
    video.addEventListener('seeked', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    video.currentTime = time;
  });
}
