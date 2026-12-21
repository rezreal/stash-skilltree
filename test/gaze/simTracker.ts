// A tracker on the wire: answers the TTP frames the vendored SDK sends, so
// tests run the SDK's own wasm. Behaviour from upstream's notes on real
// hardware: calibration answers have no payload, a rejection is a status
// word in the header, a reset tracker's area is a few mm, and a get sent
// right behind a set is answered first.
import { build } from "esbuild";
import type { Transport } from "../../vendor/tobiifree/sdk/src/index.ts";
import type * as Sdk from "../../vendor/tobiifree/sdk/src/index.ts";

export const OP = { getArea: 0x596, setArea: 0x5a0, calStart: 0x3f2, calStop: 0x3fc, calClear: 0x424, calAdd: 0x406, calCompute: 0x42e, calDownload: 0x44c, calUpload: 0x456 };
export const REJECTED = 0x20000502;

/** the vendored SDK, bundled: its imports have no extensions, which node can't resolve */
export async function loadSdk(): Promise<typeof Sdk & { wasmBytes: () => BufferSource }> {
  const dir = new URL("../../vendor/tobiifree/sdk/src/", import.meta.url).pathname;
  const out = await build({
    stdin: { contents: 'export * from "./index.ts"; export { wasmBytes } from "./wasm-bundle.ts";', resolveDir: dir, loader: "ts" },
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "error",
  });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.contents).toString("base64")}`);
}

function point3d(p: number[]): Buffer {
  const head = Buffer.from("050000000400031f41", "hex");
  return Buffer.concat([head, ...p.map((v) => {
    const b = Buffer.alloc(13);
    b.writeUInt8(4, 0);
    b.writeUInt32BE(8, 1);
    b.writeBigInt64BE(BigInt(Math.round(v * 1024)) << 32n, 5); // Q22.42
    return b;
  })]);
}

export function areaPayload(w: number, h: number): Buffer {
  return Buffer.concat([Buffer.alloc(2), point3d([-w / 2, h, 0]), point3d([w / 2, h, 0]), point3d([-w / 2, 0, 0])]);
}

export class SimTracker implements Transport {
  area = areaPayload(4, 4);
  calibration = Buffer.from([5, 5, 5]);
  computed = Buffer.from([1, 2, 3]);
  /** status to answer an op with */
  status = new Map<number, number>();
  /** ops left without an answer */
  silent = new Set<number>();
  ops: number[] = [];
  private toHost: ((chunk: Uint8Array) => void) | undefined;

  async send(bytes: Uint8Array): Promise<void> {
    const b = Buffer.from(bytes);
    const seq = b.readUInt32BE(12);
    const op = b.readUInt32BE(20);
    const payload = b.subarray(32);
    this.ops.push(op);
    if (this.silent.has(op)) return;
    const status = this.status.get(op) ?? 0;
    // the set takes a moment; anything sent meanwhile is answered first
    setTimeout(() => this.answer(seq, op, status, status ? Buffer.alloc(0) : this.handle(op, payload)), op === OP.setArea ? 20 : 0);
  }

  private handle(op: number, payload: Buffer): Buffer {
    if (op === OP.setArea) this.area = Buffer.from(payload);
    if (op === OP.calCompute) this.calibration = this.computed;
    if (op === OP.calUpload) this.calibration = Buffer.from(payload.subarray(2));
    if (op === OP.getArea) return this.area;
    if (op === OP.calDownload) return Buffer.concat([Buffer.alloc(2), this.calibration]);
    return Buffer.alloc(0);
  }

  private answer(seq: number, op: number, status: number, payload: Buffer): void {
    const head = Buffer.alloc(32);
    head.writeUInt8(1, 0);
    head.writeUInt32LE(32 + payload.length, 4);
    [0x52, seq, 0, op, status, payload.length].forEach((v, i) => head.writeUInt32BE(v, 8 + i * 4));
    this.toHost?.(new Uint8Array(Buffer.concat([head, payload])));
  }

  recv(signal: AbortSignal, onChunk: (chunk: Uint8Array) => void): Promise<void> {
    this.toHost = onChunk;
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve()));
  }

  async close(): Promise<void> {
    this.toHost = undefined;
  }
}
