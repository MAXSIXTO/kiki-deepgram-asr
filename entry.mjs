import { readFile } from 'node:fs/promises';

const PROVIDER = {
  id: 'deepgram',
  label: 'Deepgram via Nango',
  description: 'Speech-to-text through a Nango proxy connection',
};

const DEFAULT_NANGO_HOST = 'https://api.nango.dev';
const DEFAULT_MODEL = 'nova-3';
const MAX_ERROR_DETAIL = 300;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readConfig(settings) {
  const nangoSecretKey = text(settings.nangoSecretKey);
  const connectionId = text(settings.connectionId);
  const missing = [];
  if (!nangoSecretKey) missing.push('the Nango secret key');
  if (!connectionId) missing.push('the Nango connection ID');
  if (missing.length > 0) {
    throw new Error(`Deepgram transcription is not configured: set ${missing.join(' and ')} in this plugin's settings.`);
  }
  const host = (text(settings.nangoHost) || DEFAULT_NANGO_HOST).replace(/\/+$/, '');
  if (!host.startsWith('https://')) {
    throw new Error('Deepgram transcription is not configured: the Nango host must be an https origin.');
  }
  return {
    nangoSecretKey,
    connectionId,
    integrationId: text(settings.integrationId) || 'deepgram',
    host,
    model: text(settings.model) || DEFAULT_MODEL,
    language: text(settings.language),
    smartFormat: settings.smartFormat !== false,
    punctuate: settings.punctuate !== false,
  };
}

function listenUrl(config) {
  const params = new URLSearchParams();
  params.set('model', config.model);
  if (config.smartFormat) params.set('smart_format', 'true');
  if (config.punctuate) params.set('punctuate', 'true');
  if (config.language) params.set('language', config.language);
  return `${config.host}/proxy/v1/listen?${params.toString()}`;
}

async function failureMessage(response) {
  let detail = '';
  try {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body);
      detail = text(parsed?.error?.message) || text(parsed?.error) || text(parsed?.message) || text(parsed?.detail);
    } catch {
      detail = text(body);
    }
  } catch {
    detail = '';
  }
  const suffix = detail === '' ? '' : `: ${detail.slice(0, MAX_ERROR_DETAIL)}`;
  return `Deepgram transcription failed (HTTP ${response.status})${suffix}`;
}

function transcriptFrom(payload) {
  const channel = payload?.results?.channels?.[0];
  const transcript = channel?.alternatives?.[0]?.transcript;
  const language = text(channel?.detected_language);
  const result = { text: typeof transcript === 'string' ? transcript : '' };
  if (language !== '') result.language = language;
  return result;
}

export async function transcribe(input, context) {
  const settings = context.settings ?? {};
  const config = readConfig(settings);
  context.signal?.throwIfAborted();
  const audio = await readFile(input.wavPath);
  context.signal?.throwIfAborted();
  const response = await fetch(listenUrl(config), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.nangoSecretKey}`,
      'Provider-Config-Key': config.integrationId,
      'Connection-Id': config.connectionId,
      'Content-Type': input.mediaType || 'audio/wav',
    },
    body: audio,
    signal: context.signal,
  });
  if (!response.ok) throw new Error(await failureMessage(response));
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Deepgram returned a response that was not JSON.');
  }
  return transcriptFrom(payload);
}

export function register(api) {
  api.registerAsrProvider(PROVIDER, { transcribe });
}
