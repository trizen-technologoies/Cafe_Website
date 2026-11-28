import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource-variable/newsreader/opsz.css';
import '@fontsource-variable/newsreader/opsz-italic.css';
import '@fontsource-variable/inter-tight/wght.css';
import '@fontsource/la-belle-aurore/400.css';
import './styles/main.css';

import { filmGrain } from './hero/fx.js';
import { Hero } from './hero/hero.js';
import { ScrollTrigger, fontsReady, lockScroll, startSmoothScroll } from './lib/motion.js';
import { initMenu } from './sections/menu.js';
import { initReserve } from './sections/reserve.js';
import { initVisit } from './sections/visit.js';
import { initClosingRain, initEdition, initFooter, initLinks, initMagnetic, initNav, initReveals, initSheet } from './ui/ui.js';

async function start() {
  scrollTo(0, 0);
  startSmoothScroll();
  lockScroll(true);
  // film.json describes the opening film's frames (how many, where it cuts); `npm run media` writes it.
  const plan = await fetch('media/hero/film.json').then((response) => response.json());
  const hero = new Hero(document.querySelector('[data-hero]'), plan);
  if (import.meta.env.DEV) window.morrow = hero;
  await fontsReady();

  filmGrain();
  initEdition();
  initMenu(document.querySelector('#menu'));
  initReserve(document.querySelector('#reserve'));
  initVisit(document.querySelector('#visit'));
  initSheet();
  initLinks();
  initNav();
  initMagnetic();
  initReveals();
  initFooter();
  initClosingRain();
  ScrollTrigger.refresh();

  await hero.intro(document.querySelector('[data-intro]'));
  lockScroll(false);
  ScrollTrigger.refresh();
}

start();
