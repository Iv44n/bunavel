// GenAI recognition's configuration: which URLs are which provider (by host, then API by path),
// matches by path alone needing an API-shaped body, option validation, and the environment.
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { matchEndpoint } from '../packages/telemetry/src/gen-ai/match-endpoint';
import type { GenAiOptions } from '../packages/telemetry/src/interfaces/gen-ai-options.interface';
import { genAiOf } from '../packages/telemetry/src/utils/resolve-gen-ai';

/** Request bodies shaped like each API's. */
const BODIES: Record<string, Record<string, unknown>> = {
  'anthropic.messages': { model: 'm', messages: [] },
  'openai.chat': { model: 'm', messages: [] },
  'openai.responses': { model: 'm', input: 'hi' },
  'openai.embeddings': { model: 'm', input: 'hi' },
  gemini: { contents: [] },
};

const endpoints = genAiOf(undefined)!.endpoints;

/** `provider api` for a URL, the body fitting whichever API is asked about (or `body`). */
const match = (url: string, body?: Record<string, unknown>) => {
  const e = matchEndpoint(endpoints, new URL(url), (c) =>
    c.reader.looksLike(body ?? BODIES[c.reader.api]!),
  );

  return e && `${e.provider} ${e.reader.api}`;
};

describe('endpoint matching', () => {
  test('known providers: the provider by host, then the API by path', () => {
    expect(match('https://api.anthropic.com/v1/messages')).toBe('anthropic anthropic.messages');
    expect(match('https://api.openai.com/v1/chat/completions')).toBe('openai openai.chat');
    expect(match('https://api.openai.com/v1/responses')).toBe('openai openai.responses');
    expect(match('https://api.openai.com/v1/embeddings')).toBe('openai openai.embeddings');
    expect(match('https://my-res.openai.azure.com/openai/deployments/gpt4o/chat/completions')).toBe(
      'azure.ai.openai openai.chat',
    );
    expect(match('https://proj.services.ai.azure.com/models/chat/completions')).toBe(
      'azure.ai.inference openai.chat',
    );
    expect(
      match(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
      ),
    ).toBe('gcp.gemini gemini');
    expect(
      match(
        'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/gemini-2.5-flash:streamGenerateContent',
      ),
    ).toBe('gcp.vertex_ai gemini');
    expect(
      match(
        'https://aiplatform.googleapis.com/v1/projects/p/locations/global/endpoints/openapi/chat/completions',
      ),
    ).toBe('gcp.vertex_ai openai.chat');
    expect(match('https://api.groq.com/openai/v1/chat/completions')).toBe('groq openai.chat');
    expect(match('https://api.groq.com/openai/v1/responses')).toBe('groq openai.responses');
    expect(match('https://api.deepseek.com/chat/completions')).toBe('deepseek openai.chat');
    expect(match('https://api.deepseek.com/anthropic/v1/messages')).toBe(
      'deepseek anthropic.messages',
    );
    expect(match('https://api.x.ai/v1/chat/completions')).toBe('x_ai openai.chat');
    expect(match('https://api.mistral.ai/v1/chat/completions')).toBe('mistral openai.chat');
    // A known host needs no body check.
    expect(match('https://api.openai.com/v1/chat/completions', {})).toBe('openai openai.chat');
  });

  test('other paths of known hosts are not LLM calls', () => {
    expect(match('https://api.anthropic.com/v1/models')).toBeUndefined();
    expect(match('https://api.openai.com/v1/files')).toBeUndefined();
    expect(match('https://api.openai.com/v1/threads/t1/messages')).toBeUndefined();
  });

  test('any host by path, only with a body shaped like the API', () => {
    expect(match('http://localhost:11434/v1/chat/completions')).toBe('openai openai.chat');
    expect(match('http://vllm:8000/v1/responses')).toBe('openai openai.responses');
    expect(match('http://gw.internal/anthropic/v1/messages')).toBe('anthropic anthropic.messages');
    expect(match('http://gw.internal/v1/models/gemini-x:generateContent')).toBe(
      'gcp.gen_ai gemini',
    );
    // An SMS API's /v1/messages, an internal service's /chat/completions: left alone.
    expect(
      match('https://api.nexmo.com/v1/messages', { to: '447700900000', text: 'hi' }),
    ).toBeUndefined();
    expect(
      match('http://svc.internal/chat/completions', { model: 'x', prompt: 'y' }),
    ).toBeUndefined();
    expect(match('http://svc.internal/v1/responses', { model: 'x' })).toBeUndefined();
    expect(match('http://example.com/messages')).toBeUndefined();
  });

  test('custom endpoints come first: exact host, *. suffix, RegExp, match()', () => {
    const own = genAiOf({
      matchByPath: false,
      endpoints: [
        { host: '*.corp.example', provider: 'corp', api: 'openai.chat' },
        { host: /^llm-\d+\.local$/g, path: /\/gen$/, provider: 'local', api: 'anthropic.messages' },
        {
          host: 'api.openai.com',
          provider: 'proxy',
          api: 'openai.chat',
          match: (url) => url.searchParams.has('via'),
        },
      ],
    })!.endpoints;
    const m = (url: string) => matchEndpoint(own, new URL(url))?.provider;

    expect(m('https://corp.example/v1/chat/completions')).toBe('corp');
    expect(m('https://a.b.corp.example/chat/completions')).toBe('corp');
    expect(m('https://notcorp.example/chat/completions')).toBeUndefined();
    // A /g RegExp matches every time.
    expect(m('http://llm-1.local/gen')).toBe('local');
    expect(m('http://llm-1.local/gen')).toBe('local');
    expect(m('https://api.openai.com/v1/chat/completions?via=1')).toBe('proxy');
    expect(m('https://api.openai.com/v1/chat/completions')).toBe('openai');
    expect(m('http://other.local/v1/chat/completions')).toBeUndefined();
  });
});

