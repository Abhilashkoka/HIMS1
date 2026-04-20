/**
 * FHIR R4 Bundle helpers — searchset + OperationOutcome envelopes.
 *
 * All collection (`/Resource?...`) responses go through `bundleSearchset`,
 * single-resource lookups use the resource directly, and any error is
 * returned as an `OperationOutcome` so FHIR clients (e.g. ABDM HIU stacks,
 * the FHIR Validator) get a parseable payload.
 */

import { randomUUID } from "crypto";

export function bundleSearchset(opts: {
  baseUrl: string;
  resources: Array<Record<string, unknown>>;
  total?: number;
  selfUrl?: string;
}): Record<string, unknown> {
  const { baseUrl, resources } = opts;
  return {
    resourceType: "Bundle",
    id: randomUUID(),
    type: "searchset",
    timestamp: new Date().toISOString(),
    total: opts.total ?? resources.length,
    link: opts.selfUrl
      ? [{ relation: "self", url: opts.selfUrl }]
      : undefined,
    entry: resources.map((r) => ({
      fullUrl: `${baseUrl}/${r.resourceType}/${r.id}`,
      resource: r,
      search: { mode: "match" },
    })),
  };
}

export type OperationOutcomeSeverity = "fatal" | "error" | "warning" | "information";
export type OperationOutcomeCode =
  | "not-found"
  | "forbidden"
  | "invalid"
  | "exception"
  | "processing"
  | "unsupported";

export function operationOutcome(
  severity: OperationOutcomeSeverity,
  code: OperationOutcomeCode,
  diagnostics: string,
): Record<string, unknown> {
  return {
    resourceType: "OperationOutcome",
    issue: [{ severity, code, diagnostics }],
  };
}

/** Convenience: send a FHIR-shaped error response. */
export function sendOperationOutcome(
  res: import("express").Response,
  status: number,
  severity: OperationOutcomeSeverity,
  code: OperationOutcomeCode,
  diagnostics: string,
): void {
  res
    .status(status)
    .type("application/fhir+json")
    .json(operationOutcome(severity, code, diagnostics));
}

/** FHIR responses must use `application/fhir+json` Content-Type. */
export function sendFhir(res: import("express").Response, body: unknown, status = 200): void {
  res.status(status).type("application/fhir+json").json(body);
}
