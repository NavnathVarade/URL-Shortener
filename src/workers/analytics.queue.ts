import { Queue, QueueEvents } from 'bullmq';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AnalyticsJobPayload } from '../types';

type RedisConnection = {
  host: string;
  port: number;
  password?: string;
  db?: number;
  tls?: {};
};


// ─────────────────────────────────────────────────────────────────────────────
// Analytics Queue (BullMQ)
// ─────────────────────────────────────────────────────────────────────────────
// Architecture:
//   Redirect handler → enqueues job → BullMQ Redis queue → Analytics Worker
//                                                          → DB write
//
// Why async? Click tracking must NOT block the redirect response.
// A p99 redirect should be <20ms. DB writes are ~5–20ms each.
// BullMQ persists jobs in Redis, so no events are lost if the DB is slow.
// ─────────────────────────────────────────────────────────────────────────────
let analyticsQueue: Queue<AnalyticsJobPayload> | null = null;

/**
 * Lazily initializes the analytics queue (producer side).
 * Reuses the existing redisBullMQ connection.
 */
export function getAnalyticsQueue(
  connection: RedisConnection,
): Queue<AnalyticsJobPayload> {
  if (analyticsQueue) return analyticsQueue;

  analyticsQueue = new Queue<AnalyticsJobPayload>(
    env.ANALYTICS_QUEUE_NAME,
    {
      connection,
      defaultJobOptions: {
        removeOnComplete: { count: 1000 },     // Keep last 1000 completed jobs for debugging
        removeOnFail: { count: 5000 },          // Keep last 5000 failed for alerting
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
      },
    },
  );

  analyticsQueue.on('error', (error) => {
    logger.error({ error }, 'Analytics queue error');
  });

  logger.info(
    { queue: env.ANALYTICS_QUEUE_NAME },
    'Analytics queue initialized',
  );

  return analyticsQueue;
}

/**
 * Enqueues an analytics event. Fire-and-forget from the caller.
 * If the queue is unavailable, logs and swallows the error.
 */
export async function enqueueAnalyticsEvent(
  queue: Queue<AnalyticsJobPayload>,
  payload: AnalyticsJobPayload,
): Promise<void> {
  try {
    await queue.add('click', payload, {
      // Jobs are best-effort — if Redis is down, we skip tracking (not blocking)
      priority: 2,
    });
  } catch (err) {
    // Non-fatal: analytics loss is acceptable; redirect must not fail
    logger.warn({ err, shortCode: payload.shortCode }, 'Failed to enqueue analytics event');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Queue Event Monitor (for observability)
// ─────────────────────────────────────────────────────────────────────────────
export function createQueueEvents(
  connection: RedisConnection,
): QueueEvents {
  const events = new QueueEvents(
    env.ANALYTICS_QUEUE_NAME,
    { connection },
  );

  events.on('error', (error) => {
    logger.error({ error }, 'Analytics queue events error');
  });

  return events;
}
