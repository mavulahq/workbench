import { SetMetadata } from '@nestjs/common';

export const METRICS_ROUTE = 'mavula.metrics-route';
export const MetricsEndpoint = () => SetMetadata(METRICS_ROUTE, true);
