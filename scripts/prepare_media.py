"""Builds every web-ready media file for the Morrow site.

Sources (never edited):
  media/source/morrow-hero-4k.mp4  the opening film in 4K (3840x2160), as supplied; this is used
  media/source/morrow-hero.mp4     the same film as first downloaded from Gemini, in 1080p (kept
                                   for reference)
  media/concept/                 ChatGPT stills for the sections
  media/source/map-osm.json      OpenStreetMap data for the Visit map (see scripts/build_map.py)

Output (rebuilt from scratch each run, never edit by hand):
  public/media/hero/    the opening film as a sequence of pictures, one per frame: frames-4k/ at
                        full 4K for screens that can show it, frames/ at 1920 for other computers,
                        frames-sm/ smaller for small landscape screens, and frames-tall/ an upright
                        strip that follows the subject, for phones held upright; film.json
                        describing them
  public/media/stills/  section photos
  public/media/map/     the Visit section's map: the streets, and the walk and pin above them

Needs ffmpeg on the PATH, and Python with numpy, Pillow and scipy.
Run with:  npm run media

The opening film
----------------
The film is used exactly as made: every frame, in order, uncut. Two things are done to it.

- The Gemini sparkle in the bottom-right corner is removed. It is a white star laid over the
  picture at about a quarter opacity, so rather than blurring over it, its exact opacity is
  measured from the film itself (the inside of the star against the picture just around it, across
  every frame) and the blend is reversed, which gives back the picture that was underneath. Only
  the star's soft one- or two-pixel edge, which compression smeared, is rebuilt from the pixels on
  either side of it. This is done on the video's own brightness and colour planes, each at its own
  resolution, so no colour fringe is left.
- It is saved as one picture per frame. The site draws whichever frame matches the scroll
  position, which is instant in either direction, where seeking inside a video file is not (that
  is what makes scrubbed video stutter).
"""

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter, label

import build_map

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "media" / "source" / "morrow-hero-4k.mp4"
CONCEPT = ROOT / "media" / "concept"
OUT = ROOT / "public" / "media"

W, H, FPS = 3840, 2160, 24
FRAME_BYTES = W * H * 3 // 2  # one yuv420p frame
# The 4K film's colours are BT.709, limited range. WebP pictures use BT.601, so they are converted.
COLOURS = "in_color_matrix=bt709:in_range=tv:out_color_matrix=bt601:out_range=tv"

# The first frame of each new shot. The site never blends two frames across one of these.
CUTS = [82, 192, 231, 288]

# A square around the sparkle: left, top and size, all even so the colour samples line up.
MARK_X, MARK_Y, MARK = 3360, 1680, 240
# How far either side of the star's outline its edge is rebuilt from the picture around it, and how
# widely that picture is sampled, in pixels of this film (the 4K upscale softened the edge to about
# twice the width it had in 1080p).
SEAM_REACH, SEAM_SIGMA = 2, 1.5

# Which part of the picture to keep in view on a screen narrower than the film, as a fraction of the
# film's width, at these frames (in between, it moves smoothly from one to the next).
FOCUS = [
    [0, 0.5], [81, 0.47],
    [82, 0.56], [150, 0.56], [191, 0.47],
    [192, 0.55], [230, 0.55],
    [231, 0.58], [287, 0.58],
    [288, 0.5], [357, 0.5],
]

# Suffix: frame width and height, and WebP quality. Each screen gets the largest set it can show
# (see filmSize() in src/hero/frames.js): full 4K for screens over about 2200 pixels across, 1920
# for other computers. A "strip" cuts an upright strip from the film's height, centred on FOCUS, so a
# phone held upright gets a sharp picture instead of a corner of a wide one stretched to fit.
SIZES = {
    "-4k": ("whole", 3840, 2160, 64),
    "": ("whole", 1920, 1080, 70),
    "-sm": ("whole", 1280, 720, 64),
    "-tall": ("strip", 972, 1620, 66),
}


# The film opens with black cinema bars (its first 19 frames), then the picture fills in behind them
# as it brightens. On a computer the bars mostly fall outside the screen, but a phone's upright strip
# keeps the film's full height and would show them as thick black bands, so the strip starts zoomed
# just past them and eases back out to the whole picture as the scene brightens.
OPENING_ZOOM = 1.25        # enough to put the bars (206 px top and bottom) out of the strip
OPENING_BARS_END = 18      # the last frame with bars
OPENING_EASE_END = 48      # by here the strip shows the whole height again


