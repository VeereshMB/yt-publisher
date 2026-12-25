# Google setup

You need this once. It takes about 20 minutes and is free; no card is needed. Use the Google account that owns your YouTube channel. Google changes these screens from time to time, so names may differ a little.

## 1. Create a project

Open https://console.cloud.google.com, click the project menu at the top, then **New project**. Give it a name such as `my-video-uploader`, create it and select it.

## 2. Turn on the YouTube API

Open https://console.cloud.google.com/apis/library/youtube.googleapis.com and click **Enable**.

## 3. Describe the app

Open https://console.cloud.google.com/auth/overview and click **Get started**. Enter an app name (don't use "YouTube" or "Google" in it) and your email, and choose **External**.

## 4. Add yourself as a test user

Open **Audience → Test users → Add users** and add the account that owns the channel.

The app can stay in **Testing**. Google then ends your sign-in after 7 days, and you run `auth` again. To avoid that, publish the app; Google first asks for a home page, a privacy policy link and their domain on the **Branding** page.

## 5. Create the key

Open **Clients → Create client**, choose **Desktop app**, leave the AI agent option off, and create it. Click **Download JSON** straight away, because the secret may not be shown again. Then move the file:

```bash
mkdir -p ~/.config/yt-publisher && mv ~/Downloads/client_secret_*.json ~/.config/yt-publisher/client_secret.json
```

Never put this file in a project, a repository or a chat.

## 6. Verify your phone

Custom thumbnails need this: https://www.youtube.com/verify

## 7. Sign in

In your Remotion project:

```bash
npx yt-publisher auth
```

Choose the account and the channel. If Google warns that the app isn't verified, that is your own app: continue. Tick the YouTube permission if there is a box. The terminal then shows the name of your channel.

## If something goes wrong

| Message | What to do |
|---|---|
| `access_denied` | Add your account under **Test users** (step 4) |
| Sign-in has expired | Run `auth` again (normal every 7 days in Testing) |
| `accessNotConfigured` | Turn on the YouTube API (step 2) in the same project as the key |
| `youtubeSignupRequired` | This account has no channel; sign in with the right one |
| `forbidden` on a thumbnail | Verify your phone (step 6) |
| `quotaExceeded` | Run again tomorrow; it continues where it stopped |
