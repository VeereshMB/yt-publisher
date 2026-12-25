# How it works

```mermaid
flowchart LR
  A[Render] --> B[Upload as private<br/>with a publish time]
  B --> C[Wait for YouTube<br/>to process it]
  C --> D[Thumbnail, subtitles,<br/>playlists]
  D --> E{Length and<br/>status right?}
  E -- yes --> F[Delete local video<br/>and thumbnail]
  E -- no --> G[Keep files,<br/>report the problem]
```

Uploading doesn't wait for processing: while YouTube works on one video, the next one renders.

## Safety rules

**Never upload twice.** `publish-state.json` is saved after every step. The address of a running upload is saved too, so after a crash the tool asks YouTube how much it received, and continues or picks up the finished video. A video whose exact title is already on the channel is left alone.

**Never delete too early.** A local file goes only when YouTube reports the video as processed and its length matches the file. Rejected, failed or still-processing videos keep their files.

**Never publish by surprise.** Videos are private until their time. An interrupted upload with an old publish time gets a new one, because YouTube publishes at once when the time is in the past. If YouTube loses the publish time, the tool reports it.

**Never use the wrong channel.** A project remembers its channel and refuses another one.

**Stop early.** Settings, texts, sign-in and playlists are checked before the first render. A used-up quota or three problems end the run; the next run continues.

## Rendering

It uses the project's own `@remotion/renderer`, so versions match. The project is bundled once per run, with `public/` linked instead of copied, and the bundle is deleted at the end. A video is rendered again only if its sources are newer than the file. A render is written under a temporary name first, so a stopped one never looks finished.

## Code

| File | Job |
|---|---|
| `cli.cjs` | commands and options |
| `lib/config.cjs` | reads and checks the settings |
| `lib/metadata.cjs` | reads titles, descriptions, tags and playlists |
| `lib/schedule.cjs` | finds publish times, including clock changes |
| `lib/state.cjs` | progress file and one-run-at-a-time lock |
| `lib/auth.cjs` | Google sign-in for desktop apps (OAuth with PKCE) |
| `lib/youtube.cjs` | YouTube Data API calls, resumable upload |
| `lib/render.cjs` | Remotion rendering |
| `lib/pipeline.cjs` | the whole flow |
| `test/` | the flow against a fake YouTube |
