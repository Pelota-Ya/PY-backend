/**
 * Datos de DESARROLLO: Club Los Aromos (los mismos de las propuestas de diseño).
 * Uso: npm run seed  (borra y recrea el club demo; no toca otros clubes). Nunca correr contra producción.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import * as bcrypt from 'bcryptjs';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { addLocalDays, instantToLocalDate, localDayOfWeek, localToInstant } from '../src/availability/core/local-time';
import { BCRYPT_ROUNDS } from '../src/auth/auth.service';
import { Booking } from '../src/bookings/booking.entity';
import { Club } from '../src/clubs/club.entity';
import { ClubMember } from '../src/clubs/club-member.entity';
import { normalizeArPhone } from '../src/common/phone';
import { generateBookingCode } from '../src/common/tokens';
import { Court } from '../src/courts/court.entity';
import { PriceRule } from '../src/courts/price-rule.entity';
import { Customer } from '../src/customers/customer.entity';
import { RecurringBooking } from '../src/recurring-bookings/recurring-booking.entity';
import { RecurringMaterializerService } from '../src/recurring-bookings/recurring-materializer.service';
import { User } from '../src/users/user.entity';

const TZ = 'America/Argentina/Buenos_Aires';
const h = (hh: number, mm = 0) => hh * 60 + mm;
const WEEKDAYS = [1, 2, 3, 4, 5];

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('El seed no se corre en producción.');
  const password = process.env.SEED_OWNER_PASSWORD;
  if (!password || password.length < 10) throw new Error('Definí SEED_OWNER_PASSWORD (10+ caracteres) en .env');

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const ds = app.get(DataSource);

  let clubId = '';
  await ds.transaction(async (em) => {
    await em.delete(Club, { slug: 'los-aromos' });
    const club = await em.save(
      em.create(Club, {
        name: 'Club Los Aromos',
        slug: 'los-aromos',
        address: 'Av. San Martín 1450',
        city: 'Tu pueblo',
        province: 'B',
        phone: '+5491100000000',
        timezone: TZ,
        lifecycle: 'pilot',
      }),
    );
    clubId = club.id;

    let owner = await em.findOneBy(User, { email: 'lucia@losaromos.com' });
    if (!owner) {
      owner = await em.save(
        em.create(User, {
          email: 'lucia@losaromos.com',
          name: 'Lucía',
          passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
        }),
      );
    }
    await em.save(em.create(ClubMember, { userId: owner.id, clubId: club.id, role: 'owner' }));

    const court = (name: string, description: string, sportCode: string, slotMinutes: number, sortOrder: number) =>
      em.save(em.create(Court, { clubId: club.id, name, description, sportCode, slotMinutes, sortOrder }));
    const c1 = await court('Cancha 1', 'Sintético · techada', 'futbol5', 60, 1);
    const c2 = await court('Cancha 2', 'Sintético · al aire libre', 'futbol5', 60, 2);
    const p3 = await court('Cancha 3', 'Pádel · panorámica', 'padel', 90, 3);
    const p4 = await court('Cancha 4', 'Pádel · cemento', 'padel', 90, 4);
    const t5 = await court('Cancha 5', 'Tenis · polvo de ladrillo', 'tenis', 60, 5);

    const rules: Partial<PriceRule>[] = [];
    for (const c of [c1, c2]) {
      for (const d of WEEKDAYS) {
        rules.push({ courtId: c.id, dayOfWeek: d, startMinute: h(9), endMinute: h(18), price: 30000 });
        rules.push({ courtId: c.id, dayOfWeek: d, startMinute: h(18), endMinute: h(1), price: 38000 });
      }
      rules.push({ courtId: c.id, dayOfWeek: 6, startMinute: h(9), endMinute: h(1), price: 40000 });
      rules.push({ courtId: c.id, dayOfWeek: 0, startMinute: h(9), endMinute: h(22), price: 35000 });
    }
    for (const [c, price] of [
      [p3, 24000],
      [p4, 22000],
    ] as const) {
      for (let d = 0; d < 7; d++)
        rules.push({ courtId: c.id, dayOfWeek: d, startMinute: h(8), endMinute: h(24), price });
    }
    for (let d = 0; d < 7; d++)
      rules.push({ courtId: t5.id, dayOfWeek: d, startMinute: h(8), endMinute: h(22), price: 18000 });
    await em.save(
      PriceRule,
      rules.map((r) => em.create(PriceRule, r)),
    );

    const customer = (name: string, phone: string) =>
      em.save(em.create(Customer, { clubId: club.id, name, phoneE164: normalizeArPhone(phone)! }));
    const martin = await customer('Martín Gómez', '11 2345-6789');
    const rodri = await customer('Rodrigo Sosa', '11 4444-9876');
    const juan = await customer('Juan Pérez', '11 5555-1234');
    const ana = await customer('Ana Ruiz', '11 3333-2222');

    // Reservas de hoy y mañana para que la agenda y la grilla tengan movimiento.
    const today = instantToLocalDate(new Date(), TZ);
    const tomorrow = addLocalDays(today, 1);
    const book = (courtId: string, date: string, start: number, minutes: number, extra: Partial<Booking>) =>
      em.save(
        em.create(Booking, {
          clubId: club.id,
          courtId,
          startsAt: localToInstant(date, start, TZ),
          endsAt: localToInstant(date, start + minutes, TZ),
          status: 'confirmed',
          kind: 'booking',
          code: extra.kind === 'block' ? null : generateBookingCode(club.name),
          ...extra,
        }),
      );
    for (const date of [today, tomorrow]) {
      await book(c1.id, date, h(20), 60, { customerId: martin.id, price: 38000, source: 'web' });
      await book(c2.id, date, h(19), 60, {
        customerId: rodri.id,
        price: 38000,
        source: 'manual',
        createdByUserId: owner.id,
      });
      await book(p3.id, date, h(18, 30), 90, { customerId: ana.id, price: 24000, source: 'web' });
    }
    await book(c2.id, tomorrow, h(21), 120, {
      kind: 'block',
      source: 'manual',
      blockReason: 'Mantenimiento del césped',
    });

    // Turno fijo "Los del laburo": mismo día de la semana que mañana, 22:00, Cancha 1.
    await em.save(
      em.create(RecurringBooking, {
        clubId: club.id,
        courtId: c1.id,
        customerId: juan.id,
        label: 'Los del laburo',
        dayOfWeek: localDayOfWeek(tomorrow, TZ),
        startMinute: h(22),
        durationMinutes: 60,
        startsOn: today,
      }),
    );
  });

  const r = await app.get(RecurringMaterializerService).materialize(new Date(), { clubId });
  console.log(`Seed listo: club "los-aromos", usuaria lucia@losaromos.com (contraseña = SEED_OWNER_PASSWORD).`);
  console.log(`Turnos fijos: ${r.created} reservas creadas, ${r.conflicts.length} conflictos.`);
  await app.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
