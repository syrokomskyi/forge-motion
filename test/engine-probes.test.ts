import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse } from "yaml";

const receiptsDir = resolve(__dirname, "../tests/probes/receipts");
const receipts = existsSync(receiptsDir)
  ? readdirSync(receiptsDir).filter((f) => f.endsWith(".yaml"))
  : [];

describe("M02-T02 engine probe receipts", () => {
  it("covers the three D19 engines", () => {
    for (const engine of ["ffmpeg", "blender", "hyperframes"]) {
      expect(receipts, `missing receipt for ${engine}`).toContain(`${engine}.yaml`);
    }
  });
  it("every receipt is a forge-motion/engine-probe@1 record with an explicit verdict", () => {
    for (const file of receipts) {
      const rec = parse(readFileSync(resolve(receiptsDir, file), "utf8"));
      expect(rec.schema).toBe("forge-motion/engine-probe@1");
      expect(rec.task).toBe("M02-T02");
      expect(["pass", "fail", "fail-closed"]).toContain(rec.status);
      expect(rec.binary === null || typeof rec.binary === "string").toBe(true);
      if (rec.status === "fail-closed") expect(rec.error).toMatch(/binary absent/);
      if (rec.status === "pass") {
        expect(rec.output ?? rec.command, `${file} lacks evidence`).toBeTruthy();
        expect(rec.limitation).toBeTruthy();
      }
    }
  });
  it("hyperframes receipt proves deterministic seek (framemd5 or byte match)", () => {
    const rec = parse(readFileSync(resolve(receiptsDir, "hyperframes.yaml"), "utf8"));
    if (rec.status === "pass") {
      expect(rec.deterministic_frames === true || rec.byte_identical === true).toBe(true);
    }
  });
});
