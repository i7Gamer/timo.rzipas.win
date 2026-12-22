// Test helper: a gateway on a free port and requests to it as nginx sends them.
import { request, type Server } from 'node:http';
import type { Answer } from '../../../services/ask/answer';
import {
  createGateway,
  type GatewayOptions,
} from '../../../services/ask/server';

export const ORIGIN = 'http://127.0.0.1:4511';
export const QUESTION = 'Where did Timo use Python and Flask?';
export const answerFlask: Answer = async () => ({
  status: 'answer',
  facts: ['spotify-overview'],
});

let open: Server[] = [];

export async function startGateway(options: Partial<GatewayOptions> = {}) {
  const gateway = createGateway({ answer: answerFlask, ...options });
  open.push(gateway);
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const address = gateway.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  return address.port;
}

export async function stopGateways() {
  const closing = open;
  open = [];
  await Promise.all(
    closing.map(
      (gateway) =>
        new Promise<void>((resolve) => {
          gateway.close(() => resolve());
          gateway.closeAllConnections();
        }),
    ),
  );
}

export interface Sent {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
}

export function send(
  port: number,
  { method = 'POST', path = '/api/ask', headers, body, signal }: Sent = {},
) {
  return new Promise<{
    status: number;
    headers: Record<string, unknown>;
    body: unknown;
  }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        signal,
        headers: {
          Host: new URL(ORIGIN).host,
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          ...headers,
        },
      },
      async (response) => {
        let text = '';
        for await (const chunk of response) text += chunk;
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: text ? JSON.parse(text) : undefined,
        });
      },
    ).on('error', reject);
    req.end(
      typeof body === 'string'
        ? body
        : JSON.stringify(body ?? { question: QUESTION, locale: 'en' }),
    );
  });
}
