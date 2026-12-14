import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import path from "node:path";

const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith(".ts") && f !== "run.ts");
const failed: string[] = [];

await Promise.all(
  files.map(async (file) => {
    const output: Buffer[] = [];
    const child = spawn(process.execPath, [path.join("checks", file)], { cwd: path.dirname(import.meta.dirname) });
    child.stdout.on("data", (d: Buffer) => output.push(d));
    child.stderr.on("data", (d: Buffer) => output.push(d));
    const [code, signal] = await once(child, "close");
    if (code !== 0) failed.push(file);
    console.log(`${code === 0 ? "pass" : `FAIL (${signal ?? `exit ${code}`})`}: ${file}\n${Buffer.concat(output)}`);
  }),
);

if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
