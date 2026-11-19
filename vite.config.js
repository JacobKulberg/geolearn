import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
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

// / (the home page) and /globe/ are the same page in two states, so the
// globe's URL can be opened directly or reloaded: the build writes a copy of
// index.html to globe/index.html. Dev and preview serve index.html there
// anyway (SPA fallback); they just need /globe sent on to /globe/, as static
// hosts do.
function globeRoute() {
  const redirect = (req, res, next) => {
    const [path, query] = req.url.split(/\?(.*)/s);
    if (!path.endsWith('/globe')) return next();
    res.statusCode = 301;
    res.setHeader('Location', `${path}/${query ? `?${query}` : ''}`);
    res.end();
  };
  return {
    name: 'globe-route',
    configureServer: (server) => void server.middlewares.use(redirect),
    configurePreviewServer: (server) => void server.middlewares.use(redirect),
    async writeBundle({ dir }) {
      await mkdir(join(dir, 'globe'), { recursive: true });
      await copyFile(join(dir, 'index.html'), join(dir, 'globe', 'index.html'));
    },
  };
}

export default defineConfig({
  plugins: [preloadData(), globeRoute()],
});
