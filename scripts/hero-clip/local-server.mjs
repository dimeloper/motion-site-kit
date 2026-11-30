import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const modules = fileURLToPath(new URL('./node_modules', import.meta.url));

/** Local test server. Pages under docs/ self-host their libraries in docs/vendor
 * and are served exactly as committed. A page that still names the CDN, such as
 * the unvendored template, gets the matching pinned npm files under /__modules/.
 * holdFrames() parks frame-ladder responses until releaseFrames(), so a test can
 * act while the hero is still preloading in browsers without request interception.
 */
export async function startLocalServer(docs, { host = '127.0.0.1', publicHost = host } = {}) {
  let holding = false;
  const held = [];
  const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html',
    '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.avif': 'image/avif',
    '.webp': 'image/webp', '.woff2': 'font/woff2', '.glb': 'model/gltf-binary' };
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (holding && /^\/frames\/\d+\//.test(pathname)) {
        await new Promise(resolve => held.push(resolve));
      }
      const vendor = pathname.startsWith('/__modules/');
      const base = vendor ? modules : docs;
      const path = resolve(base, '.' + (vendor ? pathname.slice(10) : pathname.endsWith('/') ? pathname + 'index.html' : pathname));
      if (!path.startsWith(base + sep)) { res.writeHead(403).end(); return; }
      let content = await readFile(path);
      if (extname(path) === '.html') {
        content = content.toString()
          .replaceAll('https://esm.sh/gsap@3.15.0/ScrollTrigger', '/__modules/gsap/ScrollTrigger.js')
          .replaceAll('https://esm.sh/gsap@3.15.0', '/__modules/gsap/index.js')
          .replaceAll('https://esm.sh/lenis@1.3.26', '/__modules/lenis/dist/lenis.mjs')
          .replaceAll('https://esm.sh/three@0.170.0/examples/jsm/', '/__modules/three/examples/jsm/')
          .replaceAll('https://esm.sh/three@0.170.0', '/__modules/three/build/three.module.js');
      }
      res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream' });
      res.end(content);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, host, resolve));
  const url = `http://${publicHost}:${server.address().port}`;
  return {
    server,
    url,
    holdFrames() { holding = true; },
    releaseFrames() { holding = false; held.splice(0).forEach(resolve => resolve()); },
  };
}
