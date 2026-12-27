/**
 * Datos de las pruebas E2E (Playwright) de frontend, dashboard y admin. Solo contra una base LOCAL o de CI.
 * Uso: E2E_ALLOW_RESET=1 npm run seed:e2e -- <archivo.json> (lo corre el globalSetup de Playwright de cada front)
 *
 * Borra y recrea "Club E2E" (slug club-e2e, piloto, dos canchas abiertas todos los días de 0 a 24) con su dueña, y
 * deja un superadmin sin 2FA configurado (la prueba del admin recorre la configuración). También un cliente con 2
 * faltazos recientes (lo usa la prueba de confianza del panel), dos turnos jugados sin cobrar (los de cobros) y borra los clubes que dio de alta la prueba del admin
 * (link `e2e-…`). Las contraseñas se generan al
 * azar en cada corrida y se escriben, con los ids, en el archivo que se pasa: lo leen las pruebas.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import * as bcrypt from 'bcryptjs';
import dataSource from '../src/config/data-source';
import { Like } from 'typeorm';
import { Booking } from '../src/bookings/booking.entity';
import { Club } from '../src/clubs/club.entity';
import { ClubMember } from '../src/clubs/club-member.entity';
import { Court } from '../src/courts/court.entity';
import { Customer } from '../src/customers/customer.entity';
import { PriceRule } from '../src/courts/price-rule.entity';
import { User } from '../src/users/user.entity';

export const E2E_SLUG = 'club-e2e';
const OWNER_EMAIL = 'duena@e2e.pelotaya.com.ar';
const ADMIN_EMAIL = 'admin@e2e.pelotaya.com.ar';
const STRIKES_CUSTOMER = { name: 'Jugador Faltón', phone: '+5491100009999' };

const DEBT_CUSTOMER = { name: 'Equipo Deudor', phone: '+5491100008888' };

const password = () => randomBytes(18).toString('base64url');

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error('Uso: npm run seed:e2e -- <archivo.json>');
  if (process.env.NODE_ENV === 'production') throw new Error('El seed de E2E no se corre en producción.');
  if (process.env.E2E_ALLOW_RESET !== '1')
    throw new Error('El seed de E2E borra datos: lo corre el globalSetup de Playwright (E2E_ALLOW_RESET=1).');
  const host = new URL(process.env.DATABASE_URL ?? '').hostname;
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host))
    throw new Error(`El seed de E2E solo corre contra una base local (DATABASE_URL apunta a ${host}).`);

  await dataSource.initialize();
  const ownerPassword = password();
  const adminPassword = password();
  const state = await dataSource.transaction(async (em) => {
    await em.delete(Club, { slug: E2E_SLUG }); // borra en cascada canchas, reservas, clientes y turnos fijos
    await em.delete(Club, { slug: Like('e2e-%') }); // los que dio de alta la prueba del admin

    const upsertUser = async (email: string, name: string, pass: string, extra: Partial<User>) => {
      const existing = await em.findOneBy(User, { email });
      const fields: Partial<User> = {
        name,
        active: true,
        passwordHash: await bcrypt.hash(pass, 4), // costo bajo: es una base de prueba
        passwordLinkHash: null,
        passwordLinkExpiresAt: null,
        ...extra,
      };
      if (!existing) return em.save(em.create(User, { email, ...fields }));
      await em.update(User, { id: existing.id }, { ...fields, sessionVersion: existing.sessionVersion + 1 });
      return existing;
    };

    const owner = await upsertUser(OWNER_EMAIL, 'Dueña E2E', ownerPassword, {});
    await em.delete(ClubMember, { userId: owner.id }); // el panel entra directo a la agenda de su único club
    const admin = await upsertUser(ADMIN_EMAIL, 'Admin E2E', adminPassword, {
      platformRole: 'superadmin',
      totpSecret: null,
      totpEnabledAt: null,
      totpLastStep: null,
      totpBackupCodes: [],
    });

    const club = await em.save(
      em.create(Club, {
        name: 'Club E2E',
        slug: E2E_SLUG,
        address: 'Calle de Prueba 123',
        city: 'Pueblo E2E',
        province: 'B',
        phone: '+5491100000000',
        timezone: 'America/Argentina/Buenos_Aires',
        lifecycle: 'pilot',
        paymentsSince: new Date(Date.now() - 30 * 86_400_000),
        notes: 'Club de las pruebas E2E. Se borra y se recrea en cada corrida.',
      }),
    );
    await em.save(em.create(ClubMember, { userId: owner.id, clubId: club.id, role: 'owner' }));

    const courts = [];
    for (const [name, sportCode, slotMinutes, price, sortOrder] of [
      ['Cancha 1', 'futbol5', 60, 30000, 1],
      ['Pádel 1', 'padel', 90, 24000, 2],
    ] as const) {
      const court = await em.save(em.create(Court, { clubId: club.id, name, sportCode, slotMinutes, sortOrder }));
      for (let d = 0; d < 7; d++)
        await em.save(
          em.create(PriceRule, { courtId: court.id, dayOfWeek: d, startMinute: 0, endMinute: 24 * 60, price }),
        );
      courts.push({ id: court.id, name });
    }

    // De confianza y con dos "no vino" en los últimos 90 días: al quitarle la confianza queda bloqueado.
    const strikesCustomer = await em.save(
      em.create(Customer, {
        clubId: club.id,
        name: STRIKES_CUSTOMER.name,
        phoneE164: STRIKES_CUSTOMER.phone,
        trustOverride: 'trusted',
      }),
    );
    for (const daysAgo of [3, 10]) {
      const startsAt = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - daysAgo * 86_400_000);
      const endsAt = new Date(startsAt.getTime() + 60 * 60_000);
      await em.save(
        em.create(Booking, {
          clubId: club.id,
          courtId: courts[0].id,
          customerId: strikesCustomer.id,
          startsAt,
          endsAt,
          price: 30000,
          kind: 'booking',
          source: 'manual',
          status: 'no_show',
          noShowAt: endsAt,
        }),
      );
    }

    // Jugados y sin cobrar: $30.000 de fútbol 5 (10 jugadores) ayer y $24.000 de pádel (4) anteayer.
    const debtCustomer = await em.save(
      em.create(Customer, { clubId: club.id, name: DEBT_CUSTOMER.name, phoneE164: DEBT_CUSTOMER.phone }),
    );
    for (const [court, daysAgo, minutes, price] of [
      [courts[0], 1, 60, 30000],
      [courts[1], 2, 90, 24000],
    ] as const) {
      const startsAt = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - daysAgo * 86_400_000);
      await em.save(
        em.create(Booking, {
          clubId: club.id,
          courtId: court.id,
          customerId: debtCustomer.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + minutes * 60_000),
          price,
          kind: 'booking',
          source: 'manual',
          status: 'completed',
        }),
      );
    }

    return {
      club: { id: club.id, slug: club.slug, name: club.name },
      courts,
      strikesCustomer: { name: STRIKES_CUSTOMER.name },
      debtCustomer: { name: DEBT_CUSTOMER.name },
      owner: { email: owner.email, password: ownerPassword },
      admin: { email: admin.email, password: adminPassword },
    };
  });

  writeFileSync(out, JSON.stringify(state, null, 2));
  console.log(`Seed E2E listo: /${E2E_SLUG} (${out})`);
}

main()
  .catch((e: Error) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => dataSource.isInitialized && dataSource.destroy());
