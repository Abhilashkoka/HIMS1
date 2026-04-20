/**
 * OpenTelemetry bootstrap.
 *
 * Imported FIRST in index.ts (before any instrumented module is required)
 * so HTTP, Express, and pg auto-instrumentations can patch their targets.
 *
 * Behaviour:
 *   - OTEL_DISABLED=true        → no-op (skip SDK init entirely)
 *   - OTEL_EXPORTER_OTLP_ENDPOINT set → OTLP HTTP exporter to that endpoint
 *   - otherwise                 → no exporter installed (spans are produced
 *                                 but dropped); cheap and safe by default.
 *
 * Service name comes from OTEL_SERVICE_NAME (default "hims-api").
 */

import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
} from "@opentelemetry/semantic-conventions/incubating";

let sdk: NodeSDK | null = null;

export function initTelemetry(): void {
  if (process.env.OTEL_DISABLED === "true") {
    console.log("[Telemetry] disabled via OTEL_DISABLED=true");
    return;
  }
  if (sdk) return;

  const serviceName = process.env.OTEL_SERVICE_NAME || "hims-api";
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

  const traceExporter = endpoint
    ? new OTLPTraceExporter({
        url: endpoint.endsWith("/v1/traces") ? endpoint : `${endpoint.replace(/\/$/, "")}/v1/traces`,
      })
    : undefined;

  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      [ATTR_SERVICE_VERSION]: process.env.npm_package_version || "0.0.0",
      [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: process.env.NODE_ENV || "development",
    }),
    traceExporter,
    instrumentations: [
      getNodeAutoInstrumentations({
        // The fs instrumentation is extremely chatty; disable by default.
        "@opentelemetry/instrumentation-fs": { enabled: false },
        // Keep DNS off — it floods spans on cold start.
        "@opentelemetry/instrumentation-dns": { enabled: false },
      }),
    ],
  });

  try {
    sdk.start();
    console.log(
      `[Telemetry] OpenTelemetry SDK started (service=${serviceName}, exporter=${
        endpoint ? "otlp:" + endpoint : "noop"
      })`,
    );
  } catch (e: any) {
    console.error("[Telemetry] failed to start:", e?.message || e);
    sdk = null;
  }
}

export async function shutdownTelemetry(): Promise<void> {
  if (!sdk) return;
  try {
    await sdk.shutdown();
  } catch (e: any) {
    console.error("[Telemetry] shutdown error:", e?.message || e);
  }
}
