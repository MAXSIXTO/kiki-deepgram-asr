import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { register } from './entry.mjs';

const realFetch = globalThis.fetch;
const audio = Buffer.from('RIFF0000WAVEfmt fake-audio');

afterEach(() => {
  globalThis.fetch = realFetch;
});

function captureRegister() {
  const registered = [];
  const api = {
    registerAsrProvider(definition, adapter) {
      registered.push({ definition, adapter });
    },
  };
  register(api);
  return registered;
}

async function wavPath() {
  const dir = await mkdtemp(path.join(tmpdir(), 'kiki-deepgram-'));
  const file = path.join(dir, 'voice.wav');
  await writeFile(file, audio);
  return file;
}

function settings(overrides = {}) {
  return {
    nangoSecretKey: 'nango-test-secret',
    connectionId: 'conn-1',
    integrationId: 'deepgram',
    ...overrides,
  };
}

test('registers exactly the provider declared by the manifest', () => {
  const [registration] = captureRegister();
  assert.deepEqual(registration.definition, {
    id: 'deepgram',
    label: 'Deepgram via Nango',
    description: 'Speech-to-text through a Nango proxy connection',
  });
});

test('posts audio through the Nango proxy and returns the transcript', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({
      results: { channels: [{ detected_language: 'en', alternatives: [{ transcript: 'Call me back tomorrow.' }] }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const [registration] = captureRegister();
  const result = await registration.adapter.transcribe(
    { wavPath: await wavPath(), mediaType: 'audio/wav' },
    { signal: new AbortController().signal, settings: settings({ language: 'en' }), connection: async () => undefined },
  );

  assert.deepEqual(result, { text: 'Call me back tomorrow.', language: 'en' });
  assert.equal(calls.length, 1);
  const [call] = calls;
  const url = new URL(call.url);
  assert.equal(url.origin, 'https://api.nango.dev');
  assert.equal(url.pathname, '/proxy/v1/listen');
  assert.equal(url.searchParams.get('model'), 'nova-3');
  assert.equal(url.searchParams.get('smart_format'), 'true');
  assert.equal(url.searchParams.get('punctuate'), 'true');
  assert.equal(url.searchParams.get('language'), 'en');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.headers.Authorization, 'Bearer nango-test-secret');
  assert.equal(call.init.headers['Provider-Config-Key'], 'deepgram');
  assert.equal(call.init.headers['Connection-Id'], 'conn-1');
  assert.equal(call.init.headers['Content-Type'], 'audio/wav');
  assert.deepEqual(Buffer.from(call.init.body), audio);
});

test('honours a custom Nango host and model without leaking the secret', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: 'hi' }] }] } }), { status: 200 });
  };

  const [registration] = captureRegister();
  const result = await registration.adapter.transcribe(
    { wavPath: await wavPath() },
    { signal: new AbortController().signal, settings: settings({ nangoHost: 'https://nango.example.test/', model: 'nova-2' }), connection: async () => undefined },
  );

  assert.deepEqual(result, { text: 'hi' });
  const url = new URL(calls[0]);
  assert.equal(url.origin, 'https://nango.example.test');
  assert.equal(url.searchParams.get('model'), 'nova-2');
  assert.equal(url.searchParams.get('language'), null);
});

test('refuses to call out when the Nango connection settings are missing', async () => {
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error('should not be reached');
  };

  const [registration] = captureRegister();
  await assert.rejects(
    registration.adapter.transcribe(
      { wavPath: await wavPath() },
      { signal: new AbortController().signal, settings: { nangoSecretKey: 'nango-test-secret' }, connection: async () => undefined },
    ),
    /not configured: set the Nango connection ID/,
  );
  assert.equal(called, false);
});

test('rejects non-https Nango hosts', async () => {
  const [registration] = captureRegister();
  await assert.rejects(
    registration.adapter.transcribe(
      { wavPath: await wavPath() },
      { signal: new AbortController().signal, settings: settings({ nangoHost: 'http://api.nango.dev' }), connection: async () => undefined },
    ),
    /must be an https origin/,
  );
});

test('surfaces the provider error without echoing credentials', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { message: 'Invalid credentials for connection conn-1' } }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  );

  const [registration] = captureRegister();
  await assert.rejects(
    registration.adapter.transcribe(
      { wavPath: await wavPath() },
      { signal: new AbortController().signal, settings: settings(), connection: async () => undefined },
    ),
    (error) => {
      assert.match(error.message, /HTTP 401/);
      assert.match(error.message, /Invalid credentials/);
      assert.doesNotMatch(error.message, /nango-test-secret/);
      return true;
    },
  );
});

test('stops before reading audio when the caller has already aborted', async () => {
  const controller = new AbortController();
  controller.abort();

  const [registration] = captureRegister();
  await assert.rejects(
    registration.adapter.transcribe(
      { wavPath: await wavPath() },
      { signal: controller.signal, settings: settings(), connection: async () => undefined },
    ),
    (error) => error.name === 'AbortError',
  );
});
