import { describe, expect, test } from "bun:test";
import { isExperimental, normalizeZenModel } from "./zen.ts";

describe("isExperimental", () => {
  test("treats a -free id as experimental even when the name repeats it after a space", () => {
    expect(isExperimental("nemotron-3.5-super-vl-free", "Nemotron 3.5 Super VL Free")).toBe(true);
  });

  test("treats a standalone Free name token as experimental", () => {
    expect(isExperimental("some-model", "Some Model Free")).toBe(true);
    expect(isExperimental("deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash Free")).toBe(true);
  });

  test("treats alpha, stealth, preview, and big-pickle as experimental", () => {
    expect(isExperimental("seaglass-alpha-free", "Seaglass Alpha Free")).toBe(true);
    expect(isExperimental("stealth-model", "Stealth Model")).toBe(true);
    expect(isExperimental("model-preview", "Model Preview")).toBe(true);
    expect(isExperimental("big-pickle", "Big Pickle")).toBe(true);
  });

  test("does not flag words that merely contain a marker", () => {
    expect(isExperimental("freeform-model", "Freeform Model")).toBe(false);
    expect(isExperimental("freedom-7b", "Freedom 7B")).toBe(false);
    expect(isExperimental("previewer", "Previewer")).toBe(false);
    expect(isExperimental("qwen3.8-flash", "Qwen3.8 Flash")).toBe(false);
  });

  test("normalizeZenModel records the experimental stability", () => {
    const model = normalizeZenModel({
      id: "nemotron-3.5-super-vl-free",
      name: "Nemotron 3.5 Super VL Free",
      type: "chat",
    });
    expect(model.stability).toBe("experimental");
  });
});
