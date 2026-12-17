// Smoke test for `fpp-diagram-render --viewer`: the stand-alone interactive viewer folder.
//
// Always: the page script was built (dist/fpp-diagram-viewer.js) and has no `eval`.
// When an `fpp-diagram` binary is available (workspace build or PATH): generate a
// viewer for the fixture deployment and check the files and the embedded models.

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { spawnSync } = require("child_process");

const here = __dirname;
const dist = path.join(here, "..", "dist");
const cli = path.join(dist, "fpp-diagram-render.js");
const deployment = path.join(here, "fixtures", "deployment.fpp");

// 1. The page script: one file a browser can load from file://.
{
    const script = fs.readFileSync(path.join(dist, "fpp-diagram-viewer.js"), "utf8");
    assert.ok(!/\beval\(|new Function\(/.test(script), "no eval in the page script");
    assert.ok(!/\bimport\(|importScripts\(/.test(script), "one script, nothing loaded later");
    console.log("smoke-viewer: page script OK");
}

// 2. A viewer folder for the fixture deployment.
{
    const repoRoot = path.join(here, "..", "..", "..");
    let bin = [
        path.join(repoRoot, "target", "release", "fpp-diagram"),
        path.join(repoRoot, "target", "debug", "fpp-diagram"),
    ].find(p => fs.existsSync(p));
    if (!bin) {
        const which = spawnSync("fpp-diagram", ["--version"], { encoding: "utf8" });
        if (which.status === 0) {
            bin = "fpp-diagram";
        }
    }
    if (!bin) {
        console.log("smoke-viewer: fpp-diagram not found, skipping the viewer folder");
        return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fpp-viewer-"));
    try {
        const out = path.join(dir, "viewer");
        const args = ["--fpp-diagram", bin, "--kind", "topology", "--name", "Rover.Rover", "--viewer", out,
            "--view", "collapsed", "--hide-unused-ports", "--theme", "light", deployment];
        const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
        assert.strictEqual(result.status, 0, `cli failed: ${result.stderr}`);

        const files = ["README.txt", "fpp-diagram-viewer.js", "fpp-diagram-viewer.js.LICENSE.txt", "index.html", "models.js", "viewer.css"];
        assert.deepStrictEqual(fs.readdirSync(out).sort(), files, "the folder's files");
        assert.deepStrictEqual(result.stdout.trim().split("\n").map(f => path.basename(f)).sort(), files,
            "the files written are listed");
        assert.ok(fs.readFileSync(path.join(out, "fpp-diagram-viewer.js"))
            .equals(fs.readFileSync(path.join(dist, "fpp-diagram-viewer.js"))), "the page script is copied");

        // The page loads only what is in the folder.
        const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
        const loaded = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).sort();
        assert.deepStrictEqual(loaded, ["fpp-diagram-viewer.js", "models.js", "viewer.css"], "local files only");
        assert.ok(html.includes('data-theme="light"'), "initial theme");
        const css = fs.readFileSync(path.join(out, "viewer.css"), "utf8");
        for (const theme of ["dark", "light"]) {
            assert.ok(css.includes(`:root[data-theme="${theme}"]`), `${theme} colors`);
        }
        assert.ok(!/url\(|@import/.test(css), "the stylesheet loads nothing");

        // The embedded models: a script assigning one global, as the page reads it.
        const sandbox = { window: {} };
        vm.runInNewContext(fs.readFileSync(path.join(out, "models.js"), "utf8"), sandbox);
        const data = sandbox.window.FPP_VIEWER_DATA;
        assert.strictEqual(data.version, 1);
        assert.strictEqual(data.top, "Rover.Rover");
        assert.strictEqual(data.defaults.collapsed, true);
        assert.strictEqual(data.defaults.hideUnusedPorts, true);
        assert.strictEqual(data.defaults.bundleEdges, false);
        assert.strictEqual(data.defaults.theme, "light");
        assert.deepStrictEqual(Object.keys(data.topologies).sort(),
            ["Cdh.Subtopology", "Comms.Subtopology", "Rover.Rover"], "the topology and its imports");
        assert.deepStrictEqual([...data.topologies["Rover.Rover"].imports], ["Cdh.Subtopology", "Comms.Subtopology"]);
        assert.ok(Object.keys(data.components).includes("Rover.Mobility"), "instantiated components");

        const check = (kind, name, variants, count) => {
            assert.strictEqual(variants.length, count, `${name}: one graph per option combination`);
            for (const index of variants) {
                const graph = data.graphs[index];
                assert.ok(graph, `${name}: variant ${index} is embedded`);
                assert.strictEqual(graph.type, "graph");
                assert.ok(graph.children.length > 0, `${name}: not empty`);
            }
        };
        for (const [name, t] of Object.entries(data.topologies)) {
            check("topology", name, t.variants, 16);
        }
        for (const [name, c] of Object.entries(data.components)) {
            check("component", name, c.variants, 4);
        }
        // Variant bits: 1 collapsed, 2 hide unused ports, 4 bundle wires, 8 hide pattern connections.
        const rover = data.topologies["Rover.Rover"].variants.map(i => data.graphs[i]);
        const count = (graph, type) => graph.children.filter(c => c.type === type).length;
        assert.strictEqual(count(rover[0], "node:topology"), 0, "flattened: no topology nodes");
        assert.strictEqual(count(rover[1], "node:topology"), 2, "collapsed: one node per import");
        assert.ok(count(rover[4], "edge") < count(rover[0], "edge"), "bundling merges parallel wires");
        assert.ok(count(rover[8], "edge") < count(rover[0], "edge"), "pattern connections are left out");
        const ports = graph => graph.children.reduce((n, c) => n + (c.children || []).filter(p => p.type === "port").length, 0);
        assert.ok(ports(rover[2]) < ports(rover[0]), "unused ports are left out");
        // Identical variants are stored once.
        assert.ok(data.graphs.length < 3 * 16 + Object.keys(data.components).length * 4, "variants are shared");

        const readme = fs.readFileSync(path.join(out, "README.txt"), "utf8");
        assert.ok(/open index\.html/i.test(readme), "README says how to open it");
        assert.ok(readme.includes(`fpp-tools commit ${data.commit}`), "README names the commit");
        assert.ok(/^[0-9a-f]{40}( \(with local changes\))?$|^unknown$/.test(data.commit), "commit recorded");
        assert.ok(readme.includes("--kind topology --name Rover.Rover --viewer"), "README has the command line");

        // Misuse is reported.
        const bad = spawnSync(process.execPath, [cli, "--name", "Rover.Imager", "--viewer", out, deployment],
            { encoding: "utf8" });
        assert.notStrictEqual(bad.status, 0, "--viewer needs a topology");
        assert.ok(bad.stderr.includes("--viewer requires --kind topology"));
        console.log(`smoke-viewer: viewer folder OK (${bin}, ${data.graphs.length} graphs)`);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
