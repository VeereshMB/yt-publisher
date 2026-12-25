/** The few YouTube Data API v3 calls this tool needs. It has no call that deletes or edits existing videos. */
const fs = require('fs');
const path = require('path');

class YouTubeError extends Error {
  constructor(status, reason, message) {
    super(`YouTube: ${message}${reason ? ` (${reason})` : ''}`);
    this.status = status;
    this.reason = reason;
    /** true = pointless to go on today; run again later */
    this.stop = status === 401 || ['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded', 'uploadLimitExceeded', 'uploadRateLimitExceeded', 'youtubeSignupRequired', 'accessNotConfigured', 'insufficientPermissions', 'forbidden'].includes(reason);
  }
}
const toError = async (r) => {
  let j;
  try { j = JSON.parse(await r.text()); } catch { /* not JSON */ }
  return new YouTubeError(r.status, j?.error?.errors?.[0]?.reason, (j?.error?.message ?? `HTTP ${r.status}`).replace(/<[^>]+>/g, ''));
};
/** a playlist can be given by name or by its id (the part after list= in its link) */
const isPlaylistId = (s) => /^PL[\w-]{8,}$/.test(s);
const seconds = (iso) => {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? '');
  return m ? (+(m[1] ?? 0)) * 86400 + (+(m[2] ?? 0)) * 3600 + (+(m[3] ?? 0)) * 60 + +(m[4] ?? 0) : null;
};
const TYPES = {'.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png'};

