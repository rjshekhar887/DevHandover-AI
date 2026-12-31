/**
 * Express Application Setup
 * Configures middleware, routes, and error handling
 */

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { config, isDevelopment } from './config';
import { logger, logHttp } from './utils/logger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { apiRateLimiter } from './middleware/rateLimit';
import { attachUserIfPresent } from './middleware/auth';
import { getAllowedCorsOrigins } from './utils/cookies';
import healthRoutes from './routes/healthRoutes';
import projectRoutes from './routes/projectRoutes';
import githubRoutes from './routes/githubRoutes';
import authRoutes from './routes/authRoutes';
import aiRoutes from './routes/aiRoutes';

const app = express();

// Trust proxy hop count safely (configurable for Render / reverse proxies)
app.set('trust proxy', config.TRUST_PROXY);

// Security middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: isDevelopment ? false : undefined,
}));

// CORS configuration (supports comma-separated origins for Vercel preview/prod + local dev)
const allowedOrigins = getAllowedCorsOrigins();
app.use(cors({
  origin: allowedOrigins.length <= 1 ? (allowedOrigins[0] || config.CORS_ORIGIN) : allowedOrigins,
  credentials: config.CORS_CREDENTIALS,
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Bounded body parsing middleware
app.use(express.json({ limit: config.REQUEST_BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: config.REQUEST_BODY_LIMIT }));

// HTTP request logging
app.use(morgan(
  isDevelopment ? 'dev' : 'combined',
  {
    stream: { write: (message) => logHttp(message.trim()) },
    skip: (req) => req.path === '/live' || req.path === '/ready',
  }
));

// API version prefix
const apiPrefix = config.API_PREFIX;

// Health routes (no version prefix for monitoring)
app.use('/', healthRoutes);

// Populate req.user when a valid token is present so apiRateLimiter keys by userId.
app.use(apiPrefix, attachUserIfPresent, apiRateLimiter);
app.use(`${apiPrefix}/auth`, authRoutes);
app.use(`${apiPrefix}/projects`, projectRoutes);
app.use(`${apiPrefix}/github`, githubRoutes);
app.use(`${apiPrefix}/ai`, aiRoutes);

// Root endpoint
app.get('/', (_req, res) => {
  res.json({
    name: 'DevHandover AI API',
    version: process.env.npm_package_version || '1.0.0',
    description: 'AI-powered developer knowledge continuity and project handover platform',
    docs: `${apiPrefix}/docs`,
    health: '/health',
  });
});

// 404 handler for unmatched routes
app.use(notFoundHandler);

// Global error handler (must be last)
app.use(errorHandler);

export default app;