// Loaded before every service (node --require). When OTEL_EXPORTER_OTLP_ENDPOINT is set, every HTTP call in and
// out becomes a span and is sent there; the services themselves have no tracing code. Without it, nothing happens.
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');

  const sdk = new NodeSDK({
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      new HttpInstrumentation({
        // Work only: no health checks, no ledgers read by the page, no dials.
        ignoreIncomingRequestHook: (request) => !/^\/(op\/|sagas|api\/orders)/.test(request.url),
        ignoreOutgoingRequestHook: (options) => !/^\/(op\/|sagas|api\/orders)/.test(options.path || ''),
        // Who was called. A collector that counts calls by this name sees each service as its callers see it.
        requestHook: (span, request) => {
          const peer = typeof request.getHeader === 'function' && request.getHeader('x-boss');
          if (peer) span.setAttribute('peer.service', String(peer));
        },
      }),
    ],
  });
  sdk.start();
  process.on('SIGTERM', () => sdk.shutdown().catch(() => {}));
}
