#!/usr/bin/env node
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { transcribe } from './entry.mjs';

const USAGE = `Usage: node verify.mjs [audio-file]

Runs the same code path Kiki uses, against your live Nango connection.
Reads configuration from the environment (never put it in this file):

  NANGO_SECRET_KEY                Nango environment secret key (required)
  NANGO_DEEPGRAM_CONNECTION_ID    Nango connection ID for Deepgram (required)
  NANGO_DEEPGRAM_INTEGRATION_ID   defaults to "deepgram"
  NANGO_HOST                      defaults to "https://api.nango.dev"
  NANGO_DEEPGRAM_MODEL            defaults to "nova-3"
  NANGO_DEEPGRAM_LANGUAGE         optional language hint
  NANGO_DEEPGRAM_SMART_FORMAT     "false" to disable

Pass a WAV file to transcribe real speech; without one the script sends a
1-second tone, which only proves authentication and routing.
`;

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write(USAGE);
  process.exit(0);
}

const file = process.argv.slice(2).find((argument) => !argument.startsWith('-'));

function toneWav(seconds = 1, sampleRate = 16000) {
  const samples = seconds * sampleRate;
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 8000), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const settings = {
  nangoSecretKey: process.env.NANGO_SECRET_KEY ?? '',
  connectionId: process.env.NANGO_DEEPGRAM_CONNECTION_ID ?? '',
  integrationId: process.env.NANGO_DEEPGRAM_INTEGRATION_ID ?? 'deepgram',
  nangoHost: process.env.NANGO_HOST ?? 'https://api.nango.dev',
  model: process.env.NANGO_DEEPGRAM_MODEL ?? 'nova-3',
  language: process.env.NANGO_DEEPGRAM_LANGUAGE ?? '',
  smartFormat: process.env.NANGO_DEEPGRAM_SMART_FORMAT !== 'false',
};

let wavPath = file;
if (wavPath === undefined) {
  const directory = await mkdtemp(path.join(tmpdir(), 'kiki-deepgram-verify-'));
  wavPath = path.join(directory, 'tone.wav');
  await writeFile(wavPath, toneWav());
  process.stdout.write(`No audio file given; sending a 1-second tone from ${wavPath}\n`);
}

try {
  const result = await transcribe(
    { wavPath, mediaType: 'audio/wav' },
    { signal: AbortSignal.timeout(60_000), settings, connection: async () => undefined },
  );
  process.stdout.write(`OK ${settings.nangoHost}/proxy/v1/listen (model ${settings.model})\n`);
  process.stdout.write(`transcript: ${JSON.stringify(result.text)}\n`);
  if (result.language !== undefined) process.stdout.write(`language: ${result.language}\n`);
  if (result.text === '' && file === undefined) {
    process.stdout.write('Empty transcript is expected for a tone; authentication and routing are proven.\n');
  }
} catch (error) {
  process.stderr.write(`FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
