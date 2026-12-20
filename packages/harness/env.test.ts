import { beforeEach, describe, expect, test } from "bun:test";
import { setEnv } from "#harness/env";

const HOME = process.env.HOME;

describe("setEnv", () => {
  beforeEach(() => {
    setEnv({ HARNESS_ENV_SET: "before" });
  });

  test("sets a variable from a beforeEach", () => {
    expect(process.env.HARNESS_ENV_SET).toBe("before");
  });

  test("overrides it in the test and unsets with undefined", () => {
    setEnv({ HARNESS_ENV_SET: "test", HOME: undefined });

    expect(process.env.HARNESS_ENV_SET).toBe("test");
    expect("HOME" in process.env).toBe(false);
  });
});

// Each example runs after the ones above, so it sees what they left behind.
test("restores what the tests before it set", () => {
  expect("HARNESS_ENV_SET" in process.env).toBe(false);
  expect(process.env.HOME).toBe(HOME);
});

test("restores after a test whose first call set nothing", () => {
  setEnv({});
  setEnv({ HARNESS_ENV_LATER: "set" });
});

test("restores a variable a second call set", () => {
  expect("HARNESS_ENV_LATER" in process.env).toBe(false);
});
