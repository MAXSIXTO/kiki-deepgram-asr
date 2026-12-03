# Deepgram via Nango — Kiki ASR plugin

Adds a Kiki speech-to-text provider that sends inbound voice messages to
Deepgram's pre-recorded `/v1/listen` endpoint **through the Nango proxy**, so the
Deepgram API key never enters Kiki, this plugin, or its settings.

Scope: Kiki's existing ASR hook, which transcribes audio attachments arriving
through phone-session channels (QQ, Telegram, WeChat, Feishu, and any other
two-way IM adapter). It does not answer PSTN calls, stream live audio, or act as
a voice agent.

## What it adds

| Piece | Value |
| --- | --- |
| Plugin id | `deepgram-nango-asr` |
| ASR provider | `deepgram` (select as `deepgram-nango-asr/deepgram`) |
| Settings | `nangoSecretKey` (secret), `connectionId`, `integrationId`, `nangoHost`, `model`, `language`, `smartFormat`, `punctuate` |
| Network | `https://api.nango.dev` (or your `nangoHost`) |

## 1. Nango side

1. Nango dashboard → **Integrations → Configure New Integration → Deepgram**.
   Note the integration ID (default `deepgram`).
2. **Connections → Add Test Connection** (or run your app's connect flow) and
   enter the Deepgram API key for that connection. Note the connection ID.
3. **Environment settings → API keys** → copy the environment **secret key**
   (`environment:proxy` scope is enough). Do not paste it into this repo.

Quick check from a terminal (replace the placeholders):

```sh
curl "https://api.nango.dev/proxy/v1/auth/token" \
  -H "Authorization: Bearer $NANGO_SECRET_KEY" \
  -H "Provider-Config-Key: deepgram" \
  -H "Connection-Id: $NANGO_CONNECTION_ID"
```

A JSON response means the proxy path and connection are good.

## 2. Kiki side

```sh
/plugins install --trust ./kiki-deepgram-asr
/plugins enable deepgram-nango-asr
```

Then **Settings → the plugin →** fill in the Nango secret key and connection ID.

Finally pick it for transcription: **Settings → Notifications & messages →
Conversation rules → Voice transcription**, choose the `deepgram` chip (or type
`deepgram-nango-asr/deepgram`), and keep the mode on **Auto**.

## 3. Verify

Send a voice message in a bound phone-session chat. The transcript appears as
`Audio transcription: …` in the turn, and the request shows up in Nango's
**Logs** tab as a `POST /proxy/v1/listen`. On the Kiki side, failures surface as
`IM audio transcription unavailable` with an `asr` outcome field in the server
log.

Failure modes the adapter reports without leaking credentials:

| Situation | Message |
| --- | --- |
| Missing key or connection ID | `Deepgram transcription is not configured: set …` |
| Proxy/Deepgram error | `Deepgram transcription failed (HTTP 401): <provider message>` (truncated to 300 chars) |
| Non-JSON response | `Deepgram returned a response that was not JSON.` |
| Caller aborted | rethrows the abort reason; nothing is sent |

## Check the live connection

`verify.mjs` runs the plugin's own `transcribe()` against your real Nango
connection, so a green run means the wiring works — not just the unit tests.
It reads credentials from the environment only:

```sh
export NANGO_SECRET_KEY=...
export NANGO_DEEPGRAM_CONNECTION_ID=...
node verify.mjs                     # 1-second tone: proves auth + routing
node verify.mjs path/to/speech.wav  # real audio: prints the transcript
```

The tone is expected to come back with an empty transcript; that still proves
the secret key, integration ID and connection ID are accepted. Use a real WAV
for a meaningful transcript.

## Tests

```sh
node --test entry.test.mjs
```

`fetch` is stubbed, so these check request shape (URL, proxy headers, audio
body), transcript/language parsing, configuration refusal, non-https hosts,
error sanitisation and cancellation. They do not contact Nango or Deepgram.

## Known limits

- **One Nango connection per Kiki install.** `AsrProviderContext` exposes
  `signal`, `settings` and `connection()` — no workspace or session identity —
  so the adapter cannot route each workspace to its own connection. Per-tenant
  routing needs either separate Kiki homes or a provider-side change to pass
  workspace identity into the ASR context.
- **Transcription only.** No live/streaming `/v1/listen`, diarization, or
  keyterm prompting is wired; add them as settings if you need them.
- **Audio format.** Kiki converts inbound IM audio to WAV before calling the
  provider, and the adapter forwards that WAV as-is. Deepgram's WAV
  auto-detection handles it; other containers would need the matching
  `Content-Type` and Deepgram `encoding` parameters.
