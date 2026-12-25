#!/usr/bin/env node
/** See README.md. Run inside a project that has a publish.config.json, or add --project <folder>. */
const fs = require('fs');
const path = require('path');
const readline = require('readline/promises');
const {spawn} = require('child_process');
const {parseArgs} = require('util');
const {loadConfig, listIds, matches} = require('./lib/config.cjs');
const {readText} = require('./lib/metadata.cjs');
const {loadState, isFinished, isStarted, lock, writeJson} = require('./lib/state.cjs');
const {nextSlot, show} = require('./lib/schedule.cjs');
const {signIn, tokenSource, HOME} = require('./lib/auth.cjs');
const {createYouTube} = require('./lib/youtube.cjs');
const {createRenderer} = require('./lib/render.cjs');
const {plan, run, lastSlot, missingPlaylists} = require('./lib/pipeline.cjs');

const HELP = `
  check                 test the settings and every YouTube text (no internet needed)
  plan                  show the next batch and its publish times; changes nothing
  auth                  sign in to YouTube (once per channel)
  run                   render, upload, schedule and clean up the next batch
  playlists             compare the playlists in the settings with your channel
  status                what is uploaded, half done and left
  render <id>           only render one video, no upload
  skip <id> [<id> ...]  never upload these (for example, already uploaded by hand)
  unskip <id> [...]     undo skip

  --count 10            batch size for this run ("batch" in publish.config.json is the default)
  --from bg-02-01       start the batch at this video
  --only bg-02-47       exactly this video (repeat for more)
  --mode private        for this run: schedule, private, unlisted or public
  --keep                don't delete local files after the upload
  --yes                 don't ask before starting
  --frames 0-30         with render: only part of the video, as a quick test
  --project <folder>    the project, if you are not inside it`;

const sessionStore = () => {
  const file = path.join(HOME, 'sessions.json');
  const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  const stamp = (video) => { const s = fs.statSync(video); return `${s.size}-${s.mtimeMs}`; };
  return {
    has: (key) => key in read(),
    get: (key, video) => { const s = read()[key]; return s && s.stamp === stamp(video) ? s : undefined; },
    set: (key, video, data) => writeJson(file, {...read(), [key]: {...data, stamp: stamp(video)}}, 0o600),
    clear: (key) => { const all = read(); delete all[key]; writeJson(file, all, 0o600); },
  };
};

