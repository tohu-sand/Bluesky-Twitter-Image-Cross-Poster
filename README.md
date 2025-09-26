# Bluesky-Twitter-Image-Cross-Poster
Post simultaneously to Twitter and Bluesky from Google Apps Script.
Attaches an image from Google Drive, preserves high quality, and adds ALT text.
On Twitter, reply restrictions are configurable (see Reply Restrictions).

## Features

* One function posts to Twitter and Bluesky.
* Image pulled from Google Drive (hard-coded URL).
* Post text and ALT text are hard-coded.
* Twitter reply restriction is configurable.
* Bluesky images are auto-resized for maximum quality under platform limits.

## Requirements

* Google account with access to Apps Script and the target Drive file.
* Twitter Developer app with OAuth 1.0a (User context):

  * App permissions: Read and write
  * API Key/Secret and Access Token/Secret 

* Bluesky account + App Password
* ImgApp library (for high-quality resizing)

  * Library ID: `1T03nYHRho6XMWYcaumClcWr6ble65mAT8OLJqRFJ5lukPVogAN2NDl-y`
  * Enable Advanced Google services: Drive API and Slides API

## Setup

1. Create a new Apps Script project and paste the script into `Code.gs`.
2. Fill `CONFIG`:

   * `DRIVE_IMAGE_URL`
   * `POST_TEXT`, `ALT_TEXT`
   * `TWITTER`: `CONSUMER_KEY`, `CONSUMER_SECRET`, `ACCESS_TOKEN`, `ACCESS_TOKEN_SECRET`, `REPLY_SETTINGS`
   * `BLUESKY`: `IDENTIFIER`, `APP_PASSWORD`
3. Add the ImgApp library and enable Drive API and Slides API.
4. (Optional) Run `xDebugVerify()` and confirm:

   * `code=200` and `x-access-level=read-write`

## Usage

Run `postToTwitterAndBluesky()` from the Apps Script editor.
Logs will show:

* Twitter URL: `https://x.com/i/web/status/<tweetId>` (openable in browser)
* Bluesky URI: `at://<did>/app.bsky.feed.post/<rkey>`

## Reply Restrictions (Twitter)

The script sets `reply_settings` and you can change it. Supported values:

* `following`
* `mentionedUsers`
* `subscribers`
* `verified`

If you do not want any restriction, simply comment out or remove the `reply_settings` line in the code.

## Image Quality & Limits

* Bluesky: max blob size ≈ 976 KB.
  The script uses ImgApp with a binary-search resize (up to 2000 px max dimension) and converts to JPEG if needed to keep quality as high as possible under the limit.
* Twitter: image upload via v1.1 chunked; ALT text (up to 1000 chars); tweet posted via v2.

## Troubleshooting

* 403 Unsupported Authentication (Twitter): Use OAuth 1.0a user tokens, not app-only bearer.
* `x-access-level=read` in `xDebugVerify()`: Change app permissions to Read and write, then re-generate Access Token/Secret.
* 401 on APPEND (Twitter): Ensure multipart body params are not included in the OAuth signature (handled in the script).
* `BlobTooLarge` (Bluesky): Confirm ImgApp is added and Drive/Slides APIs are enabled; the script auto-resizes below the limit.
* Drive file ID error: Use a standard Drive URL (`/file/d/<ID>/view`) or `?id=<ID>`.

## Security

Do not commit real keys/secrets. Keep placeholders in the repo.

---

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
