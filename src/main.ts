import 'dotenv/config';
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { originCheck } from './common/origin-check';
import { webProxyIp } from './common/web-proxy';
import { env } from './config/env';
import { RecurringMaterializerService } from './recurring-bookings/recurring-materializer.service';

async function bootstrap() {
  const config = env(); // falla al arrancar si falta una variable
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Sin esto, detrás del balanceador todos comparten la IP del proxy y el rate limit bloquea a todo el mundo.
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use('/public/player', webProxyIp(config.WEB_PROXY_SECRET));
  app.use(helmet());
  app.use(originCheck(config.CORS_ORIGINS));
  app.use(cookieParser());
  // maxAge: el navegador guarda 2 h el permiso del preflight (Chrome topea en 2 h). Sin esto lo repite en casi cada
  // POST/PATCH/DELETE: un viaje más (~0,5 s con 4G malo) antes de guardar un turno.
  app.enableCors({ origin: config.CORS_ORIGINS, credentials: true, maxAge: 7200 });
  // Validación estricta: nunca relajar whitelist / forbidNonWhitelisted (lección de Juanita Deco).
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new ApiExceptionFilter());
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  // Después de escuchar y sin esperarla: no demora el arranque. Acá y no en un hook de Nest, para que no corra en los
  // tests ni en los scripts, que también levantan AppModule.
  void app.get(RecurringMaterializerService).runAll();
}

void bootstrap();
