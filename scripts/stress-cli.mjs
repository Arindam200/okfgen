import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repository = process.cwd();
const cli = path.join(repository, "dist", "cli.js");
const workspace = await mkdtemp(path.join(os.tmpdir(), "okfgen-cli-stress-"));
const isolatedHome = path.join(workspace, "home");
const bundle = path.join(workspace, "bundle");
const responses = [];
const requests = [];
let rejectGeneration = false;
let viewerChild;

await mkdir(isolatedHome, { recursive: true });

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/source") {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("Authoritative stress-test source material.");
    return;
  }
  if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `Unexpected endpoint: ${request.method} ${request.url}` } }));
    return;
  }

  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (rejectGeneration) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: "invalid API key" } }));
    return;
  }

  const content = responses.shift();
  assert.notEqual(content, undefined, "fake model response queue was exhausted");
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({
    id: `stress-${requests.length}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: "gpt-4.1-mini",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
  }));
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});

const address = server.address();
assert(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
const baseUrl = `${origin}/v1`;
const environment = {
  ...process.env,
  HOME: isolatedHome,
  USERPROFILE: isolatedHome,
  NO_COLOR: "1",
  OPENAI_API_KEY: "stress-secret",
};

try {
  await run(["provider", "openai", "--model", "gpt-4.1-mini", "--base-url", baseUrl, "--api-key", "stress-secret"]);
  const savedConfig = await readFile(path.join(isolatedHome, ".okfgen", ".env"), "utf8");
  assert.match(savedConfig, /OKFGEN_PROVIDER="openai"/);
  assert.match(savedConfig, new RegExp(escapeRegExp(baseUrl)));
  assert.doesNotMatch(savedConfig, /stress-secret/);

  const nestedConfig = path.join(workspace, "project", "nested", "okfgen.config.yml");
  await run(["init", nestedConfig]);
  await access(nestedConfig);
  assert.equal((await runFailure(["init", nestedConfig])).code, 1);
  await run(["init", nestedConfig, "--force"]);

  responses.push("not valid json", JSON.stringify(plan([
    concept("guides/start.md", "Initial start guidance", "/reference/api.md"),
    concept("reference/api.md", "Initial API reference", "/guides/start.md"),
  ])));
  const generated = await run([
    "generate",
    "Create a stress-tested bundle",
    "--source",
    `${origin}/source`,
    "--output",
    bundle,
    "--print",
  ]);
  assert.deepEqual(JSON.parse(generated.stdout), {
    output: bundle,
    mode: "created",
    concepts: 2,
    files: 6,
    warnings: 0,
  });
  assert.equal(requests.length, 2, "invalid model output should trigger one repair request");
  assert.match(JSON.stringify(requests[0]), /Authoritative stress-test source material/);
  assert.match(JSON.stringify(requests[1]), /Correct it and return only the complete JSON object/);

  const rootIndex = await readFile(path.join(bundle, "index.md"), "utf8");
  const startDocument = await readFile(path.join(bundle, "guides", "start.md"), "utf8");
  assert.match(rootIndex, /okf_version: "0.2"/);
  assert.match(startDocument, /by: okfgen\/openai-gpt-4.1-mini/);
  assert.match(startDocument, /status: draft/);

  responses.push(JSON.stringify(plan([
    concept("guides/start.md", "Updated start guidance", "/guides/start.md"),
  ])));
  const updated = await run(["generate", "Update safely", "--output", bundle, "--print"]);
  assert.equal(JSON.parse(updated.stdout).mode, "updated");
  await access(path.join(bundle, "reference", "api.md"));

  responses.push(JSON.stringify(plan([
    concept("guides/start.md", "Pruned start guidance", "/guides/start.md"),
  ])));
  await run(["generate", "Prune obsolete concepts", "--output", bundle, "--prune", "--print"]);
  await assert.rejects(access(path.join(bundle, "reference", "api.md")), { code: "ENOENT" });

  const validated = await run(["validate", bundle, "--json"]);
  assert.equal(JSON.parse(validated.stdout).valid, true);
  const linted = await run(["lint", bundle, "--strict", "--json"]);
  assert.equal(JSON.parse(linted.stdout).valid, true);

  const legacy = path.join(workspace, "legacy");
  await mkdir(legacy, { recursive: true });
  await writeFile(path.join(legacy, "guide.md"), "---\ntype: Guide\n---\n\nLegacy body.\n", "utf8");
  const preview = await run(["migrate", legacy, "--dry-run", "--json"]);
  assert.equal(JSON.parse(preview.stdout).changed, true);
  await assert.rejects(access(path.join(legacy, "index.md")), { code: "ENOENT" });
  await run(["migrate", legacy, "--json"]);
  assert.match(await readFile(path.join(legacy, "index.md"), "utf8"), /okf_version: "0.2"/);

  const invalid = path.join(workspace, "invalid");
  await mkdir(invalid, { recursive: true });
  await writeFile(path.join(invalid, "bad.md"), "No frontmatter.\n", "utf8");
  const invalidResult = await runFailure(["validate", invalid, "--json"]);
  assert.equal(invalidResult.code, 1);
  assert.equal(JSON.parse(invalidResult.stdout).valid, false);

  const providers = await run(["providers"]);
  for (const provider of ["nebius", "openrouter", "ollama", "openai", "anthropic"]) {
    assert.match(providers.stdout, new RegExp(provider));
  }
  assert.equal((await runFailure(["view", bundle, "--no-open", "--port", "70000"])).code, 1);
  assert.equal((await runFailure(["generate", "Invalid provider", "--provider", "imaginary", "--print"])).code, 1);

  rejectGeneration = true;
  const rejected = await runFailure([
    "generate",
    "Fail safely",
    "--output",
    path.join(workspace, "rejected"),
    "--api-key",
    "do-not-leak",
    "--print",
  ]);
  assert.equal(rejected.code, 1);
  assert.doesNotMatch(`${rejected.stdout}\n${rejected.stderr}`, /do-not-leak/);

  const viewer = await startViewer(bundle);
  viewerChild = viewer.child;
  const viewerResponse = await fetch(viewer.url, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(viewerResponse.status, 200);
  const html = await viewerResponse.text();
  assert.match(html, /window\.OKF_DATA/);
  assert.match(html, /generated by /);
  viewer.child.kill("SIGTERM");
  await viewer.exited;
  viewerChild = undefined;

  console.log(JSON.stringify({
    status: "passed",
    node: process.version,
    modelRequests: requests.length,
    workspace,
    commands: ["provider", "init", "generate", "update", "prune", "validate", "lint", "migrate", "providers", "view"],
  }));
} finally {
  viewerChild?.kill("SIGTERM");
  server.close();
  await rm(workspace, { recursive: true, force: true });
}

async function run(arguments_) {
  return execFileAsync(process.execPath, [cli, ...arguments_], {
    cwd: repository,
    env: environment,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
    timeout: 60_000,
    killSignal: "SIGTERM",
  });
}

async function runFailure(arguments_) {
  try {
    await run(arguments_);
    assert.fail(`Expected command to fail: ${arguments_.join(" ")}`);
  } catch (error) {
    assert(error && typeof error === "object");
    return {
      code: error.code,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? ""),
    };
  }
}

async function startViewer(directory) {
  const child = spawn(process.execPath, [cli, "view", directory, "--no-open", "--port", "0"], {
    cwd: repository,
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errorOutput = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errorOutput += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const url = await waitFor(() => output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0], 10_000, () => {
    throw new Error(`Viewer did not start.\nstdout:\n${output}\nstderr:\n${errorOutput}`);
  });
  return { child, exited, url };
}

async function waitFor(read, timeoutMs, onTimeout) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return onTimeout();
}

function plan(concepts) {
  return { title: "Stress Bundle", description: "A CLI end-to-end stress bundle.", concepts };
}

function concept(conceptPath, revision, target) {
  return {
    path: conceptPath,
    type: "Guide",
    title: path.posix.basename(conceptPath, ".md"),
    description: `${revision}.`,
    tags: ["stress"],
    status: "draft",
    body: `# Details\n\n${Array.from({ length: 50 }, (_, index) => `${revision.replaceAll(" ", "-")}-${index}`).join(" ")}\n\nSee [related knowledge](${target}).`,
  };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
