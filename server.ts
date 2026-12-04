import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  checkCalendarFreeBusy,
  createCalendarEvent,
  deleteCalendarEvent,
  getCalendarProfile,
  listCalendarEvents,
  updateCalendarEvent,
} from './server/calendarApi.ts';
import { attachLiveWebSocketHandler } from './server/liveBridge.ts';
import { pythonBridge } from './server/pythonBridge.ts';

import {
  acquireWebSocketSlot,
  authenticateRestCaller,
  type CallerAuthContext,
  createRateLimitMiddleware,
  getClientIpFromUpgrade,
  isAllowedWebSocketOrigin,
  issueGuestTicket,
  sanitizeLanguage,
  sanitizeTimeZone,
  securityHeadersMiddleware,
  SlidingWindowRateLimiter,
} from './server/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function extractBearerToken(req: express.Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

const guestBootstrapLimiter = createRateLimitMiddleware(
  new SlidingWindowRateLimiter({ windowMs: 15 * 60_000, maxHits: 20 }),
  'guest-bootstrap'
);
const pythonStatusLimiter = createRateLimitMiddleware(
  new SlidingWindowRateLimiter({ windowMs: 60_000, maxHits: 30 }),
  'python-status'
);
const pythonAnalyzeLimiter = createRateLimitMiddleware(
  new SlidingWindowRateLimiter({ windowMs: 60_000, maxHits: 40 }),
  'python-analyze'
);
const pythonSlotsLimiter = createRateLimitMiddleware(
  new SlidingWindowRateLimiter({ windowMs: 60_000, maxHits: 20 }),
  'python-slots'
);
const calendarApiLimiter = createRateLimitMiddleware(
  new SlidingWindowRateLimiter({ windowMs: 60_000, maxHits: 60 }),
  'calendar-api'
);

