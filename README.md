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

The opening is one screen and one short film: a man comes in out of the rain, the host welcomes him, the coffee is made and set on the table. The film is used exactly as made, uncut.

It moves on one part at a time. Each flick of the wheel (or swipe, or arrow key) plays the film at normal speed to its next stop, where a line of text appears; flicking back plays it backwards to the previous stop, using a reversed copy of the film so it is just as smooth. Flicks made while a part is playing are ignored. After the last stop, the next flick carries on down the page, and scrolling back up to the top hands the scroll back to the film.

The stops are listed in `STOPS` in `scripts/prepare_media.py` (frames of the film), and the words at each stop, and where they sit, in `COPY` at the top of `src/hero/hero.js`. On a phone the film is wider than the screen, so `FOCUS` in the same file says which part of each shot to keep in view. With reduced motion turned on, each stop is shown as a still instead.

## Where things live

| Path | What it holds |
| --- | --- |
| `index.html` | All the page content |
| `src/styles/main.css` | Colours, fonts and layout, with the colours and fonts at the top |
| `src/hero/` | The opening: the film player, its stops and words, and the rain and handwriting effects |
| `src/sections/` | The menu, reservations and visit sections |
| `src/data/menu.js` | Dishes, prices, allergens and opening hours |
| `media/source/` | The opening film, kept exactly as it came from Gemini, and the OpenStreetMap data for the map |
| `media/flow/` | The clips of the earlier opening (no longer used) |
| `media/concept/` | Source stills, kept exactly as they came from ChatGPT |
| `public/media/` | Web-ready media, generated from `media/` |
| `scripts/prepare_media.py` | Builds `public/media/` from the sources |
| `scripts/build_map.py` | Draws the Visit map from the OpenStreetMap data |

## Changing media

Replace `media/source/morrow-hero.mp4` or a file in `media/concept`, then run `npm run media`. This needs ffmpeg, and Python with numpy, Pillow and scipy. It takes about two minutes. It:

- removes the Gemini sparkle from the corner of the film. Rather than blurring over it, it measures the sparkle's exact transparency from the film itself and reverses the blend, which gives back the picture underneath
- writes the film forwards and reversed, in two sizes, with a keyframe on every stop so it can stop and turn round without a wait
- saves a still of every stop, used while the film loads and with reduced motion
- writes `film.json`, which tells the site where each stop falls
- draws the Visit section's map from real OpenStreetMap data for the streets around Bond Street. Morrow is fictional, so Hinde Street is labelled Larkspur Row and the pin sits on its corner; the gold walk from Bond Street station follows the real streets. To change the area or the café's street, see the settings at the top of `scripts/build_map.py`

It rebuilds everything in `public/media` (the favicon sits outside it), so never edit that folder by hand.

With a different film, update `STOPS` in `scripts/prepare_media.py` (end each part a few frames before a cut, so stopping never flashes the next shot) and `COPY` and `FOCUS` in `src/hero/hero.js`. The sparkle's position is `MARK_X` and `MARK_Y` in the script.

## Re-skinning for a client

The colours and fonts are set in one block at the top of `src/styles/main.css`. To make the site look like a client's café, change those values, the name in `index.html`, the menu in `src/data/menu.js`, and the media.
