/**
 * Google sign-in for a desktop app (browser + 127.0.0.1 + PKCE).
 * Logins live in ~/.config/yt-publisher, outside every project, readable only by you.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const {spawn} = require('child_process');
const {writeJson} = require('./state.cjs');

const HOME = path.join(os.homedir(), '.config', 'yt-publisher');
const SECRET = path.join(HOME, 'client_secret.json');
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl'; // the one scope that covers video, thumbnail, subtitles and playlists
const tokenFile = (channel) => path.join(HOME, 'tokens', `${channel}.json`);

const client = () => {
  if (!fs.existsSync(SECRET)) throw new Error(`Google key file not found. Do the one-time setup in docs/google-setup.md, then save it as ${SECRET}`);
  const j = JSON.parse(fs.readFileSync(SECRET, 'utf8')).installed;
  if (!j?.client_id) throw new Error(`${SECRET} is not a "Desktop app" key. Create an OAuth client of type Desktop app.`);
  fs.chmodSync(SECRET, 0o600);
  return j;
};

const tokenCall = async (params) => {
  const c = client();
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({client_id: c.client_id, client_secret: c.client_secret, ...params}),
    signal: AbortSignal.timeout(30e3),
  });
  const j = await r.json();
  if (r.ok) return j;
  if (j.error === 'invalid_grant') throw new Error('Your Google sign-in has expired. Run the auth command again. Google does this every 7 days while the app is in Testing (see docs/google-setup.md).');
  throw new Error(`Google sign-in failed: ${j.error_description ?? j.error}`);
};

const signIn = async (channel) => {
  const {client_id} = client();
  const verifier = crypto.randomBytes(48).toString('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  const server = http.createServer();
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const redirect_uri = `http://127.0.0.1:${server.address().port}`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id, redirect_uri, state, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent select_account',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })}`;
  console.log(`\nOpening Google in your browser. Choose the account and channel for "${channel}".\nIf nothing opens, paste this link in your browser:\n\n${url}\n`);
  if (process.platform === 'darwin') spawn('open', [url], {stdio: 'ignore', detached: true}).unref();
  let timer;
  try {
    const code = await new Promise((ok, no) => {
      timer = setTimeout(() => no(new Error('No sign-in within 10 minutes.')), 600e3);
      server.on('request', (req, res) => {
        const q = new URL(req.url, redirect_uri).searchParams;
        if (q.get('state') !== state) return void res.writeHead(404).end();
        res.writeHead(200, {'content-type': 'text/plain; charset=utf-8', connection: 'close'}).end('Done. You can close this tab and go back to the terminal.');
        if (q.get('code')) ok(q.get('code'));
        else no(new Error(`Google said: ${q.get('error')}`));
      });
    });
    const t = await tokenCall({grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri});
    if (!t.refresh_token) throw new Error('Google sent no long-term sign-in. Run auth again.');
    writeJson(tokenFile(channel), {refresh_token: t.refresh_token}, 0o600);
  } finally {
    clearTimeout(timer);
    server.close();
  }
};

/** returns getToken(): a valid access token, renewed when needed */
const tokenSource = (channel) => {
  const file = tokenFile(channel);
  if (!fs.existsSync(file)) throw new Error(`Not signed in for "${channel}". Run the auth command first.`);
  const {refresh_token} = JSON.parse(fs.readFileSync(file, 'utf8'));
  let token, until = 0;
  return async (fresh) => {
    if (fresh || Date.now() > until) {
      const t = await tokenCall({grant_type: 'refresh_token', refresh_token});
      token = t.access_token;
      until = Date.now() + (t.expires_in - 120) * 1000;
    }
    return token;
  };
};

module.exports = {signIn, tokenSource, HOME, SECRET};
