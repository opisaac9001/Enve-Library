import { Controller, Get, Param, ParseIntPipe } from '@nestjs/common';

import type { YearReviewResponse } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { YearReviewService } from './year-review.service';

@Controller('mobile/year-review')
@InteractiveOnly()
export class YearReviewController {
  constructor(private readonly yearReview: YearReviewService) {}

  @Get(':year')
  getYear(@Param('year', ParseIntPipe) year: number, @CurrentUser() user: RequestUser): Promise<YearReviewResponse> {
    return this.yearReview.getYear(user, year);
  }
}
