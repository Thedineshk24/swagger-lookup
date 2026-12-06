// find the documentation gaps that make an agent (or a person) ask the backend team
import { listOperations } from "./spec.js";

const schemaKey = (resp) => {
  const content = resp?.content;
  if (!content) return null;
  const type = Object.keys(content).find((t) => t.includes("json")) || Object.keys(content)[0];
  const s = content[type]?.schema;
  return s ? JSON.stringify(s) : null;
};

export const CHECKS = {
  noSummary: "no summary or description",
  noErrors: "no error responses (4xx/5xx) documented",
  errorSameAsSuccess: "an error response uses the same schema as the success response",
  noResponseSchema: "success response has no schema",
  noAuthErrors: "requires auth but 401/403 are not documented",
  paramsNoDescription: "has parameters with no description",
  getWithBody: "GET with a request body",
};

export function audit(spec) {
  const ops = listOperations(spec);
  const findings = Object.fromEntries(Object.keys(CHECKS).map((k) => [k, []]));
  const byTag = {};

  for (const o of ops) {
    const id = `${o.method} ${o.path}`;
    const responses = o.op.responses || {};
    const codes = Object.keys(responses);
    const okCode = codes.find((c) => /^2/.test(c));
    const errCodes = codes.filter((c) => /^[45]/.test(c));
    const security = o.op.security ?? spec.security;
    const hit = [];

    if (!o.op.summary && !o.op.description) hit.push("noSummary");
    if (!errCodes.length && !codes.includes("default")) hit.push("noErrors");
    const okSchema = okCode && schemaKey(responses[okCode]);
    if (okSchema && errCodes.some((c) => schemaKey(responses[c]) === okSchema)) hit.push("errorSameAsSuccess");
    if (okCode && okCode !== "204" && !okSchema && !["DELETE", "HEAD", "OPTIONS"].includes(o.method)) hit.push("noResponseSchema");
    if (security?.some((s) => Object.keys(s).length) && !codes.includes("401") && !codes.includes("403")) hit.push("noAuthErrors");
    if ((o.op.parameters || []).some((p) => !p.description)) hit.push("paramsNoDescription");
    if (o.method === "GET" && o.op.requestBody) hit.push("getWithBody");

    for (const k of hit) findings[k].push(id);
    const t = (byTag[o.tag] ||= { endpoints: 0, issues: 0 });
    t.endpoints++;
    t.issues += hit.length;
  }

  return {
    endpoints: ops.length,
    checks: Object.entries(CHECKS).map(([key, label]) => ({
      key,
      label,
      count: findings[key].length,
      endpoints: findings[key],
    })),
    worstTags: Object.entries(byTag)
      .map(([tag, t]) => ({ tag, ...t }))
      .sort((a, b) => b.issues - a.issues)
      .slice(0, 10),
  };
}
