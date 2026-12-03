import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, open, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { artifactPath, projectRoot } from "./helpers/artifacts.mjs";

let [suite, ...args] = process.argv.slice(2);
const commands = {
  intent: [process.execPath, "tests/evaluation/intent-smoke.mjs"],
  unit: [process.execPath, "node_modules/vitest/vitest.mjs", "run"],
  evaluation: [process.execPath, "--test"],
  eval: [process.execPath, "tests/evaluation/run.mjs"],
  typing: [process.execPath, "tests/e2e/typing-replay.e2e.mjs"],
  "e2e:app": [process.execPath, "tests/e2e/app.e2e.mjs"],
  "e2e:appearance": [process.execPath, "tests/e2e/editor-appearance.e2e.mjs"],
  "e2e:local": [process.execPath, "tests/e2e/local-engine.e2e.mjs"],
  "e2e:input": [process.execPath, "tests/e2e/input-protection.e2e.mjs"],
  "e2e:triggers": [process.execPath, "tests/e2e/conversion-triggers.e2e.mjs"],
  "e2e:settings": [process.execPath, "tests/e2e/settings-layout.e2e.mjs"],
  "e2e:dictionary": [process.execPath, "tests/e2e/dictionary.e2e.mjs"],
  "e2e:autosuggest": [process.execPath, "tests/e2e/autosuggest.e2e.mjs"],
  "e2e:kana": [process.execPath, "tests/e2e/live-kana.e2e.mjs"],
  "e2e:speculation": [process.execPath, "tests/e2e/speculation-menu.e2e.mjs"],
  "e2e:writing": [process.execPath, "tests/e2e/writing-question.e2e.mjs"],
  engine: ["cargo", "test", "--manifest-path", "src-engine/Cargo.toml", "--lib"],
  companion: ["cargo", "test", "--manifest-path", "src-tauri/Cargo.toml", "--lib", "companion::tests"],
};
const groups = {
  check: ["unit", "evaluation"],
  e2e: Object.keys(commands).filter(name => name.startsWith("e2e:")),
};
if (suite === "e2e" && args.length) {
  if (args.length !== 1 || !groups.e2e.includes(`e2e:${args[0]}`)) {
    throw new Error(`Choose one E2E: ${groups.e2e.map(name => name.slice(4)).join(", ")}`);
  }
  suite = `e2e:${args[0]}`;
  args = [];
}
if (!Object.hasOwn(commands, suite) && !Object.hasOwn(groups, suite)) throw new Error(`Unknown test suite: ${suite}`);
if (groups[suite] && args.length) throw new Error("Pass arguments to an individual suite, such as npm run test:unit -- --watch");

const temp = artifactPath("tmp");
await mkdir(temp, { recursive: true });
const env = { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp, NODE_COMPILE_CACHE: artifactPath("cache/node") };
let logDirectory;
let failed = false;
for (const name of groups[suite] ?? [suite]) {
  const started = performance.now();
  const [command, ...commandArgs] = commands[name];
  const evaluationFiles = name === "evaluation"
    ? (await readdir(new URL("./evaluation/", import.meta.url)))
      .filter(file => file.endsWith(".check.mjs")).sort().map(file => `tests/evaluation/${file}`)
    : [];
  const live = process.env.ROMAJI_KANA_TEST_VERBOSE === "1" ||
    name === "eval" || name === "intent" ||
    (name === "unit" && args.some(arg => ["--watch", "-w", "--ui"].includes(arg) || arg.startsWith("--watch="))) ||
    args.includes("--help") || args.includes("-h");
  let logPath, log, status;
  try {
    if (!live) {
      const logRoot = artifactPath("runs");
      await mkdir(logRoot, { recursive: true });
      logDirectory ??= await mkdtemp(join(logRoot, "test-"));
      logPath = join(logDirectory, name.replace(":", "-") + ".log");
      log = await open(logPath, "wx+");
    } else {
      console.log(`Running ${name}`);
    }
    const child = spawn(command, [...commandArgs, ...args, ...evaluationFiles], {
      cwd: projectRoot, env, stdio: log ? ["ignore", log.fd, log.fd] : "inherit", windowsHide: true,
    });
    const [code, signal] = await once(child, "close");
    status = code === 0 ? "PASS" : `FAIL (${signal ?? `exit ${code}`})`;
  } catch (error) {
    status = `FAIL (${error.message})`;
  }
  console.log(`${status} ${name} (${((performance.now() - started) / 1000).toFixed(2)}s)${logPath ? ` · ${relative(projectRoot, logPath)}` : ""}`);
  try {
    if (status !== "PASS") {
      failed = true;
      if (log) {
        const { size } = await log.stat();
        const length = Math.min(size, 3000);
        const { buffer, bytesRead } = await log.read(Buffer.alloc(length), 0, length, size - length);
        const tail = buffer.subarray(0, bytesRead).toString("utf8");
        console.error((size > length ? tail.slice(tail.indexOf("\n") + 1) : tail).trimEnd());
      }
    }
  } finally {
    await log?.close();
  }
}
process.exitCode = failed ? 1 : 0;
