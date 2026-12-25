/**
 * Reads title, description, tags and playlists from a youtube.md. Two styles work, also mixed:
 *   **Title:** text            (bold labels)
 *   ## Title                   (headings; a numbered "pick one" list gives its first line)
 */
const fs = require('fs');
const path = require('path');
const {ruled} = require('./config.cjs');

const headings = (lines) => {
  let fence = false;
  return lines.flatMap((l, i) => {
    if (/^```/.test(l)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.+)$/.exec(l);
    return m ? [{i, level: m[1].length, text: m[2]}] : [];
  });
};

/** the part of the file under the heading that matches, up to the next heading of the same or a higher level */
const section = (md, pattern) => {
  if (!pattern) return md;
  const lines = md.split('\n');
  const hs = headings(lines);
  const h = hs.find((x) => new RegExp(pattern, 'i').test(x.text));
  if (!h) return null;
  const end = hs.find((x) => x.i > h.i && x.level <= h.level)?.i ?? lines.length;
  return lines.slice(h.i + 1, end).join('\n');
};

const field = (md, word) => {
  const bold = new RegExp(`^\\*\\*${word}:\\*\\*[ \\t]*([\\s\\S]*?)(?=\\n\\*\\*[A-Z][^*\\n]*:\\*\\*|\\n---\\s*(?:\\n|$)|\\n#{1,6} |$(?![\\s\\S]))`, 'im').exec(md);
  if (bold) return bold[1].trim();
  const lines = md.split('\n');
  const hs = headings(lines);
  const k = hs.findIndex((h) => h.level > 1 && new RegExp(`^(shorts )?${word}\\b`, 'i').test(h.text));
  if (k < 0) return '';
  const body = lines.slice(hs[k].i + 1, hs[k + 1]?.i ?? lines.length);
  const rule = body.findIndex((l) => /^---\s*$/.test(l));
  return (rule < 0 ? body : body.slice(0, rule)).join('\n').trim();
};

const tagLength = (tags) => tags.reduce((n, t) => n + t.length + (/\s/.test(t) ? 2 : 0), Math.max(0, tags.length - 1));

const readText = (c, id, fmt) => {
  const t = c.formats[fmt].text;
  const file = path.join(c.root, c.videosDir, id, t.file);
  const where = `${id} (${fmt})`;
  if (!fs.existsSync(file)) return {problems: [`${where}: ${t.file} is missing`]};
  const md = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const part = section(md, t.section);
  if (part === null) return {problems: [`${where}: no heading matches "${t.section}" in ${t.file}`]};
  const first = field(part, 'title').split('\n').find((l) => l.trim()) ?? '';
  const title = first.replace(/^\s*(?:\d+\.|[-*])\s+/, '').trim();
  const description = field(part, 'description');
  const tags = field(part, 'tags').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  const rule = ruled(c, id, fmt);
  let playlists = rule.playlists ?? [];
  if (!rule.playlists && t.playlist) {
    const m = new RegExp(t.playlist, 'im').exec(md);
    const found = m?.slice(1).find(Boolean);
    if (found) playlists = (t.playlistSeparator ? found.split(t.playlistSeparator) : [found]).map((x) => x.trim()).filter(Boolean);
  }
  const problems = [];
  if (!title) problems.push(`${where}: no title`);
  if (title.length > 100) problems.push(`${where}: title is ${title.length} characters (limit 100)`);
  if (!description) problems.push(`${where}: no description`);
  if (Buffer.byteLength(description) > 5000) problems.push(`${where}: description is over 5000 bytes`);
  if (/[<>]/.test(title + description)) problems.push(`${where}: YouTube refuses < and > in the title or description`);
  if (/\bTODO\b/.test(title + description)) problems.push(`${where}: still has a TODO in the title or description`);
  if (tagLength(tags) > 500) problems.push(`${where}: tags are ${tagLength(tags)} characters (limit 500)`);
  if (!rule.playlists && t.playlist && !playlists.length) problems.push(`${where}: no playlist found`);
  return {title, description, tags, playlists, category: rule.category ?? c.upload.category, problems};
};

/** "... playlist title:** X" followed by "... playlist description:** text", anywhere in the project */
const playlistDescription = (c, ids, title) => {
  for (const id of ids) {
    for (const file of new Set(Object.values(c.formats).map((f) => f.text.file))) {
      const p = path.join(c.root, c.videosDir, id, file);
      if (!fs.existsSync(p)) continue;
      const md = fs.readFileSync(p, 'utf8');
      for (const m of md.matchAll(/^\*\*[^*\n]*playlist title:\*\* (.+)\n+\*\*[^*\n]*playlist description:\*\*\n([\s\S]*?)(?=\n\*\*|\n---|\n#)/gim)) {
        if (m[1].trim() === title) return m[2].trim();
      }
    }
  }
  return '';
};

module.exports = {readText, playlistDescription, section, field, tagLength};
