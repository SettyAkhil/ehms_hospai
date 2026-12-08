import express from 'express';
import cors from 'cors';
import { extractUserContext } from './middleware/auth.mjs';
import employeesRouter from './routes/employees.mjs';
import shiftsRouter from './routes/shifts.mjs';
import attendanceRouter from './routes/attendance.mjs';
import leavesRouter from './routes/leaves.mjs';
import payrollRouter from './routes/payroll.mjs';
import credentialsRouter from './routes/credentials.mjs';
import reportsRouter from './routes/reports.mjs';
import eventsRouter from './routes/events.mjs';
import biometricRouter from './routes/biometric.mjs';
import apiV1HrRouter from './routes/api_v1_hr.mjs';
import apiV1GeneralRouter from './routes/api_v1_general.mjs';
import { testConnection, ensureSchema } from './db/index.mjs';

const app = express();
// Not 8010: that is the backend gateway's port, which API_BASE (/hms-api) proxies to.
// Not $PORT either: that is the HMS dev server's.
const PORT = parseInt(process.env.HRMS_PORT || '8011', 10);

const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({
  origin: allowedOrigins.length > 0 ? allowedOrigins : true,
  credentials: true,
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.text({ type: ['text/*', 'application/octet-stream'] }));
app.use(extractUserContext);

// Health check endpoint
app.get('/health', async (req, res) => {
  try {
    const dbInfo = await testConnection();
    res.json({
      status: 'healthy',
      service: 'HospAI Enterprise HRMS Gateway',
      version: '1.0.0',
      database: dbInfo,
      time: new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({ status: 'unhealthy', error: err.message });
  }
});

// ADMS / iClock Protocol Root Mounts (eSSL & ZKTeco Cloud Server direct hardware push)
app.use('/iclock', biometricRouter);

// Fast v1 HR API routes (matching /api/v1/hr and /api/v1/*)
app.use('/api/v1/hr', apiV1HrRouter);
app.use('/api/v1', apiV1GeneralRouter);
app.get('/api/v1/me/notifications', (req, res) => res.json([]));

// HRMS Module Routes
app.use('/api/hr', employeesRouter);
app.use('/api/hr', shiftsRouter);
app.use('/api/hr', attendanceRouter);
app.use('/api/hr', leavesRouter);
app.use('/api/hr', payrollRouter);
app.use('/api/hr', credentialsRouter);
app.use('/api/hr', reportsRouter);
app.use('/api/hr', eventsRouter);
app.use('/api/hr', biometricRouter);

// Fallback 404 for unrecognized HR routes
app.use((req, res, next) => {
  if (req.path.startsWith('/api/hr')) {
    return res.status(404).json({ error: `HR API endpoint ${req.method} ${req.originalUrl} not found` });
  }
  next();
});

// Auth endpoints are served by the main backend gateway; fail closed if unrouted here.
app.post('/api/auth/login', (_req, res) => {
  res.status(503).json({ status: 'error', error: 'Authentication service unavailable' });
});

app.get('/api/auth/session', (_req, res) => {
  res.status(401).json({ authenticated: false, user: null });
});

app.post('/api/auth/logout', (_req, res) => {
  res.status(503).json({ status: 'error', error: 'Authentication service unavailable' });
});

app.use('/api', (req, res) => {
  if (res.headersSent) return;
  res.status(404).json({ error: `API endpoint ${req.method} ${req.originalUrl} not found` });
});


// Start Server
if (process.env.NODE_ENV !== 'test') {
  // Best-effort: with Postgres down the in-memory engine still serves requests.
  ensureSchema().catch(() => {}).finally(() => {
    app.listen(PORT, () => {
      console.log(`[HospAI HRMS Backend] Running on http://localhost:${PORT}`);
    });
  });
}

export default app;
