import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { crc32 } from "node:zlib";
import { collectChangedFiles } from "./changed-files.js";
import { ResultDelivery } from "./result-delivery.js";
import { isPersistableWorkerMessage } from "./protocol-validation.js";
import { TransferPacer } from "./transfer-pacing.js";
import type { ResultOffer } from "./result-wire.js";
import { cleanupCurrentRunDirectory, createRunDirectories } from "./run-directories.js";

const hash = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");

// Small valid spreadsheet packages, with a different cell in each workbook.
// Keep the sparse Worker test independent of external programs and ZIP libraries.
function workbook(value: number): Buffer {
  const ns = "http://schemas.openxmlformats.org";
  const rel = ns + "/officeDocument/2006/relationships";
  const sheet = ns + "/spreadsheetml/2006/main";
  const relationships = (type: string, target: string) =>
    `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`;
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const files = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/></Types>`,
    "_rels/.rels": relationships("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${sheet}"><sheetData><row r="1"><c r="A1"><v>${value}</v></c></row></sheetData></worksheet>`,
  };
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, xml] of Object.entries(files)) {
    const body = Buffer.from(xml), header = Buffer.alloc(30), index = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(body), 14); header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(body.length, 22); header.writeUInt16LE(name.length, 26);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 4);
    header.copy(index, 6, 4); index.writeUInt32LE(offset, 42);
    local.push(header, Buffer.from(name), body); central.push(index, Buffer.from(name));
    offset += header.length + name.length + body.length;
  }
  const end = Buffer.alloc(22), count = Object.keys(files).length, directory = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

function sandbox(t: TestContext) {
  // Match the native paths returned by fs.promises.realpath when Windows TEMP uses an 8.3 alias.
  const stateRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pp-output-")));
  t.after(() => fs.rmSync(stateRoot, { recursive: true, force: true }));
  const jobId = crypto.randomUUID(), deliveryId = crypto.randomUUID();
  const project = path.join(stateRoot, "project");
  fs.mkdirSync(project);
  const { outputs } = createRunDirectories(stateRoot, jobId);
  return { stateRoot, jobId, deliveryId, project, outputs };
}

test("managed output stays authoritative when empty and supports explicit source copies and legacy collection", async t => {
  const { project, outputs } = sandbox(t);
  const source = path.join(project, "specified.ts");
  fs.writeFileSync(source, "export const requested = true;");
  const got: string[] = [];
  const take = async (file: string) => { got.push(fs.realpathSync(file)); };
  const options = { managedOutputRoot: outputs };
  const empty = await collectChangedFiles(project, [source], take, options);
  assert.deepEqual(empty.omitted, []);
  assert.deepEqual(got, []);
  const copy = path.join(outputs, "specified.ts");
  fs.copyFileSync(source, copy);
  const absent = path.join(outputs, "lost.html");
  fs.writeFileSync(absent + ".pp-agent.json", "{}");
  const result = await collectChangedFiles(project, [source, copy], take, options);
  assert.deepEqual(got, [fs.realpathSync(copy)]);
  assert.deepEqual(result.omitted, [{ path: "lost.html", reason: "missing" }]);
  await collectChangedFiles(project, ["specified.ts"], take);
  assert.deepEqual(got, [fs.realpathSync(copy), fs.realpathSync(source)]);
  for (const managedOutputRoot of ["", path.join(outputs, "missing")])
    await assert.rejects(collectChangedFiles(project, [source], take, { managedOutputRoot }));
  assert.equal(got.length, 2);
});

