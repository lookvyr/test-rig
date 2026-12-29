import { describe, expect, it } from "vite-plus/test";
import {
  foldSearchText,
  isExplicitRelativePath,
  isUncPath,
  isWindowsAbsolutePath,
  isWindowsDrivePath,
} from "./path.ts";

describe("path helpers", () => {
  it("matches Latin accents, expansions and final sigma while retaining marks in other scripts", () => {
    expect(foldSearchText("ŁóDŹ Straße Œuf")).toBe("lodz strasse oeuf");
    expect(foldSearchText("Cafe\u0301")).toBe("cafe");
    expect(foldSearchText("ΟΣ")).toBe(foldSearchText("οσ"));
    expect(foldSearchText("किताब")).toBe("किताब");
    expect(foldSearchText("パ")).not.toBe(foldSearchText("ハ"));
  });

  it("detects windows drive paths", () => {
    expect(isWindowsDrivePath("C:\\repo")).toBe(true);
    expect(isWindowsDrivePath("D:/repo")).toBe(true);
    expect(isWindowsDrivePath("/repo")).toBe(false);
  });

  it("detects UNC paths", () => {
    expect(isUncPath("\\\\server\\share\\repo")).toBe(true);
    expect(isUncPath("C:\\repo")).toBe(false);
  });

  it("detects windows absolute paths", () => {
    expect(isWindowsAbsolutePath("C:\\repo")).toBe(true);
    expect(isWindowsAbsolutePath("\\\\server\\share\\repo")).toBe(true);
    expect(isWindowsAbsolutePath("./repo")).toBe(false);
  });

  it("detects explicit relative paths", () => {
    expect(isExplicitRelativePath(".")).toBe(true);
    expect(isExplicitRelativePath("..")).toBe(true);
    expect(isExplicitRelativePath("./repo")).toBe(true);
    expect(isExplicitRelativePath("..\\repo")).toBe(true);
    expect(isExplicitRelativePath("~/repo")).toBe(false);
  });
});
