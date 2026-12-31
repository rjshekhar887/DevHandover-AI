import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import jwt, { SignOptions } from 'jsonwebtoken';
import { config, isDemoMode, isProduction } from '../config';
import { prisma } from '../prisma/client';
import { asyncHandler } from '../middleware/errorHandler';
import { ForbiddenError, InternalServerError } from '../utils/errors';

export const demoLogin = asyncHandler(async (_req: Request, res: Response): Promise<void> => {
  if (isProduction || !isDemoMode) {
    throw new ForbiddenError('Demo login is disabled');
  }
  if (!config.JWT_SECRET) {
    throw new InternalServerError('JWT_SECRET must be configured for demo login');
  }

  // Provision an isolated demo identity per login to prevent cross-user data leakage.
  const isolatedEmail = `demo-${randomUUID()}@demo.devhandover.local`;
  const user = await prisma.user.create({
    data: {
      email: isolatedEmail,
      name: 'Demo User',
    },
    select: { id: true, email: true, name: true, avatarUrl: true },
  });

  const options: SignOptions = {
    subject: user.id,
    expiresIn: config.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  const token = jwt.sign(
    { email: user.email, name: user.name ?? undefined },
    config.JWT_SECRET,
    options
  );

  res.json({ success: true, data: { token, user } });
});
