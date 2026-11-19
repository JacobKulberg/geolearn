import { defineConfig } from 'vite';

// The map data, flags and province lines are fetched by main.js rather than
// bundled. Preload them from the HTML so their downloads start alongside the
// JS instead of after it (and so the service worker sees them as the page's
// assets). Flags and provinces come at low priority, behind everything the
// first paint needs.
const PRELOADS = [
  { name: 'world', priority: 'high' },
  { name: 'flags', priority: 'low' },
  { name: 'admin', priority: 'low' },
];

function preloadData() {
  let base = '/';
  return {
    name: 'preload-data',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        return PRELOADS.map(({ name, priority }) => {
          const file = Object.values(bundle ?? {}).find(
            (f) => f.type === 'asset' && f.fileName.startsWith(`assets/${name}-`) && f.fileName.endsWith('.json'),
          );
          if (!file) throw new Error(`preload-data: ${name}.json asset not found in bundle`);
          return {
            tag: 'link',
            attrs: { rel: 'preload', as: 'fetch', href: base + file.fileName, crossorigin: '', fetchpriority: priority },
            injectTo: 'head',
          };
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [preloadData()],
});
