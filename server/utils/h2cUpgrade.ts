import type { Server } from 'http';
import { IncomingMessage, ServerResponse } from 'http';
import type { Socket } from 'net';
import type { Duplex } from 'stream';

// Paths only the Express routes answer, never a page Next would claim
const PLAIN_PATHS = /^\/(oidc|api)(\/|$|\?)/;

// Sign in and API requests are small, anything bigger is refused
const MAX_BODY = 1024 * 1024;

/**
 * Java's HTTP client, used by Grimmory and Komga, asks a plain http server to
 * switch to HTTP/2 (Upgrade: h2c). Node hands such a request to the
 * 'upgrade' listeners only, and Next adds one after the first page request
 * that leaves sign in and API paths unanswered, so the request hangs. It is
 * answered here as the ordinary HTTP/1.1 request it also is.
 */
export const answerH2cUpgrades = (
  httpServer: Server,
  handle: (req: IncomingMessage, res: ServerResponse) => void
): void => {
  httpServer.on(
    'upgrade',
    (upgrade: IncomingMessage, duplex: Duplex, head: Buffer) => {
      if (
        upgrade.headers.upgrade?.toLowerCase() !== 'h2c' ||
        !PLAIN_PATHS.test(upgrade.url ?? '')
      ) {
        return;
      }

      const socket = duplex as Socket;

      // Node has already ended the upgrade request's body, so a new request
      // with its headers carries the body read from the socket
      const req = new IncomingMessage(socket);
      req.method = upgrade.method;
      req.url = upgrade.url;
      req.headers = upgrade.headers;
      req.rawHeaders = upgrade.rawHeaders;
      req.httpVersion = upgrade.httpVersion;
      req.httpVersionMajor = upgrade.httpVersionMajor;
      req.httpVersionMinor = upgrade.httpVersionMinor;

      const res = new ServerResponse(req);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.on('finish', () => {
        res.detachSocket(socket);
        socket.end();
      });

      const length = Number(upgrade.headers['content-length'] ?? 0);
      if (!Number.isInteger(length) || length < 0 || length > MAX_BODY) {
        res.statusCode = 413;
        res.end();
        return;
      }

      let body = head ?? Buffer.alloc(0);
      const run = () => {
        socket.off('data', onData);
        if (length) {
          req.push(body.subarray(0, length));
        }
        req.push(null);
        req.complete = true;
        handle(req, res);
      };
      const onData = (chunk: Buffer) => {
        body = Buffer.concat([body, chunk]);
        if (body.length >= length) {
          run();
        }
      };

      if (body.length >= length) {
        run();
      } else {
        socket.on('data', onData);
      }
    }
  );
};
