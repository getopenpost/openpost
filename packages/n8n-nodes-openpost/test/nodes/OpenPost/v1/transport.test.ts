import { expect, test } from "bun:test";
import { sleep, type IExecuteFunctions, type IHttpRequestOptions } from "n8n-workflow";
import { openPostApiRequest } from "../../../../nodes/OpenPost/v1/transport/openPostApiRequest";
import { formatOpenPostError } from "../../../../nodes/OpenPost/v1/errors";

test("cancels the active request and its retry wait with the workflow", async () => {
  const controller = new AbortController();
  const reason = new Error("workflow stopped");
  const attempts: IHttpRequestOptions[] = [];
  const context = {
    getExecutionCancelSignal: () => controller.signal,
    getNode: () => ({
      name: "OpenPost",
      type: "openPost",
      typeVersion: 1,
      position: [0, 0],
      parameters: {},
    }),
    helpers: {
      httpRequestWithAuthentication: async (_credentials: string, options: IHttpRequestOptions) => {
        attempts.push(options);
        void sleep(1).then(() => controller.abort(reason));
        throw new Error("temporarily offline");
      },
    },
  };
  // SAFETY: this test supplies the execution methods used by the transport.
  const result = openPostApiRequest(context as IExecuteFunctions, {
    url: "https://example.test",
    method: "GET",
  });
  await expect(result).rejects.toBe(reason);
  expect(attempts).toHaveLength(1);
  expect(attempts[0].abortSignal).toBe(controller.signal);
});

test("keeps status and request ID on a wrapped plain-text HTTP error", () => {
  const response = { status: 422, data: "Invalid attachment", headers: { "x-request-id": "abc" } };
  expect(formatOpenPostError({ cause: { response } })).toBe(
    "HTTP 422: Invalid attachment (X-Request-ID: abc)",
  );
  expect(formatOpenPostError({ response: { statusCode: 404, body: "" } })).toBe("HTTP 404");
});
