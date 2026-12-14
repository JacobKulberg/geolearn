import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { defineConfig } from 'vite';

// The map data, flags and province lines are fetched rather than bundled, and
// preloaded from the HTML so their downloads start alongside the JS (and so the
// service worker sees them as the page's assets). The loading screen in
// index.html streams each one from its link (id="<name>-data", with the
// uncompressed size in data-bytes) to show the download's progress. The map
// comes first; flags, the biggest by far, last.
const DATA = [
  { name: 'world', priority: 'high' },
  { name: 'admin', priority: 'auto' },
  { name: 'flags', priority: 'low' },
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
        return DATA.map(({ name, priority }) => {
          const file = Object.values(bundle ?? {}).find(
            (f) => f.type === 'asset' && f.fileName.startsWith(`assets/${name}-`) && f.fileName.endsWith('.json'),
          );
          if (!file) throw new Error(`preload-data: ${name}.json asset not found in bundle`);
          return {
            tag: 'link',
            attrs: {
              rel: 'preload',
              as: 'fetch',
              href: base + file.fileName,
              crossorigin: '',
              fetchpriority: priority,
              id: `${name}-data`,
              // Uncompressed size: what a streamed read of the body counts up to.
              'data-bytes': String(Buffer.byteLength(file.source)),
            },
            injectTo: 'head',
          };
        });
      },
    },
  };
}

// / and /learn/ (Learn) and /explore/ (Explore) are the same page in two
// states, so each URL can be opened directly or reloaded: the build writes a
// copy of index.html to learn/index.html and explore/index.html. Dev and
// preview serve index.html there anyway (SPA fallback); they just need /learn
// and /explore sent on to /learn/ and /explore/, as static hosts do.
const ROUTES = ['learn', 'explore'];
function viewRoutes() {
  const redirect = (req, res, next) => {
    const [path, query] = req.url.split(/\?(.*)/s);
    if (!ROUTES.some((r) => path.endsWith(`/${r}`))) return next();
    res.statusCode = 301;
    res.setHeader('Location', `${path}/${query ? `?${query}` : ''}`);
    res.end();
  };
  return {
    name: 'view-routes',
    configureServer: (server) => void server.middlewares.use(redirect),
    configurePreviewServer: (server) => void server.middlewares.use(redirect),
    async writeBundle({ dir }) {
      for (const r of ROUTES) {
        await mkdir(join(dir, r), { recursive: true });
        await copyFile(join(dir, 'index.html'), join(dir, r, 'index.html'));
      }
    },
  };
}

export default defineConfig({
  plugins: [preloadData(), viewRoutes()],
  server: {
    watch: {
      // The detail and province tiles (~23,000 files in public/, ~5,500 more
      // copied into dist/) only change when `npm run data` regenerates them.
      // Watching them made the dev server take 40+ seconds on Windows to
      // answer its first request; restart it after regenerating instead.
      ignored: ['**/public/detail/**', '**/public/admin/**', '**/dist/**', '**/.cache/**'],
    },
  },
});
