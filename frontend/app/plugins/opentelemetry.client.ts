import { context, propagation } from '@opentelemetry/api'
import { W3CTraceContextPropagator } from '@opentelemetry/core'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { ZoneContextManager } from '@opentelemetry/context-zone'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { registerInstrumentations } from '@opentelemetry/instrumentation'
import { FetchInstrumentation } from '@opentelemetry/instrumentation-fetch'
import {
    BatchSpanProcessor,
    WebTracerProvider,
} from '@opentelemetry/sdk-trace-web'
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions'

export default defineNuxtPlugin(() => {
    const resource = resourceFromAttributes({
        [ATTR_SERVICE_NAME]: 'afrimart-frontend',
    })

    const exporter = new OTLPTraceExporter({
        url: 'http://localhost:4318/v1/traces',
    })

    const provider = new WebTracerProvider({
        resource,
        spanProcessors: [
            new BatchSpanProcessor(exporter),
        ],
    })

    provider.register({
        contextManager: new ZoneContextManager(),
        propagator: new W3CTraceContextPropagator(),
    })

    propagation.setGlobalPropagator(new W3CTraceContextPropagator())

    registerInstrumentations({
        instrumentations: [
            new FetchInstrumentation({
                propagateTraceHeaderCorsUrls: [
                    /http:\/\/localhost:8080/,
                ],
            }),
        ],
    })

    context.with(context.active(), () => {
        console.info('[OpenTelemetry] Frontend tracing initialized')
    })
})