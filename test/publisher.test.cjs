/** Runs the whole flow against a fake YouTube on this computer. Nothing goes to the internet. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const {loadConfig, listIds, pascal, matches} = require('../lib/config.cjs');
const {readText, field, section} = require('../lib/metadata.cjs');
const {loadState, lock} = require('../lib/state.cjs');
const {nextSlot} = require('../lib/schedule.cjs');
const {createYouTube, seconds} = require('../lib/youtube.cjs');
const {plan, run} = require('../lib/pipeline.cjs');

const NOW = new Date('2027-01-01T00:00:00Z');
const cleanup = [];
test.after(() => cleanup.forEach((f) => f()));

const project = (n = 4) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ytp-'));
  cleanup.push(() => fs.rmSync(root, {recursive: true, force: true}));
  const text = (file, sec, offset) => ({composition: '{Name}', video: `{Name}-${sec}.mp4`, thumbnail: 'T', thumbnailFile: `${sec}.jpg`, ...offset, text: {file, section: `^${sec}$`, playlist: `${sec} playlist: (.+)`}});
  fs.writeFileSync(path.join(root, 'publish.config.json'), JSON.stringify({channel: 'test', batch: 2, schedule: {timezone: 'Asia/Kolkata'}, formats: {long: {...text('youtube.md', 'Long'), captions: 'subtitles.srt'}, short: text('youtube.md', 'Short', {publishOffsetMinutes: 720})}}));
  for (let i = 1; i <= n; i++) {
    const id = `v-${i}`;
    fs.mkdirSync(path.join(root, 'src/videos', id), {recursive: true});
    fs.mkdirSync(path.join(root, 'out', id), {recursive: true});
    fs.writeFileSync(path.join(root, 'out', id, 'subtitles.srt'), '1\n00:00:00,000 --> 00:00:01,000\nनमः\n');
    fs.writeFileSync(path.join(root, 'src/videos', id, 'youtube.md'),
      `# ${id}\n\nLong playlist: Chapter 1\nShort playlist: Shorts\n\n**Long playlist title:** Chapter 1\n\n**Long playlist description:**\nAll of it.\n\n---\n\n## Long\n\n**Title:** Long ${i}\n\n**Description:**\nधर्मक्षेत्रे ${i}\n\nline 2\n\n**Tags:** a b, c\n\n---\n\n## Short\n\n**Title:** Short ${i}\n\n**Description:**\nS\n\n**Tags:** x\n`);
  }
  return loadConfig(root);
};

const fakeYouTube = async (opt = {}) => {
  const y = {videos: {}, playlists: {}, items: [], thumbs: {}, captions: {}, calls: [], sessions: {}, ...opt};
  const body = (req) => new Promise((ok) => { const b = []; req.on('data', (d) => b.push(d)); req.on('end', () => ok(Buffer.concat(b))); });
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const b = await body(req);
    const name = `${req.method} ${u.pathname.replace(/^\/(upload\/)?youtube\/v3\//, '')}`;
    y.calls.push(name);
    const json = (code, j, h = {}) => { res.writeHead(code, {'content-type': 'application/json', ...h}); res.end(JSON.stringify(j)); };
    const err = (code, reason) => json(code, {error: {message: reason, errors: [{reason}]}});
    if (!req.headers.authorization) return err(401, 'authError');
    const forced = y.fail?.(name, y);
    if (forced === 'drop') return req.socket.destroy();
    if (forced) return err(...forced);
    if (name === 'GET channels') return json(200, {items: [{id: y.channelId ?? 'CH', snippet: {title: 'Test'}, contentDetails: {relatedPlaylists: {uploads: 'UP'}}}]});
    if (name === 'GET playlistItems') {
      if (u.searchParams.get('playlistId') === 'UP') return json(200, {items: Object.entries(y.videos).map(([id, v]) => ({snippet: {title: v.snippet.title, resourceId: {videoId: id}}}))});
      return json(200, {items: y.items.filter((i) => i.playlistId === u.searchParams.get('playlistId') && i.resourceId.videoId === u.searchParams.get('videoId'))});
    }
    if (name === 'POST videos') { const id = `s${Object.keys(y.sessions).length}`; y.parts = u.searchParams.get('part'); y.sessions[id] = {meta: JSON.parse(b), size: +req.headers['x-upload-content-length'], got: Buffer.alloc(0)}; return json(200, {}, {location: `http://127.0.0.1:${server.address().port}/session/${id}`}); }
    if (u.pathname.startsWith('/session/')) {
      const s = y.sessions[u.pathname.split('/')[2]];
      if (s.video) return json(200, {id: s.video});
      s.got = Buffer.concat([s.got, b]);
      if (y.halfOnce && b.length) { y.halfOnce = false; s.got = s.got.subarray(0, 5); return req.socket.destroy(); }
      if (s.got.length < s.size) return json(308, {}, s.got.length ? {range: `bytes=0-${s.got.length - 1}`} : {});
      s.video = `vid${Object.keys(y.videos).length + 1}`;
      y.videos[s.video] = {...s.meta, data: s.got.toString(), polls: 0};
      if (y.loseReplyOnce) { y.loseReplyOnce = false; return req.socket.destroy(); }
      return json(201, {id: s.video});
    }
    if (name === 'GET videos') {
      const v = y.videos[u.searchParams.get('id')];
      const ready = v.polls++ >= (y.slow ?? 1);
      return json(200, {items: [{status: {uploadStatus: y.reject ? 'rejected' : ready ? 'processed' : 'uploaded', rejectionReason: y.reject, ...v.status}, processingDetails: {processingStatus: ready ? 'succeeded' : 'processing'}, contentDetails: {duration: y.duration ?? 'PT1M53S'}}]});
    }
    if (name === 'POST thumbnails/set') { y.thumbs[u.searchParams.get('videoId')] = b.toString(); return json(200, {}); }
    if (name === 'POST captions') { const m = /"videoId":"(\w+)"/.exec(b); if (y.captions[m[1]]) return err(409, 'captionExists'); y.captions[m[1]] = b.toString(); return json(200, {}); }
    if (name === 'GET playlists') return json(200, {items: Object.entries(y.playlists).map(([id, p]) => ({id, ...p}))});
    if (name === 'POST playlists') { const id = `pl${Object.keys(y.playlists).length + 1}`; y.playlists[id] = JSON.parse(b); return json(200, {id}); }
    if (name === 'POST playlistItems') { y.items.push(JSON.parse(b).snippet); return json(200, {}); }
    return err(404, `unexpected ${name}`);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  cleanup.push(() => { server.closeAllConnections(); server.close(); });
  y.base = `http://127.0.0.1:${server.address().port}`;
  return y;
};

const memorySessions = (m = new Map()) => ({m, has: (k) => m.has(k), get: (k) => m.get(k), set: (k, _f, d) => m.set(k, d), clear: (k) => m.delete(k)});
const go = async (c, y, {options, sessions = memorySessions(), now = NOW, onRender} = {}) => {
  const state = loadState(c);
  const logs = [];
  const rendered = [];
  const files = (id, f) => ({video: path.join(c.root, 'out', id, f.video.replace('{Name}', pascal(id))), thumbnail: path.join(c.root, 'out', id, f.thumbnailFile)});
  const renderer = {
    files, seconds: async () => 113,
    render: async (id, fmt) => { onRender?.(id, fmt); rendered.push(`${id} ${fmt}`); const o = files(id, c.formats[fmt]); fs.writeFileSync(o.video, `video ${id} ${fmt}`); fs.writeFileSync(o.thumbnail, `thumb ${id} ${fmt}`); return o; },
  };
  const yt = createYouTube({getToken: async () => 'fake', base: y.base, wait: async () => {}});
  const r = await run({c, state, yt, renderer, sessions, work: plan(c, state, options), now: () => now, wait: async () => {}, log: (m) => logs.push(m)});
  return {...r, rendered, logs, state: loadState(c).data};
};
const left = (c) => listIds(c).flatMap((id) => fs.readdirSync(path.join(c.root, 'out', id))).filter((f) => f !== 'subtitles.srt');

test('a batch is uploaded, scheduled, finished and then deleted locally', async () => {
  const c = project();
  const y = await fakeYouTube();
  const r = await go(c, y);
  assert.equal(r.failed.size, 0); assert.equal(r.stopped, undefined); assert.deepEqual(r.waiting, []);
  assert.equal(Object.keys(y.videos).length, 4);
  const v = y.videos.vid1;
  assert.equal(v.snippet.title, 'Long 1'); assert.equal(v.snippet.description, 'धर्मक्षेत्रे 1\n\nline 2'); assert.deepEqual(v.snippet.tags, ['a b', 'c']);
  assert.equal(v.data, 'video v-1 long'); assert.equal(v.status.privacyStatus, 'private'); assert.equal(v.status.selfDeclaredMadeForKids, false);
  assert.deepEqual(Object.values(y.videos).map((x) => x.status.publishAt), ['2027-01-02T00:30:00.000Z', '2027-01-02T12:30:00.000Z', '2027-01-03T00:30:00.000Z', '2027-01-03T12:30:00.000Z']);
  assert.equal(Object.keys(y.thumbs).length, 4); assert.equal(Object.keys(y.captions).length, 2); assert.match(y.captions.vid1, /नमः/);
  assert.deepEqual(Object.values(y.playlists).map((p) => [p.snippet.title, p.snippet.description]), [['Chapter 1', 'All of it.'], ['Shorts', '']]);
  assert.equal(y.items.length, 4);
  assert.deepEqual(left(c), []);
  assert.ok(fs.existsSync(path.join(c.root, 'out/v-1/subtitles.srt')));
  const r2 = await go(c, y);
  assert.deepEqual(r2.rendered, ['v-3 long', 'v-3 short', 'v-4 long', 'v-4 short']);
  assert.equal(r2.state.videos['v-3'].slot, '2027-01-04T00:30:00.000Z');
  assert.equal(Object.keys(y.playlists).length, 2);
});
test('AI content and paid promotion are declared only when set', async () => {
  const c = project(1); const y = await fakeYouTube();
  Object.assign(c.upload, {containsSyntheticMedia: false, paidPromotion: false});
  await go(c, y);
  assert.equal(y.parts, 'snippet,status,paidProductPlacementDetails');
  assert.equal(y.videos.vid1.status.containsSyntheticMedia, false);
  assert.deepEqual(y.videos.vid1.paidProductPlacementDetails, {hasPaidProductPlacement: false});
  const c2 = project(1); const y2 = await fakeYouTube();
  await go(c2, y2);
  assert.equal(y2.parts, 'snippet,status');
  assert.ok(!('containsSyntheticMedia' in y2.videos.vid1.status));
});
test('playlists and category come from the rules, by name or id', async () => {
  const c = project(2); const y = await fakeYouTube();
  const id = 'PLabcdefghijk'; // real ids can be this short
  y.playlists[id] = {snippet: {title: 'Mine'}};
  c.rules = [{videos: 'v-*', category: 'Music'}, {videos: 'v-*', format: 'long', playlists: ['Mine', 'New one']}, {videos: 'v-2', format: 'long', playlists: [id], category: 'Sports'}, {videos: 'v-2', format: 'short', playlists: []}];
  const r = await go(c, y);
  assert.equal(r.failed.size, 0); assert.equal(r.stopped, undefined);
  assert.deepEqual(Object.values(y.videos).map((v) => v.snippet.categoryId), ['10', '10', '17', '10']);
  const of = (vid) => y.items.filter((i) => i.resourceId.videoId === vid).map((i) => y.playlists[i.playlistId].snippet.title);
  assert.deepEqual(['vid1', 'vid2', 'vid3', 'vid4'].map(of), [['Mine', 'New one'], ['Shorts'], ['Mine'], []]);
});
test('a missing playlist stops the run before any render when creating is off', async () => {
  const c = project(1); c.upload.createPlaylists = false; const y = await fakeYouTube(); let rendered = 0;
  await assert.rejects(go(c, y, {onRender: () => rendered++}), /not on the channel: "Chapter 1", "Shorts"/);
  c.rules = [{videos: '*', playlists: ['PLnotmineatall12345']}];
  await assert.rejects(go(c, y, {onRender: () => rendered++}), /ids are not on this channel/);
  assert.equal(rendered, 0); assert.equal(Object.keys(y.playlists).length, 0);
});
test('mistakes in the settings are explained', () => {
  const c = project(1); const f = path.join(c.root, 'publish.config.json'); const raw = JSON.parse(fs.readFileSync(f));
  const load = (x) => { fs.writeFileSync(f, JSON.stringify({...raw, ...x})); return () => loadConfig(c.root); };
  assert.throws(load({upload: {category: 'Educaton'}}), /not a YouTube category/);
  assert.throws(load({rules: [{videos: 'v-*', format: 'shorts'}]}), /no format "shorts"/);
  assert.throws(load({rules: [{videos: 'v-*', playlist: ['x']}]}), /unknown setting "playlist"/);
  assert.ok(matches('bg-01-*', 'bg-01-05')); assert.ok(!matches('bg-01-*', 'bg-11-05')); assert.ok(!matches('bg-01', 'bg-01-05'));
});
test('batch size, start and exact choice', () => {
  const c = project(); const s = loadState(c);
  assert.deepEqual(plan(c, s, {count: 3}).batch, ['v-1', 'v-2', 'v-3']);
  assert.deepEqual(plan(c, s, {from: 'v-3', count: 9}).batch, ['v-3', 'v-4']);
  assert.deepEqual(plan(c, s, {ids: ['v-4']}).batch, ['v-4']);
  assert.throws(() => plan(c, s, {from: 'nope'}), /no video/);
});
test('a dropped connection continues from where it stopped', async () => {
  const c = project(1); const y = await fakeYouTube({halfOnce: true});
  const r = await go(c, y);
  assert.equal(r.failed.size, 0); assert.equal(y.videos.vid1.data, 'video v-1 long'); assert.equal(Object.keys(y.videos).length, 2);
});
test('a lost reply after a full upload does not upload twice', async () => {
  const c = project(1); const y = await fakeYouTube({loseReplyOnce: true});
  await go(c, y);
  assert.equal(Object.keys(y.videos).length, 2);
});
test('a crash between upload and saving does not upload twice', async () => {
  const c = project(1); const y = await fakeYouTube(); const sessions = memorySessions();
  y.sessions.old = {video: 'vid1'}; y.videos.vid1 = {snippet: {title: 'Long 1'}, status: {privacyStatus: 'private', publishAt: '2027-01-05T00:30:00.000Z'}, polls: 0};
  sessions.m.set(`${c.root}|v-1|long`, {uri: `${y.base}/session/old`, publishAt: '2027-01-05T00:30:00.000Z'});
  const r = await go(c, y, {sessions});
  assert.equal(r.failed.size, 0);
  assert.equal(Object.keys(y.videos).length, 2); assert.equal(r.state.videos['v-1'].formats.long.videoId, 'vid1');
});
test('an old interrupted upload gets a new publish time, never one in the past', async () => {
  const c = project(1); const y = await fakeYouTube(); const sessions = memorySessions();
  y.sessions.old = {got: Buffer.alloc(0), size: 99, meta: {}};
  sessions.m.set(`${c.root}|v-1|long`, {uri: `${y.base}/session/old`, publishAt: '2026-12-01T00:30:00.000Z'});
  await go(c, y, {sessions});
  assert.equal(y.videos.vid1.status.publishAt, '2027-01-02T00:30:00.000Z');
});
test('a video uploaded by hand is recognised by its title and left alone', async () => {
  const c = project(1); const y = await fakeYouTube();
  y.videos.mine = {snippet: {title: 'Long 1'}, status: {}, polls: 0};
  const r = await go(c, y);
  assert.equal(r.state.videos['v-1'].formats.long.videoId, 'mine'); assert.deepEqual(r.rendered, ['v-1 short']); assert.equal(y.thumbs.mine, undefined);
});
test('quota used up: stops, keeps files, and the next run finishes', async () => {
  const c = project(2); const y = await fakeYouTube({fail: (n) => n === 'POST thumbnails/set' && [403, 'quotaExceeded']});
  const r = await go(c, y);
  assert.match(r.stopped, /quotaExceeded/); assert.ok(left(c).includes('V1-Long.mp4'));
  y.fail = null;
  const r2 = await go(c, y);
  assert.equal(r2.stopped, undefined); assert.equal(Object.keys(y.videos).length, 4); assert.deepEqual(left(c), []);
});
test('files stay when YouTube rejects the video, has the wrong length, or is still busy', async () => {
  for (const opt of [{reject: 'duplicate'}, {duration: 'PT20S'}, {slow: 1e9}]) {
    const c = project(1); const y = await fakeYouTube(opt);
    const r = await go(c, y);
    assert.ok(r.failed.size || r.waiting.length); assert.equal(left(c).length, 4, JSON.stringify(opt));
  }
});
test('the wrong channel is refused before anything is uploaded', async () => {
  const c = project(1); await go(c, await fakeYouTube());
  const other = await fakeYouTube({channelId: 'OTHER'});
  await assert.rejects(go(c, other), /choose the right channel/);
  assert.equal(Object.keys(other.videos).length, 0);
});
test('a lost publish time is reported', async () => {
  const c = project(1); const y = await fakeYouTube({fail: (n, s) => { if (n === 'GET videos') for (const v of Object.values(s.videos)) delete v.status.publishAt; }});
  const r = await go(c, y);
  assert.match(r.state.videos['v-1'].formats.long.warning, /stays private/);
});
test('text: heading style, numbered titles, code blocks, limits, TODO', () => {
  const md = '# Up\n```bash\n# not a heading\n```\n# YouTube Short\n## Shorts title (pick one)\n\n1. First 🏹\n2. Second\n\n## Shorts description\n\nHello\n#zen #shorts\n\n---\n\n# Long version\n## Title\nLong one\n## Description\nD\n';
  assert.equal(field(section(md, '^YouTube Short'), 'description'), 'Hello\n#zen #shorts');
  assert.match(field(section(md, '^YouTube Short'), 'title'), /^1\. First/);
  assert.equal(field(section(md, '^Long version'), 'title'), 'Long one');
  const c = project(1); const f = path.join(c.root, 'src/videos/v-1/youtube.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('Long 1', 'x'.repeat(101)).replace('line 2', 'TODO <b>'));
  assert.equal(readText(c, 'v-1', 'long').problems.length, 3);
});
test('publish times: every N days, several a day, clock changes', () => {
  const s = {times: ['18:00', '06:00'], timezone: 'Asia/Kolkata', everyDays: 1, minHoursAhead: 24};
  const a = nextSlot(s, null, NOW); assert.equal(a.toISOString(), '2027-01-02T00:30:00.000Z');
  assert.equal(nextSlot(s, a, NOW).toISOString(), '2027-01-02T12:30:00.000Z');
  assert.equal(nextSlot({...s, times: ['06:00'], everyDays: 3}, a, NOW).toISOString(), '2027-01-05T00:30:00.000Z');
  assert.equal(nextSlot({...s, times: ['09:00'], timezone: 'America/New_York'}, new Date('2027-03-13T14:00:00Z'), NOW).toISOString(), '2027-03-14T13:00:00.000Z');
  assert.equal(seconds('PT1M53S'), 113);
});
test('only one run at a time', () => {
  const c = project(1); fs.writeFileSync(path.join(c.root, 'out/.yt-publisher.lock'), String(process.ppid));
  assert.throws(() => lock(c), /Another run/);
});