const createYouTube = ({getToken, base = 'https://www.googleapis.com', wait = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {}}) => {
  const send = async (url, opt = {}, {retry = false, ms = 120e3} = {}) => {
    for (let n = 0, fresh = false; ; n++) {
      let r;
      try {
        r = await fetch(url, {...opt, headers: {...opt.headers, authorization: `Bearer ${await getToken(fresh)}`}, signal: AbortSignal.timeout(ms)});
      } catch (err) {
        if (!retry || n >= 4) throw err;
        await wait(2000 * 2 ** n);
        continue;
      }
      if (r.status === 401 && !fresh) { fresh = true; continue; }
      if (r.status >= 500 && retry && n < 4) { await wait(2000 * 2 ** n); continue; }
      return r;
    }
  };
  const call = async (method, resource, query, body) => {
    const r = await send(`${base}/youtube/v3/${resource}?${new URLSearchParams(query)}`, {
      method, ...(body && {body: JSON.stringify(body), headers: {'content-type': 'application/json; charset=UTF-8'}}),
    }, {retry: method === 'GET'}); // a repeated create could make a duplicate, so only reads are retried
    if (!r.ok) throw await toError(r);
    return r.json();
  };
  const all = async (resource, query) => {
    const items = [];
    let pageToken;
    do {
      const j = await call('GET', resource, {...query, maxResults: '50', ...(pageToken && {pageToken})});
      items.push(...(j.items ?? []));
      pageToken = j.nextPageToken;
    } while (pageToken);
    return items;
  };

  const channel = async () => {
    const c = (await call('GET', 'channels', {part: 'snippet,contentDetails', mine: 'true'})).items?.[0];
    if (!c) throw new YouTubeError(400, 'youtubeSignupRequired', 'this Google account has no YouTube channel');
    return {id: c.id, title: c.snippet.title, uploads: c.contentDetails.relatedPlaylists.uploads};
  };
  /** Map of title -> video id for everything already on the channel, private ones included */
  const uploadedTitles = async (uploads) => {
    try {
      return new Map((await all('playlistItems', {part: 'snippet', playlistId: uploads})).map((i) => [i.snippet.title, i.snippet.resourceId.videoId]));
    } catch (err) {
      if (err.reason === 'playlistNotFound') return new Map(); // a new channel with no uploads yet
      throw err;
    }
  };

  /**
   * Resumable upload. `session` keeps the upload address between runs: after a crash we first ask YouTube
   * how much it has (maybe all of it), so the same file is never uploaded twice.
   */
  const upload = async ({file, body, notifySubscribers, session}) => {
    const size = fs.statSync(file).size;
    const start = async () => {
      const r = await send(`${base}/upload/youtube/v3/videos?${new URLSearchParams({uploadType: 'resumable', part: Object.keys(body).join(','), notifySubscribers: String(notifySubscribers)})}`, {
        method: 'POST', body: JSON.stringify(body),
        headers: {'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4'},
      }, {retry: true}); // safe: an unused upload address creates nothing
      if (!r.ok) throw await toError(r);
      const uri = r.headers.get('location');
      if (!uri) throw new Error('YouTube gave no upload address');
      session.set(uri);
      return uri;
    };
    let uri = session.get();
    let from = uri ? null : 0; // null = ask YouTube how far it got
    uri ??= await start();
    for (let fails = 0; ;) {
      let r;
      try {
        if (from === null) {
          r = await send(uri, {method: 'PUT', headers: {'content-range': `bytes */${size}`}});
        } else {
          const part = await fs.openAsBlob(file);
          r = await send(uri, {method: 'PUT', body: part.slice(from), headers: {'content-type': 'video/mp4', 'content-range': `bytes ${from}-${size - 1}/${size}`}}, {ms: 3600e3});
        }
      } catch (err) {
        r = null;
        if (++fails > 6) throw err;
      }
      if (r?.ok) return r.json();
      if (r?.status === 308) {
        const m = /bytes=0-(\d+)/.exec(r.headers.get('range') ?? '');
        const next = m ? Number(m[1]) + 1 : 0;
        if (from !== null && next <= from && ++fails > 6) throw new Error('The upload is not moving forward');
        from = next;
        continue;
      }
      if (r && [404, 410].includes(r.status)) {
        session.clear();
        if (++fails > 6) throw await toError(r);
        uri = await start();
        from = 0;
        continue;
      }
      if (r && r.status < 500) { session.clear(); throw await toError(r); }
      if (r && ++fails > 6) throw await toError(r);
      log('  connection problem, continuing the upload...');
      await wait(Math.min(60e3, 2000 * 2 ** fails));
      from = null;
    }
  };

  const video = async (id) => {
    const v = (await call('GET', 'videos', {part: 'status,processingDetails,contentDetails', id})).items?.[0];
    return v && {
      upload: v.status.uploadStatus, why: v.status.rejectionReason ?? v.status.failureReason, privacy: v.status.privacyStatus, publishAt: v.status.publishAt,
      processing: v.processingDetails?.processingStatus, seconds: seconds(v.contentDetails?.duration),
    };
  };
  const setThumbnail = async (videoId, file) => {
    const r = await send(`${base}/upload/youtube/v3/thumbnails/set?${new URLSearchParams({videoId, uploadType: 'media'})}`,
      {method: 'POST', body: fs.readFileSync(file), headers: {'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'}}, {retry: true});
    if (!r.ok) throw await toError(r);
  };
  const addCaptions = async (videoId, file, language) => {
    const b = `yt-publisher-${Date.now()}`;
    const r = await send(`${base}/upload/youtube/v3/captions?${new URLSearchParams({part: 'snippet', uploadType: 'multipart'})}`, {
      method: 'POST', headers: {'content-type': `multipart/related; boundary=${b}`},
      body: `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({snippet: {videoId, language, name: ''}})}\r\n--${b}\r\nContent-Type: application/octet-stream\r\n\r\n${fs.readFileSync(file, 'utf8')}\r\n--${b}--\r\n`,
    });
    if (!r.ok && r.status !== 409) throw await toError(r); // 409 = these subtitles are already there
  };

  let mine; // title -> id
  const playlists = async () => (mine ??= new Map((await all('playlists', {part: 'snippet', mine: 'true'})).map((p) => [p.snippet.title, p.id])));
  const playlistId = async (title, {description, privacy, create}) => {
    if (isPlaylistId(title)) return title;
    await playlists();
    if (!mine.has(title)) {
      if (!create) throw new Error(`There is no playlist "${title}" on the channel`);
      try {
        const p = await call('POST', 'playlists', {part: 'snippet,status'}, {snippet: {title, description: description()}, status: {privacyStatus: privacy}});
        mine.set(title, p.id);
        log(`  new playlist: ${title}`);
      } catch (err) {
        mine = undefined; // look again next time instead of guessing
        throw err;
      }
    }
    return mine.get(title);
  };
  const addToPlaylist = async (videoId, id) => {
    let there = [];
    try {
      there = (await call('GET', 'playlistItems', {part: 'id', playlistId: id, videoId})).items ?? [];
    } catch (err) {
      if (!['videoNotFound', 'playlistNotFound'].includes(err.reason)) throw err; // brand-new playlist, not visible yet
    }
    if (!there.length) await call('POST', 'playlistItems', {part: 'snippet'}, {snippet: {playlistId: id, resourceId: {kind: 'youtube#video', videoId}}});
  };

  return {channel, uploadedTitles, upload, video, setThumbnail, addCaptions, playlists, playlistId, addToPlaylist};
};

module.exports = {isPlaylistId, createYouTube, YouTubeError, seconds};
