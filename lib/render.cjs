/**
 * Renders with the project's own Remotion, so versions always match. The project is bundled once
 * per run (public/ is linked, not copied) and the bundle is deleted when the run ends.
 */
const fs = require('fs');
const path = require('path');
const {spawnSync} = require('child_process');
const {fill, outFile} = require('./config.cjs');

const newest = (p) => {
  const s = fs.statSync(p, {throwIfNoEntry: false});
  if (!s) return 0;
  if (!s.isDirectory()) return s.mtimeMs;
  return Math.max(0, ...fs.readdirSync(p).filter((n) => n !== '.DS_Store' && !n.endsWith('.md')).map((n) => newest(path.join(p, n))));
};

const createRenderer = (c, log) => {
  const need = (n) => require(require.resolve(n, {paths: [c.root, path.join(c.root, 'node_modules/@remotion/cli')]}));
  const remotion = () => need('@remotion/renderer');
  let bundled, tmpDir;
  const removeBundle = () => {
    if (!tmpDir) return;
    const pub = path.join(tmpDir, 'public');
    if (fs.lstatSync(pub, {throwIfNoEntry: false})?.isSymbolicLink()) fs.unlinkSync(pub); // the link only, never the real public/
    fs.rmSync(tmpDir, {recursive: true, force: true});
    tmpDir = undefined;
  };
  process.on('exit', removeBundle);
  const bundle = () => (bundled ??= (log('Preparing the project for rendering...'), need('@remotion/bundler').bundle({
    entryPoint: path.join(c.root, c.render.entry), symlinkPublicDir: true, onDirectoryCreated: (d) => { tmpDir = d; },
  })));

  const files = (id, f) => ({video: outFile(c, id, f.video), thumbnail: f.thumbnailFile && outFile(c, id, f.thumbnailFile)});
  const seconds = async (file) => (await remotion().getVideoMetadata(file)).durationInSeconds;

  /** makes the video and thumbnail of one format, unless up-to-date files are already there */
  const render = async (id, fmt, {frames} = {}) => {
    const f = c.formats[fmt];
    const out = files(id, f);
    const source = Math.max(...[path.join(c.videosDir, id), path.join('public', id), ...c.sourceDirs].map((d) => newest(path.join(c.root, d))));
    const ok = (p) => (fs.statSync(p, {throwIfNoEntry: false})?.mtimeMs ?? 0) > source;
    if (!frames && ok(out.video) && (!out.thumbnail || ok(out.thumbnail))) {
      log(`  ${fmt}: already rendered`);
      return out;
    }
    const audio = (c.audio?.files ?? []).map((n) => path.join(c.root, 'public', id, n));
    const made = audio.filter((p) => !fs.existsSync(p));
    const target = frames ? out.video.replace(/\.mp4$/, '-test.mp4') : out.video;
    const partial = target.replace(/\.mp4$/, '.partial.mp4'); // a stopped render never looks finished
    try {
      if (made.length) {
        const [cmd, ...args] = c.audio.command.map((a) => fill(a, id));
        if (spawnSync(cmd, args, {cwd: c.root, stdio: 'inherit'}).status !== 0) throw new Error(`${id}: making the music failed`);
      }
      const serveUrl = await bundle();
      const {renderMedia, renderStill, selectComposition} = remotion();
      fs.mkdirSync(path.dirname(target), {recursive: true});
      const composition = await selectComposition({serveUrl, id: fill(f.composition, id), inputProps: {}});
      let shown = 0;
      const t0 = Date.now();
      await renderMedia({
        serveUrl, composition, codec: 'h264', crf: c.render.crf, imageFormat: 'jpeg', outputLocation: partial, inputProps: {}, frameRange: frames ?? null,
        ...(c.render.concurrency && {concurrency: c.render.concurrency}),
        onProgress: ({progress}) => {
          const p = Math.floor(progress * 4) * 25;
          if (p > shown && p < 100) log(`  ${fmt}: ${(shown = p)}%`);
        },
      });
      const want = (frames ? frames[1] - frames[0] + 1 : composition.durationInFrames) / composition.fps;
      const got = await seconds(partial);
      if (Math.abs(got - want) > 1) throw new Error(`${id} ${fmt}: the rendered video is ${got}s long, expected ${want}s`);
      if (f.thumbnail) {
        const still = await selectComposition({serveUrl, id: fill(f.thumbnail, id), inputProps: {}});
        await renderStill({serveUrl, composition: still, output: out.thumbnail, imageFormat: /\.png$/.test(out.thumbnail) ? 'png' : 'jpeg', scale: f.thumbnailScale ?? 1, inputProps: {}});
      }
      fs.renameSync(partial, target);
      log(`  ${fmt}: rendered in ${((Date.now() - t0) / 60e3).toFixed(1)} min`);
    } finally {
      fs.rmSync(partial, {force: true});
      for (const p of made) fs.rmSync(p, {force: true}); // only the music made just now
    }
    return {...out, video: target};
  };
  return {render, files, seconds};
};

module.exports = {createRenderer};
