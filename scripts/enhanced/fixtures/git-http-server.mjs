// Serves the bare repositories under a directory over HTTP on localhost, through
// `git http-backend`. Claude Code and Codex reject a file:// source and Claude
// Code cannot clone over the dumb protocol, so installing from a ref in a test
// needs this smart server. Read-only: pushes are not enabled.
import { spawn } from "node:child_process";
import { createServer } from "node:http";

export async function serveGit(projectRoot) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const env = {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: projectRoot,
      GIT_HTTP_EXPORT_ALL: "1",
      REQUEST_METHOD: request.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: request.headers["content-type"] ?? "",
      REMOTE_ADDR: "127.0.0.1",
    };
    if (request.headers["content-length"]) env.CONTENT_LENGTH = request.headers["content-length"];
    for (const [name, value] of Object.entries(request.headers)) {
      env[`HTTP_${name.toUpperCase().replaceAll("-", "_")}`] = value;
    }
    const cgi = spawn("git", ["http-backend"], { env, stdio: ["pipe", "pipe", "ignore"] });
    request.pipe(cgi.stdin);
    const chunks = [];
    cgi.stdout.on("data", (chunk) => chunks.push(chunk));
    cgi.on("close", () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf("\r\n\r\n");
      if (split < 0) {
        response.writeHead(500).end();
        return;
      }
      const headers = {};
      let status = 200;
      for (const line of output.subarray(0, split).toString().split("\r\n")) {
        const colon = line.indexOf(":");
        const name = line.slice(0, colon).toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (name === "status") status = Number.parseInt(value, 10);
        else headers[name] = value;
      }
      response.writeHead(status, headers).end(output.subarray(split + 4));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
