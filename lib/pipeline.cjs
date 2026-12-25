/**
 * render -> upload (private, with a publish time) -> thumbnail, subtitles, playlists
 *        -> check on YouTube -> only then delete the local video and thumbnail
 * Progress is saved after every step, so a stopped run continues where it left off.
 */
const fs = require('fs');
const path = require('path');
const {CATEGORIES, listIds, outFile} = require('./config.cjs');
const {readText, playlistDescription} = require('./metadata.cjs');
const {isFinished, isStarted} = require('./state.cjs');
const {nextSlot, show} = require('./schedule.cjs');
const {isPlaylistId} = require('./youtube.cjs');

const lastSlot = (state) => Object.values(state.data.videos).map((v) => v.slot).filter(Boolean).sort().map((s) => new Date(s)).at(-1) ?? null;

/** what the next run would do */
const plan = (c, state, {count = c.batch, from, ids: only} = {}) => {
  const ids = listIds(c);
  for (const id of [from, ...(only ?? [])].filter(Boolean)) if (!ids.includes(id)) throw new Error(`There is no video "${id}" in ${c.videosDir}`);
  const unfinished = ids.filter((id) => isStarted(state.peek(id)) && !isFinished(c, state.peek(id)));
  const fresh = (only ?? (from ? ids.slice(ids.indexOf(from)) : ids)).filter((id) => !isStarted(state.peek(id)) && !state.peek(id)?.skipped);
  const batch = only ? fresh : fresh.slice(0, count);
  const problems = [...unfinished, ...batch].flatMap((id) => Object.keys(c.formats).flatMap((f) => (state.peek(id)?.formats[f]?.videoId ? [] : readText(c, id, f).problems)));
  return {total: ids.length, unfinished, batch, left: ids.filter((id) => !isStarted(state.peek(id)) && !state.peek(id)?.skipped).length, problems};
};

/** playlists this work needs that are not on the channel yet: {names, ids} */
const missingPlaylists = async (c, state, yt, work) => {
  const wanted = new Set([...work.unfinished, ...work.batch].flatMap((id) => Object.keys(c.formats).flatMap((f) => (state.peek(id)?.formats[f]?.status === 'done' ? [] : readText(c, id, f).playlists ?? []))));
  if (!wanted.size) return {names: [], ids: []};
  const there = await yt.playlists();
  const known = new Set(there.values());
  return {names: [...wanted].filter((p) => !isPlaylistId(p) && !there.has(p)), ids: [...wanted].filter((p) => isPlaylistId(p) && !known.has(p))};
};

