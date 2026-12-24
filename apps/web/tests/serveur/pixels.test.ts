import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { ImportDecodeError } from "@/lib/image/erreurs";
import { decodeForImport } from "@/lib/image/persistImport";
import { exigerPixelsRaisonnables } from "@/lib/image/process";
import { recadrerTampon } from "@/lib/image/recadrage";
import type { Cadre } from "@/lib/capture/types";

const uni = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: "#777" } });
const cadre: Cadre = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.12 }, { x: 0.88, y: 0.9 }, { x: 0.12, y: 0.88 }];

describe("garde-fou de pixels", () => {
  it("refuse une image minuscule en octets mais énorme en pixels, avec un motif clair", async () => {
    const bombe = await uni(16000, 16000).png({ compressionLevel: 9 }).toBuffer();
    for (const f of [exigerPixelsRaisonnables, decodeForImport, (b: Buffer) => recadrerTampon(b, cadre)]) {
      const e = await f(bombe).then(() => null, (x) => x);
      expect(e).toBeInstanceOf(ImportDecodeError);
      expect(e.message).toMatch(/trop grande \(16000 × 16000/);
    }
  }, 30_000);

  it("recadre une photo de 50 Mpx couchée (EXIF 6), dans le bon sens", async () => {
    const photo = await uni(8160, 6120).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const r = await recadrerTampon(photo, cadre);
    expect(r.height).toBeGreaterThan(r.width);
    expect(Math.max(r.width, r.height)).toBeGreaterThan(2300);
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(2400);
  }, 30_000);
});
