import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

export interface FakeRelease {
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional: boolean }>;
  engines?: unknown;
  dependencies?: Record<string, string>;
  deprecated?: string;
}

export interface FakePackage {
  latest: string;
  versions: Record<string, FakeRelease>;
}

type Handler = (request: IncomingMessage, response: ServerResponse) => boolean;

/** An npm registry on a fixed port. Answers packuments and exact versions, and records every request. */
export class FakeRegistry {
  readonly packages: Record<string, FakePackage>;
  readonly requests: { path: string; headers: IncomingMessage["headers"] }[] =
    [];
  /** Runs first; returns true when it has answered. */
  intercept: Handler = () => false;
  private readonly port: number;
  private readonly server: Server;

  constructor(port: number, packages: Record<string, FakePackage>) {
    this.port = port;
    this.packages = packages;
    this.server = createServer((request, response) =>
      this.answer(request, response),
    );
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get paths(): string[] {
    return this.requests.map((request) => request.path);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject).listen(this.port, "127.0.0.1", resolve);
    });
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }

  reset(): void {
    this.requests.length = 0;
    this.intercept = () => false;
  }

  private answer(request: IncomingMessage, response: ServerResponse): void {
    const path = request.url ?? "/";
    this.requests.push({ path, headers: request.headers });
    if (this.intercept(request, response)) return;
    // The real registry needs the slash of a scoped name escaped to tell "@scope/name" from "name/version".
    const [first = "", version] = path.slice(1).split("/");
    const name = decodeURIComponent(first);
    const found = this.packages[name];
    const send = (status: number, body: unknown, headers = {}): void => {
      response.writeHead(status, {
        "content-type": "application/json",
        ...headers,
      });
      response.end(JSON.stringify(body));
    };
    if (!found) {
      send(404, { error: "Not found" });
      return;
    }
    if (version !== undefined) {
      const release = found.versions[decodeURIComponent(version)];
      if (release) send(200, { name, version, ...release });
      else send(404, "version not found");
      return;
    }
    const etag = `"${name}-1"`;
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, { etag }).end();
      return;
    }
    const versions = Object.fromEntries(
      Object.entries(found.versions).map(([id, release]) => [
        id,
        { name, version: id, ...release },
      ]),
    );
    send(
      200,
      { name, "dist-tags": { latest: found.latest }, versions },
      { etag },
    );
  }
}
