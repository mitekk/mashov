import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { assertUtcProcessZone } from './common/process-zone';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { noStore } from './common/middleware/cache-control.middleware';

async function bootstrap(): Promise<void> {
  // First statement on purpose: before any cron or sync task can write a
  // locallyReadThroughAt watermark in the wrong parsing domain. A bad zone must
  // refuse the boot, not corrupt read state.
  assertUtcProcessZone();

  const app = await NestFactory.create(AppModule);

  app.use(helmet());
  // Pathless, so it is mounted at `/` and covers every route including
  // `/health` -- `setGlobalPrefix` governs route registration and
  // `MiddlewareConsumer` paths, not `app.use`, so its position relative to this
  // call changes nothing. The ordering that DOES matter is that this runs
  // before any handler, which is what lets a route with a real reason to be
  // cacheable override it with its own `res.setHeader`.
  //
  // helmet sets no `Cache-Control` of its own; without this an authenticated
  // response carries an ETag and no freshness directive, which makes it
  // storable on disk. See the middleware's own comment and ADR-0050.
  app.use(noStore);

  const corsOrigin = process.env.CORS_ORIGIN;
  app.enableCors({
    origin: corsOrigin ? corsOrigin.split(',').map((o) => o.trim()) : false,
    credentials: true,
  });

  app.setGlobalPrefix('api/v1', { exclude: ['/health'] });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new LoggingInterceptor());
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));

  const port = process.env.PORT || 3000;
  await app.listen(port);
}

bootstrap().catch((err: unknown) => {
  console.error('Failed to start application:', err);
  process.exit(1);
});
