import { Worker, Job } from 'bullmq';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import { UrlRepository } from '../repositories/url.repository';
import { AnalyticsJobPayload } from '../types';

type RedisConnection = {
  host: string;
  port: number;
  password?: string;
  db?: number;
  tls?: {};
};

// ─────────────────────────────────────────────────────────────────────────────
// Analytics Worker
// ─────────────────────────────────────────────────────────────────────────────
// Consumes click events from the BullMQ queue and persists them to PostgreSQL.
// Runs in a separate process in production (Node.js worker threads or
// dedicated ECS task), isolating DB write load from the redirect hot path.
// ─────────────────────────────────────────────────────────────────────────────

export function createAnalyticsWorker(
  connection: RedisConnection,
  analyticsRepo: AnalyticsRepository,
  urlRepo: UrlRepository,
): Worker<AnalyticsJobPayload> {
  const worker = new Worker<AnalyticsJobPayload>(
    env.ANALYTICS_QUEUE_NAME,
    async (job: Job<AnalyticsJobPayload>) => {
      const {
        shortCode,
        ipAddress,
        userAgent,
        referer,
        country,
        device,
        clickedAt,
      } = job.data;

      logger.debug(
        { jobId: job.id, shortCode },
        'Processing analytics job',
      );

      // Parallel writes: click event + increment counter
      await Promise.all([
        analyticsRepo.createClickEvent({
          shortCode,
          ipAddress,
          userAgent,
          referer,
          country,
          device,
          clickedAt: new Date(clickedAt),
        }),
        urlRepo.incrementClickCount(shortCode),
      ]);

      logger.debug(
        { jobId: job.id, shortCode },
        'Analytics job completed',
      );
    },
    {
      connection: {
        ...connection,
        maxRetriesPerRequest: null,
      },
      concurrency: env.ANALYTICS_WORKER_CONCURRENCY,
      // Graceful shutdown: finish current jobs before stopping
      // Stalled job detection: mark job as failed if it doesn't heartbeat
      stalledInterval: 30000,
      maxStalledCount: 2,
    },
  );

  worker.on('completed', (job) => {
    logger.debug({ jobId: job.id }, 'Analytics job completed');
  });

  worker.on('failed', (job, err: Error) => {
    logger.error(
      { jobId: job?.id, shortCode: job?.data?.shortCode, err },
      'Analytics worker job failed',
    );
  });

  worker.on('error', (err: Error) => {
    logger.error({ err }, 'Analytics worker error');
  });

  logger.info(
    { concurrency: env.ANALYTICS_WORKER_CONCURRENCY },
    'Analytics worker started',
  );

  return worker;
}