const main = async () => {
  const {values: o, positionals: [cmd, ...rest]} = parseArgs({
    allowPositionals: true,
    options: {count: {type: 'string'}, from: {type: 'string'}, only: {type: 'string', multiple: true}, mode: {type: 'string'}, keep: {type: 'boolean'}, yes: {type: 'boolean'}, frames: {type: 'string'}, project: {type: 'string'}, help: {type: 'boolean'}},
  });
  if (!cmd || o.help) return console.log(HELP);
  const log = (m) => console.log(m);
  const c = loadConfig(o.project ?? process.cwd());
  if (o.mode) {
    if (!['schedule', 'private', 'unlisted', 'public'].includes(o.mode)) throw new Error('--mode must be schedule, private, unlisted or public');
    c.schedule.mode = o.mode;
  }
  if (o.keep) c.deleteAfterUpload = false;
  const count = o.count === undefined ? c.batch : Number(o.count);
  if (!Number.isInteger(count) || count < 1) throw new Error('--count must be a whole number, 1 or more');
  const state = loadState(c);
  const ids = listIds(c);
  const known = () => { for (const id of rest) if (!ids.includes(id)) throw new Error(`There is no video "${id}" in ${c.videosDir}`); if (!rest.length) throw new Error('Give at least one video id'); };

  if (cmd === 'auth') {
    await signIn(c.channel);
    const ch = await createYouTube({getToken: tokenSource(c.channel)}).channel();
    return log(`Signed in. "${c.channel}" uploads to the YouTube channel "${ch.title}".`);
  }
  if (cmd === 'check') {
    const seen = new Map();
    const problems = ids.flatMap((id) => Object.keys(c.formats).flatMap((f) => {
      const t = readText(c, id, f);
      if (t.title && seen.has(t.title)) t.problems.push(`${id} (${f}): same title as ${seen.get(t.title)}`);
      if (t.title) seen.set(t.title, `${id} (${f})`);
      return t.problems;
    }));
    c.rules.forEach((r, i) => { if (!ids.some((id) => matches(r.videos, id))) problems.push(`rules[${i + 1}]: "${r.videos}" matches no video`); });
    problems.slice(0, 40).forEach(log);
    log(`${ids.length} videos, ${Object.keys(c.formats).join(' + ')}: ${problems.length} problems${problems.length > 40 ? ' (first 40 shown)' : ''}`);
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (cmd === 'playlists') {
    const yt = createYouTube({getToken: tokenSource(c.channel)});
    const {names, ids: badIds} = await missingPlaylists(c, state, yt, {unfinished: [], batch: ids});
    log(`On your channel "${(await yt.channel()).title}":`);
    for (const [title, id] of await yt.playlists()) log(`  ${title}  (${id})`);
    log(`\nIn the settings but not on the channel${c.upload.createPlaylists ? ' (created when first needed)' : ''}:`);
    for (const n of [...names, ...badIds]) log(`  ${n}`);
    if (!names.length && !badIds.length) log('  none');
    return;
  }
  if (cmd === 'status') {
    const done = ids.filter((id) => !state.peek(id)?.skipped && isFinished(c, state.peek(id)));
    const half = ids.filter((id) => isStarted(state.peek(id)) && !isFinished(c, state.peek(id)));
    const skipped = ids.filter((id) => state.peek(id)?.skipped);
    log(`${ids.length} videos: ${done.length} done, ${half.length} half done, ${skipped.length} skipped, ${ids.length - done.length - half.length - skipped.length} left`);
    const last = lastSlot(state);
    if (last) log(`Scheduled up to ${show(last, c.schedule.timezone)}`);
    for (const id of [...half, ...done.slice(-5)]) for (const [f, s] of Object.entries(state.peek(id).formats)) log(`  ${id} ${f}: ${s.status} https://youtu.be/${s.videoId}${s.warning ? ` WARNING ${s.warning}` : ''}`);
    return;
  }
  if (cmd === 'skip' || cmd === 'unskip') {
    known();
    for (const id of rest) {
      if (isStarted(state.peek(id))) throw new Error(`${id} is already being uploaded`);
      if (cmd === 'skip') state.data.videos[id] = {skipped: true, formats: {}};
      else delete state.data.videos[id];
    }
    state.save();
    return log(`${cmd}: ${rest.join(', ')}`);
  }

  const awake = () => process.platform === 'darwin' && spawn('caffeinate', ['-i', '-w', String(process.pid)], {stdio: 'ignore', detached: true}).unref();
  if (cmd === 'render') {
    known();
    const frames = o.frames && /^\d+-\d+$/.test(o.frames) ? o.frames.split('-').map(Number) : undefined;
    if (o.frames && !frames) throw new Error('--frames looks like 0-30');
    lock(c);
    awake();
    const r = createRenderer(c, log);
    for (const id of rest) { log(id); for (const f of Object.keys(c.formats)) await r.render(id, f, {frames}); }
    return;
  }
  if (cmd !== 'plan' && cmd !== 'run') throw new Error(`Unknown command "${cmd}"\n${HELP}`);

  const work = plan(c, state, {count, from: o.from, ids: o.only});
  if (work.unfinished.length) log(`To finish first: ${work.unfinished.join(', ')}`);
  let slot = lastSlot(state);
  for (const id of work.batch) {
    const when = c.schedule.mode === 'schedule' ? show((slot = nextSlot(c.schedule, slot)), c.schedule.timezone) : c.schedule.mode;
    log(`  ${id}  ${when}  ${readText(c, id, Object.keys(c.formats)[0]).title ?? ''}`);
    for (const f of Object.keys(c.formats)) { const t = readText(c, id, f); log(`      ${f}: ${t.category} | playlist: ${t.playlists?.join(' + ') || 'none'}`); }
  }
  log(`${work.batch.length} in this batch, ${work.left - work.batch.length} left after it`);
  if (work.problems.length) throw new Error(`Fix these first:\n  ${work.problems.join('\n  ')}`);
  if (cmd === 'plan' || !(work.batch.length + work.unfinished.length)) return;

  const getToken = tokenSource(c.channel);
  const yt = createYouTube({getToken, log});
  const {names} = await missingPlaylists(c, state, yt, work);
  if (names.length && c.upload.createPlaylists) log(`\nNot on your channel yet, will be created (${c.upload.playlistPrivacy}):\n  ${names.join('\n  ')}`);
  if (!o.yes) {
    if (!process.stdin.isTTY) throw new Error('Add --yes to run without a question');
    const rl = readline.createInterface({input: process.stdin, output: process.stdout});
    const a = await rl.question(`\nRender and upload these${c.deleteAfterUpload ? ', then delete the local videos' : ''}? (y/n) `);
    rl.close();
    if (!/^y(es)?$/i.test(a.trim())) return log('Nothing done.');
  }
  lock(c);
  awake();
  const r = await run({c, state, work, log, sessions: sessionStore(), renderer: createRenderer(c, log), yt, wait: (ms) => new Promise((ok) => setTimeout(ok, ms))});
  log('');
  if (r.stopped) log(`Stopped: ${r.stopped}`);
  for (const [k, m] of r.failed) log(`Problem: ${k}: ${m}`);
  if (r.waiting.length) log(`YouTube is still processing: ${r.waiting.map((w) => w.join(' ')).join(', ')}`);
  if (r.stopped || r.failed.size || r.waiting.length) {
    log('Finished parts are saved. Start "run" again later to continue.');
    process.exitCode = 1;
  } else log('Batch complete.');
};

for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.once(sig, () => process.exit(code));
main().then(() => process.exit(), (err) => { console.error(err.message); process.exit(1); });
