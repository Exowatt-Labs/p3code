// @effect-diagnostics nodeBuiltinImport:off - a fake APNs endpoint over plaintext HTTP/2.
import * as NodeHttp2 from "node:http2";

export const TOKEN_OK = "a".repeat(64);
export const TOKEN_GONE = "b".repeat(64);
export const TOKEN_BAD = "c".repeat(64);
export const TOKEN_TOPIC = "d".repeat(64);

export interface FakeApnsRequest {
  readonly name: string;
  readonly headers: NodeHttp2.IncomingHttpHeaders;
  readonly body: string;
}

export async function fakeApns(name: string, received: FakeApnsRequest[]) {
  const server = NodeHttp2.createServer();
  server.on("stream", (stream, headers) => {
    let body = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      body += chunk;
    });
    stream.on("end", () => {
      received.push({ name, headers, body });
      const token = String(headers[":path"]).split("/").pop();
      const [status, reason] =
        token === TOKEN_GONE
          ? [410, "Unregistered"]
          : token === TOKEN_BAD
            ? [400, "BadDeviceToken"]
            : token === TOKEN_TOPIC
              ? [400, "DeviceTokenNotForTopic"]
              : [200, null];
      stream.respond({ ":status": status, "apns-id": "id-1" });
      stream.end(reason === null ? "" : JSON.stringify({ reason }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("no address");
  return { origin: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}
