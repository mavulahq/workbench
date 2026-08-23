/*
 * MAVULA Workbench Redis Connection
 * Copyright (c) 2026 mavula.io
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { RedisOptions } from 'ioredis';

export function createRedisConnection(redisUrl: string): RedisOptions {
  const parsed = new URL(redisUrl);
  const password = decodeOptional(parsed.password) || process.env.REDIS_PASSWORD || undefined;
  const useTls = parsed.protocol === 'rediss:' || process.env.REDIS_TLS === 'true';
  if (requiresRedisAuth() && !password) {
    throw new Error('REDIS_URL must include a password or REDIS_PASSWORD must be set');
  }
  if (process.env.NODE_ENV === 'production' && !useTls) {
    throw new Error('REDIS_URL must use rediss:// (TLS) in production');
  }

  return {
    host: parsed.hostname || 'localhost',
    port: Number(parsed.port || 6379),
    username: decodeOptional(parsed.username) || undefined,
    password,
    db: parsed.pathname ? Number(parsed.pathname.slice(1) || 0) : 0,
    maxRetriesPerRequest: null,
    tls: useTls
      ? {
          rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false',
        }
      : undefined,
  };
}

function requiresRedisAuth(): boolean {
  return process.env.NODE_ENV !== 'test' && process.env.WORKBENCH_QUEUE_BACKEND !== 'memory';
}

function decodeOptional(value: string): string {
  if (!value) {
    return '';
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
