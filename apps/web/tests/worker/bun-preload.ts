import Module, { createRequire } from 'node:module';
import { ReadableStream as NodeReadableStream } from 'node:stream/web';
import workerThreads from 'node:worker_threads';

process.env.MINIFLARE_CACHE_DIR ??= '.cloudflare/cache';
(globalThis as Record<string, unknown>).__BUILD_REVISION__ = 'test-revision';

// Bun 1.5 intercepts bare `require("undici")` with an incomplete built-in shim (missing
// Pool#close and ignoring custom dispatchers) and rejects ReadableStream in Worker transferList.
// Route Miniflare 5 to real node_modules/undici and shuttle sync stream bodies via ArrayBuffer.
const realUndiciPath = createRequire(import.meta.url).resolve('undici/index.js');

type ResolveFilename = (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
const moduleRecord = Module as unknown as { _resolveFilename: ResolveFilename };
const origResolve = moduleRecord._resolveFilename;
moduleRecord._resolveFilename = function (request, parent, isMain, options) {
  if (request === 'undici') return realUndiciPath;
  return origResolve.call(this, request, parent, isMain, options);
};

const workerResolvePatch = `(() => {
  const M = require('node:module');
  const orig = M._resolveFilename;
  const target = ${JSON.stringify(realUndiciPath)};
  M._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'undici') return target;
    return orig.call(this, request, parent, isMain, options);
  };
})();\n`;

const streamTarget = `const responseBody = resultType === "ReadableStream"
      ? response.body
      : await response.arrayBuffer();`;
const streamReplacement = `const isStream = resultType === "ReadableStream" && response.body !== null;
    const responseBody = await response.arrayBuffer();`;
const messageTarget = `          body: responseBody,
        }`;
const messageReplacement = `          body: responseBody,
          __bunStream: isStream,
        }`;

const OrigWorker = workerThreads.Worker;
class PatchedWorker extends OrigWorker {
  constructor(filename: string | URL, options?: workerThreads.WorkerOptions) {
    if (options?.eval && typeof filename === 'string' && filename.includes('actualRequire("undici")')) {
      const patched = filename
        .replace(streamTarget, streamReplacement)
        .replace(messageTarget, messageReplacement);
      if (patched === filename || !patched.includes('__bunStream: isStream')) {
        throw new Error('Failed to patch Miniflare SynchronousFetcher worker script for Bun 1.5');
      }
      super(workerResolvePatch + patched, options);
      return;
    }
    super(filename, options);
  }
}
(workerThreads as unknown as { Worker: typeof OrigWorker }).Worker = PatchedWorker;

const origReceive = workerThreads.receiveMessageOnPort;
workerThreads.receiveMessageOnPort = function (port) {
  const received = origReceive(port);
  const response = received?.message?.response;
  if (response?.__bunStream) {
    const buffer = response.body as ArrayBuffer;
    response.body = new NodeReadableStream({
      start(controller) {
        if (buffer.byteLength > 0) controller.enqueue(new Uint8Array(buffer));
        controller.close();
      },
    });
    delete response.__bunStream;
  }
  return received;
};
