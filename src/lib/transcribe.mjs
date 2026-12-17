// Hindi speech-to-text with Amazon Transcribe streaming.
// Telegram voice notes are Ogg/Opus at 48 kHz, which Transcribe streaming accepts directly.
import {
  TranscribeStreamingClient, StartStreamTranscriptionCommand,
} from '@aws-sdk/client-transcribe-streaming';

const client = new TranscribeStreamingClient({});

async function* chunks(buffer, size = 8192) {
  for (let i = 0; i < buffer.length; i += size) {
    yield { AudioEvent: { AudioChunk: buffer.subarray(i, i + size) } };
  }
}

export async function transcribeHindi(oggOpus) {
  const out = await client.send(new StartStreamTranscriptionCommand({
    LanguageCode: 'hi-IN',
    MediaEncoding: 'ogg-opus',
    MediaSampleRateHertz: 48000,
    AudioStream: chunks(oggOpus),
  }));
  const parts = [];
  for await (const event of out.TranscriptResultStream) {
    for (const r of event.TranscriptEvent?.Transcript?.Results ?? []) {
      if (!r.IsPartial && r.Alternatives?.[0]?.Transcript) parts.push(r.Alternatives[0].Transcript);
    }
  }
  return parts.join(' ').trim();
}
