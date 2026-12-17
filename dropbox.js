// Dropbox 로그인(PKCE)과 파일 API. 앱 키는 공개해도 되는 식별자이고, 앱 비밀은 쓰지 않는다.
// 권한은 Dropbox의 앱 폴더 하나뿐이다.

const APP_KEY = 'sleymxqmnltsyfs';
const TOKEN_URL = 'https://api.dropboxapi.com/oauth2/token';
const LOGIN = 'pomodoro.login';
const PENDING = 'pomodoro.login-pending';

const base64url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const randomText = () => base64url(crypto.getRandomValues(new Uint8Array(48)));
const redirectUri = () => new URL('./', location.href).href;

export class DropboxError extends Error {
  constructor(status, detail) {
    super(`Dropbox 오류 ${status}: ${detail}`);
    this.status = status;
  }
}

export class LoginExpired extends Error {}

export const loggedIn = () => localStorage.getItem(LOGIN) !== null;

export async function login() {
  const pending = { verifier: randomText(), state: randomText() };
  localStorage.setItem(PENDING, JSON.stringify(pending));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier));
  location.assign('https://www.dropbox.com/oauth2/authorize?' + new URLSearchParams({
    client_id: APP_KEY,
    response_type: 'code',
    token_access_type: 'offline',
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(digest)),
    state: pending.state,
    redirect_uri: redirectUri(),
  }));
}

/** Dropbox에서 돌아온 주소면 로그인을 마친다. */
export async function finishLogin() {
  const query = new URLSearchParams(location.search);
  if (!query.has('state')) return;
  const pending = JSON.parse(localStorage.getItem(PENDING) ?? 'null');
  localStorage.removeItem(PENDING);
  history.replaceState(null, '', redirectUri());
  if (query.has('error')) throw new Error('Dropbox 연결을 취소했습니다.');
  if (!pending || query.get('state') !== pending.state) {
    throw new Error('로그인 요청이 맞지 않습니다. 다시 연결해 주세요.');
  }
  const token = await requestToken({
    grant_type: 'authorization_code',
    code: query.get('code'),
    code_verifier: pending.verifier,
    redirect_uri: redirectUri(),
  });
  localStorage.setItem(LOGIN, token.refresh_token);
}

async function requestToken(params) {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({ client_id: APP_KEY, ...params }),
    signal: AbortSignal.timeout(20000),
  });
  const body = await response.json();
  if (response.ok) return body;
  if (body.error === 'invalid_grant') throw new LoginExpired('Dropbox에 다시 연결해 주세요.');
  throw new DropboxError(response.status, body.error_description ?? body.error);
}

let access = { token: '', expires: 0 };

async function accessToken() {
  if (Date.now() > access.expires - 60000) {
    const token = await requestToken({
      grant_type: 'refresh_token', refresh_token: localStorage.getItem(LOGIN) ?? '',
    });
    access = { token: token.access_token, expires: Date.now() + token.expires_in * 1000 };
  }
  return access.token;
}

async function call(url, headers, body) {
  for (let retry = false; ; retry = true) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await accessToken()}`, ...headers },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) return response;
    if (response.status === 401 && !retry) {
      access.expires = 0;
      continue;
    }
    throw new DropboxError(response.status, (await response.text()).slice(0, 200));
  }
}

const rpc = async (endpoint, args) =>
  (await call(`https://api.dropboxapi.com/2/${endpoint}`, { 'Content-Type': 'application/json' }, JSON.stringify(args))).json();

/** 앱 폴더의 파일 목록: [{path, rev}]. */
export async function list() {
  let page = await rpc('files/list_folder', { path: '' });
  const entries = [...page.entries];
  while (page.has_more) {
    page = await rpc('files/list_folder/continue', { cursor: page.cursor });
    entries.push(...page.entries);
  }
  return entries.filter((e) => e['.tag'] === 'file').map((e) => ({ path: e.path_lower, rev: e.rev }));
}

/** rev까지 지정해 읽으므로 목록과 내용이 어긋나지 않는다. */
export async function download(rev) {
  const response = await call('https://content.dropboxapi.com/2/files/download',
    { 'Dropbox-API-Arg': JSON.stringify({ path: `rev:${rev}` }) });
  return response.text();
}

/** `rev`가 있으면 그 판을 고치고, 없으면 새로 만든다. 그사이 바뀌었으면 409. 새 rev를 돌려준다. */
export async function upload(path, text, rev) {
  const mode = rev ? { '.tag': 'update', update: rev } : { '.tag': 'add' };
  const response = await call('https://content.dropboxapi.com/2/files/upload', {
    'Content-Type': 'application/octet-stream',
    'Dropbox-API-Arg': JSON.stringify({ path, mode, autorename: false, mute: true, strict_conflict: true }),
  }, new TextEncoder().encode(text));
  return (await response.json()).rev;
}

/** 그 판 그대로일 때만 지운다. 그사이 바뀌었으면 409. */
export const remove = (path, rev) => rpc('files/delete_v2', { path, parent_rev: rev });

export async function logout() {
  try {
    await call('https://api.dropboxapi.com/2/auth/token/revoke', {});
  } finally {
    localStorage.removeItem(LOGIN);
    access = { token: '', expires: 0 };
  }
}
