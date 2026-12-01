# Morrow

A demo café website that Trizen Technologies uses to pitch cafés and café chains. Morrow is a fictional London café.

## Run it

```
npm install
npm run dev       # work on the site at http://localhost:5174
npm run build     # create the finished site in dist/
npm run preview   # view the finished site
```

## How the opening works

The opening is one short film, used exactly as made: a man comes in out of the rain, the host welcomes him, the coffee is made and set on the table. It follows the scroll over four screens of scrolling: scroll down and it moves forward, stop and it holds, scroll up and it runs backwards. Then the page carries on to the menu.

The film is a sequence of pictures, one per frame, drawn to a canvas (`src/hero/frames.js`). Showing a picture is instant in either direction, where seeking inside a video file is not, so scrubbing stays smooth. Between two frames the canvas blends them, so slow scrolling glides; when the scroll stops, the film settles on a whole frame. Frames load coarse to fine, so the whole film can be scrubbed almost at once and sharpens as it arrives, and only the frames near the current one are decoded, in the background.

The pictures come from the 4K version of the film, in four sets, and each screen gets the largest set it can actually show: full 4K (3840 px) for screens wider than about 2200 device pixels, such as 4K monitors and MacBooks; 1920 px for other computers; 1280 px for small landscape screens; and for phones held upright, a 972 x 1620 upright strip that follows the subject. Sending a screen more pixels than it has would not show more, and would make scrolling heavier. The words over the film, which part of the film each line holds for, and where it sits, are in `COPY` at the top of `src/hero/hero.js`. Which part of each shot to keep in view on a narrow screen (and where the phone strip is cut) is `FOCUS` in `scripts/prepare_media.py`. How many screens the film takes is `--hero-screens` in `src/styles/main.css`. With reduced motion turned on, each line shows a still instead of the moving film.

## Where things live

| Path | What it holds |
| --- | --- |
| `index.html` | All the page content |
| `src/styles/main.css` | Colours, fonts and layout, with the colours and fonts at the top |
| `src/hero/` | The opening: the film player, its stops and words, and the rain and handwriting effects |
| `src/sections/` | The menu, reservations and visit sections |
| `src/data/menu.js` | Dishes, prices, allergens and opening hours |
| `media/source/` | The opening film in 4K (used) and as first downloaded from Gemini in 1080p, and the OpenStreetMap data for the map |
| `media/flow/` | The clips of the earlier opening (no longer used) |
| `media/concept/` | Source stills, kept exactly as they came from ChatGPT |
| `public/media/` | Web-ready media, generated from `media/` |
| `scripts/prepare_media.py` | Builds `public/media/` from the sources |
| `scripts/build_map.py` | Draws the Visit map from the OpenStreetMap data |

## Changing media

Replace `media/source/morrow-hero-4k.mp4` or a file in `media/concept`, then run `npm run media`. This needs ffmpeg, and Python with numpy, Pillow and scipy. It takes about fifteen minutes, most of it saving the 4K pictures. It:

- removes the Gemini sparkle from the corner of the film. Rather than blurring over it, it measures the sparkle's exact transparency from the film itself and reverses the blend, which gives back the picture underneath
- saves every frame as a WebP picture, in four sets: full 4K for large and high-resolution screens, 1920 px for other computers, 1280 px for small landscape screens, and a 972 x 1620 upright strip that follows the subject, for phones held upright. For phones the opening also starts zoomed just past the film's black cinema bars, easing back out as the scene brightens
- writes `film.json`, which tells the site how many frames there are and where the film cuts
- draws the Visit section's map from real OpenStreetMap data for the streets around Bond Street. Morrow is fictional, so Hinde Street is labelled Larkspur Row and the pin sits on its corner; the gold walk from Bond Street station follows the real streets. To change the area or the café's street, see the settings at the top of `scripts/build_map.py`

It rebuilds everything in `public/media` (the favicon sits outside it), so never edit that folder by hand.

With a different film, update `CUTS` and `FOCUS` in `scripts/prepare_media.py` (the first frame of each new shot, and what to keep in view) and `COPY` in `src/hero/hero.js`. The sparkle's position is `MARK_X` and `MARK_Y` in the script.

## Re-skinning for a client

The colours and fonts are set in one block at the top of `src/styles/main.css`. To make the site look like a client's café, change those values, the name in `index.html`, the menu in `src/data/menu.js`, and the media.
