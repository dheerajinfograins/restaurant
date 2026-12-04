import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import next from 'next';
import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import os from 'node:os';

interface SocketUserPayload {
  id: string;
  email?: string;
  role: string;
  restaurantId?: string | null;
}

function extractTokenFromCookie(cookieHeader?: string): string | null {
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex === -1) continue;

    const name = part.slice(0, eqIndex).trim();
    if (name !== 'token') continue;

    const rawValue = part.slice(eqIndex + 1).trim();
    if (!rawValue) return null;

    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }

  return null;
}

function joinSocketRoom(socket: Socket, room: string) {
  Promise.resolve(socket.join(room)).catch((err) => {
    console.error(`Failed to join room ${room} for socket ${socket.id}:`, err);
  });
}

function getLocalNetworkIp(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return process.env.HOST || 'localhost';
}

const dev = process.env.NODE_ENV !== 'production';
const networkIp = getLocalNetworkIp();
const port = Number.parseInt(process.env.PORT || '3000', 10);

const app = next({ dev, hostname: '0.0.0.0', port });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!req.url) throw new Error('No url on request');
      await handle(req, res);
    } catch (err) {
      console.error('Error occurred handling', req.url, err);
      res.statusCode = 500;
      res.end('internal server error');
    }
  });

  const configuredOrigins = (process.env.CORS_ORIGIN || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const io = new SocketIOServer(server, {
    path: "/socket.io",
    cors: {
      // Set CORS_ORIGIN in production to restrict which domains can connect.
      // Empty => reflect origin, which keeps same-origin, LAN, and credentialed cookies working.
      origin: configuredOrigins.length > 0 ? configuredOrigins : true,
      methods: ["GET", "POST"],
      credentials: true,
    },
    // Recover rooms and missed packets after a short mobile/background
    // disconnect (iOS Safari suspends the page when it is not visible).
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000,
      skipMiddlewares: false,
    },
    // Let Next.js handle its own upgrade requests on the same HTTP server.
    destroyUpgrade: false,
  });

  io.use((socket, next) => {
    const jwtSecret = process.env.JWT_SECRET;
    if (!jwtSecret) {
      return next(new Error("Server auth misconfigured"));
    }

    const authToken =
      typeof socket.handshake.auth?.token === "string"
        ? socket.handshake.auth.token
        : null;
    const cookieToken = extractTokenFromCookie(socket.handshake.headers.cookie);
    const token = cookieToken || authToken;

    if (!token) {
      return next(new Error("Unauthorized"));
    }

    try {
      const decoded = jwt.verify(token, jwtSecret) as SocketUserPayload;
      if (!decoded?.id || !decoded?.role) {
        return next(new Error("Unauthorized"));
      }
      socket.data.user = decoded;
      return next();
    } catch {
      return next(new Error("Unauthorized"));
    }
  });

  io.engine.on("connection_error", (err) => {
    console.error("Socket.IO connection error:", err.code, err.message);
  });

  const upgradeHandler = app.getUpgradeHandler();
  server.on('upgrade', (req, socket, head) => {
    if (req.url?.startsWith('/_next/')) {
      upgradeHandler(req, socket, head).catch((err) => {
        console.error('Error occurred handling WebSocket upgrade', req.url, err);
        socket.destroy();
      });
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as SocketUserPayload;
    console.log('Client connected:', socket.id, `(${user.role})`);

    if (user.role === 'SUPER_ADMIN') {
      joinSocketRoom(socket, 'super_admin');
    } else if (user.restaurantId) {
      joinSocketRoom(socket, `restaurant:${user.restaurantId}`);
    }

    socket.on('join_restaurant', (restaurantId: unknown) => {
      if (typeof restaurantId !== 'string' || !restaurantId.trim()) {
        return;
      }

      const isAuthorized =
        user.role === 'SUPER_ADMIN' || user.restaurantId === restaurantId;

      if (!isAuthorized) {
        console.warn(
          `Blocked unauthorized join_restaurant by user ${user.id} (${user.role}) for restaurant ${restaurantId}`
        );
        return;
      }

      const room = `restaurant:${restaurantId}`;
      if (!socket.rooms.has(room)) {
        console.log(`Socket ${socket.id} joined restaurant room: ${restaurantId}`);
        joinSocketRoom(socket, room);
      }
    });

    socket.on('join_super_admin', () => {
      if (user.role !== 'SUPER_ADMIN') {
        console.warn(
          `Blocked unauthorized join_super_admin by user ${user.id} (${user.role})`
        );
        return;
      }

      if (!socket.rooms.has('super_admin')) {
        console.log(`Socket ${socket.id} joined super_admin room`);
        joinSocketRoom(socket, 'super_admin');
      }
    });

    socket.on('disconnect', () => {
      console.log('Client disconnected:', socket.id);
    });
  });

  // Make io available globally so API routes can use it if needed
  // @ts-expect-error - attach io to global
  global.io = io;

  // Keeps Engine.IO long-polling requests alive behind nginx/Cloudflare,
  // which otherwise close them and cause constant reconnects on mobile.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.listen(port, '0.0.0.0', () => {
    console.log('\n=====================================================');
    console.log('🚀 RESTAURANT MANAGEMENT SYSTEM LIVE & READY');
    console.log(`  - Local:   http://localhost:${port}`);
    console.log(`  - Network: http://${networkIp}:${port}`);
    console.log(`  - Socket:  ${configuredOrigins.length > 0 ? configuredOrigins.join(", ") : "same origin"} /socket.io`);
    console.log('=====================================================\n');
  });
}).catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