describe('options', () => {
  test('genAi: false and enabled: false turn recognition off', () => {
    expect(genAiOf(false)).toBeUndefined();
    expect(genAiOf({ enabled: false })).toBeUndefined();
  });

  test('bad options fail with the option named', () => {
    const bad = (o: unknown) => () => genAiOf(o as GenAiOptions);

    expect(bad({ captureContent: 'false' })).toThrow(/captureContent must be a boolean/);
    expect(bad({ captureContent: 0 })).toThrow(/captureContent must be a boolean/);
    expect(bad({ captureContent: '' })).toThrow(/captureContent must be a boolean/);
    expect(bad({ captureContent: { maxLength: 0 } })).toThrow(
      /maxLength must be an integer of at least 256/,
    );
    expect(bad({ enabled: 'no' })).toThrow(/genAi\.enabled must be a boolean/);
    expect(bad({ matchByPath: 1 })).toThrow(/genAi\.matchByPath must be a boolean/);
    expect(bad({ endpoints: {} })).toThrow(/genAi\.endpoints must be an array/);
    expect(bad({ endpoints: [null] })).toThrow(/genAi\.endpoints\[0\] must be a plain object/);
    expect(bad({ endpoints: [{ provider: 'x', api: 'nope' }] })).toThrow(
      /genAi\.endpoints\[0\]\.api must be one of/,
    );
    expect(bad({ endpoints: [{ provider: '', api: 'gemini' }] })).toThrow(/provider must be/);
    expect(bad({ endpoints: [{ provider: 'x', api: 'gemini', path: '' }] })).toThrow(
      /endpoints\[0\]\.path must be a non-empty string/,
    );
    expect(bad({ endpoints: [{ provider: 'x', api: 'gemini', match: true }] })).toThrow(
      /endpoints\[0\]\.match must be a function/,
    );
    expect(bad('yes')).toThrow(/genAi must be a boolean or an options object/);
    // Unknown keys and objects that aren't plain.
    expect(bad({ captureContent: { enabled: false } })).toThrow(
      /genAi\.captureContent has an unknown option 'enabled'/,
    );
    expect(bad({ captureContent: { maxlength: 100 } })).toThrow(/unknown option 'maxlength'/);
    expect(bad({ captureContent: new Date() })).toThrow(/captureContent must be a plain object/);
    expect(bad({ captureContent: [] })).toThrow(/captureContent must be a plain object/);
    expect(bad([])).toThrow(/genAi must be a plain object/);
    expect(bad({ capture: true })).toThrow(/genAi has an unknown option 'capture'/);
    expect(bad({ endpoints: [{ provider: 'x', api: 'gemini', hosts: 'a' }] })).toThrow(
      /endpoints\[0\] has an unknown option 'hosts'/,
    );

    for (const [host, message] of [
      ['*', "takes '*' only"],
      ['*.', "takes '*' only"],
      ['a.*.b', "takes '*' only"],
      ['llm.internal:8080', 'without a port'],
      ['[::1]:8080', 'bracketed IPv6 address without a port'],
      ['[]', 'bracketed IPv6'],
      ['::1', "must bracket an IPv6 address: '[::1]'"],
      ['user@llm.internal', 'without a path or userinfo'],
      ['llm internal', 'whitespace'],
      ['llm.internal.', 'end with a dot'],
      ['bücher.example', 'punycode'],
      ['127.1', "as URL.hostname has it: '127.0.0.1'"],
      ['.example.com', 'empty labels'],
      ['a..b', 'empty labels'],
      ['a?b', 'as URL.hostname has it'],
      ['a#b', 'as URL.hostname has it'],
      ['a%41b', 'as URL.hostname has it'],
      ['[0:0:0:0:0:0:0:1]', "as URL.hostname has it: '[::1]'"],
    ]) {
      expect(bad({ endpoints: [{ provider: 'x', api: 'gemini', host }] })).toThrow(
        'genAi.endpoints[0].host',
      );
      expect(bad({ endpoints: [{ provider: 'x', api: 'gemini', host }] })).toThrow(message!);
    }

    expect(genAiOf({ endpoints: [{ provider: 'x', api: 'gemini', host: '[::1]' }] })).toBeDefined();
  });
});

