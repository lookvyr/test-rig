// @effect-diagnostics-next-line nodeBuiltinImport:off - FileSystem does not expose statfs for free disk space.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import { HostProcessPlatform } from "@t3tools/shared/hostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Pressure = Schema.Literals(["none", "elevated", "severe"]);
export const Machine = Schema.Struct({
  pressure: Schema.Struct({ memory: Pressure, cpu: Pressure, io: Pressure, disk: Pressure }),
  cpuCount: Schema.Int,
  cpuUsedPercent: Schema.NullOr(Schema.Finite),
  memoryAvailableGb: Schema.Finite,
  memoryTotalGb: Schema.Finite,
  diskFreeGb: Schema.NullOr(Schema.Finite),
});
const GiB = 1024 ** 3;
const gb = (bytes: number) => Math.round((bytes / GiB) * 10) / 10;
const level = (value: number, elevated: number, severe: number): typeof Pressure.Type =>
  value >= severe ? "severe" : value >= elevated ? "elevated" : "none";

type Cpu = { idle: number; total: number };
const snapshot = () =>
  NodeOS.cpus().reduce(
    ({ idle, total }, { times }) => ({
      idle: idle + times.idle,
      total: total + times.user + times.nice + times.sys + times.irq + times.idle,
    }),
    { idle: 0, total: 0 },
  );

const psi = (text: string, kind: "some" | "full") => {
  const line = text.split("\n").find((row) => row.startsWith(kind + " "));
  const value = line?.match(/\bavg10=(\d+(?:\.\d+)?)/u)?.[1];
  return value === undefined ? null : Number(value);
};

/** On-demand host figures only. No process names, command lines, file paths or persistent sampling. */
export function capacity(input: {
  before: Cpu;
  after: Cpu;
  cpuCount: number;
  load: number;
  total: number;
  available: number;
  disk: { free: number; size: number } | null;
  cpuPsi: string;
  ioPsi: string;
  memoryPsi: string;
}): typeof Machine.Type {
  const elapsed = input.after.total - input.before.total;
  const idle =
    elapsed <= 0
      ? null
      : Math.max(0, Math.min(1, (input.after.idle - input.before.idle) / elapsed));
  const busy = idle !== null && idle < 0.1;
  const cpuSome = psi(input.cpuPsi, "some");
  const cpu = busy
    ? cpuSome === null
      ? level(input.load / input.cpuCount, 1.5, 3)
      : level(cpuSome, 25, 60)
    : "none";
  const stalled = psi(input.memoryPsi, "full");
  const memory =
    stalled === null
      ? level(1 - input.available / Math.max(input.total, 1), 0.9, 0.97)
      : level(Math.max(stalled, (psi(input.memoryPsi, "some") ?? 0) >= 10 ? 2 : 0), 2, 10);
  const disk = input.disk;
  return {
    pressure: {
      cpu,
      memory,
      io: level(psi(input.ioPsi, "full") ?? 0, 10, 30),
      disk:
        disk === null || disk.size <= 0
          ? "none"
          : disk.free < Math.min(5 * GiB, disk.size * 0.05)
            ? "severe"
            : disk.free < Math.min(20 * GiB, disk.size * 0.15)
              ? "elevated"
              : "none",
    },
    cpuCount: input.cpuCount,
    cpuUsedPercent: idle === null ? null : Math.round(100 * (1 - idle)),
    memoryAvailableGb: gb(Math.max(0, Math.min(input.total, input.available))),
    memoryTotalGb: gb(input.total),
    diskFreeGb: disk === null ? null : gb(disk.free),
  };
}

export const localCapacity = Effect.fn("localCapacity")(function* (stateDir: string) {
  const platform = yield* HostProcessPlatform;
  const linuxFile = (path: string) =>
    platform === "linux"
      ? Effect.tryPromise(() => NodeFSP.readFile(path, "utf8")).pipe(Effect.orElseSucceed(() => ""))
      : Effect.succeed("");

  const before = snapshot();
  const { disk, memory, cpuPsi, ioPsi, memoryPsi, after } = yield* Effect.all(
    {
      disk: Effect.tryPromise(() => NodeFSP.statfs(stateDir)).pipe(
        Effect.map((stat) => ({ free: stat.bavail * stat.bsize, size: stat.blocks * stat.bsize })),
        Effect.orElseSucceed(() => null),
      ),
      memory: linuxFile("/proc/meminfo"),
      cpuPsi: linuxFile("/proc/pressure/cpu"),
      ioPsi: linuxFile("/proc/pressure/io"),
      memoryPsi: linuxFile("/proc/pressure/memory"),
      after: Effect.sleep("100 millis").pipe(Effect.map(snapshot)),
    },
    { concurrency: "unbounded" },
  );
  const memAvailable = memory.match(/^MemAvailable:\s+(\d+)\s+kB/mu)?.[1];
  const available = memAvailable ? Number(memAvailable) * 1024 : NodeOS.freemem();
  const limit = process.constrainedMemory();
  const total = NodeOS.totalmem();
  const constrained = limit > 0 && limit < total;
  return capacity({
    before,
    after,
    cpuCount: NodeOS.availableParallelism(),
    load: NodeOS.loadavg()[0] ?? 0,
    disk,
    total: constrained ? limit : total,
    available: constrained ? Math.min(available, process.availableMemory()) : available,
    cpuPsi,
    ioPsi,
    memoryPsi,
  });
});
