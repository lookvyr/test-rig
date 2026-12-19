import { it, expect } from "vite-plus/test";
import { capacity } from "./localCapacity.ts";
const GiB = 1024 ** 3;
const typical = {
  before: { idle: 10, total: 100 },
  after: { idle: 60, total: 200 },
  cpuCount: 8,
  load: 2,
  total: 16 * GiB,
  available: 6 * GiB,
  disk: { size: 200 * GiB, free: 60 * GiB },
  memoryPsi: "",
  cpuPsi: "",
  ioPsi: "",
};
it("reports load, pressure and the free space of the local state volume", () => {
  expect(capacity(typical)).toEqual({
    cpuCount: 8,
    cpuUsedPercent: 50,
    memoryAvailableGb: 6,
    memoryTotalGb: 16,
    diskFreeGb: 60,
    pressure: { cpu: "none", memory: "none", io: "none", disk: "none" },
  });
});
it("distinguishes a busy cpu from work waiting for a saturated machine", () => {
  const underLoad = {
    ...typical,
    cpuPsi: "some avg10=65.25 avg60=12.31",
    memoryPsi: "some avg10=16.15\nfull avg10=5.18",
    ioPsi: "full avg10=18.21",
    disk: { size: 200 * GiB, free: 3 * GiB },
  };
  expect(capacity(underLoad).pressure).toEqual({
    cpu: "none",
    memory: "elevated",
    io: "elevated",
    disk: "severe",
  });
  expect(capacity({ ...underLoad, after: { idle: 12, total: 200 } }).pressure.cpu).toBe("severe");
});
it("leaves unknown disk and utilization values null", () => {
  expect(capacity({ ...typical, disk: null, after: typical.before })).toMatchObject({
    diskFreeGb: null,
    cpuUsedPercent: null,
  });
});
