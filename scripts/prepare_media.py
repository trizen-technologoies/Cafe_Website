"""Builds every web-ready media file for the Morrow site.

Sources (never edited):
  media/source/morrow-hero.mp4   the opening film, exactly as downloaded from Gemini
  media/concept/                 ChatGPT stills for the sections
  media/source/map-osm.json      OpenStreetMap data for the Visit map (see scripts/build_map.py)

Output (rebuilt from scratch each run, never edit by hand):
  public/media/hero/    the opening film, forwards and reversed, in two sizes; film.json with the
                        frame of every stop; a still of every stop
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
- It is encoded twice, forwards and reversed, so the site can play it backwards as smoothly as
  forwards, with a keyframe exactly on every stop so it can switch between the two at a stop
  without any wait.
"""

import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, distance_transform_edt, gaussian_filter

import build_map

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "media" / "source" / "morrow-hero.mp4"
CONCEPT = ROOT / "media" / "concept"
OUT = ROOT / "public" / "media"

W, H, FPS = 1920, 1080, 24
FRAME_BYTES = W * H * 3 // 2  # one yuv420p frame

# Where the film comes to rest, as frames. The film cuts at frames 82, 192, 231 and 288; each stop
# is the end of a shot, a few frames before its cut, so coming to rest can never flash the next
# shot. Then the very last frame.
STOPS = [0, 79, 189, 228, 285, 357]

# A square around the sparkle: left, top and size, all even so the colour samples line up.
MARK_X, MARK_Y, MARK = 1680, 840, 120

# The video's own colour tags, kept so the picture looks exactly as delivered.
COLOUR = "setparams=range=tv:colorspace=smpte170m:color_primaries=bt709:color_trc=iec61966-2-1"

# Suffix: width, height, quality (crf) and bitrate ceiling.
SIZES = {"": (1920, 1080, "18", "9M"), "-sm": (1280, 720, "22", "3500k")}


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
    core, edge = shape >= 0.97, (shape > 0.03) & (shape < 0.97)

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

    seam = binary_dilation(edge, iterations=1)

    # What is left after that is a faint outline, the same in every frame: compression smeared the
    # star's edge, and left a dark halo round it over dark backgrounds. Averaged over every frame the
    # picture itself cancels out and only that outline remains, so it can be measured and taken away.
    # It is fainter over bright backgrounds, so it is measured over dark, middling and bright frames.
    clean = np.array([unblend(f, alpha, white, seam, 1.0) for f in Y], np.float32)
    detail = clean - gaussian_filter(clean, (0, 3, 3))
    level = Y.mean((1, 2))
    bounds = np.percentile(level, [0, 33, 66, 100])
    zone = gaussian_filter(binary_dilation(alpha > 0, iterations=4).astype(np.float32), 1.0)
    centres, outlines = [], []
    for low_, high_ in zip(bounds[:-1], bounds[1:]):
        group = (level >= low_) & (level <= high_)
        centres.append(level[group].mean())
        outlines.append(detail[group].mean(0) * zone)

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
    clean = unblend(y[box], mark["alpha"], mark["white"], mark["seam"], 1.0).astype(np.float32)
    y[box] = np.clip(clean - outline_for(mark, level) + 0.5, 0, 255).astype(np.uint8)
    u[cbox] = unblend(u[cbox], mark["calpha"], 128.0, mark["cseam"], 0.7)
    v[cbox] = unblend(v[cbox], mark["calpha"], 128.0, mark["cseam"], 0.7)
    return frame


def encode(raw, count, target, size, reverse):
    width, height, crf, ceiling = SIZES[size]
    keys = sorted({(count - 1 - f) if reverse else f for f in STOPS})
    command = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-vf", f"scale={width}:{height}:flags=lanczos,{COLOUR}", "-an",
        "-c:v", "libx264", "-preset", "slow", "-tune", "film", "-crf", crf, "-maxrate", ceiling, "-bufsize", ceiling,
        "-x264-params", "keyint=48:min-keyint=1",
        # A keyframe on every stop, named by frame number (times would be rounded).
        "-force_key_frames", "expr:" + "+".join(f"eq(n,{k})" for k in keys),
        "-pix_fmt", "yuv420p", "-profile:v", "high", "-movflags", "+faststart", str(target),
    ]
    process = subprocess.Popen(command, stdin=subprocess.PIPE)
    film = np.memmap(raw, np.uint8, "r", shape=(count, FRAME_BYTES))
    for index in (range(count - 1, -1, -1) if reverse else range(count)):
        process.stdin.write(film[index].tobytes())
    process.stdin.close()
    if process.wait():
        raise RuntimeError(f"encoding {target.name} failed")


def still_from_raw(raw, count, index, target, width, quality):
    film = np.memmap(raw, np.uint8, "r", shape=(count, FRAME_BYTES))
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{W}x{H}", "-i", "-",
         "-vf", f"scale={width}:-2:flags=lanczos:in_color_matrix=bt601:in_range=tv", "-frames:v", "1",
         "-c:v", "libwebp", "-quality", str(quality), str(target)],
        input=film[index].tobytes(), check=True)


def build_hero(hero_dir, work):
    print("  measuring the sparkle")
    mark = measure_mark(SOURCE)
    raw = work / "film.yuv"
    count = 0
    with open(raw, "wb") as out:
        for data in frames(SOURCE):
            out.write(remove_mark(data, mark).tobytes())
            count += 1
    print(f"  {count} frames, stops {STOPS}")
    for size in SIZES:
        for reverse in (False, True):
            name = f"film{size}{'-rev' if reverse else ''}.mp4"
            encode(raw, count, hero_dir / name, size, reverse)
            print(f"  {name}: {(hero_dir / name).stat().st_size / 1e6:.1f} MB")
    for index, frame in enumerate(STOPS):
        still_from_raw(raw, count, frame, hero_dir / f"rest-{index}.webp", 1920, 82)
        still_from_raw(raw, count, frame, hero_dir / f"rest-{index}-sm.webp", 1280, 80)
    (hero_dir / "film.json").write_text(json.dumps({"fps": FPS, "frames": count, "stops": STOPS}, indent=2))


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
    with tempfile.TemporaryDirectory() as work:
        build_hero(hero_dir, Path(work))
    print("Stills")
    build_stills(stills_dir)
    print("Map")
    build_map.build(OUT / "map")
    print("Done")


if __name__ == "__main__":
    main()
