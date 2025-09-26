/***** Config *****/
const CONFIG = {
  // Google Drive image URL (e.g., https://drive.google.com/file/d/XXXXX/view)
  DRIVE_IMAGE_URL: ' https://drive.google.com/file/d/XXXXX/view?usp=drive_link',

  // Common post text and ALT
  POST_TEXT: 'ポスト内容をここに記入します。',
  ALT_TEXT: 'ALTテキストをここに記入します。',

  TWITTER: {
    CONSUMER_KEY: 'XXXX',              // API Key
    CONSUMER_SECRET: 'YYYY',           // API Key Secret
    ACCESS_TOKEN: 'ZZZZ',              // Access Token
    ACCESS_TOKEN_SECRET: 'AAAA',       // Access Token Secret
    REPLY_SETTINGS: 'following'     // 'following', 'mentionedUsers', 'subscribers', 'verified', 'everyone'
  },

  // Bluesky credentials
  BLUESKY: {
    IDENTIFIER: 'yourname.bsky.social',
    APP_PASSWORD: 'aaaa-bbbb-cccc-dddd'
  },

  // Bluesky limits
  BSKY_MAX_BYTES: 975000,
  BSKY_MAX_DIM: 2000
};

function xDebugVerify() {
  const url = 'https://api.twitter.com/1.1/account/verify_credentials.json';
  const headers = { Authorization: x_oauth1Header_('GET', url, {}) };
  const res = UrlFetchApp.fetch(url, {method:'get', headers, muteHttpExceptions:true});
  Logger.log('code=' + res.getResponseCode() + ' body=' + res.getContentText());
  Logger.log('x-access-level=' + (res.getAllHeaders()['x-access-level'] || 'n/a'));
}

/***** Main *****/
function postToTwitterAndBluesky() {
  // Get image from Drive
  const fileId = extractFileIdFromDriveUrl(CONFIG.DRIVE_IMAGE_URL);
  if (!fileId) throw new Error('Drive のファイルIDを URL から抽出できませんでした。');
  const origBlob = DriveApp.getFileById(fileId).getBlob();

  // Post to Twitter (X)
  const xMediaId = xUploadImageV11_Chunked_(origBlob);
  xSetAltTextV11_(xMediaId, CONFIG.ALT_TEXT);
  const xTweetId = xCreateTweetV2_OAuth1_(CONFIG.POST_TEXT, xMediaId, CONFIG.TWITTER.REPLY_SETTINGS);
  Logger.log('X posted: https://x.com/i/web/status/' + xTweetId);

  // Post to Bluesky (resize if needed)
  const session = bskyCreateSession_(); // {accessJwt, did}
  const { blobForBsky, width, height } = ensureBskyConstraints_(fileId, origBlob);
  const bskyBlob = bskyUploadBlob_(session.accessJwt, blobForBsky);
  const bskyUri = bskyCreatePost_(session.accessJwt, session.did, CONFIG.POST_TEXT, bskyBlob, CONFIG.ALT_TEXT, width, height);
  Logger.log('Bluesky posted: ' + bskyUri);

  // Return summary
  return { xTweetId, bskyUri };
}

/***** Twitter (X) *****/

