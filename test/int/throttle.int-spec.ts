/**
 * El límite de intentos responde con el contrato de errores y en español: el jugador lo ve tal cual en la pantalla.
 * (Antes salía "ThrottlerException: Too Many Requests".)
 */
import 'dotenv/config';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { TOO_MANY_REQUESTS_MESSAGE } from '@/common/api-error';
import { BOOKINGS_PER_MINUTE } from '@/public/public.controller';

describe('Límite de intentos', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
  });

  afterAll(() => app.close());

  it('al pasar el límite de reservas por minuto: 429 con mensaje en español', async () => {
    const post = () => request(app.getHttpServer()).post('/public/clubs/no-existe/bookings').send({});
    for (let i = 0; i < BOOKINGS_PER_MINUTE; i++) await post();
    const r = await post();
    expect(r.status).toBe(429);
    expect(r.body).toEqual({ statusCode: 429, code: 'TOO_MANY_REQUESTS', message: TOO_MANY_REQUESTS_MESSAGE });
  });
});