const run = async ({c, state, yt, renderer, sessions, work, now = () => new Date(), wait, log, maxWaitMinutes = 45}) => {
  const ids = listIds(c);
  const formats = Object.keys(c.formats);
  const failed = new Map();
  const tz = c.schedule.timezone;

  const channel = await yt.channel();
  if (state.data.channelId && state.data.channelId !== channel.id) {
    throw new Error(`This project uploads to "${state.data.channelTitle}", but you are signed in to "${channel.title}". Run auth again and choose the right channel.`);
  }
  Object.assign(state.data, {channelId: channel.id, channelTitle: channel.title});
  state.save();
  log(`Channel: ${channel.title}`);
  const missing = await missingPlaylists(c, state, yt, work);
  if (missing.ids.length) throw new Error(`These playlist ids are not on this channel: ${missing.ids.join(', ')}`);
  if (missing.names.length && !c.upload.createPlaylists) throw new Error(`These playlists are not on the channel: "${missing.names.join('", "')}". Fix the names in publish.config.json, or set upload.createPlaylists to true.`);
  const onChannel = await yt.uploadedTitles(channel.uploads);

  const uploadOne = async (id, fmt) => {
    const f = c.formats[fmt];
    const v = state.video(id);
    if (v.formats[fmt]?.videoId) return;
    const text = readText(c, id, fmt);
    if (text.problems.length) throw new Error(text.problems.join('; '));
    const key = `${c.root}|${id}|${fmt}`;
    if (!sessions.has(key) && onChannel.has(text.title)) {
      v.formats[fmt] = {status: 'done', videoId: onChannel.get(text.title), title: text.title, note: 'was already on the channel, left as it was'};
      state.save();
      log(`  ${fmt}: a video with this title is already on the channel, not uploading again. Local files kept.`);
      return;
    }
    const files = await renderer.render(id, fmt);
    // An upload interrupted long ago carries an old publish time, and resuming it could make the video public at once.
    const old = sessions.get(key, files.video);
    if (old?.publishAt && new Date(old.publishAt).getTime() < now().getTime() + 3600e3) {
      sessions.clear(key);
      if (onChannel.has(text.title)) {
        v.formats[fmt] = {status: 'uploaded', videoId: onChannel.get(text.title), title: text.title, publishAt: old.publishAt, uploadedAt: now().toISOString()};
        state.save();
        return;
      }
    }
    const status = {privacyStatus: c.schedule.mode === 'schedule' ? 'private' : c.schedule.mode, selfDeclaredMadeForKids: c.upload.madeForKids};
    if (c.upload.containsSyntheticMedia !== undefined) status.containsSyntheticMedia = c.upload.containsSyntheticMedia;
    let publishAt;
    if (c.schedule.mode === 'schedule') {
      const offset = (f.publishOffsetMinutes ?? 0) * 60e3;
      const soonest = now().getTime() + c.schedule.minHoursAhead * 3600e3;
      const interrupted = sessions.get(key, files.video)?.publishAt; // YouTube already has this time
      const begun = formats.some((x) => v.formats[x]?.publishAt);
      if (!interrupted && (!v.slot || (new Date(v.slot).getTime() + offset < soonest && !(begun && new Date(v.slot).getTime() + offset > now().getTime() + 3600e3)))) {
        const others = {data: {videos: Object.fromEntries(Object.entries(state.data.videos).filter(([k]) => k !== id))}};
        v.slot = nextSlot(c.schedule, lastSlot(others), now()).toISOString();
      }
      publishAt = interrupted ?? new Date(new Date(v.slot).getTime() + offset).toISOString();
      status.publishAt = publishAt;
    }
    log(`  ${fmt}: uploading ${(fs.statSync(files.video).size / 1e6).toFixed(0)} MB`);
    const res = await yt.upload({
      file: files.video, notifySubscribers: c.upload.notifySubscribers,
      body: {snippet: {title: text.title, description: text.description, tags: text.tags, categoryId: CATEGORIES[text.category], defaultLanguage: c.upload.language, defaultAudioLanguage: c.upload.audioLanguage ?? c.upload.language}, status,
        ...(c.upload.paidPromotion !== undefined && {paidProductPlacementDetails: {hasPaidProductPlacement: c.upload.paidPromotion}})},
      session: {get: () => sessions.get(key, files.video)?.uri, set: (uri) => sessions.set(key, files.video, {uri, publishAt}), clear: () => sessions.clear(key)},
    });
    v.formats[fmt] = {status: 'uploaded', videoId: res.id, title: text.title, ...(publishAt && {publishAt}), uploadedAt: now().toISOString()};
    state.save();
    sessions.clear(key);
    onChannel.set(text.title, res.id);
    log(`  ${fmt}: uploaded https://youtu.be/${res.id}${publishAt ? `, goes public ${show(new Date(publishAt), tz)}` : ` (${c.schedule.mode})`}`);
  };

  /** everything after the upload; returns false while YouTube is still processing */
  const finishOne = async (id, fmt) => {
    const f = c.formats[fmt];
    const s = state.peek(id)?.formats[fmt];
    if (s?.status !== 'uploaded') return true;
    const info = await yt.video(s.videoId);
    if (!info) throw new Error(`${s.videoId} is not visible on YouTube`);
    if (['failed', 'rejected', 'deleted'].includes(info.upload) || ['failed', 'terminated'].includes(info.processing)) {
      throw new Error(`YouTube could not use ${s.videoId}: ${info.why ?? info.upload}. Local files kept.`);
    }
    if (info.upload !== 'processed' || (info.processing && info.processing !== 'succeeded')) return false;
    const step = async (name, fn) => {
      if (s[name]) return;
      await fn();
      s[name] = true;
      state.save();
    };
    const files = renderer.files(id, f);
    if (files.thumbnail) await step('thumbnail', () => yt.setThumbnail(s.videoId, files.thumbnail).catch((err) => {
      if (err.status === 403 && err.reason === 'forbidden') err.message += '. Custom thumbnails need a verified phone number: https://www.youtube.com/verify';
      throw err;
    }));
    if (f.captions) await step('captions', () => yt.addCaptions(s.videoId, outFile(c, id, f.captions), c.upload.language));
    for (const title of readText(c, id, fmt).playlists ?? []) {
      if (s.playlists?.includes(title)) continue;
      const pid = await yt.playlistId(title, {description: () => playlistDescription(c, ids, title), privacy: c.upload.playlistPrivacy, create: c.upload.createPlaylists});
      await yt.addToPlaylist(s.videoId, pid);
      (s.playlists ??= []).push(title);
      state.save();
    }
    // Last check before deleting: right length, and still set to go public at the planned time.
    if (fs.existsSync(files.video)) {
      const local = await renderer.seconds(files.video);
      if (info.seconds === null || Math.abs(info.seconds - local) > 2) throw new Error(`${s.videoId} is ${info.seconds}s on YouTube but ${local.toFixed(0)}s here. Local files kept.`);
    }
    if (s.publishAt && info.privacy === 'private' && new Date(info.publishAt ?? 0).getTime() !== new Date(s.publishAt).getTime()) {
      s.warning = info.publishAt ? 'publish time differs from the plan' : 'YouTube did not keep the publish time; it stays private until you schedule it in YouTube Studio';
      log(`  ${id} ${fmt}: WARNING ${s.warning}`);
    }
    s.status = 'done';
    state.save();
    if (c.deleteAfterUpload) for (const p of [files.video, files.thumbnail].filter(Boolean)) fs.rmSync(p, {force: true});
    log(`  ${id} ${fmt}: checked on YouTube${c.deleteAfterUpload ? ', local video and thumbnail deleted' : ''}`);
    return true;
  };

  const waiting = () => ids.flatMap((id) => formats.filter((f) => state.peek(id)?.formats[f]?.status === 'uploaded').map((f) => [id, f])).filter(([id, f]) => !failed.has(`${id} ${f}`));
  const finishAll = async () => {
    for (const [id, fmt] of waiting()) {
      try {
        await finishOne(id, fmt);
      } catch (err) {
        if (err.stop) throw err;
        failed.set(`${id} ${fmt}`, err.message);
        log(`  ${id} ${fmt}: PROBLEM ${err.message}`);
      }
    }
  };

  let stopped;
  try {
    const todo = [...work.unfinished, ...work.batch];
    for (const [i, id] of todo.entries()) {
      log(`\n[${i + 1}/${todo.length}] ${id}`);
      for (const fmt of formats) {
        try {
          await uploadOne(id, fmt);
        } catch (err) {
          if (err.stop) throw err;
          failed.set(`${id} ${fmt}`, err.message);
          log(`  ${fmt}: PROBLEM ${err.message}`);
          break;
        }
      }
      if (failed.size >= 3) throw Object.assign(new Error('Three problems in this run, so it stopped early.'), {stop: true});
      await finishAll();
    }
    for (let waited = 0; waiting().length && waited < maxWaitMinutes; waited++) {
      if (!waited) log('\nWaiting for YouTube to finish processing...');
      await wait(60e3);
      await finishAll();
    }
  } catch (err) {
    stopped = err.message;
  }
  return {failed, stopped, waiting: waiting()};
};

module.exports = {missingPlaylists, plan, run, lastSlot};
