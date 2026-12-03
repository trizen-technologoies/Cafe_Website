/**
 * The live map in the Visit section: MapLibre GL drawing OpenFreeMap's vector tiles, recoloured in
 * Morrow's colours, with 3D buildings and a pin on the café's corner.
 *
 * Nothing for the map downloads with the page. When the section is about a screen away, the
 * library, its CSS and worker, the style and the drawn fallback map all load together. The drawn
 * map (scripts/build_map.py) stays on screen until the live map has loaded and drawn its opening
 * view, then fades away. If WebGL or the tiles are unavailable, the drawn map simply stays.
 *
 * OpenFreeMap needs no key and allows commercial use as long as its credit stays visible, so the
 * attribution control is always shown (compact, bottom right). Never remove or hide it.
 */
import { reducedMotion } from '../lib/motion.js';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

// Morrow is fictional, so its street is too: the café sits on the real corner of Hinde Street and
// Mandeville Place in Marylebone, and the map relabels Hinde Street as Larkspur Row.
const CAFE = { name: 'Morrow', street: '14 Larkspur Row', lngLat: [-0.151298, 51.516948] };
const REAL_STREET = 'Hinde Street';
const FICTIONAL_STREET = 'Larkspur Row';

// The approach point, where the camera starts: Bond Street station's Oxford Street entrance,
// about five minutes' walk away.
const STATION = [-0.149032, 51.514065];

// The camera: London from above, centred between the station and the café, then a tilted
// close-up of the corner once the map is 30% on screen.
const START = { center: midpoint(STATION, CAFE.lngLat), zoom: 12.6, pitch: 0, bearing: 0 };
const END = { center: CAFE.lngLat, zoom: 15.4, pitch: 58, bearing: -24 };
const FLIGHT = { duration: 4200, curve: 1.3 };

// Morrow's colours for the map, matched to the drawn map and the Visit section around it.
const BRAND = {
  background: '#18120e',
  water: '#10171c',
  park: '#1f2419',
  building: '#221b16',
  buildingEdge: '#2c231d',
  buildingSide: '#241d18',
  path: '#2b231d',
  minorRoad: '#3a3129',
  majorRoad: '#5a4d40',
  motorway: '#6a5a49',
  casing: '#241c17',
  rail: '#30281f',
  label: '#b3a897',
  town: '#ddd2bf',
  street: '#8a8073',
  waterLabel: '#617587',
  halo: '#18120e',
  // The accent (brass, #dcbb84) is the pin's, set in main.css with the site's other colours.
};

// Paint colours by layer id. The first rule whose pattern matches a layer wins.
const PAINT = [
  [/^background$/, { 'background-color': BRAND.background }],
  [/^(park|landcover_wood)$/, { 'fill-color': BRAND.park }],
  [/^water$/, { 'fill-color': BRAND.water }],
  [/^waterway$/, { 'line-color': BRAND.water }],
  [/^building$/, { 'fill-color': BRAND.building, 'fill-outline-color': BRAND.buildingEdge }],
  [/^(landuse_residential|landcover_ice_shelf|landcover_glacier|road_area_pier)$/, { 'fill-color': BRAND.background }],
  [/^road_pier$/, { 'line-color': BRAND.background }],
  [/^highway_path$/, { 'line-color': BRAND.path }],
  [/^highway_minor$/, { 'line-color': BRAND.minorRoad }],
  [/_casing$/, { 'line-color': BRAND.casing }],
  [/^highway_major_/, { 'line-color': BRAND.majorRoad }],
  [/^(tunnel_motorway|highway_motorway)_/, { 'line-color': BRAND.motorway }],
  [/^railway.*_dashline$/, { 'line-color': BRAND.background }],
  [/^railway/, { 'line-color': BRAND.rail }],
  [/^label_(town|city|city_capital|village)$/, { 'text-color': BRAND.town, 'text-halo-color': BRAND.halo, 'text-halo-blur': 0 }],
  [/^label_/, { 'text-color': BRAND.label, 'text-halo-color': BRAND.halo, 'text-halo-blur': 0 }],
  [/^highway-name/, { 'text-color': BRAND.street, 'text-halo-color': BRAND.halo, 'text-halo-width': 1.2, 'text-halo-blur': 0 }],
  [/^water/, { 'text-color': BRAND.waterLabel, 'text-halo-color': BRAND.halo }],
];

// Layers a café's map has no use for: airports, borders, road number shields, state and country names.
const HIDDEN = /^aeroway|^airport$|^boundary|shield|^label_(state|country)/;
const SPACED_CAPS = /^label_(town|city|city_capital)$/;

