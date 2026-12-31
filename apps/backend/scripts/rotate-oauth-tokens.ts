/**
 * Encrypts legacy plaintext GitHub OAuth tokens and rotates tokens encrypted
 * with older keys to the active OAUTH_TOKEN_ENCRYPTION_KEY_ID.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... \
 *   OAUTH_TOKEN_ENCRYPTION_KEY=<new-hex-key> \
 *   OAUTH_TOKEN_ENCRYPTION_KEY_ID=v2 \
 *   OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS=v1:<old-hex-key> \
 *   npm run db:rotate-tokens --workspace=apps/backend
 */

import { PrismaClient } from '@prisma/client';
import {
  decryptOAuthToken,
  encryptOAuthToken,
  needsReencryption,
} from '../src/utils/tokenEncryption';

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  let rotatedConnections = 0;
  let rotatedLegacyUsers = 0;

  try {
    const connections = await prisma.gitHubConnection.findMany({
      select: { id: true, accessToken: true },
    });

    for (const connection of connections) {
      if (!needsReencryption(connection.accessToken)) continue;
      const plaintext = decryptOAuthToken(connection.accessToken);
      const reencrypted = encryptOAuthToken(plaintext);
      await prisma.gitHubConnection.update({
        where: { id: connection.id },
        data: { accessToken: reencrypted },
      });
      rotatedConnections += 1;
    }

    const legacyUsers = await prisma.user.findMany({
      where: { accessToken: { not: null } },
      select: { id: true, accessToken: true },
    });

    for (const user of legacyUsers) {
      if (!user.accessToken || !needsReencryption(user.accessToken)) continue;
      const plaintext = decryptOAuthToken(user.accessToken);
      const reencrypted = encryptOAuthToken(plaintext);
      await prisma.user.update({
        where: { id: user.id },
        data: { accessToken: reencrypted },
      });
      rotatedLegacyUsers += 1;
    }

    console.log(
      JSON.stringify({ rotatedConnections, rotatedLegacyUsers }, null, 2)
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('OAuth token rotation failed:', error);
  process.exit(1);
});
