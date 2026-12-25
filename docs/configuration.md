# Configuration

Each project has a `publish.config.json` in its main folder. Start from an example:

| Example | For |
|---|---|
| [`shorts-only`](../examples/shorts-only.config.json) | Shorts without playlists |
| [`shorts-with-playlists`](../examples/shorts-with-playlists.config.json) | Shorts, playlists read from the text file |
| [`shorts-tech`](../examples/shorts-tech.config.json) | the same, several id prefixes, Science & Technology |
| [`long-and-shorts`](../examples/long-and-shorts.config.json) | a long video and a Short per topic |
| [`chaptered-series`](../examples/chaptered-series.config.json) | long and Short, one playlist per chapter |

## Expected folders

```
my-project/
├── publish.config.json
├── publish-state.json          written by the tool: what was uploaded. Commit it.
├── src/videos/<id>/youtube.md  title, description, tags
└── out/<id>/                   videos and thumbnails (deleted after upload), subtitles (kept)
```

In file and composition names, `{id}` is the folder name and `{Name}` is the same in PascalCase: `my-first-video` becomes `MyFirstVideo`.

## Settings

| Setting | Meaning | Default |
|---|---|---|
| `channel` | short name for the sign-in. Projects with the same name share it | required |
| `videosDir` | folder with one folder per video | `src/videos` |
| `idPattern` | regular expression: which folders are videos | all |
| `outDir` | output folder | `out` |
| `sourceDirs` | shared code; a change here means rendering again | `["src/shared"]` |
| `batch` | default batch size | `5` |
| `deleteAfterUpload` | delete the local video and thumbnail once checked | `true` |
| `render.entry`, `render.crf`, `render.concurrency` | Remotion entry file, quality, parallel tabs | `src/index.ts`, `18`, Remotion's own |
| `audio.files`, `audio.command` | files in `public/<id>/` that are made by a command if missing, and removed after the render | none |

### `schedule`

| Setting | Meaning | Default |
|---|---|---|
| `mode` | `schedule`, `private`, `unlisted` or `public` | `schedule` |
| `times` | publish times; two times mean two videos a day | `["06:00"]` |
| `timezone` | for example `Europe/London` | your computer's |
| `everyDays` | 1 = daily, 2 = every second day | `1` |
| `minHoursAhead` | time you have to check a video before it goes public | `24` |

With `public`, videos are visible before their thumbnail and subtitles are added.

### `upload`

| Setting | Meaning | Default |
|---|---|---|
| `category` | YouTube category by name, see below | `Education` |
| `language`, `audioLanguage` | language of the text and subtitles, and of the speech | `en`, same |
| `madeForKids` | YouTube's audience question | `false` |
| `containsSyntheticMedia` | the "altered or AI content" question: `true` for realistic altered or AI-made content | not declared |
| `paidPromotion` | the paid promotion question | not declared |
| `notifySubscribers` | | `true` |
| `createPlaylists` | create missing playlists; `false` stops with a message instead | `true` |
| `playlistPrivacy` | for new playlists | `public` |

These are declarations to YouTube, so answer them truthfully for your videos.

### `formats`

One entry for each upload made from a video, for example `long` and `short`.

| Setting | Meaning |
|---|---|
| `composition` | Remotion composition, for example `{Name}-Short` |
| `video` | file name in `out/<id>/` |
| `thumbnail`, `thumbnailFile`, `thumbnailScale` | Remotion still, its file name, and scale |
| `captions` | subtitle file in `out/<id>/`; leave out for none |
| `publishOffsetMinutes` | publish later than the slot: 720 = 12 hours |
| `text.file` | file with the texts, in the video's folder |
| `text.section` | regular expression for the heading that holds this format's text; leave out to use the whole file |
| `text.playlist`, `text.playlistSeparator` | regular expression that finds the playlist, and a separator if there are several |

## Playlists and category: `rules`

```json
"rules": [
  { "videos": "*", "format": "short", "playlists": ["My Shorts"] },
  { "videos": "ch-01-*", "format": "long", "playlists": ["Chapter 1", "Start here"] },
  { "videos": "ch-02-07", "playlists": [], "category": "Entertainment" }
]
```

- `*` means "anything". Leave out `format` to cover every format.
- If several rules fit, the later one wins.
- `playlists` holds names that match your channel exactly, or playlist ids (the part after `list=` in the link). `[]` means none.
- With no rule, `text.playlist` is used.

Categories: Film & Animation, Autos & Vehicles, Music, Pets & Animals, Sports, Travel & Events, Gaming, People & Blogs, Comedy, Entertainment, News & Politics, Howto & Style, Education, Science & Technology, Nonprofits & Activism.

## The text file

Either bold labels:

```markdown
## Long-form video

**Title:** How Tides Work

**Description:**
Why the sea rises and falls twice a day.

**Tags:** tides, ocean, moon
```

or headings. With a numbered list of titles, the first one is used:

```markdown
## Title (pick one)
1. How Tides Work
2. Why the Sea Rises

## Description
Why the sea rises and falls twice a day.

## Tags
tides, ocean, moon
```

`check` refuses texts that are missing, over YouTube's limits, contain `<` or `>`, or still contain `TODO`.
