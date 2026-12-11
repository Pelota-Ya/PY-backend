import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ClubAccessGuard } from '@/auth/club-access.guard';
import { CustomerDirectoryService } from '@/customers/customer-directory.service';
import { CustomersQueryDto } from './panel.dto';

/** Jugadores del club (dueño y encargados): lista con búsqueda y ficha. Nunca sale de este club. */
@UseGuards(ClubAccessGuard)
@Controller('clubs/:clubId/customers')
export class PanelCustomersController {
  constructor(private readonly customers: CustomerDirectoryService) {}

  @Get()
  list(@Param('clubId', ParseUUIDPipe) clubId: string, @Query() q: CustomersQueryDto) {
    return this.customers.list(clubId, q);
  }

  @Get(':customerId')
  detail(@Param('clubId', ParseUUIDPipe) clubId: string, @Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.customers.detail(clubId, customerId);
  }
}