/***** OAuth 1.0a helper *****/
function x_oauth1Header_(method, url, extraParams) {
  const ck = CONFIG.TWITTER.CONSUMER_KEY;
  const cs = CONFIG.TWITTER.CONSUMER_SECRET;
  const at = CONFIG.TWITTER.ACCESS_TOKEN;
  const as = CONFIG.TWITTER.ACCESS_TOKEN_SECRET;

  const nonce = Utilities.getUuid().replace(/-/g, '');
  const timestamp = Math.floor(Date.now() / 1000).toString();

  const oauthParams = {
    oauth_consumer_key: ck,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: timestamp,
    oauth_token: at,
    oauth_version: '1.0'
  };

  // Params to sign = OAuth + query (+ form params only for x-www-form-urlencoded)
  const urlObj = UrlFetchApp.getRequest(url);
  const query = {};
  const qMatch = url.match(/\?(.+)$/);
  if (qMatch) {
    qMatch[1].split('&').forEach(kv => {
      const [k, v=''] = kv.split('=');
      query[decodeURIComponent(k)] = decodeURIComponent(v);
    });
  }

  const baseParams = Object.assign({}, oauthParams, query, (extraParams || {}));

  // Build signature
  const enc = s => encodeURIComponent(s).replace(/[!*()']/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const paramStr = Object.keys(baseParams).sort().map(k => `${enc(k)}=${enc(baseParams[k])}`).join('&');
  const baseUrl = url.split('?')[0];
  const baseString = [method.toUpperCase(), enc(baseUrl), enc(paramStr)].join('&');

  const signingKey = `${enc(cs)}&${enc(as)}`;
  const sigBytes = Utilities.computeHmacSignature(
     Utilities.MacAlgorithm.HMAC_SHA_1,
     baseString,
     signingKey,
     Utilities.Charset.UTF_8
  );
  const signature = Utilities.base64Encode(sigBytes);

  const headerParams = Object.assign({}, oauthParams, { oauth_signature: signature });
  const header = 'OAuth ' + Object.keys(headerParams).sort()
    .map(k => `${enc(k)}="${enc(headerParams[k])}"`).join(', ');

  return header;
}

/***** v1.1 media/upload (INIT/APPEND/FINALIZE) *****/
function xUploadImageV11_Chunked_(blob) {
  const uploadUrl = 'https://upload.twitter.com/1.1/media/upload.json';
  const type = blob.getContentType() || 'image/jpeg';
  const totalBytes = blob.getBytes().length;

  // INIT
  {
    const params = { command: 'INIT', total_bytes: totalBytes, media_type: type, media_category: 'tweet_image' };
    const headers = { Authorization: x_oauth1Header_('POST', uploadUrl, params) };
    const res = UrlFetchApp.fetch(uploadUrl, {
      method: 'post',
      headers,
      contentType: 'application/x-www-form-urlencoded',
      payload: Object.keys(params).map(k => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`).join('&'),
      muteHttpExceptions: true
    });
    if (res.getResponseCode() >= 300) {
      throw new Error('X INIT 失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
    }
    var mediaId = JSON.parse(res.getContentText()).media_id_string;
  }

  // APPEND (4MB chunks)
  const CHUNK = 4 * 1024 * 1024;
  const bytes = blob.getBytes();
  const n = Math.ceil(totalBytes / CHUNK);
  for (let i = 0; i < n; i++) {
    const start = i * CHUNK;
    const end = Math.min(start + CHUNK, totalBytes);
    const chunkBytes = bytes.slice(start, end);

    // For multipart/form-data do not include body params in the signature
    const headers = { Authorization: x_oauth1Header_('POST', uploadUrl, {}) };

    const form = {
      command: 'APPEND',
      media_id: mediaId,
      segment_index: String(i),
      media: Utilities.newBlob(chunkBytes, type, 'chunk')
    };

    const res = UrlFetchApp.fetch(uploadUrl, {
      method: 'post',
      headers,
      payload: form,
      muteHttpExceptions: true
    });
    if (res.getResponseCode() >= 300) {
      throw new Error(`X APPEND 失敗(seg ${i}/${n}): ` + res.getResponseCode() + ' ' + res.getContentText());
    }
  }

  // FINALIZE
  {
    const params = { command: 'FINALIZE', media_id: mediaId };
    const headers = { Authorization: x_oauth1Header_('POST', uploadUrl, params) };
    const res = UrlFetchApp.fetch(uploadUrl, {
      method: 'post',
      headers,
      contentType: 'application/x-www-form-urlencoded',
      payload: `command=FINALIZE&media_id=${encodeURIComponent(mediaId)}`,
      muteHttpExceptions: true
    });
    if (res.getResponseCode() >= 300) {
      throw new Error('X FINALIZE 失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
    }
  }

  return mediaId;
}

/***** v1.1 ALT text *****/
function xSetAltTextV11_(mediaId, altText) {
  const url = 'https://upload.twitter.com/1.1/media/metadata/create.json';
  const headers = { Authorization: x_oauth1Header_('POST', url, {}) };
  const body = { media_id: mediaId, alt_text: { text: String(altText).slice(0, 1000) } };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    headers,
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('X ALT 付与失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
  }
}

/***** v2 tweet (signed with OAuth 1.0a) *****/
function xCreateTweetV2_OAuth1_(text, mediaId, replySettings) {
  const url = 'https://api.twitter.com/2/tweets';
  const headers = { Authorization: x_oauth1Header_('POST', url, {}) };
  const body = { text: text, media: { media_ids: [mediaId] }, reply_settings: replySettings };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    headers,
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('X ツイート作成失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
  }
  const json = JSON.parse(res.getContentText());
  return json?.data?.id;
}

/***** Bluesky *****/

// Session
function bskyCreateSession_() {
  const url = 'https://bsky.social/xrpc/com.atproto.server.createSession';
  const body = { identifier: CONFIG.BLUESKY.IDENTIFIER, password: CONFIG.BLUESKY.APP_PASSWORD };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('Bluesky セッション作成失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
  }
  const json = JSON.parse(res.getContentText());
  return { accessJwt: json.accessJwt, did: json.did };
}

// Upload blob
function bskyUploadBlob_(accessJwt, blob) {
  const url = 'https://bsky.social/xrpc/com.atproto.repo.uploadBlob';
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    headers: { 'Authorization': 'Bearer ' + accessJwt },
    contentType: blob.getContentType(),
    payload: blob.getBytes(),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('Bluesky uploadBlob 失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
  }
  const json = JSON.parse(res.getContentText());
  return json.blob; // { $type: 'blob', ref: { $link: 'cid' }, mimeType, size }
}

// Create post
function bskyCreatePost_(accessJwt, did, text, blobObj, altText, width, height) {
  const url = 'https://bsky.social/xrpc/com.atproto.repo.createRecord';
  const record = {
    $type: 'app.bsky.feed.post',
    text: text,
    createdAt: new Date().toISOString(),
    embed: {
      $type: 'app.bsky.embed.images',
      images: [
        {
          alt: String(altText),
          image: blobObj,
          aspectRatio: width && height ? { width, height } : undefined
        }
      ]
    }
  };
  const body = { collection: 'app.bsky.feed.post', repo: did, record };
  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    headers: { 'Authorization': 'Bearer ' + accessJwt },
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  if (res.getResponseCode() >= 300) {
    throw new Error('Bluesky createRecord 失敗: ' + res.getResponseCode() + ' ' + res.getContentText());
  }
  const json = JSON.parse(res.getContentText());
  return json.uri;
}

// High-quality resize for Bluesky (ImgApp required)
function ensureBskyConstraints_(fileId, origBlob) {
  const MAX_BYTES = CONFIG.BSKY_MAX_BYTES;
  const MAX_DIM = CONFIG.BSKY_MAX_DIM;

  // Require ImgApp
  if (typeof ImgApp === 'undefined') {
    throw new Error('Bluesky用の画像縮小に必要な ImgApp ライブラリが見つかりません。' +
                    'ライブラリID 1J8ZGDQF4SYbEJ9JWk53boAFwMU3zU07n を追加し、Drive/Slides API を有効化してください。');
  }

  // Source info
  const origSize = origBlob.getBytes().length;
  const s0 = ImgApp.getSize(origBlob);
  let width = s0.width, height = s0.height;

  // Already within limits
  if (origSize <= MAX_BYTES && Math.max(width, height) <= MAX_DIM) {
    return { blobForBsky: origBlob, width, height };
  }

  // Search best width (up to 2000px)
  const long0 = Math.max(width, height);
  let lo = Math.min(320, Math.min(width, height));
  let hi = Math.min(MAX_DIM, long0);
  let bestBlob = null, bestW = width, bestH = height;

  // Iterative search
  for (let t = 0; t < 12; t++) {
    const mid = Math.floor((lo + hi) / 2);
    const resized = ImgApp.doResize(fileId, mid).blob.setName('image.jpg');
    const size = resized.getBytes().length;

    const sz = ImgApp.getSize(resized);
    const w = sz.width, h = sz.height;

    if (size <= MAX_BYTES) {
      bestBlob = resized; bestW = w; bestH = h;
      lo = Math.min(mid + 1, hi);
    } else {
      hi = Math.max(mid - 1, lo);
    }

    if (hi - lo <= 2) {
      const target = Math.min(hi, MAX_DIM);
      const finalBlob = ImgApp.doResize(fileId, target).blob.setName('image.jpg');
      if (finalBlob.getBytes().length <= MAX_BYTES) {
        const szz = ImgApp.getSize(finalBlob);
        bestBlob = finalBlob; bestW = szz.width; bestH = szz.height;
      }
      break;
    }
  }

  // Final safety shrink if still too big
  let outBlob = bestBlob || ImgApp.doResize(fileId, Math.min(1024, hi)).blob.setName('image.jpg');
  let guard = 0;
  while (outBlob.getBytes().length > MAX_BYTES && guard < 5) {
    const sz = ImgApp.getSize(outBlob);
    const nextW = Math.max(320, Math.floor(sz.width * 0.9));
    outBlob = ImgApp.doResize(fileId, nextW).blob.setName('image.jpg');
    guard++;
  }
  const fin = ImgApp.getSize(outBlob);
  return { blobForBsky: outBlob, width: fin.width, height: fin.height };
}

/***** Utilities *****/

// Extract Drive fileId from URL
function extractFileIdFromDriveUrl(url) {
  if (!url) return null;
  // /file/d/<ID>/
  let m = url.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  // id= param
  m = url.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  // uc?export=download&id=ID
  m = url.match(/uc\?export=download&.*id=([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  return null;
}
