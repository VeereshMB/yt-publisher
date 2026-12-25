# yt-publisher

Publish a whole series of [Remotion](https://remotion.dev) videos to YouTube with one command. For every video in the batch it renders, uploads, schedules, adds the thumbnail, subtitles and playlists, checks the result, and then frees the disk space.

```console
$ npx yt-publisher run --count 1

[1/1] bg-01-03
  long: rendered in 5.2 min
  long: uploading 11 MB
  long: uploaded https://youtu.be/…, goes public Sun, 27 Dec 2026, 06:00
  short: rendered in 4.8 min
  short: uploading 10 MB
  short: uploaded https://youtu.be/…, goes public Sun, 27 Dec 2026, 18:00

Waiting for YouTube to finish processing...
  bg-01-03 long: checked on YouTube, local video and thumbnail deleted
  bg-01-03 short: checked on YouTube, local video and thumbnail deleted

Batch complete.
```

*(Illustrative output; render times depend on your computer.)*

## Why

Making a series as code is easy to scale. Uploading it is not: every video means the same form with title, description, tags, thumbnail, subtitles, playlist, audience and date. This tool fills in that form from text files that live next to each video.

- **Batches you control.** Choose how many videos, where to start, or exactly which ones.
- **Nothing goes up twice.** Progress is saved after every step. A lost connection, a crash or a used-up quota continues on the next run.
- **Time to check.** Videos stay private until their publish time, at least 24 hours by default.
- **Safe clean-up.** Local files are deleted only after YouTube has processed the video and its length matches.
- **One tool, many projects.** Everything specific to a project is in its `publish.config.json`.
- **No dependencies.** Plain Node.js, using the Remotion already in your project.

## Quick start

You need Node.js 20 or newer and a Remotion project with one folder per video.

1. Install it in your Remotion project:

   ```bash
   npm install --save-dev github:VeereshMB/yt-publisher
   ```

2. Copy the closest file from [`examples/`](examples) into the project as `publish.config.json` and adapt it. See [docs/configuration.md](docs/configuration.md).

3. Check the settings and texts. This works offline:

   ```bash
   npx yt-publisher check
   ```

4. Create your own Google key (once, about 20 minutes): [docs/google-setup.md](docs/google-setup.md). Then sign in:

   ```bash
   npx yt-publisher auth
   ```

5. See what would happen, then upload one video:

   ```bash
   npx yt-publisher plan --count 1
   ```

   ```bash
   npx yt-publisher run --count 1
   ```

**Using it from a folder next to your projects?** Clone it there and add `"yt": "node ../yt-publisher/cli.cjs"` to the project's `package.json` scripts. Then use `npm run yt -- plan`, `npm run yt -- run`, and so on.

## Commands

| Command | What it does |
|---|---|
| `check` | tests the settings and every text; no internet needed |
| `plan` | shows the next batch with times, category and playlists; changes nothing |
| `auth` | signs in to YouTube |
| `playlists` | compares the playlists in the settings with your channel |
| `run` | does the batch; asks once before it starts |
| `status` | what is done, half done and left |
| `render <id>` | renders one video without uploading |
| `skip <id>` / `unskip <id>` | never upload this video / undo |

| Option | What it does |
|---|---|
| `--count 10` | batch size for this run |
| `--from <id>` | start the batch at this video |
| `--only <id>` | exactly this video; can be repeated |
| `--mode private` | `schedule`, `private`, `unlisted` or `public` for this run |
| `--keep` | keep the local files |
| `--yes` | start without asking |
| `--frames 0-30` | with `render`: only part of the video |
| `--project <folder>` | work on a project in another folder |

## Documentation

- [Google setup](docs/google-setup.md): create your key and sign in
- [Configuration](docs/configuration.md): every setting, the text format, playlists and categories
- [How it works](docs/how-it-works.md): the steps, the safety rules and the code

## Limits

- YouTube allows 100 API uploads a day by default, plus 10,000 units for everything else. A video with a thumbnail, subtitles and one playlist uses about 500 units. See [YouTube's quota page](https://developers.google.com/youtube/v3/determine_quota_cost).
- The YouTube API can't pin comments, add end screens or set a Short's "Related video". Do those in YouTube Studio.
- Used so far on macOS. The tests also run on Linux; Windows is untested.
- Publishing faster doesn't make content better. YouTube limits monetization of [mass-produced or repetitive content](https://support.google.com/youtube/answer/1311392).

## Tests

```bash
npm test
```

The tests run the whole flow against a fake YouTube server on your computer, including dropped connections, crashes, used-up quota and rejected videos. Nothing is uploaded.

## Security

You use your own Google key. The key and sign-in are stored in `~/.config/yt-publisher`, outside your projects, readable only by you. The tool contains no code to delete videos or edit ones it didn't upload. You can remove its access at any time at https://myaccount.google.com/permissions.

## License

[MIT](LICENSE). Remotion has [its own license](https://www.remotion.dev/license), which some companies need to buy. This project is not affiliated with YouTube, Google or Remotion.
