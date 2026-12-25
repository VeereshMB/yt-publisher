/**
 * <project>/publish-state.json remembers what was uploaded, so nothing goes up twice.
 * Keep it (commit it to git): it holds only video ids, titles and dates, no logins.
 */
const fs = require('fs');
const path = require('path');

const writeJson = (file, data, mode) => {
  fs.mkdirSync(path.dirname(file), {recursive: true, ...(mode ? {mode: 0o700} : {})});
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', mode ? {mode} : undefined);
  fs.renameSync(tmp, file); // a crash can never leave half a file
};

const loadState = (c) => {
  const file = path.join(c.root, 'publish-state.json');
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {version: 1, videos: {}};
  return {
    data,
    save: () => writeJson(file, data),
    video: (id) => (data.videos[id] ??= {formats: {}}),
    peek: (id) => data.videos[id],
  };
};

/** started = something is on YouTube or half done; finished = nothing left to do */
const isFinished = (c, v) => !!v && (v.skipped || Object.keys(c.formats).every((f) => v.formats[f]?.status === 'done'));
const isStarted = (v) => !!v && !v.skipped && Object.keys(v.formats).length > 0;

/** one run per project at a time */
const lock = (c) => {
  const file = path.join(c.root, c.outDir, '.yt-publisher.lock');
  fs.mkdirSync(path.dirname(file), {recursive: true});
  for (let attempt = 0; ; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), {flag: 'wx'});
      break;
    } catch (err) {
      if (err.code !== 'EEXIST' || attempt) throw err;
      const pid = Number(fs.readFileSync(file, 'utf8'));
      let alive = false;
      try { process.kill(pid, 0); alive = pid > 0; } catch (e) { alive = e.code === 'EPERM'; }
      if (alive) throw new Error(`Another run is already working on this project (process ${pid}).`);
      fs.rmSync(file, {force: true});
    }
  }
  process.on('exit', () => fs.rmSync(file, {force: true}));
};

module.exports = {loadState, isFinished, isStarted, lock, writeJson};