describe('RegExp endpoints', () => {
  test('a frozen /g RegExp works, and a throwing endpoint leaves the others matching', () => {
    const host = Object.freeze(/^llm\.local$/g);
    const genAi = genAiOf({
      endpoints: [
        {
          provider: 'broken',
          api: 'openai.chat',
          match: () => {
            throw new Error('boom');
          },
        },
        { host, path: Object.freeze(/\/gen$/y), provider: 'local', api: 'openai.chat' },
      ],
    })!;
    const m = (url: string) => matchEndpoint(genAi.endpoints, new URL(url))?.provider;
    const warn = spyOn(console, 'warn').mockImplementation(() => {});

    try {
      expect(m('http://llm.local/gen')).toBe('local');
      expect(m('http://llm.local/gen')).toBe('local');
      // The built-in hosts still match past the throwing one, which is warned about once.
      expect(m('https://api.openai.com/v1/chat/completions')).toBe('openai');
      expect(m('https://api.openai.com/v1/chat/completions')).toBe('openai');
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

test('a sticky path matches at the start only, as it would with lastIndex 0', () => {
  const genAi = genAiOf({
    matchByPath: false,
    endpoints: [{ host: 'llm.local', path: /\/gen/y, provider: 'local', api: 'openai.chat' }],
  })!;
  const m = (url: string) => matchEndpoint(genAi.endpoints, new URL(url))?.provider;

  expect(m('http://llm.local/gen/x')).toBe('local');
  expect(m('http://llm.local/v1/gen')).toBeUndefined();
});

describe('content capture from the environment', () => {
  const NEW = 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT';
  const OLD = 'OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT';
  const before = { [NEW]: process.env[NEW], [OLD]: process.env[OLD] };

  // Unknown values warn (once); kept off the test output.
  let warn: ReturnType<typeof spyOn>;

  beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();

    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });

  const length = () => genAiOf(undefined)!.captureLength;

  test('OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: span modes on, others off', () => {
    delete process.env[OLD];

    for (const [mode, on] of [
      ['SPAN_ONLY', true],
      ['span_and_event', true],
      ['NO_CONTENT', false],
      ['EVENT_ONLY', false],
      ['bogus', false],
    ] as const) {
      process.env[NEW] = mode;
      expect(length()).toBe(on ? 8192 : 0);
    }

    process.env[NEW] = 'SPAN_ONLY';
    expect(genAiOf({ captureContent: false })!.captureLength).toBe(0);
  });

  test('the older ..._CAPTURE_MESSAGE_CONTENT=true when the new one is unset', () => {
    delete process.env[NEW];
    process.env[OLD] = 'true';
    expect(length()).toBe(8192);
    // An unknown value of the new variable: the old one decides, with a warning.
    process.env[NEW] = 'YES';

    expect(length()).toBe(8192);

    delete process.env[NEW];
    process.env[OLD] = 'span_only';
    expect(length()).toBe(8192);
    process.env[OLD] = 'NO_CONTENT';
    expect(length()).toBe(0);
    process.env[NEW] = 'NO_CONTENT';
    expect(length()).toBe(0);
    delete process.env[NEW];
    delete process.env[OLD];
    expect(length()).toBe(0);
  });
});
