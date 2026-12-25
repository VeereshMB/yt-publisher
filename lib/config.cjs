/** Reads <project>/publish.config.json. Every project-specific fact lives there, none in this tool. */
const fs = require('fs');
const path = require('path');

const FILE = 'publish.config.json';
/** YouTube's category names and numbers */
const CATEGORIES = {
  'Film & Animation': '1', 'Autos & Vehicles': '2', Music: '10', 'Pets & Animals': '15', Sports: '17', 'Travel & Events': '19', Gaming: '20',
  'People & Blogs': '22', Comedy: '23', Entertainment: '24', 'News & Politics': '25', 'Howto & Style': '26', Education: '27',
  'Science & Technology': '28', 'Nonprofits & Activism': '29',
};
const DEFAULTS = {
  videosDir: 'src/videos',
  outDir: 'out',
  idPattern: '.*',
  batch: 5,
  sourceDirs: ['src/shared'],
  render: {crf: 18, entry: 'src/index.ts'},
  upload: {category: 'Education', language: 'en', madeForKids: false, notifySubscribers: true, createPlaylists: true, playlistPrivacy: 'public'},
  schedule: {mode: 'schedule', times: ['06:00'], timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, everyDays: 1, minHoursAhead: 24},
  deleteAfterUpload: true,
};

const loadConfig = (dir) => {
  const root = path.resolve(dir);
  const file = path.join(root, FILE);
  if (!fs.existsSync(file)) throw new Error(`No ${FILE} in ${root}. Copy one from yt-publisher/examples and edit it.`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const c = {...DEFAULTS, ...raw, root};
  for (const k of ['render', 'upload', 'schedule']) c[k] = {...DEFAULTS[k], ...raw[k]};
  const bad = (m) => { throw new Error(`${FILE}: ${m}`); };
  if (!/^[\w-]+$/.test(c.channel ?? '')) bad('"channel" must be a short name such as "my-channel" (letters, digits, - and _)');
  if (!c.formats || !Object.keys(c.formats).length) bad('"formats" is empty');
  if (!Number.isInteger(c.batch) || c.batch < 1) bad('"batch" must be a whole number, 1 or more');
  if (!['schedule', 'private', 'unlisted', 'public'].includes(c.schedule.mode)) bad('schedule.mode must be schedule, private, unlisted or public');
  if (!c.schedule.times.length || c.schedule.times.some((t) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) bad('schedule.times must look like ["06:00"]');
  if (!Number.isInteger(c.schedule.everyDays) || c.schedule.everyDays < 1) bad('schedule.everyDays must be 1 or more');
  if (!(c.schedule.minHoursAhead >= 1)) bad('schedule.minHoursAhead must be 1 or more');
  new Intl.DateTimeFormat('en', {timeZone: c.schedule.timezone}); // throws on a wrong name
  new RegExp(c.idPattern);
  const category = (name, where) => { if (!Object.hasOwn(CATEGORIES, name)) bad(`${where} "${name}" is not a YouTube category. Choose one of: ${Object.keys(CATEGORIES).join(', ')}`); };
  category(c.upload.category, 'upload.category');
  c.rules = raw.rules ?? [];
  c.rules.forEach((r, i) => {
    const where = `rules[${i + 1}]`;
    const extra = Object.keys(r).filter((k) => !['videos', 'format', 'playlists', 'category'].includes(k));
    if (extra.length) bad(`${where} has an unknown setting "${extra[0]}"`);
    if (typeof r.videos !== 'string') bad(`${where} needs "videos", for example "bg-01-*"`);
    if (r.format !== undefined && !c.formats[r.format]) bad(`${where}: there is no format "${r.format}"`);
    if (r.playlists !== undefined && (!Array.isArray(r.playlists) || r.playlists.some((p) => typeof p !== 'string' || !p.trim() || p.length > 150))) bad(`${where}: "playlists" must be a list of names, for example ["My playlist"]`);
    if (r.category !== undefined) category(r.category, `${where} category`);
  });
  for (const [name, f] of Object.entries(c.formats)) {
    for (const k of ['composition', 'video']) if (!f[k]) bad(`formats.${name}.${k} is missing`);
    if (!f.text?.file) bad(`formats.${name}.text.file is missing`);
    if (!!f.thumbnail !== !!f.thumbnailFile) bad(`formats.${name}: give both thumbnail and thumbnailFile, or neither`);
    if ((f.publishOffsetMinutes ?? 0) < 0) bad(`formats.${name}.publishOffsetMinutes can't be negative`);
    for (const k of ['video', 'thumbnailFile', 'captions']) {
      if (f[k] && path.basename(f[k]) !== f[k]) bad(`formats.${name}.${k} must be a plain file name inside ${c.outDir}/<id>/`);
    }
  }
  return c;
};

/** bg-01-05 -> Bg0105, wr-135-plagiarism -> Wr135Plagiarism */
const pascal = (id) => id.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
const fill = (s, id) => s.replaceAll('{Name}', pascal(id)).replaceAll('{id}', id);

/** "bg-01-*" matches bg-01-05; without a star it is one exact video */
const matches = (pattern, id) => new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(id);
/** playlists and category from "rules"; when several rules fit, the later one wins */
const ruled = (c, id, fmt) => Object.assign({}, ...c.rules.filter((r) => matches(r.videos, id) && (!r.format || r.format === fmt)).map(({playlists, category}) => ({...(playlists && {playlists}), ...(category && {category})})));

const listIds = (c) =>
  fs.readdirSync(path.join(c.root, c.videosDir), {withFileTypes: true})
    .filter((d) => d.isDirectory() && new RegExp(c.idPattern).test(d.name))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));

const outFile = (c, id, name) => path.join(c.root, c.outDir, id, fill(name, id));

module.exports = {CATEGORIES, matches, ruled, loadConfig, listIds, pascal, fill, outFile};