/** Recolours OpenFreeMap's Positron style in Morrow's colours and adds the café's own layers. */
export function restyle(style) {
  for (const layer of style.layers) {
    if (HIDDEN.test(layer.id)) {
      layer.layout = { ...layer.layout, visibility: 'none' };
      continue;
    }
    const rule = PAINT.find(([pattern]) => pattern.test(layer.id));
    if (rule) layer.paint = { ...layer.paint, ...pickPaint(layer.type, rule[1]) };
    if (SPACED_CAPS.test(layer.id)) {
      layer.layout = { ...layer.layout, 'text-transform': 'uppercase', 'text-letter-spacing': 0.2 };
    }
    if (/^highway-name/.test(layer.id) && layer.layout?.['text-field']) {
      const name = layer.layout['text-field'];
      layer.layout = { ...layer.layout, 'text-field': ['case', ['==', ['get', 'name'], REAL_STREET], FICTIONAL_STREET, name] };
    }
  }

  // Buildings rise out of the ground as the camera comes down to street level and tilts.
  const buildings = {
    id: 'building-3d',
    type: 'fill-extrusion',
    source: 'openmaptiles',
    'source-layer': 'building',
    minzoom: 14,
    filter: ['!=', ['get', 'hide_3d'], true],
    paint: {
      'fill-extrusion-color': BRAND.buildingSide,
      'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, ['coalesce', ['get', 'render_height'], 0]],
      'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 14, 0, 15.2, ['coalesce', ['get', 'render_min_height'], 0]],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0, 14.6, 0.94],
    },
  };
  const firstLabel = style.layers.findIndex((layer) => layer.type === 'symbol');
  style.layers.splice(firstLabel, 0, buildings);

  // A warm, low light, so the roofs and sides of the dark buildings read apart.
  style.light = { anchor: 'viewport', color: '#ffe8c6', intensity: 0.6, position: [1.2, 200, 40] };
  return style;
}

// Each rule lists colours for several kinds of layer; a layer keeps only the ones it can use.
function pickPaint(type, paint) {
  const prefix = { background: 'background-', fill: 'fill-', line: 'line-', symbol: 'text-' }[type];
  return Object.fromEntries(Object.entries(paint).filter(([key]) => prefix && key.startsWith(prefix)));
}

function midpoint([lng1, lat1], [lng2, lat2]) {
  return [(lng1 + lng2) / 2, (lat1 + lat2) / 2];
}

/** The café's pin: a small card with its name and street, floating above a dot with a slow pulse. */
function pinElement() {
  const pin = document.createElement('div');
  pin.className = 'pin';
  pin.innerHTML = `<div class="pin__card"><strong>${CAFE.name}</strong><span>${CAFE.street}</span></div>`
    + '<span class="pin__dot"></span>';
  return pin;
}

/**
 * Sets up the map card `holder`, which holds two layers: [data-map-live] for the live map and,
 * over it, [data-map-fallback] for the drawn map.
 *
 * Everything downloads once the card is about a screen away, but both maps are built only once
 * the page has stopped scrolling. Building them is heavy: the drawn map is a large SVG, and the
 * live map's first draws compile its shaders, which can freeze a laptop's built-in graphics for
 * a quarter of a second. A pause like that is invisible while nothing on screen is moving.
 */
export function initMap(holder) {
  const near = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    near.disconnect();
    const drawn = Promise.all(DRAWN_MAP.map((file) => fetch(file).then((response) => response.text())));
    const live = loadLibrary();
    live.catch(() => {}); // reported below, once the page is still
    pageAtRest().then(async () => {
      await drawn.then((files) => showDrawnMap(holder.querySelector('[data-map-fallback]'), files))
        .catch((error) => console.warn('Morrow: the drawn map did not load.', error));
      await nextFrame();
      await pageAtRest();
      await startLiveMap(holder, await live);
    }).catch((error) => {
      console.warn('Morrow: the live map could not start, so the drawn map stays.', error);
      holder.querySelector('[data-map-live]')?.remove();
    });
  }, { rootMargin: '100% 0px' });
  near.observe(holder);
}

// The drawn map: the streets (scripts/build_map.py), then the pin on a layer of its own. The
// second file also draws the walk from Bond Street; main.css hides it, so both maps show only the pin.
const DRAWN_MAP = ['media/map/map.svg', 'media/map/map-route.svg'];