test("managed symlinks, junctions, hard links and HTML sidecars cannot import project contents", async t => {
  const { project, outputs } = sandbox(t);
  const secret = path.join(project, "private.js");
  fs.writeFileSync(secret, "private");
  fs.writeFileSync(path.join(outputs, "page.html"), "page");
  fs.linkSync(secret, path.join(outputs, "alias.js"));
  try {
    fs.symlinkSync(secret, path.join(outputs, "page.html.pp-agent.json"));
    fs.symlinkSync(secret, path.join(outputs, "other.js"));
    fs.symlinkSync(project, path.join(outputs, "source"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    fs.rmSync(path.join(outputs, "page.html"));
  }
  const result = await collectChangedFiles(project, [secret], async () => assert.fail("escaped root"), { managedOutputRoot: outputs });
  assert.equal(result.uploaded, 0);
  assert.ok(result.omitted.some(f => f.path === "alias.js"));
  assert.ok(!JSON.stringify(result.omitted).includes("private.js"));
});

test("13 managed members survive a shared 120/min burst-24 rejection and reconcile only missing slots", async t => {
  const { stateRoot, jobId, deliveryId, project, outputs } = sandbox(t);
  const code = "document.querySelector('button').onclick=()=>document.body.dataset.done=1;";
  const changed = Array.from({ length: 65 }, (_, index) => {
    const file = path.join(project, index ? 'unrelated-' + index + '.ts' : 'desk_hold.js');
    fs.writeFileSync(file, index ? "never deliver " + index : code);
    return file;
  });
  const expected = new Map<string, string>();
  function write(name: string, body: string | Buffer) {
    fs.writeFileSync(path.join(outputs, name), body);
    expected.set(name, hash(body));
  }
  for (let n = 1; n <= 4; n++) {
    const page = `<!doctype html><button>${n}</button><script>${code}</script>`;
    write("page" + n + ".html", page);
    write("page" + n + ".html.pp-agent.json", JSON.stringify({ presentation_mode: "web", sha256: hash(page) }));
  }
  for (let n = 1; n <= 3; n++) write("sheet" + n + ".xlsx", workbook(n));
  for (let n = 1; n <= 2; n++) write("report" + n + ".md", "# 报告 " + n);
  const confirmed = new Map<number, string>(), offers: ResultOffer[] = [];
  // HTTP is real loopback traffic. The virtual clock controls rate and backoff.
  let now = Date.now(), last = now, tokens = 1 + 24, requests = 0, limits = 0;
  const consume = () => {
    tokens = Math.min(1 + 24, tokens + (now - last) * 120 / 60_000);
    last = now;
    if (tokens < 1) return false;
    tokens--; return true;
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const slot = Number(req.headers["x-delivery-slot"]), body = Buffer.concat(chunks);
    const name = decodeURIComponent(String(req.headers["x-file-name"]));
    assert.equal(req.url, "/api/remote-worker-files/" + jobId + "/output");
    assert.equal(req.method, "PUT");
    assert.equal(hash(body), expected.get(name));
    assert.ok(!confirmed.has(slot), "already accepted slot replayed");
    if (++requests === 5) while (consume()) { /* another client shares this IP */ }
    if (!consume()) {
      limits++; res.writeHead(429, { "Retry-After": "3" }); res.end(); return;
    }
    confirmed.set(slot, name);
    res.writeHead(201);
    res.end(JSON.stringify({ artifact: { sha256: hash(body), size: body.length } }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const serverHttpUrl = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const endpoint = new ResultDelivery({
    stateRoot, serverHttpUrl, workerId: crypto.randomUUID(), now: () => now,
    pacer: new TransferPacer(() => now, async ms => { now += ms; }),
    send: offer => { assert.ok(isPersistableWorkerMessage(offer)); offers.push(offer); }, log: () => {},
  });
  const grant = { type: "result_grant" as const, jobId, deliveryId, generation: 0, confirmed: [] as number[], token: crypto.randomBytes(32).toString("base64url") };
  endpoint.connect();
  await endpoint.capture(jobId, deliveryId, "完整回复", new AbortController().signal, async take =>
    (await collectChangedFiles(project, changed, take, { managedOutputRoot: outputs })).omitted);
  const manifest = offers[0].manifest!;
  assert.equal(manifest.finalResponse, "完整回复");
  assert.deepEqual(manifest.omittedArtifacts, []);
  assert.equal(manifest.files.length, 13);
  assert.equal(manifest.files.filter(f => !f.name.endsWith(".pp-agent.json")).length, 9);
  assert.deepEqual(new Map(manifest.files.map(f => [f.name, f.sha256])), expected);
  await cleanupCurrentRunDirectory(stateRoot, jobId);
  await endpoint.control(grant);
  const progress = offers.at(-1)!.progress;
  assert.equal(progress.diagnostic?.code, "HTTP_429");
  assert.equal(progress.state, "retrying");
  assert.equal(progress.retryAt, now + 3000);
  assert.equal(confirmed.size, 4);
  now += 2999;
  await endpoint.control(grant);
  assert.equal(requests, 5);
  now++;
  const resume = { ...grant, confirmed: [...confirmed.keys()] };
  await Promise.all([endpoint.control(resume), endpoint.control(resume)]);
  assert.equal(offers.at(-1)!.progress.state, "ready");
  assert.equal(requests, 14);
  assert.equal(limits, 1);
  assert.deepEqual(new Set(confirmed.values()), new Set(expected.keys()));
  assert.ok(endpoint.has(jobId));
  await endpoint.control({ type: "result_release", jobId, deliveryId });
  assert.equal(fs.existsSync(path.join(stateRoot, "result-delivery-v1", jobId)), false);
  for (const [name, sha] of expected) assert.equal(hash(fs.readFileSync(path.join(outputs, name))), sha);
});

test("substituting the managed outputs parent cannot redirect a retry into a project", async t => {
  const { project, stateRoot, jobId, outputs } = sandbox(t);
  fs.mkdirSync(path.join(project, jobId));
  fs.writeFileSync(path.join(project, jobId, "private"), "private");
  fs.renameSync(path.dirname(outputs), path.join(stateRoot, "original"));
  try { fs.symlinkSync(project, path.dirname(outputs), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EPERM") { t.skip("symlinks unavailable"); return; } throw error; }
  assert.throws(() => createRunDirectories(stateRoot, jobId), /普通文件夹/);
  await assert.rejects(collectChangedFiles(project, [], async () => assert.fail(), { managedOutputRoot: outputs }), /普通文件夹/);
});
