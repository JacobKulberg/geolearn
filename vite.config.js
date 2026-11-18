import { defineConfig } from 'vite';

// The map data is fetched by main.js rather than bundled. Preload it from the
// HTML so its download starts alongside the JS instead of after it (and so the
// service worker sees it as one of the page's assets).
function preloadMapData() {
  let base = '/';
  return {
    name: 'preload-map-data',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const data = Object.values(bundle ?? {}).find(
          (f) => f.type === 'asset' && /^assets\/world-[^/]+\.json$/.test(f.fileName),
        );
        if (!data) throw new Error('preload-map-data: world.json asset not found in bundle');
        return [
          {
            tag: 'link',
            attrs: { rel: 'preload', as: 'fetch', href: base + data.fileName, crossorigin: '' },
            injectTo: 'head',
          },
        ];
      },
    },
  };
}

export default defineConfig({
  plugins: [preloadMapData()],
});
