import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

const files = readdirSync(import.meta.dirname).filter((f) => /^check-.*\.ts$/.test(f)).sort();
const failed: string[] = [];

await Promise.all(
  files.map(
    (file) =>
      new Promise<void>((resolve) => {
        const output: Buffer[] = [];
        const child = spawn(process.execPath, [file], { cwd: import.meta.dirname });
        child.stdout.on("data", (d: Buffer) => output.push(d));
        child.stderr.on("data", (d: Buffer) => output.push(d));
        child.on("close", (code, signal) => {
          if (code !== 0) failed.push(file);
          console.log(`${code === 0 ? "pass" : `FAIL (${signal ?? `exit ${code}`})`}: ${file}\n${Buffer.concat(output)}`);
          resolve();
        });
      }),
  ),
);

if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
