import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "../src/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distExists = fs.existsSync(path.resolve(__dirname, "../../frontend/dist/index.html"));

// Stale tab after a deploy: the old hashed chunk is gone from dist.
// The SPA fallback must answer 404 for /assets/*, never 200 index.html
// (HTML to a module request rejects the import on MIME type and the
// page crashes into the error boundary).
test("missing /assets chunk returns 404, SPA routes still serve index.html", async (t) => {
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const asset = await fetch(`${base}/assets/SalesPage-stalehash.js`);
  assert.equal(asset.status, 404);
  assert.doesNotMatch(asset.headers.get("content-type") || "", /text\/html/);
  await asset.text();

  if (distExists) {
    const spa = await fetch(`${base}/sales/new`);
    assert.equal(spa.status, 200);
    assert.match(spa.headers.get("content-type") || "", /text\/html/);
    await spa.text();
  }
});
