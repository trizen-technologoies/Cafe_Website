import { defineConfig } from 'vite';

export default defineConfig({
  // Relative paths let the built site run from any host or sub-folder.
  base: './',
  // The map library (about 1.1 MB) is its own chunk, loaded only as the Visit section nears.
  build: { chunkSizeWarningLimit: 1200 },
  server: { port: 5174, strictPort: false },
  preview: { port: 4174, strictPort: false },
});
