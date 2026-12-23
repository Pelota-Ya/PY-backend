import { Body, Controller, Get, Header, HttpCode, HttpStatus, Patch, Post, Req, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthService } from '@/auth/auth.service';
import { Public } from '@/auth/decorators';
import { sessionCookieOptions } from '@/auth/session-cookie';
import type { Booking } from '@/bookings/booking.entity';
import { publicBookingView } from '@/bookings/booking.views';
import { PublicBookingsService } from '@/bookings/public-bookings.service';
import { ApiError } from '@/common/api-error';
import { GoogleTokenService } from './google-token.service';
import { PLAYER_SESSION_COOKIE, PLAYER_SESSION_DAYS, PlayerAuthService } from './player-auth.service';
import {
  CancelPlayerBookingDto,
  GoogleLoginDto,
  LinkBookingDto,
  PlayerLoginDto,
  RegisterPlayerDto,
  UpdatePlayerDto,
} from './player.dto';
import type { Player } from './player.entity';

/** Entradas por minuto desde una misma conexión: frena las pruebas de contraseñas y el cálculo de bcrypt sin parar. */
const ENTRY_LIMIT = { default: { limit: 10, ttl: 60_000 } };

const signInFirst = () => new ApiError(HttpStatus.UNAUTHORIZED, 'UNAUTHORIZED', 'Entrá a tu cuenta para continuar.');

const view = (p: Player) => ({ name: p.name, email: p.email, phone: p.phoneE164 });
const bookingView = (b: Booking) => ({ id: b.id, ...publicBookingView(b) });

/**
 * Cuenta opcional del jugador. Es @Public() para el guard global porque ese guard solo conoce las sesiones del panel y
 * del admin: la sesión del jugador se valida acá con PlayerAuthService.fromToken.
 */
@Public()
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('public/player')
export class PlayerController {
  constructor(
    private readonly players: PlayerAuthService,
    private readonly google: GoogleTokenService,
    private readonly auth: AuthService,
    private readonly bookings: PublicBookingsService,
  ) {}

  @Throttle(ENTRY_LIMIT)
  @Post('google')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async withGoogle(@Body() dto: GoogleLoginDto, @Res({ passthrough: true }) res: Response) {
    return this.enter(res, await this.players.loginWithGoogle(await this.google.verify(dto.credential)));
  }

  @Throttle(ENTRY_LIMIT)
  @Post('register')
  @Header('Cache-Control', 'no-store')
  async register(@Body() dto: RegisterPlayerDto, @Res({ passthrough: true }) res: Response) {
    return this.enter(res, await this.players.register(dto));
  }

  @Throttle(ENTRY_LIMIT)
  @Post('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(@Body() dto: PlayerLoginDto, @Res({ passthrough: true }) res: Response) {
    return this.enter(res, await this.players.login(dto.email, dto.password));
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeSession(req.cookies?.[PLAYER_SESSION_COOKIE], PLAYER_SESSION_DAYS + 1);
    res.clearCookie(PLAYER_SESSION_COOKIE, sessionCookieOptions());
    return { player: null };
  }

  /** Renueva la sesión. Sin sesión responde `{ player: null }` y no 401: es el caso normal, la cuenta es opcional. */
  @Get('me')
  @Header('Cache-Control', 'no-store')
  async me(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[PLAYER_SESSION_COOKIE] as string | undefined;
    const player = await this.players.fromToken(token);
    return player ? this.enter(res, player, token) : { player: null };
  }

  @Patch('me')
  @Header('Cache-Control', 'no-store')
  async update(@Req() req: Request, @Body() dto: UpdatePlayerDto) {
    const updated = await this.players.update(await this.current(req), dto);
    if (!updated) throw signInFirst();
    return { player: view(updated) };
  }

  @Get('bookings')
  @Header('Cache-Control', 'no-store')
  async myBookings(@Req() req: Request) {
    const { id } = await this.current(req);
    const bookings = await this.bookings.listByPlayer(id);
    return { bookings: bookings.map(bookingView) };
  }

  @Throttle(ENTRY_LIMIT)
  @Post('bookings')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async linkBooking(@Req() req: Request, @Body() dto: LinkBookingDto) {
    const { id } = await this.current(req);
    return { booking: bookingView(await this.bookings.linkToPlayer(dto.manageToken, id)) };
  }

  @Throttle(ENTRY_LIMIT)
  @Post('cancel-booking')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancelBooking(@Req() req: Request, @Body() dto: CancelPlayerBookingDto) {
    const { id } = await this.current(req);
    return { booking: bookingView(await this.bookings.cancelByPlayer(dto.bookingId, id)) };
  }

  private async current(req: Request): Promise<Player> {
    const player = await this.players.fromToken(req.cookies?.[PLAYER_SESSION_COOKIE]);
    if (!player) throw signInFirst();
    return player;
  }

  private async enter(res: Response, player: Player, current?: string) {
    const token = await this.players.sessionToken(player, current);
    const maxAge = PLAYER_SESSION_DAYS * 24 * 3600_000;
    res.cookie(PLAYER_SESSION_COOKIE, token, { ...sessionCookieOptions(), maxAge });
    return { player: view(player) };
  }
}