def opening_zoom(frame):
    if frame <= OPENING_BARS_END:
        return OPENING_ZOOM
    if frame >= OPENING_EASE_END:
        return 1.0
    t = (frame - OPENING_BARS_END) / (OPENING_EASE_END - OPENING_BARS_END)
    return OPENING_ZOOM + (1.0 - OPENING_ZOOM) * t * t * (3 - 2 * t)


def focus_at(frame):
    for (f0, v0), (f1, v1) in zip(FOCUS, FOCUS[1:]):
        if frame <= f1:
            return v1 if f1 - f0 <= 1 else v0 + (v1 - v0) * max(0, frame - f0) / (f1 - f0)
    return FOCUS[-1][1]


def ffmpeg(*args, **kwargs):
    return subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True, **kwargs)


def frames(video):
    """Yields every frame of a video as raw yuv420p bytes."""
    process = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(video), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"],
                               stdout=subprocess.PIPE)
    while True:
        data = process.stdout.read(FRAME_BYTES)
        if len(data) < FRAME_BYTES:
            break
        yield data
    process.wait()


def planes(data):
    """Views of the brightness and two colour planes of one frame."""
    flat = np.frombuffer(data, np.uint8) if isinstance(data, bytes) else data
    y = flat[: W * H].reshape(H, W)
    u = flat[W * H: W * H * 5 // 4].reshape(H // 2, W // 2)
    v = flat[W * H * 5 // 4:].reshape(H // 2, W // 2)
    return y, u, v


def regress(inside, outside):
    """Fits inside = (1 - opacity) * outside + opacity * colour across frames."""
    slope, offset = np.linalg.lstsq(np.vstack([outside, np.ones_like(outside)]).T, inside, rcond=None)[0]
    opacity = 1 - slope
    return opacity, offset / opacity


def measure_mark(video):
    """Measures the sparkle: its shape, its opacity pixel by pixel, and its white level."""
    ys, cs = [], []
    for data in frames(video):
        y, u, v = planes(data)
        ys.append(y[MARK_Y:MARK_Y + MARK, MARK_X:MARK_X + MARK])
        c = MARK // 2
        cs.append(np.stack([u[MARK_Y // 2:MARK_Y // 2 + c, MARK_X // 2:MARK_X // 2 + c],
                            v[MARK_Y // 2:MARK_Y // 2 + c, MARK_X // 2:MARK_X // 2 + c]]))
    Y = np.array(ys, np.float32)
    C = np.array(cs, np.float32)

    # In the darkest moment behind each pixel, almost all that shows is the star itself.
    low = Y.min(0)
    floor = np.median(np.concatenate([low[:10].ravel(), low[-10:].ravel()]))
    top = np.median(low[MARK // 2 - 10:MARK // 2 + 10, MARK // 2 - 10:MARK // 2 + 10])
    shape = np.clip((low - floor) / (top - floor), 0, 1)
    # The star itself (the largest bright shape), and its soft edge: a thin band either side of its
    # outline. Away from the star, faint patches that happen to stay a little bright in every frame
    # are not the star and are left alone.
    regions, _ = label(shape > 0.5)
    star = regions == np.argmax(np.bincount(regions.ravel())[1:]) + 1
    reach = 2.5 * W / 1920
    band = (distance_transform_edt(~star) <= reach) & (distance_transform_edt(star) <= reach)
    shape = np.where(star | band, shape, 0)
    core, edge = (shape >= 0.97) & star, (shape > 0.03) & (shape < 0.97) & band

    # Opacity and white level: the inside of the star near its edge against the picture just outside.
    outside = distance_transform_edt(shape < 0.03)
    inside = distance_transform_edt(core)
    ring = (shape < 0.03) & (outside > 1.5) & (outside < 8)
    near = core & (inside > 1.5) & (inside < 8)
    opacity, white = regress(Y[:, near].mean(1), Y[:, ring].mean(1))

    # The soft edge, pixel by pixel: which opacity makes each pixel agree with its blurred surroundings.
    alpha = opacity * shape
    zone = binary_dilation(edge, iterations=2)
    for _ in range(4):
        clean = (Y - alpha * white) / (1 - alpha)
        around = gaussian_filter(clean, (0, 2.0, 2.0))
        fit = ((Y - around) * (white - around)).sum(0) / ((white - around) ** 2).sum(0)
        alpha = np.where(core, opacity, np.where(zone, np.clip(fit, 0, 0.5), 0))

    # Colour: the star is white, so it pulls colour towards neutral grey (128), at half resolution.
    half = MARK // 2
    cshape = shape.reshape(half, 2, half, 2).mean((1, 3))
    cout = distance_transform_edt(cshape < 0.03)
    cring, ccore = (cshape < 0.03) & (cout > 1) & (cout < 4), cshape > 0.97
    colour_opacity = np.mean([regress(C[:, k][:, ccore].mean(1), C[:, k][:, cring].mean(1))[0] for k in (0, 1)])
    calpha = np.clip(alpha.reshape(half, 2, half, 2).mean((1, 3)) * colour_opacity / opacity, 0, 0.5)

    seam = binary_dilation(edge, iterations=SEAM_REACH)

    # What is left after that is faint but the same in every frame: compression smeared the star's
    # edge, and (in the 4K version) the upscaler changed how the star blends over very dark pictures.
    # So for every frame, compare the cleaned picture with what the picture around the star suggests
    # should be there (filled in from outside the star). Averaged over many frames the picture itself
    # cancels out and only the leftover remains, so it can be measured and taken away. It depends on
    # how bright the picture is, so it is measured separately for darker and brighter frames.
    clean = np.array([unblend(f, alpha, white, seam, SEAM_SIGMA) for f in Y], np.float32)
    outside_star = (~binary_dilation(alpha > 0, iterations=3)).astype(np.float32)
    sigma = 6 * W / 1920
    around = gaussian_filter(clean * outside_star, (0, sigma, sigma)) / np.maximum(gaussian_filter(outside_star, sigma), 1e-3)
    leftover = clean - around
    level = Y.mean((1, 2))
    bounds = np.percentile(level, np.linspace(0, 100, 7))
    zone = gaussian_filter(binary_dilation(alpha > 0, iterations=4).astype(np.float32), 1.0)
    centres, outlines = [], []
    for low_, high_ in zip(bounds[:-1], bounds[1:]):
        group = (level >= low_) & (level <= high_)
        centres.append(level[group].mean())
        outlines.append(leftover[group].mean(0) * zone)

    print(f"  sparkle: opacity {opacity:.3f} (colour {colour_opacity:.3f}), white level {white:.0f}")
    return {"alpha": alpha, "white": white, "calpha": calpha, "seam": seam, "cseam": seam.reshape(half, 2, half, 2).any((1, 3)),
            "centres": np.array(centres), "outlines": np.array(outlines)}


def outline_for(mark, level):
    """The leftover outline for a frame of this brightness, between the measured ones."""
    centres, outlines = mark["centres"], mark["outlines"]
    if level <= centres[0]:
        return outlines[0]
    if level >= centres[-1]:
        return outlines[-1]
    i = int(np.searchsorted(centres, level)) - 1
    t = (level - centres[i]) / (centres[i + 1] - centres[i])
    return outlines[i] * (1 - t) + outlines[i + 1] * t


def unblend(plane, alpha, white, seam, sigma):
    """Reverses the star's blend, then rebuilds its thin edge from the pixels either side of it."""
    clean = (plane.astype(np.float32) - alpha * white) / (1 - alpha)
    keep = (~seam).astype(np.float32)
    filled = gaussian_filter(clean * keep, sigma) / np.maximum(gaussian_filter(keep, sigma), 1e-6)
    return np.clip(np.where(seam, filled, clean) + 0.5, 0, 255).astype(np.uint8)


def remove_mark(data, mark):
    frame = np.frombuffer(data, np.uint8).copy()
    y, u, v = planes(frame)
    box = (slice(MARK_Y, MARK_Y + MARK), slice(MARK_X, MARK_X + MARK))
    cbox = (slice(MARK_Y // 2, (MARK_Y + MARK) // 2), slice(MARK_X // 2, (MARK_X + MARK) // 2))
    level = float(y[box].mean())
    clean = unblend(y[box], mark["alpha"], mark["white"], mark["seam"], SEAM_SIGMA).astype(np.float32)
    y[box] = np.clip(clean - outline_for(mark, level) + 0.5, 0, 255).astype(np.uint8)
    u[cbox] = unblend(u[cbox], mark["calpha"], 128.0, mark["cseam"], SEAM_SIGMA / 2)
    v[cbox] = unblend(v[cbox], mark["calpha"], 128.0, mark["cseam"], SEAM_SIGMA / 2)
    return frame


def resample(plane, box, size):
    """Enlarges one region of a picture plane (a box in fractional pixels) to `size`."""
    return np.asarray(Image.fromarray(np.ascontiguousarray(plane)).resize(size, Image.LANCZOS, box=box))


def export_frames(film, folder, size):
    """Saves every frame of the cleaned film as a numbered WebP picture: 0000.webp, 0001.webp..."""
    kind, width, height, quality = SIZES[size]
    folder.mkdir(parents=True, exist_ok=True)
    source = f"{width}x{height}" if kind == "strip" else f"{W}x{H}"
    command = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", source, "-r", str(FPS), "-i", "-",
        "-vf", f"scale={width}:{height}:flags=lanczos:{COLOURS}",
        "-c:v", "libwebp", "-quality", str(quality), "-compression_level", "5",
        "-start_number", "0", str(folder / "%04d.webp"),
    ]
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    count = 0
    for index, frame in enumerate(film):
        if kind == "strip":
            # The region of the film the strip shows: the film's height (less, while the opening
            # zooms past its black bars), the strip's shape, centred on what to keep in view.
            y, u, v = planes(frame)
            ch = H / opening_zoom(index)
            cw = ch * width / height
            left = min(max(focus_at(index) * W - cw / 2, 0), W - cw)
            top = (H - ch) / 2
            half = (left / 2, top / 2, (left + cw) / 2, (top + ch) / 2)
            strip = [resample(y, (left, top, left + cw, top + ch), (width, height)),
                     resample(u, half, (width // 2, height // 2)), resample(v, half, (width // 2, height // 2))]
            process.stdin.write(b"".join(np.ascontiguousarray(plane).tobytes() for plane in strip))
        else:
            process.stdin.write(frame.tobytes())
        count += 1
    process.stdin.close()
    if process.wait():
        raise RuntimeError(f"saving the frames for {folder.name} failed")
    return count


def cleaned(mark):
    """The film's frames, one at a time, with the sparkle taken out. (A 4K film is 4.5 GB as raw
    frames, so it is decoded again for each set of pictures rather than kept.)"""
    for data in frames(SOURCE):
        yield remove_mark(data, mark)


def build_hero(hero_dir):
    print("  measuring the sparkle")
    mark = measure_mark(SOURCE)
    count = 0
    for size, (_, width, height, _) in SIZES.items():
        folder = hero_dir / f"frames{size}"
        count = export_frames(cleaned(mark), folder, size)
        total = sum(f.stat().st_size for f in folder.iterdir())
        print(f"  frames{size}: {count} frames, {width}x{height}, {total / 1e6:.1f} MB")
    (hero_dir / "film.json").write_text(json.dumps({
        "fps": FPS,
        "frames": count,
        "cuts": CUTS,
        "sizes": {size: [width, height] for size, (_, width, height, _) in SIZES.items()},
        "focus": FOCUS,
    }, indent=2))


def still(source, target, width, quality=82):
    ffmpeg("-i", source, "-vf", f"scale={width}:-2", "-c:v", "libwebp", "-quality", quality, target)


def build_stills(stills_dir):
    for name in ["m1-exterior", "m2-interior", "m3-detail", "07-book", "09-table", "06-reception"]:
        still(CONCEPT / f"{name}.png", stills_dir / f"{name}.webp", 1536)
        still(CONCEPT / f"{name}.png", stills_dir / f"{name}-sm.webp", 900, 78)


def empty(folder):
    """Empties a folder (rather than deleting it, which Windows refuses while it is open somewhere)."""
    folder.mkdir(parents=True, exist_ok=True)
    for item in folder.iterdir():
        if item.is_dir():
            empty(item)
            try:
                item.rmdir()
            except OSError:
                pass  # in use somewhere: leave the empty folder
        else:
            item.unlink()


def main():
    empty(OUT)
    hero_dir, stills_dir = OUT / "hero", OUT / "stills"
    for folder in (hero_dir, stills_dir):
        folder.mkdir(parents=True, exist_ok=True)
    print("Hero film")
    build_hero(hero_dir)
    print("Stills")
    build_stills(stills_dir)
    print("Map")
    build_map.build(OUT / "map")
    print("Done")


if __name__ == "__main__":
    main()
