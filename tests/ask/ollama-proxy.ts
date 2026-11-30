// A TCP forwarder between the gateway and a remote Ollama that the evaluator
// can cut and restore. A cut mirrors `docker compose pause` on a local Ollama:
// live connections are dropped and new ones are accepted but never answered,
// so the gateway's selector deadline ends the request with a 503.
import { connect, createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

export interface CuttableProxy {
  /** The port the proxy listens on (the real one when 0 was requested). */
  port: number;
  readonly isCut: boolean;
  /** Drops live connections and holds new ones unanswered. */
  cut(): void;
  /** Resets held connections and forwards again. */
  restore(): void;
  /** Stops listening and drops every connection; safe to call twice. */
  close(): Promise<void>;
}

export async function startCuttableProxy({
  listenHost,
  listenPort,
  target,
}: {
  listenHost: string;
  listenPort: number;
  target: { host: string; port: number };
}): Promise<CuttableProxy> {
  let isCut = false;
  const forwarded = new Set<Socket>();
  const held = new Set<Socket>();
  const destroyAll = (sockets: Set<Socket>) => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
  };

  const server = createServer((client) => {
    client.on('error', () => undefined);
    if (isCut) {
      held.add(client);
      client.on('close', () => held.delete(client));
      return;
    }
    const upstream = connect(target.port, target.host);
    const pair = [client, upstream];
    for (const socket of pair) {
      forwarded.add(socket);
      socket.on('error', () => pair.forEach((other) => other.destroy()));
      socket.on('close', () => {
        forwarded.delete(socket);
        pair.forEach((other) => other.destroy());
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, listenHost, () => {
      server.off('error', reject);
      resolve();
    });
  });
  let closed: Promise<void> | undefined;

  return {
    port: (server.address() as AddressInfo).port,
    get isCut() {
      return isCut;
    },
    cut() {
      isCut = true;
      destroyAll(forwarded);
    },
    restore() {
      isCut = false;
      destroyAll(held);
    },
    close() {
      closed ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        destroyAll(forwarded);
        destroyAll(held);
      });
      return closed;
    },
  };
}