function showDrawnMap(holder, [streets, pin]) {
  holder.innerHTML = streets + pin;
  // Both drawings fill the card the way a photo would, whatever the card's shape.
  holder.querySelectorAll('svg').forEach((svg) => svg.setAttribute('preserveAspectRatio', 'xMidYMid slice'));
}

function loadLibrary() {
  return Promise.all([
    import('maplibre-gl'),
    import('maplibre-gl/dist/maplibre-gl.css'),
    // The library looks for its worker beside its own file, which a bundle moves; point it there.
    import('maplibre-gl/dist/maplibre-gl-worker.mjs?url'),
    fetch(STYLE_URL).then((response) => {
      if (!response.ok) throw new Error(`The map style returned ${response.status}.`);
      return response.json();
    }),
  ]);
}

/** Resolves once the page has gone `ms` milliseconds without scrolling. */
function pageAtRest(ms = 200) {
  return new Promise((resolve) => {
    let timer = setTimeout(done, ms);
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(done, ms);
    };
    function done() {
      removeEventListener('scroll', onScroll);
      resolve();
    }
    addEventListener('scroll', onScroll, { passive: true });
  });
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

async function startLiveMap(holder, [maplibregl, , worker, style]) {
  maplibregl.setWorkerUrl(worker.default);

  const map = new maplibregl.Map({
    container: holder.querySelector('[data-map-live]'),
    style: restyle(style),
    ...(reducedMotion ? END : START),
    maxPitch: 70,
    fadeDuration: 0,
    cooperativeGestures: true,
    attributionControl: false,
    pixelRatio: Math.min(devicePixelRatio, 2),
    validateStyle: import.meta.env.DEV, // checked while building the site; skipped for visitors
    locale: {
      'Map.Title': 'Map: Morrow on Larkspur Row, a five-minute walk from Bond Street station',
      'Marker.Title': `${CAFE.name}, ${CAFE.street}`,
    },
  });
  if (import.meta.env.DEV) window.morrowMap = map;
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  // anchor 'bottom' puts the foot of the dot on the corner; the offset centres the dot there.
  new maplibregl.Marker({ element: pinElement(), anchor: 'bottom', offset: [0, 6] }).setLngLat(CAFE.lngLat).addTo(map);

  map.on('error', (event) => console.warn('Morrow map:', event.error?.message ?? event));
  // Ctrl/⌘ + wheel zooms the map; keep that wheel from also scrolling the page (Lenis).
  holder.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.metaKey) event.stopPropagation();
  }, { passive: true });

  const fallback = holder.querySelector('[data-map-fallback]');
  const show = (live) => {
    holder.classList.toggle('is-live', live);
    if (!live) fallback.hidden = false;
    else if (reducedMotion) fallback.hidden = true; // no fade to wait for
  };
  // Once the drawn map has faded out, take it off the page so its pulse stops running.
  fallback.addEventListener('transitionend', () => {
    if (holder.classList.contains('is-live')) fallback.hidden = true;
  });
  map.on('webglcontextlost', () => show(false));
  map.on('webglcontextrestored', () => show(true));

  // If someone moves the map before it is on screen, leave the camera where they put it.
  let moved = false;
  map.on('movestart', (event) => {
    if (event.originalEvent) moved = true;
  });

  // The pulse runs only while the map is on screen, and the camera flies in once, when 30% is.
  const begin = () => {
    show(true);
    let flown = reducedMotion;
    const watch = new IntersectionObserver(([entry]) => {
      holder.classList.toggle('is-onscreen', entry.isIntersecting);
      if (flown || entry.intersectionRatio < 0.3) return;
      flown = true;
      if (!moved) map.flyTo({ ...END, ...FLIGHT });
    }, { threshold: [0, 0.3] });
    watch.observe(holder);
  };

  map.once('load', async () => {
    // With reduced motion the map opens at the close-up, with no flight.
    if (!reducedMotion) {
      // Rehearse the flight out of sight, under the drawn map: draw the close-up of the corner,
      // then the wide view again. Each view's first draw compiles shaders the other does not use
      // (3D buildings, street names), which can freeze built-in graphics for up to a quarter of a
      // second; done now, nothing moves while it happens, and the flight lands on loaded tiles.
      await pageAtRest();
      await settle(map, END);
      await pageAtRest();
      await settle(map, START);
    }
    begin(); // fade the drawn map out
  });
}

/** Jumps the camera and waits for every tile there to draw (or 6 s, if the tiles are slow). */
function settle(map, camera) {
  map.jumpTo(camera);
  return Promise.race([map.once('idle'), new Promise((resolve) => setTimeout(resolve, 6000))]);
}
