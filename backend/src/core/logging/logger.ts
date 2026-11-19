import pino from 'pino';
import type { Env } from '../../config/env.js';

export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'NODE_ENV'>) {
  const transport =
    env.NODE_ENV === 'development'
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } }
      : undefined;

  return pino({
    level: env.LOG_LEVEL,
    transport,
    redact: ['req.headers.authorization', '*.password', '*.token', '*.serviceRoleKey'],
  });
}

export type Logger = ReturnType<typeof createLogger>;
