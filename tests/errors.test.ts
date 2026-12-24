import { describe, expect, it } from "vitest";

import { ApiError, ApiErrorCode, errorBody } from "../src/errors.js";

describe("errorBody", () => {
  it("returns stable shape", () => {
    expect(errorBody(ApiErrorCode.notFound, "missing")).toEqual({
      code: "not_found",
      message: "missing",
    });
  });

  it("ApiError carries status", () => {
    const err = new ApiError(ApiErrorCode.unauthorized, "nope", 401);
    expect(err.statusCode).toBe(401);
  });
});