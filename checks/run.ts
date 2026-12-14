import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import path from "node:path";

const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith(".ts") && f !== "run.ts");
const failed: string[] = [];

await Promise.all(
  files.map(async (file) => {
    const output: Buffer[] = [];
    const child = spawn(process.execPath, [path.join("checks", file)], { cwd: path.dirname(import.meta.dirname), timeout: 120_000 });
    child.stdout.on("data", (d: Buffer) => output.push(d));
    child.stderr.on("data", (d: Buffer) => output.push(d));
    const [code, signal] = await once(child, "close");
    const text = String(Buffer.concat(output));
    if (code !== 0) failed.push(file);
    console.log(code === 0 ? `pass: ${file}\n${text.match(/^(ok|skipped)\b.*/gm)?.at(-1) ?? ""}` : `FAIL (${signal ?? `exit ${code}`}): ${file}\n${text}`);
  }),
);

if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