const requirePythonAuth: express.RequestHandler = async (req, res, next) => {
  const auth = await authenticateRestCaller(req);
  if (!auth) {
    res.status(401).json({
      error: 'Authentication or valid guest session ticket required.',
    });
    return;
  }
  (req as express.Request & { callerAuth?: CallerAuthContext }).callerAuth = auth;
  next();
};

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: '100kb' }));

  void pythonBridge.ensureStarted();

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Issues short-lived, client-bound HMAC-signed guest tickets for rate-limited demo usage
  app.post('/api/session/guest', guestBootstrapLimiter, (req, res) => {
    const ticket = issueGuestTicket(req.headers['user-agent']);
    res.json(ticket);
  });

  app.get(
    '/api/python/status',
    pythonStatusLimiter,
    requirePythonAuth,
    async (_req, res) => {
      const status = await pythonBridge.getStatus();
      // Never expose cross-user global utterance metrics or host PID
      res.json({
        status: status.status,
        pythonVersion: status.pythonVersion,
        pid: null,
        uptimeSeconds: status.uptimeSeconds,
        totalUtterancesAnalyzed: 0,
        averageLatencyMs: 0,
        slotOptimizationsRun: 0,
        intentCounts: {},
        languageCounts: {},
      });
    }
  );

  app.post(
    '/api/python/analyze',
    pythonAnalyzeLimiter,
    requirePythonAuth,
    async (req, res) => {
      const rawText = req.body?.text;
      if (typeof rawText !== 'string' || !rawText.trim()) {
        res.status(400).json({ error: 'Text is required for Python NLP analysis.' });
        return;
      }
      const text = rawText.trim();
      if (text.length > 1000) {
        res.status(400).json({ error: 'Text must be 1000 characters or fewer.' });
        return;
      }

      const languageHint = sanitizeLanguage(req.body?.languageHint);
      const timeZone = sanitizeTimeZone(req.body?.timeZone);
      const result = await pythonBridge.analyzeUtterance(text, languageHint, timeZone);
      if (!result) {
        res.status(503).json({ error: 'Python NLP engine is unavailable.' });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/python/suggest-slots',
    pythonSlotsLimiter,
    requirePythonAuth,
    async (req, res) => {
      const auth = (req as express.Request & { callerAuth?: CallerAuthContext })
        .callerAuth;
      const rawDate = req.body?.targetDate;
      const targetDate =
        typeof rawDate === 'string' && rawDate.trim()
          ? rawDate.trim()
          : new Date().toISOString().slice(0, 10);

      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        res.status(400).json({ error: 'targetDate must be formatted as YYYY-MM-DD.' });
        return;
      }

      const timeZone = sanitizeTimeZone(req.body?.timeZone);
      const rawDuration = Number(req.body?.durationMinutes ?? 30);
      const durationMinutes = Number.isFinite(rawDuration)
        ? Math.min(240, Math.max(15, Math.round(rawDuration)))
        : 30;

      try {
        let busySlots: Array<{ start: string; end: string }> = [];

        if (Array.isArray(req.body?.busySlots)) {
          busySlots = req.body.busySlots
            .slice(0, 100)
            .filter(
              (s: any) =>
                s &&
                typeof s.start === 'string' &&
                typeof s.end === 'string' &&
                s.start.length <= 64 &&
                s.end.length <= 64
            )
            .map((s: any) => ({ start: s.start, end: s.end }));
        }

        if (auth?.mode === 'google' && auth.accessToken) {
          const dayStart = `${targetDate}T00:00:00Z`;
          const dayEnd = `${targetDate}T23:59:59Z`;
          const fb = await checkCalendarFreeBusy(auth.accessToken, {
            timeMin: dayStart,
            timeMax: dayEnd,
            timeZone,
          });
          busySlots = fb.busySlots || [];
        }

        const suggestions = await pythonBridge.suggestSlots({
          busySlots,
          targetDate,
          durationMinutes,
          timeZone,
        });
        res.json(suggestions);
      } catch (err: any) {
        res.status(err?.status || 500).json({
          error: err?.message || 'Failed to compute Python slot suggestions.',
        });
      }
    }
  );

  app.get('/api/calendar/profile', calendarApiLimiter, async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google Calendar authorization token.' });
      return;
    }
    try {
      const profile = await getCalendarProfile(token);
      res.json(profile);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Failed to load calendar profile.' });
    }
  });

  app.get('/api/calendar/events', calendarApiLimiter, async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google Calendar authorization token.' });
      return;
    }
    const timeMin = String(req.query.timeMin || new Date().toISOString());
    const timeMax = String(
      req.query.timeMax || new Date(Date.now() + 7 * 86400_000).toISOString()
    );
    const q = req.query.q ? String(req.query.q).slice(0, 200) : undefined;

    try {
      const data = await listCalendarEvents(token, { timeMin, timeMax, q });
      res.json(data);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Failed to list calendar events.' });
    }
  });

  app.post('/api/calendar/events', calendarApiLimiter, async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google Calendar authorization token.' });
      return;
    }
    const body = req.body || {};
    if (
      typeof body.summary !== 'string' ||
      !body.summary.trim() ||
      body.summary.length > 300 ||
      typeof body.startDateTime !== 'string' ||
      typeof body.endDateTime !== 'string'
    ) {
      res.status(400).json({ error: 'Invalid calendar event payload.' });
      return;
    }
    try {
      const created = await createCalendarEvent(token, {
        summary: body.summary.trim(),
        startDateTime: body.startDateTime,
        endDateTime: body.endDateTime,
        timeZone: sanitizeTimeZone(body.timeZone),
        description:
          typeof body.description === 'string'
            ? body.description.slice(0, 2000)
            : undefined,
        location:
          typeof body.location === 'string' ? body.location.slice(0, 300) : undefined,
        attendees: Array.isArray(body.attendees)
          ? body.attendees
              .filter((e: unknown): e is string => typeof e === 'string')
              .slice(0, 50)
          : undefined,
        addGoogleMeet: Boolean(body.addGoogleMeet),
      });
      res.status(201).json(created);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Failed to create calendar event.' });
    }
  });

  app.patch('/api/calendar/events/:eventId', calendarApiLimiter, async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google Calendar authorization token.' });
      return;
    }
    const body = req.body || {};
    try {
      const updated = await updateCalendarEvent(token, req.params.eventId, {
        summary:
          typeof body.summary === 'string'
            ? body.summary.trim().slice(0, 300)
            : undefined,
        startDateTime:
          typeof body.startDateTime === 'string' ? body.startDateTime : undefined,
        endDateTime:
          typeof body.endDateTime === 'string' ? body.endDateTime : undefined,
        timeZone: body.timeZone ? sanitizeTimeZone(body.timeZone) : undefined,
        description:
          typeof body.description === 'string'
            ? body.description.slice(0, 2000)
            : undefined,
        location:
          typeof body.location === 'string' ? body.location.slice(0, 300) : undefined,
      });
      res.json(updated);
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Failed to update calendar event.' });
    }
  });

  app.delete('/api/calendar/events/:eventId', calendarApiLimiter, async (req, res) => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google Calendar authorization token.' });
      return;
    }
    try {
      await deleteCalendarEvent(token, req.params.eventId);
      res.json({ deleted: true, eventId: req.params.eventId });
    } catch (err: any) {
      res.status(err?.status || 500).json({ error: err?.message || 'Failed to delete calendar event.' });
    }
  });

  const httpServer = http.createServer(app);

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024, // 512 KB maximum WebSocket frame payload
  });

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname = '/';
    try {
      const reqUrl = new URL(
        request.url || '/',
        `http://${request.headers.host || 'localhost'}`
      );
      pathname = reqUrl.pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname !== '/api/live') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const originCheck = isAllowedWebSocketOrigin(request);
    if (!originCheck.allowed) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const clientIp = getClientIpFromUpgrade(request);
    const slot = acquireWebSocketSlot(clientIp);
    if (!slot.allowed) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const userAgent = request.headers['user-agent'];
    wss.handleUpgrade(request, socket, head, (ws) => {
      attachLiveWebSocketHandler(ws, {
        clientIp,
        userAgent: typeof userAgent === 'string' ? userAgent : undefined,
        releaseSlot: slot.release,
      });
    });
  });

  if (isProduction) {
    const distDir = path.join(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Prabhat Personal AI Agent server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
