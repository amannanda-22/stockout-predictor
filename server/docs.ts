/** A dependency-free API reference, rendered from the OpenAPI document. */
interface Operation {
  tags: string[];
  summary: string;
  parameters: { name: string; in: string; required: boolean; schema: Record<string, unknown> }[];
  requestBody?: { content: Record<string, { schema: unknown }> };
  responses: Record<string, { content?: Record<string, { schema: unknown }> }>;
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const schema = (label: string, content?: Record<string, { schema: unknown }>) => {
  const [type, body] = Object.entries(content ?? {})[0] ?? [];
  return type ? `<details><summary>${label} <code>${type}</code></summary><pre tabindex="0">${escape(JSON.stringify(body!.schema, null, 2))}</pre></details>` : "";
};

export function renderDocs(api: { info: { title: string; description: string }; paths: Record<string, Record<string, unknown>> }): string {
  const groups = new Map<string, string[]>();
  for (const [path, methods] of Object.entries(api.paths))
    for (const [method, value] of Object.entries(methods)) {
      const o = value as Operation;
      const parameters = o.parameters.filter((p) => p.name !== "x-workspace" || p.required);
      const block = `<article><h3><span class="${method}">${method.toUpperCase()}</span><code>${escape(path)}</code></h3><p>${escape(o.summary)}</p>${
        parameters.length ? `<ul>${parameters.map((p) => `<li><code>${p.name}</code> ${p.in}${p.required ? ", required" : ""}${p.schema.enum ? `: ${(p.schema.enum as string[]).join(", ")}` : ""}</li>`).join("")}</ul>` : ""
      }${schema("Request body", o.requestBody?.content)}${schema("Response", o.responses["200"]?.content)}</article>`;
      groups.set(o.tags[0]!, [...(groups.get(o.tags[0]!) ?? []), block]);
    }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API reference · Stock-out Predictor</title>
<link rel="icon" href="/favicon.svg"><style>
:root{color-scheme:dark}body{margin:0;background:#0b1512;color:#dfe8e1;font:16px/1.55 system-ui,sans-serif}main{max-width:52rem;margin:auto;padding:3rem 1.25rem 6rem}
a{color:#c6f24e}h1{font-size:2rem;margin:0 0 .5rem}h2{margin:3rem 0 .75rem;font-size:1.25rem}article{border-top:1px solid #24352e;padding:1rem 0}h3{font-size:1rem;margin:0;display:flex;gap:.75rem;flex-wrap:wrap}
h3 span{font-weight:700;min-width:3rem}.get{color:#5fd6a0}.post,.put{color:#f0b455}code{font-family:ui-monospace,Consolas,monospace;font-size:.92em}p{margin:.35rem 0;color:#a9bbb1}ul{margin:.35rem 0;padding-left:1.1rem;color:#a9bbb1}
summary{cursor:pointer;margin:.35rem 0}pre{max-height:22rem;overflow:auto;background:#101d18;padding:1rem;border-radius:8px;font-size:.8rem}</style></head>
<body><main><p><a href="/">Stock-out Predictor</a></p><h1>API reference</h1><p>${escape(api.info.description)}</p>
<p>Routes that save something need an <code>x-workspace</code> header holding any UUID. It keeps your changes separate from other visitors. Errors look like <code>{"error":{"code","message","fields"}}</code>. The machine-readable version is at <a href="/api/openapi.json">/api/openapi.json</a>.</p>
${[...groups].map(([tag, blocks]) => `<h2>${tag}</h2>${blocks.join("")}`).join("")}</main></body></html>`;
}
