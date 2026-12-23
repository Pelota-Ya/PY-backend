import { Body, Controller, Get, HttpCode, Ip, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Public } from '@/auth/decorators';
import { AvailabilityService } from '@/availability/availability.service';
import { publicBookingView } from '@/bookings/booking.views';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { ClubImagesService } from '@/club-images/club-images.service';
import { ClubsService } from '@/clubs/clubs.service';
import { notFound } from '@/common/api-error';
import { MANAGE_TOKEN } from '@/common/tokens';
import { TurnstileService } from '@/common/turnstile.service';
import { Court } from '@/courts/court.entity';
import { RecordVisitDto } from '@/funnel/funnel.dto';
import { VisitEventsService } from '@/funnel/visit-events.service';
import { ClubDirectoryService } from './club-directory.service';
import { AvailabilityQueryDto, CreatePublicBookingDto } from './public.dto';

/** Reservas por minuto desde una misma conexión (lo usa también el test del límite). */
export const BOOKINGS_PER_MINUTE = 5;

/** Rutas del jugador sin cuenta. Nunca devuelven datos de otros jugadores (la grilla dice "ocupado", no quién). */
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('public')
export class PublicController {
  constructor(
    private readonly clubs: ClubsService,
    private readonly availability: AvailabilityService,
    private readonly bookings: PublicBookingsService,
    private readonly turnstile: TurnstileService,
    private readonly directory: ClubDirectoryService,
    private readonly visits: VisitEventsService,
    private readonly images: ClubImagesService,
    @InjectRepository(Court) private readonly courts: Repository<Court>,
  ) {}

  /** Landing: clubes que toman reservas, en orden aleatorio, con sus próximos horarios libres. */
  @Get('clubs')
  async directoryList() {
    return { clubs: await this.directory.list() };
  }

  @Get('clubs/:slug')
  async club(@Param('slug') slug: string) {
    const club = await this.clubs.findPublicBySlug(slug);
    const [courts, images] = await Promise.all([
      this.courts.find({
        where: { clubId: club.id, active: true },
        relations: { sport: true, priceRules: true },
        order: { sortOrder: 'ASC', name: 'ASC' },
      }),
      this.images.view(club.id),
    ]);
    const sports = [...new Map(courts.map((c) => [c.sport.code, { code: c.sport.code, name: c.sport.name }])).values()];
    return {
      name: club.name,
      slug: club.slug,
      address: club.address,
      city: club.city,
      phone: club.phone,
      timezone: club.timezone,
      cancellationHours: club.cancellationHours,
      bookingWindowDays: club.bookingWindowDays,
      playersChooseCourt: club.playersChooseCourt,
      logoUrl: images.logo?.url ?? null,
      bannerUrl: images.banner?.url ?? null,
      photos: images.photos.map(({ url, width, height }) => ({ url, width, height })),
      today: this.availability.today(club),
      sports,
      courts: courts.map((c) => {
        const prices = c.priceRules.map((r) => r.price);
        return {
          id: c.id,
          name: c.name,
          description: c.description,
          sportCode: c.sport.code,
          slotMinutes: c.slotMinutes,
          priceFrom: prices.length ? Math.min(...prices) : null,
          priceTo: prices.length ? Math.max(...prices) : null,
        };
      }),
    };
  }

  @Get('clubs/:slug/availability')
  async dayAvailability(@Param('slug') slug: string, @Query() q: AvailabilityQueryDto) {
    const club = await this.clubs.findPublicBySlug(slug);
    this.availability.assertBookableDate(club, q.date);
    // Vista del jugador: turnos que EMPIEZAN ese día calendario (incluye la madrugada de la franja anterior).
    const days = await this.availability.calendarDay(club, q.date, { sport: q.sport });
    return {
      date: q.date,
      timezone: club.timezone,
      courts: days.map(({ court, slots }) => ({
        id: court.id,
        name: court.name,
        sportCode: court.sportCode,
        slotMinutes: court.slotMinutes,
        slots: slots.map((s) => ({
          startsAt: s.startsAt.toISOString(),
          endsAt: s.endsAt.toISOString(),
          price: s.price,
          available: s.available,
          unavailable: s.unavailable,
        })),
      })),
    };
  }

  @Throttle({ default: { limit: BOOKINGS_PER_MINUTE, ttl: 60_000 } })
  @Post('clubs/:slug/bookings')
  async book(@Param('slug') slug: string, @Body() dto: CreatePublicBookingDto, @Ip() ip: string) {
    const club = await this.clubs.findPublicBySlug(slug);
    await this.turnstile.verify(dto.turnstileToken, ip);
    const { manageToken, booking } = await this.bookings.create(club, {
      courtId: dto.courtId,
      startsAt: new Date(dto.startsAt),
      name: dto.name,
      phone: dto.phone,
      wantsRecurring: dto.wantsRecurring ?? false,
    });
    return { manageToken, ...publicBookingView(booking) };
  }

  /** Métricas anónimas del link. Con su propio límite por conexión (el de la clase, que se cuenta por ruta). */
  @HttpCode(202)
  @Post('clubs/:slug/visit-events')
  async recordVisit(@Param('slug') slug: string, @Body() dto: RecordVisitDto) {
    await this.visits.record(await this.clubs.findPublicBySlug(slug), dto);
    return {};
  }

  @Get('bookings/:token')
  async booking(@Param('token') token: string) {
    if (!MANAGE_TOKEN.test(token)) throw notFound('No encontramos esa reserva.');
    return publicBookingView(await this.bookings.findByToken(token));
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('bookings/:token/cancel')
  async cancel(@Param('token') token: string) {
    if (!MANAGE_TOKEN.test(token)) throw notFound('No encontramos esa reserva.');
    return publicBookingView(await this.bookings.cancelByToken(token));
  }
}
