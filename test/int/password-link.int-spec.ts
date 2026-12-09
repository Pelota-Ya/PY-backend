/**
 * Link para que el dueño elija su contraseña (docs/planes/2026-12-09-link-contrasena-dueno.md):
 * dueños sin contraseña, el link de un solo uso y el cierre de sesiones al cambiarla.
 */
import 'dotenv/config';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource, In } from 'typeorm';
import { AppModule } from '@/app.module';
import { ApiExceptionFilter } from '@/common/api-exception.filter';
import { User } from '@/users/user.entity';

const mail = (who: string) => `${who}@test-password-link.test`;
const PEOPLE = ['sin-clave'].map(mail);

describe('Link de contraseña del dueño', () => {
  let app: INestApplication;
  let ds: DataSource;

  const http = () => request(app.getHttpServer());
  const clean = () => ds.getRepository(User).delete({ email: In(PEOPLE) });

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    ds = app.get(DataSource);
    await clean();
  });

  afterAll(async () => {
    await clean();
    await app.close();
  });

  describe('dueño sin contraseña', () => {
    it('no puede entrar al panel con ninguna contraseña, ni vacía', async () => {
      await ds.getRepository(User).save({ email: mail('sin-clave'), name: 'Sin Clave', passwordHash: null });
      for (const password of ['', 'cualquier-cosa', 'null']) {
        const r = await http().post('/auth/login').send({ email: mail('sin-clave'), password });
        expect(r.status).not.toBe(201);
        expect(r.headers['set-cookie']).toBeUndefined();
      }
    });
  });
});
